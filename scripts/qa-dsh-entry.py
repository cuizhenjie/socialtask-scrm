#!/usr/bin/env python3
"""Use a real, preinstalled DSH Web plugin profile with an isolated SocialTask."""
import json
import os
import re
from pathlib import Path
from runpy import run_path
import socket
import subprocess
from urllib.parse import urlsplit
import time
import uuid

from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright


def main():
    base = os.environ["QA_WEB_URL"].rstrip("/")
    parsed = urlsplit(base)
    home = Path(os.environ["QA_DSH_HOME"]).resolve()
    if (os.environ.get("QA_CONFIRM_DISPOSABLE") != "YES" or parsed.scheme != "http"
            or parsed.hostname != "127.0.0.1" or not parsed.port or parsed.path or parsed.query
            or parsed.fragment or parsed.username or parsed.password
            or not (home / ".socialtask-disposable").is_file()):
        raise SystemExit("Disposable DSH profile and loopback CRM fixture are required")
    out = Path(os.environ["QA_DSH_EVIDENCE_DIR"]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL") if key in os.environ}
    fixture_dsh_key_prefix = "isolated-fixture-"
    fixture_dsh_key = fixture_dsh_key_prefix + uuid.uuid4().hex
    env.update(DSH_HOME=str(home), HOME=str(home), XDG_CACHE_HOME=str(home / "cache"), XDG_DATA_HOME=str(home / "data"),
               SOCIALTASK_APP_URL=base, DSH_TELEMETRY_DISABLED="1",
               DEEPSEEK_API_KEY=fixture_dsh_key,
               DEEPSEEK_BASE_URL="http://127.0.0.1:1")
    with (out / "dsh-host.log").open("w") as log:
        proc = subprocess.Popen(
            [os.environ["QA_DSH_BIN"], "web", "--host", "127.0.0.1", "--port", str(port), "--no-open"],
            env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(120):
                if proc.poll() is not None:
                    raise RuntimeError("DSH host exited; inspect dsh-host.log")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                        break
                except OSError:
                    time.sleep(0.25)
            else:
                raise RuntimeError("DSH host did not bind")
            for _ in range(60):
                match = re.search(r"^dsh web: (http://127\.0\.0\.1:\d+/\?token=[A-Za-z0-9_-]+)$", (out/"dsh-host.log").read_text(), re.M)
                if match:
                    break
                time.sleep(.25)
            if not match or urlsplit(match[1]).netloc != urlsplit(origin).netloc:
                raise RuntimeError("Local DSH bootstrap link was not printed")
            with sync_playwright() as p:
                browser = p.chromium.launch(headless=True, executable_path=os.environ.get("QA_CHROMIUM") or None)
                try:
                    for role, destination in (("ADMIN", "/admin"), ("MANAGER", "/admin"), ("WORKER", "/m")):
                        ctx = browser.new_context(locale="zh-CN", viewport={"width": 1440, "height": 900}, service_workers="block")
                        allowed = {urlsplit(origin).netloc, parsed.netloc}
                        ctx.route("**/*", lambda route: route.continue_() if urlsplit(route.request.url).netloc in allowed else route.abort())
                        page = ctx.new_page()
                        page.goto(match[1])
                        entry = page.get_by_role("button", name="SocialTask 工作台", exact=True)
                        expect(entry).to_be_visible(timeout=20000)
                        preview = page.get_by_role("dialog").get_by_role("button", name="继续", exact=True)
                        try:
                            preview.wait_for(state="visible", timeout=3500)
                        except PlaywrightTimeout:
                            pass
                        else:
                            preview.click()
                            expect(preview).not_to_be_visible()
                        entry.click(timeout=12000)
                        link = page.get_by_role("link", name="打开 SocialTask 工作台")
                        expect(link).to_have_attribute("href", base + "/", timeout=12000)
                        expect(link).to_have_attribute("rel", "noopener noreferrer")
                        pane = page.get_by_role("heading",name="SocialTask 工作台",exact=True).locator("..")
                        expect(pane.get_by_role("link")).to_have_count(1)
                        expect(pane.locator("iframe,form")).to_have_count(0)
                        expect(page.locator("input[type=password]")).to_have_count(0)
                        if role == "ADMIN":
                            page.screenshot(path=str(out / "01-dsh-workbench-entry.png"), animations="disabled")
                        with ctx.expect_page() as popup:
                            link.click()
                        crm = popup.value
                        expect(crm).to_have_url(base + "/login", timeout=12000)
                        crm.get_by_placeholder("请输入账号").fill(os.environ[f"QA_{role}_USERNAME"])
                        crm.get_by_placeholder("请输入密码").fill(os.environ[f"QA_{role}_PASSWORD"])
                        crm.get_by_role("button", name="登录系统").click()
                        expect(crm).to_have_url(base + destination, timeout=12000)
                        name = "客户与工单看板" if destination == "/admin" else "我的任务"
                        expect(crm.get_by_role("heading", name=name)).to_be_visible()
                        crm.screenshot(path=str(out / f"{role.lower()}-default.png"), animations="disabled")
                        if role == "ADMIN":
                            # Follow the workbench's own sidebar for all admin modules.
                            catalog = run_path(str(Path(__file__).with_name("qa-full-ui.py")))["ADMIN"]
                            nav = crm.get_by_role("navigation", name="后台模块")
                            for _, path, heading in catalog:
                                nav.locator(f'a[href="{path}"]').click()
                                expect(crm).to_have_url(base + path)
                                expect(crm.get_by_role("heading", name=re.compile(heading)).first).to_be_visible()
                            with ctx.expect_page() as second:
                                link.click()
                            expect(second.value).to_have_url(base + "/admin")
                            expect(second.value.get_by_role("heading", name=name)).to_be_visible()
                            second.value.close()
                            crm.get_by_role("button", name="退出登录").first.click()
                            expect(crm).to_have_url(base + "/login")
                        ctx.close()
                    print(f"PASS official DSH Web plugin activation, workbench slot/link, admin, manager and worker landing, {len(catalog)} sidebar modules, session reuse/logout", flush=True)
                finally:
                    browser.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            # Never retain the host's one-time local bootstrap link in report evidence.
            host_log = out / "dsh-host.log"
            host_log.write_text(re.sub(r"([?&]token=)[A-Za-z0-9_-]+", r"\1[redacted]", host_log.read_text()))


if __name__ == "__main__":
    main()
