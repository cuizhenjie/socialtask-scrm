"""Verify production/QA orchestration without starting containers or using cloud credentials."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

repo = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    (root / "infra").mkdir()
    for name in ("Makefile", "infra/compose.yaml"):
        shutil.copyfile(repo / name, root / name)
    (root / "infra/.env").write_text("SUPABASE_URL=https://production.invalid\n")
    (root / "infra/.env.upload-qa").write_text(
        "SCHEDULER_ENABLED=true\nCRON_SECRET=fixture-secret\nSUPABASE_URL=https://qa.invalid\n"
    )
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("COMPOSE", "SOCIALTASK", "SCHEDULER_ENABLED", "MAKE"))}
    compose_text = (root / "infra/compose.yaml").read_text()
    web_definition = compose_text.split("\n  web:", 1)[1].split("\n  scheduler:", 1)[0]
    assert "SCHEDULER_MODE: external" in web_definition
    if "--compose" in sys.argv:
        base = ["docker", "compose", "-f", "infra/compose.yaml"]
        prod = json.loads(subprocess.check_output(
            base + ["--env-file", "infra/.env", "config", "--format", "json"], cwd=root, env=env
        ))
        qa = json.loads(subprocess.check_output(
            base + ["--env-file", "infra/.env.upload-qa", "-p", "socialtask-upload-qa", "config", "--format", "json"],
            cwd=root, env={**env, "SCHEDULER_ENABLED": "false", "SOCIALTASK_ENV_FILE": ".env.upload-qa",
                           "SOCIALTASK_WEB_PORT": "3001", "SOCIALTASK_IMAGE": "socialtask-web:upload-qa"},
        ))
        assert prod["name"] != qa["name"]
        for model, schedule, port, hostname in ((prod, "true", "3000", "production"), (qa, "false", "3001", "qa")):
            web, scheduler = (model["services"][name] for name in ("web", "scheduler"))
            probe = web["healthcheck"]["test"][-1]
            assert "/api/v1/health" in probe and "/api/v1/ready" not in probe
            assert web["environment"]["SUPABASE_URL"] == f"https://{hostname}.invalid"
            assert web["environment"]["SCHEDULER_ENABLED"] == scheduler["environment"]["SCHEDULER_ENABLED"] == schedule
            assert web["environment"]["SCHEDULER_MODE"] == "external"
            assert scheduler["environment"]["SOCIALTASK_SCHEDULER_URL"] == "http://web:3000/api/internal/scheduler"
            assert "SOCIALTASK_SCHEDULER_URL" not in web["environment"]
            binding, = web["ports"]
            assert binding["host_ip"] == "127.0.0.1" and str(binding["published"]) == port
            assert web["image"] == scheduler["image"]
        assert prod["services"]["web"]["image"] != qa["services"]["web"]["image"]
        print("PASS Docker Compose production and QA configuration")

    stub = root / "docker"
    stub.write_text("""#!/bin/sh
printf '%s | %s | %s | %s | %s\n' "${SCHEDULER_ENABLED:-}" "${SOCIALTASK_ENV_FILE:-}" "${SOCIALTASK_WEB_PORT:-}" "${SOCIALTASK_IMAGE:-}" "$*" >> calls
case "$*" in *'/api/v1/ready'*) exit "${FAIL_READY:-0}" ;; esac
""")
    stub.chmod(0o700)
    env["PATH"] = str(root) + os.pathsep + env["PATH"]
    for target, fail, expected in (("up", 0, 3), ("up", 1, 2), ("upload-qa-up", 0, 2), ("upload-qa-up", 1, 2)):
        (root / "calls").write_text("")
        run = subprocess.run(
            ["make", target], cwd=root, env={**env, "FAIL_READY": str(fail)}, capture_output=True, text=True
        )
        assert (run.returncode != 0) == bool(fail), (run.stdout, run.stderr)
        calls = (root / "calls").read_text().splitlines()
        assert len(calls) == expected, calls
        assert calls[0].endswith("--wait --wait-timeout 90 web"), calls
        assert "exec -T web" in calls[1] and calls[1].count("/api/v1/ready") == 1, calls
        if target == "upload-qa-up":
            assert all(line.startswith("false | .env.upload-qa | 3001 | socialtask-web:upload-qa | ")
                       and "--project-name socialtask-upload-qa --env-file infra/.env.upload-qa" in line
                       for line in calls), calls
        elif not fail:
            assert calls[2].endswith("up -d --no-deps scheduler"), calls
    print("PASS 4 startup scenarios: production and isolated upload QA, each with ready success and failure")
