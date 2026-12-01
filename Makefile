COMPOSE=docker compose --env-file infra/.env -f infra/compose.yaml
# Use a different Compose project, env file and loopback port so upload QA never starts the production scheduler.
QA_COMPOSE=SCHEDULER_ENABLED=false SOCIALTASK_ENV_FILE=.env.upload-qa SOCIALTASK_WEB_PORT=3001 SOCIALTASK_IMAGE=socialtask-web:upload-qa docker compose --project-name socialtask-upload-qa --env-file infra/.env.upload-qa -f infra/compose.yaml
READY=node -e "fetch('http://127.0.0.1:3000/api/v1/ready',{signal:AbortSignal.timeout(45000)}).then(async r=>{console.log(await r.text());process.exitCode=r.ok?0:1},e=>{console.error('Readiness check failed:',e.message);process.exitCode=1})"

.PHONY: up down logs build health ready upload-qa-up upload-qa-down test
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
test:
	python3 scripts/test-compose-startup.py
	cd apps/web && npm run typecheck && npm run build
	node --experimental-strip-types scripts/check-login-return.mjs
	node --experimental-strip-types scripts/check-wecom-oauth.mjs
	python3 scripts/check-contract.py
	SOCIALTASK_WORKBENCH_QA=1 SOCIALTASK_REMINDERS_QA=1 SOCIALTASK_WECOM_QA=1 SOCIALTASK_BOT_QA=1 node scripts/test-next-runtime.mjs
	npm test --prefix plugins/dsh-socialtask
