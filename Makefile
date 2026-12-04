COMPOSE=docker compose --env-file infra/.env -f infra/compose.yaml
# Use a different Compose project, env file and loopback port so upload QA never starts the production scheduler.
QA_COMPOSE=SCHEDULER_ENABLED=false SOCIALTASK_ENV_FILE=.env.upload-qa SOCIALTASK_WEB_PORT=3001 SOCIALTASK_IMAGE=socialtask-web:upload-qa docker compose --project-name socialtask-upload-qa --env-file infra/.env.upload-qa -f infra/compose.yaml
READY=node -e "fetch('http://127.0.0.1:3000/api/v1/ready',{signal:AbortSignal.timeout(45000)}).then(async r=>{console.log(await r.text());process.exitCode=r.ok?0:1},e=>{console.error('Readiness check failed:',e.message);process.exitCode=1})"
# Offline QA gates for the isolated Next.js/PGlite harness (no WeCom, no production workspace).
QA_RUNTIME=SOCIALTASK_WORKBENCH_QA=1 SOCIALTASK_REMINDERS_QA=1 SOCIALTASK_WECOM_QA=1 SOCIALTASK_BOT_QA=1
# Browser gates need Python Playwright + Chromium, so they live in `test-browser` and never in `test`.
QA_BROWSER=SOCIALTASK_ARCHIVE_UI_QA=1 SOCIALTASK_UI_QA=1 SOCIALTASK_FULL_UI_QA=1 SOCIALTASK_WECOM_UI_QA=1 SOCIALTASK_WECOM_BOT_UI_QA=1
QA_EVIDENCE_DIRS=QA_EVIDENCE_DIR=$${QA_EVIDENCE_DIR:-qa-evidence-socialtask} QA_FULL_UI_DIR=$${QA_FULL_UI_DIR:-/tmp/socialtask-full-ui} QA_WECOM_UI_DIR=$${QA_WECOM_UI_DIR:-/tmp/socialtask-wecom-ui}
# The WeCom bot worker needs Node >= 22 (workers/wecom-bot/package.json engines); CI runs it on Node 24.
BOT_DEPS=workers/wecom-bot/node_modules

.PHONY: up down logs build health ready upload-qa-up upload-qa-down web-build test test-browser test-dsh
up:
	$(COMPOSE) up -d --build --wait --wait-timeout 90 web
	$(COMPOSE) exec -T web $(READY)
	$(COMPOSE) up -d --no-deps scheduler
upload-qa-up:
	$(QA_COMPOSE) up -d --build --wait --wait-timeout 90 web
	$(QA_COMPOSE) exec -T web $(READY)
upload-qa-down:
	$(QA_COMPOSE) down
logs:
	$(COMPOSE) logs -f --tail=150
down:
	$(COMPOSE) down
build:
	$(COMPOSE) build
health:
	$(COMPOSE) exec -T web node -e "fetch('http://127.0.0.1:3000/api/v1/health',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ready:
	$(COMPOSE) exec -T web $(READY)
web-build:
	cd apps/web && npm run build
test:
	python3 scripts/test-compose-startup.py
	cd apps/web && npm run typecheck && npm run build
	node --experimental-strip-types scripts/check-login-return.mjs
	node --experimental-strip-types scripts/check-wecom-oauth.mjs
	python3 scripts/check-contract.py
	node --test scripts/test-content-collector.mjs
	node scripts/test-wecom-directory.mjs
	node scripts/test-wecom-member-scope.mjs
	@test -d $(BOT_DEPS) || npm ci --prefix workers/wecom-bot --no-audit --no-fund --include=dev
	$(QA_RUNTIME) SOCIALTASK_BOT_WIRE_QA=1 node scripts/test-next-runtime.mjs
	npm test --prefix plugins/dsh-socialtask
	npm --prefix workers/wecom-bot test
	node scripts/test-bot-engine.cjs
# Browser acceptance: real Chromium against the same isolated Next/PGlite fixtures, driven by the
# same harness. Mirrors the `browser-qa` CI job. Needs Python Playwright + Chromium.
test-browser: web-build
	@python3 -c "import playwright, cryptography" 2>/dev/null || { echo "Browser QA needs Python Playwright and cryptography: python3 -m pip install playwright cryptography && python3 -m playwright install chromium" >&2; exit 1; }
	$(QA_RUNTIME) $(QA_BROWSER) $(QA_EVIDENCE_DIRS) node scripts/test-next-runtime.mjs
# Official DSH Web host entry: packs the plugin into a disposable DSH profile and drives it with
# the same isolated fixtures. Needs the pinned host CLI, a disposable profile and Playwright.
# See docs/verification/SOCIALTASK_DSH_WORKBENCH.md for the full runbook.
test-dsh: web-build
	@test -n "$$QA_DSH_BIN" || { echo "QA_DSH_BIN must point at the dsh host CLI (npm i -g @deepseek-ai/dsh@0.2.2-rc.5, Node >= 24.9)" >&2; exit 1; }
	@test -f "$$QA_DSH_HOME/.socialtask-disposable" || { echo "QA_DSH_HOME must be a disposable DSH profile containing .socialtask-disposable" >&2; exit 1; }
	@python3 -c "import playwright" 2>/dev/null || { echo "Browser QA needs Python Playwright: python3 -m pip install playwright && python3 -m playwright install chromium" >&2; exit 1; }
	@pack="$$(mktemp -d)" && npm --prefix plugins/dsh-socialtask run pack:desktop -- "$$pack" >/dev/null && DSH_HOME="$$QA_DSH_HOME" "$$QA_DSH_BIN" plugin --profile web add "$$pack"/dsh-socialtask-*.tgz
	$(QA_RUNTIME) SOCIALTASK_DSH_QA=1 QA_DSH_EVIDENCE_DIR="$${QA_DSH_EVIDENCE_DIR:-$$(mktemp -d)}" node scripts/test-next-runtime.mjs
