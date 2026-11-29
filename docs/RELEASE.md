# Next.js 独立部署与运维

## 环境变量

从 [方舟 Agent Plan 对应 Supabase 工作区](https://docs.volcengine.com/docs/ark/agent-plan-personal-supabase?lang=zh) 获取三项参数：

| 工作区值 | 应用变量 | 用途 |
|---|---|---|
| Supabase Base URL | `SUPABASE_URL` | PostgREST 与 Storage 的 HTTPS 根地址，不能填 PG 连接串 |
| Service role key | `SUPABASE_SERVICE_ROLE_KEY` | 仅服务端数据与附件访问；禁止加 `NEXT_PUBLIC_` |
| Anon key | `SUPABASE_ANON_KEY` | 可留空；SocialTask 登录不走 Supabase Auth，业务也不用它 |

按 [升级与数据迁移](migration.md) 准备工作区。复制 `.env.example` 为 `infra/.env` 并修改：生产开启 `SESSION_COOKIE_SECURE=true`，设置 `APP_PUBLIC_URL`；空库第一次登录需设置 `BOOTSTRAP_ADMIN_USERNAME` 和 16 字符以上、最多 72 字节的随机 `BOOTSTRAP_ADMIN_PASSWORD`。首次按该账号登录会在空库创建管理员，已有账户不会改密；创建后删除这两个环境变量并重启。没有固定默认密码。常规自托管默认启用定时任务，需配置独立 `CRON_SECRET`（如 `openssl rand -hex 32`）；企微与模型配置独立，不复用该密钥。

## 自托管

```bash
make up
make health
docker compose --env-file infra/.env -f infra/compose.yaml logs --tail=100 web scheduler
```

`make up` 先等 Web 进程启动，执行一次 `/api/v1/ready`，通过后才启动调度器。若就绪失败，不会启动新调度器，Web 保留供诊断；修正配置后再运行 `make up`。不要用裸 `docker compose up` 代替这个流程。

`web` 与 `scheduler` 共用同一 Node 镜像。本地端口 3000 保持回环地址绑定，用 [示例 Nginx](../infra/nginx.example.conf) 终止 TLS。公开路由 `/api/v1/wecom/callback` 到 Next.js；示例默认屏蔽其它 `/api/v1` 及调度入口。如需要开放机器接口，按调用者和路径单独配置。

托管 Next.js 时以 `apps/web` 为应用根，使用服务器运行时，不支持静态导出。使用能够发送 POST 的外部调度器，每分钟 POST `/api/internal/scheduler`，带独立 `Authorization: Bearer <CRON_SECRET>`。手动的 `POST /api/v1/ops/tick` 仍走工作台会话权限。不要同时让旧服务运行定时任务。调度失败返回 502 和任务名，重叠触发跳过；调度密钥不得用于浏览器。

## 隔离上传联调

从模板创建 `infra/.env.upload-qa`，填入**独立测试工作区**的 URL、服务端密钥和测试管理员，不要复制生产凭据。设置 `APP_PUBLIC_URL=http://127.0.0.1:3001`，保持企微相关开关关闭，按 [迁移指南](migration.md) 初始化测试数据库和私有桶。`CRON_SECRET` 可留空。

```bash
cp -n .env.example infra/.env.upload-qa
# 按上文编辑 infra/.env.upload-qa 后启动
make upload-qa-up
# 打开 http://127.0.0.1:3001/admin，使用合成图片验证上传与回读
make upload-qa-down
```

联调模式使用独立的 Compose 项目、镜像、环境文件和回环端口，只启动 Web；同时关闭自动调度入口，即便测试环境误填了调度密钥，也不会受理调度请求。不配置任何外部调度器，不启用测试项目的周期性 `/api/v1/ready` 探针。此模式不会自动清理附件；验完请清理合成测试数据。不要用于生产，生产的 SLA、通知和附件/消息清理仍需要调度。

## 监控和恢复

Compose 每 30 秒用 `/api/v1/health` 检查进程，不访问 Supabase。需要按需检查依赖时运行 `make ready`：它会访问业务 schema、RPC 和私有桶，可能唤醒工作区，不宜设为周期探针。生产调度本身仍会访问数据库；此改动不承诺生产工作区休眠或具体额度节省。就绪不代表企业微信、LLM 或端到端链路已验证。业务表数据与私有桶里实际图片分别做受控备份，恢复演练时从备份恢复独立工作区，核对图片哈希、登录、工单和历史记录；不要把库备份当作对象文件的备份。正式开通企微前按 [验收指南](acceptance.md) 核验并仅使用已授权测试应用。

附件新传、重试与回收见 [API](API.md#附件上传与重试)。Storage 使用 [火山引擎 Supabase 私有桶](https://docs.volcengine.com/docs/aidap/Creating_a_file_bucket?lang=zh)，服务端凭据不会发送到浏览器。
