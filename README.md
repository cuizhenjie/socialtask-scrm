# SocialTask SCRM

企业微信客户与工单工作台。运营人员同步组织架构与外部联系人，按分组或标签找到客户，派发工单，追踪企微发送结果和办理进度。

## 技术栈与启动

**Next.js 15 / React 19 / TypeScript + 火山方舟 Agent Plan Supabase**。工作台和机器接口均由 Next.js Route Handlers 处理。业务查询经服务器端 HTTPS PostgREST RPC，附件经 Supabase 私有 Storage；核心业务不需要单独的 API 服务、数据库连接串或本地上传目录。如启用企微智能机器人，另运行一个常驻的 WebSocket worker。

1. 按 [数据和附件迁移](docs/migration.md) 准备托管工作区。
2. 复制 `.env.example` 到 `infra/.env`，填写 Supabase 项目 URL 和 service role 密钥。空库另填首次管理员账号和密码，默认 Compose 部署还需填写 `CRON_SECRET`。
3. `make up`（自动检查一次 Supabase 和私有桶，通过后启动独立的 `scheduler` 容器）。工作台 `http://127.0.0.1:3000/admin`，执行端 `/m`，登录 `/login`。生产使用 HTTPS。
4. 无 Docker 时，将模板复制为 `apps/web/.env.local` 并按注释填写，在 `apps/web` 运行 `npm ci && npm run dev`。单进程默认内置调度，`CRON_SECRET` 可留空。

只验附件上传：用 [隔离上传联调模式](docs/RELEASE.md#隔离上传联调)，不启动调度器，不使用生产工作区。

```
apps/web/      前端、Route Handlers、数据库和 Storage 适配
supabase/      数据库 bootstrap、增量迁移与私有桶初始化
infra/         Next.js Compose 与 Nginx 配置
scripts/       隔离运行时回归、浏览器验收和旧附件迁移
plugins/       3COOL SocialTask DSH 插件
```

验收：`npm --prefix apps/web ci && make test`。隔离测试不调用真实方舟、企微或 LLM；生产部署和授权验收见 [部署](docs/RELEASE.md)、[验收](docs/acceptance.md) 和 [API](docs/API.md)。

## 管理后台

| 在后台打开 | 可执行的操作 |
| --- | --- |
| 企微组织架构 | 从授权通讯录同步部门、成员与部门归属，查看同步范围与进度。 |
| 客户档案 | 同步外部联系人与跟进成员，分组、打标签、维护联系许可。在客户资料中保存抖音及其他渠道的 ID、昵称、头像和主页。 |
| 微信客服会话 | 同步已授权账号的客户来信，在平台允许的会话窗口内回复。内部成员、应用和机器人消息使用「企微内部消息」。 |
| 客户工单 | 在客户列表选择一位或多位客户，核对跟进成员和客户可见正文，确认派发。每位客户有独立的工单、群发回执和审核记录。 |
| 作品库与评论库 | 接入已有采集服务或导入来源数据，按作品、评论与来源标识检索。核对评论对应客户后可直接发起回复工单。[采集数据格式与分页接入](docs/content-archive.md) |
| 工单看板与 SLA | 查看待处理、需返工、待审核、已完成各列。按类型及优先级配置首响、解决时限和预警，查看分组、执行人与客户投递统计。 |

### 企微权限和状态

通讯录与客户联系读取企业授予应用的可见范围。系统按企业、外部联系人 ID 和跟进成员保存关系。群发创建后需要成员在企业微信确认，按客户查询的发送结果会回写到工单。成员回填后由管理员审核完成。[部门列表](https://developer.work.weixin.qq.com/document/path/90208) · [批量获取客户详情](https://developer.work.weixin.qq.com/document/path/92994) · [创建企业群发](https://developer.work.weixin.qq.com/document/path/92135)

客户撤回联系许可后，其进行中的外联工单和 SLA 计时会停止。若该客户与其他客户共用一个待发送的企微群发任务，系统会申请停止整组，并逐客核对结果。管理员可以在原工单里给仍有许可、且已确认未发送的其他客户重新派发。[企微停止群发接口](https://developer.work.weixin.qq.com/document/path/97611)

微信客服通过授权账号收发消息。客户主动来信后有 48 小时回复窗口，每轮最多 5 条。系统保留平台受理状态，并处理后续失败事件。普通员工与客户的私聊由企业微信客户端处理。[微信客服接入说明](docs/wechat-kf.md) · [官方发送接口](https://developer.work.weixin.qq.com/document/path/94677)

未完成工单的企微提醒使用 `WECOM_SLA_REMINDERS_ENABLED=true`、可用的调度器和已配置的成员通知渠道。企业工作区迁移、应用可见范围、成员实际收到通知，以及成员在客户端确认群发，均需在目标企业验收。[数据库迁移](docs/migration.md) · [验收说明](docs/acceptance.md)
