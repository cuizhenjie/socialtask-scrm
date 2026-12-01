# SocialTask 企业微信内部运营验收

智能机器人使用 BotID 和 Secret。配置项、通知通道路由和 Windows 本机验证命令见[智能机器人长连接与工单工作台](#智能机器人长连接与工单工作台)。

## 自建应用模式下的工作台使用与边界

所有业务仍在同一个 SocialTask 工作台。进入「私信工作台 → 任务通知 / 催办记录 → 内部群发」，系统管理员选择至少一个人员分组或标签，两项同时选取交集。只显示在用且绑定企微的内部成员；每次最多 100 人。预览并确认后入队，调度按成员独立发送应用文本与记录状态，不发送群聊、外部联系人或全员。工单批次则逐人发送各自的鉴权工单卡片，卡片不是群聊消息。未绑定、停用、确认后改绑的群发收件人不会发送。平台接受只表示接口返回成功，不表示已读或实际送达。

使用现有的 WECOM_ENABLED 和应用配置；新增可选 WECOM_SLA_REMINDERS_ENABLED（默认关闭）。开启后 SLA 临期、违约通过应用卡片进入已分配人员的通知队列。升级仍由管理员在工作台处理，不自动群发。未开启时保留工作台记录。明确拒绝可人工重试；发送结果未知不得直接重试，避免重复发出。群发确认请求相同标识和相同正文重放不会产生第二批记录；实际消息投递仍以企微返回为准。

新版上线前先在隔离工作区应用 `20261130_atomic_publish_batch.sql`、`20261130_wecom_broadcast.sql`，再由审核者批准将迁移应用到目标环境；readiness 会检测两个函数。应用下一步仍走 Supabase HTTP，未引入直接数据库连接。此轮不部署或写入真实企微。

## 逐项回归

| 模块 | 检查 |
| --- | --- |
| 内部群发 | 管理员权限、分组和标签交集、空范围/字节上限/过时名单阻断、全员和未绑定排除；确认与入队隔离、重复请求去重、同 ID 改文案拒绝、改绑不误发、文本实际请求和 outbox 状态 |
| 工单下发 | 已审素材到批次，逐执行人发带深链接的工单卡；绑定/拒绝/结果未知分别记录；并发重试只有一个认领；故障注入验证批次、工单、SLA、通知、审计同事务 |
| 分组与标签 | 分组内外成员、标签交集，只读和普通成员权限；人群查询结果对账 |
| 工单跟进 | 分派、转派、旧归属失权、退回、重新回填、审核及审计 |
| 工单统计 | 按状态、优先级、分组、工单类型、执行人和日期与真实隔离数据对账 |
| SLA/催办 | 首响临期及违约、暂停/取消不推、升级留在工作台、跨 tick 去重；模拟应用收到临期卡和普通逾期催办卡；第 101 条任务不被旧单阻塞 |

`make test` 在隔离 PostgreSQL（PGlite）与本地 HTTP 模拟数据网关上执行。企微出站仅在专用进程将既有 gettoken 和 message/send 请求重定向到本地模拟服务，拒绝外网及其余企微端点，不使用真实企业凭据。可额外设置 `SOCIALTASK_WECOM_UI_QA=1`、`QA_CHROMIUM`、`QA_WECOM_UI_DIR` 验收页面上选择范围、预览、确认及入队。真实应用可见范围、可信 IP、企业员工客户端到达、方舟托管实测、企业微信 OAuth 真机均未覆盖。

## 智能机器人长连接与工单工作台

本页上文的 HTTPS 回调和应用凭据对应自建应用模式。智能机器人使用同一「私信工作台」和工单、SLA、审计记录。管理端创建智能机器人时选择「API 模式 → 使用长连接」，每个 BotID 对应一个常驻 worker。DSH 窗口可以关闭。

| 场景 | 智能机器人 | 自建应用 |
| --- | --- | --- |
| 凭据和入口 | worker 使用 BotID 和机器人 Secret 向企微发起 WSS 订阅。SocialTask web 与 worker 另需相同 BotID 和独立桥接密钥 | CorpID 与应用 Secret 换 access_token，按 AgentId 发送应用消息。接收端使用 HTTPS 回调、Token 和 EncodingAESKey |
| 收件、回复 | 机器人单聊及其可收到的群内 @，单聊按成员 UserID、群聊按 chatid 归档；工作台回复沿该会话投递 | 自建应用会话沿原应用接口处理。微信客服是另一个独立授权通道 |
| 工单卡片与通知 | 在原工作台建单，或经机器人命令建单、提交、点击审核。主动通知限本机器人已建立单聊、绑定仍有效的成员；启用后由 worker 领取通知队列 | 关闭机器人模式时，按原应用配置及可见范围投递；切换通道前核对待发及 UNKNOWN 记录 |
| 登录和表单 | 卡片按钮按当前成员绑定及业务权限执行。打开详情/复杂表单需通过原网页登录 | 需要免密进入工单时，单独配置自建应用 OAuth；也可沿用 SocialTask 密码登录 |

默认接入地址为 `wss://openws.work.weixin.qq.com`。SDK 发送 `aibot_subscribe`，用 `body.bot_id`、`body.secret` 认证，按 `headers.req_id` 关联响应。worker 在认证成功后开始接收入站和领取队列。SDK 负责 `ping` 保活及重连。消息和按钮分别走 `aibot_msg_callback` 与 `aibot_event_callback`。即时回卡沿用本次回调的 req_id，更新原卡还使用相同 task_id，企微要求 5 秒内调用。工作台异步回复使用 `aibot_send_msg`。平台 ACK 表示接受，客户端到达与已读需另行核对。

[企微长连接协议](https://developer.work.weixin.qq.com/document/path/101463) · [企微官方 Node SDK](https://github.com/WecomTeam/aibot-node-sdk) · [腾讯云接入指南](https://www.tencentcloud.com/zh/document/product/1316/84454) · [SocialTask 通道配置与隔离业务验收](../wecom-intelligent-bot.md)

### Windows PowerShell 离线配置检查与本机模拟

在仓库根目录打开一个专用 PowerShell 窗口，使用 Node.js 22.13+。以下环境变量仅作用于当前窗口，退出窗口即释放。首次安装锁定依赖需访问 npm registry。安装完成后，配置检查和协议测试均可断开外网运行。

```powershell
npm.cmd --prefix workers/wecom-bot ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "worker 依赖安装失败" }

$env:WECOM_BOT_ENABLED = 'true'
$env:WECOM_BOT_ID = 'placeholder-bot'
$env:WECOM_BOT_SECRET = 'placeholder-provider-secret'
$env:WECOM_BOT_BRIDGE_SECRET = 'placeholder-bridge-secret-at-least-32-chars'
$env:WECOM_BOT_API_BASE_URL = 'http://127.0.0.1:3000'
$env:WECOM_BOT_WS_URL = ''
$env:WECOM_BOT_MEDIA_HOSTS = ''

npm.cmd --prefix workers/wecom-bot run check:config
if ($LASTEXITCODE -ne 0) { throw "配置检查失败" }
npm.cmd --prefix workers/wecom-bot test
if ($LASTEXITCODE -ne 0) { throw "本机模拟失败" }
```

`config_ok` 只确认本进程读取的配置通过启动前校验，检查随即退出。字段缺失或格式错误时输出字段名并返回非零退出码。有效凭据、web 端是否匹配同一桥接密钥、真实认证、企业成员可见范围及手机卡片渲染仍需租户验收。占位值仅用于本节命令。
