# Next.js 独立部署与运维

## 环境变量

按[升级与数据迁移](migration.md)准备业务表和私有附件桶，然后复制 `.env.example` 为 `infra/.env`。

| 何时填写 | 配置 |
|---|---|
| 所有部署 | 从[方舟 Supabase 工作区](https://docs.volcengine.com/docs/ark/agent-plan-personal-supabase?lang=zh)复制 HTTPS 根地址到 `SUPABASE_URL`、服务端密钥到 `SUPABASE_SERVICE_ROLE_KEY`。工作台通过这两项访问数据库和附件。可省略 `SUPABASE_ANON_KEY`。 |
| 数据库里还没有用户 | 设置 `BOOTSTRAP_ADMIN_USERNAME` 和 `BOOTSTRAP_ADMIN_PASSWORD`。密码至少 16 个字符且最多 72 个 UTF-8 字节。用这组凭据首次登录会创建管理员，随后可移除这两项并重启 Web。已有用户可直接登录。 |
| 默认 Compose 或外部 HTTP 调度 | 运行 `openssl rand -hex 32`，将结果填入 `CRON_SECRET`。Web 和调度器使用同一个值。仅用单进程内置调度可留空。 |
| 生产 HTTPS 站点 | 设置 `APP_PUBLIC_URL` 为使用者能访问的 HTTPS 根地址，并设置 `SESSION_COOKIE_SECURE=true`。本机 HTTP 开发可省略这两项。 |
| 企微智能机器人 | Web 设置 `WECOM_BOT_ENABLED=true` 和 `WECOM_BOT_ID`；worker 另需 `WECOM_BOT_SECRET`（不要放进 Web 服务环境）。再次独立运行 `openssl rand -hex 32` 得到 `WECOM_BOT_BRIDGE_SECRET`，Web 和 worker 共用。独立运行的 worker 如果无法通过 `http://localhost:3000` 访问 Web，还需设置 `WECOM_BOT_API_BASE_URL` 为可达的 Web 根地址。卡片默认仅服务工单，可用 `WECOM_BOT_CARD_TASK_TYPES` 按任务类型扩展。 |

其他设置可直接在 `infra/.env` 中追加覆盖。分配回访前会检查客服当前的未完成任务数，达到 `FOLLOWUP_MAX_ACTIVE_TASKS`（默认 10）即跳过该客服。私信截图保留期 `ATTACHMENT_PM_RETENTION_DAYS` 默认为 90 天，内容素材保留期 `ATTACHMENT_CONTENT_RETENTION_DAYS` 默认为 0（长期保留）。

企微自建应用发送、OAuth（`WECOM_OAUTH_ENABLED`）、回调以及微信客服默认关闭，独立于智能机器人。自建应用临时媒体开关 `WECOM_MEDIA_ENABLED` 默认为 `false`。微信客服消息保留期 `WECOM_KF_RETENTION_DAYS` 默认为 30 天。[自建应用配置](API.md#企业微信回调配置) · [微信客服](wechat-kf.md) · [机器人连接与媒体](wecom-intelligent-bot.md) · [SLA 提醒、每日汇总及服务端模型配置](settings.md)

## 自托管

```bash
make up
make health
docker compose --env-file infra/.env -f infra/compose.yaml logs --tail=100 web scheduler
```

`make up` 先启动 Web，再请求一次 `/api/v1/ready`。检查通过后才启动独立的 `scheduler` 容器。检查失败时可通过 Web 日志诊断，修正配置后重新运行 `make up`。Compose 为 Web 固定设置 `SCHEDULER_MODE=external`，由该独立容器负责全部周期触发；不要另开同一工作区的进程内调度。此设置不影响未使用 Compose 的单进程托管。

启用机器人时，先在 `infra/.env` 填好机器人配置并运行 `make up`，待就绪检查通过后再启动长连接 worker。

```bash
docker compose --env-file infra/.env -f infra/compose.yaml --profile wecom-bot up -d --build wecom-bot
```

`web` 与 `scheduler` 共用同一 Node 镜像。本地端口 3000 保持回环地址绑定，用 [示例 Nginx](../infra/nginx.example.conf) 终止 TLS。公开路由 `/api/v1/wecom/callback` 到 Next.js；示例默认屏蔽其它 `/api/v1` 及调度入口。如需要开放机器接口，按调用者和路径单独配置。

托管 Next.js 时以 `apps/web` 为应用根，需要支持 Next.js 服务端运行时的宿主，静态导出无法运行 API 路由与调度。单进程内置调度默认每 60 秒运行一次，可通过 `SCHEDULER_INTERVAL_SECONDS` 调整。接入外部调度时，在 Web 设置 `SCHEDULER_MODE=external` 并配置 `CRON_SECRET`，由调度器每分钟 POST `/api/internal/scheduler`，带独立 `Authorization: Bearer <CRON_SECRET>`。若使用仓库的调度脚本，`SOCIALTASK_SCHEDULER_URL` 指定脚本要访问的 Web 内部接口完整地址，Compose 已内置 `http://web:3000/api/internal/scheduler`。手动的 `POST /api/v1/ops/tick` 仍走工作台会话权限。不要同时让旧服务运行定时任务。调度失败返回 502 和任务名，重叠触发跳过；调度密钥不得用于浏览器。

## Coze 单进程部署

`.cozeproj/scripts/` 提供构建与启动脚本。构建按 `package-lock.json` 执行 `npm ci`：仓库只有 npm 锁文件，且 `package.json` 用 npm 的 `overrides` 把 next 内部的 postcss 固定到 8.5.33（next 自身声明 8.4.31）；pnpm 不识别 `overrides`，会装出与门禁不同的依赖树，使部署产物没有经过同一套构建验证。启动优先使用 standalone 产物并监听 5000 端口。

Coze 上只有一个 Node 进程，没有独立调度容器，定时任务完全依赖进程内调度器：

- **不要**设置 `SOCIALTASK_SCHEDULER_URL` 或 `SCHEDULER_MODE=external`。二者都会让内置调度让位，而 Coze 上没有外部调度器，催办、回访、SLA、每日汇总、通知出站和保留期清理将全部停止。
- **不要**设置 `CRON_SECRET`。内置调度不需要它；一旦设置，`/api/internal/scheduler` 会在公网受理带密钥的请求，而 Coze 没有示例 Nginx 的屏蔽规则。
- `SCHEDULER_INTERVAL_SECONDS` 可调整内置调度间隔（30–3600 秒，默认 60）。
- 必须把 `APP_PUBLIC_URL` 设为 Coze 站点的 HTTPS 根地址：机器人卡片的移动端详情入口只在 HTTPS 下生成。

### 机器人 worker 不在 Coze 部署内

`.cozeproj/scripts/` 只启动 Next.js。长连接 worker 需要常驻 WebSocket 连接，必须在 Coze 之外单独运行（自有主机或容器），并配置 `WECOM_BOT_ENABLED=true`、`WECOM_BOT_ID`、`WECOM_BOT_SECRET`、`WECOM_BOT_BRIDGE_SECRET`（与 Web 相同），以及指向 Coze 站点根地址的 `WECOM_BOT_API_BASE_URL`（示例见 `.env.example`）。

因此 Coze 上的 `/api/internal/wecom-bot/*` **必须公网可达**，与自托管示例 Nginx 的屏蔽规则相反。该接口只接受同时匹配的 `WECOM_BOT_BRIDGE_SECRET`（至少 32 字符，建议 `openssl rand -hex 32`）和 `X-Wecom-Bot-Id`，请按公网凭证管理：不要复用机器人 Secret、用户令牌或调度密钥，泄漏后立即轮换。Coze 上的 `/api/v1/*` 同样没有 Nginx 屏蔽，除 `/api/v1/health`、`/api/v1/ready` 外都要求会话令牌。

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
