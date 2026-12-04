# 智能机器人工单：接入与验收

## 接入架构

企业微信智能机器人通过官方 Node SDK 与单个常驻 worker 建立 WebSocket。worker 无 Supabase 密钥，不签发用户会话。Next 后端经私有 HTTP 接口验证独立的桥接密钥和机器人 ID，仍通过 Supabase HTTPS Data API 操作现有人员、工单、SLA、通知和审计。3COOL/DSH 插件照常打开同一工作台，无须重装或保持窗口打开。[官方 SDK](https://github.com/WecomTeam/aibot-node-sdk)；版本锁在 workers/wecom-bot/package-lock.json。

| 参数 | 放在哪里 | 作用 |
|---|---|---|
| WECOM_BOT_ENABLED=true | web 和 worker | 启用新通道。Compose 还要启动 wecom-bot profile。 |
| WECOM_BOT_ID | web 和 worker | 指向同一个智能机器人。与自建应用 AgentId 不通用。 |
| WECOM_BOT_SECRET | 仅 worker | **机器人**的长连接凭证，不是 WECOM_AGENT_SECRET。只在私有环境输入，不要放进 Web 服务环境。 |
| WECOM_BOT_BRIDGE_SECRET | web 和 worker | 两端相同、独立随机生成，至少 32 个字符；不用机器人密钥、用户令牌或 CRON_SECRET 代替。 |
| WECOM_BOT_API_BASE_URL | 仅 worker | 内网 Next 根地址。Compose 默认为 http://web:3000；同机独立运行默认为 http://localhost:3000。跨网络请走 HTTPS。 |
| WECOM_BOT_CARD_TASK_TYPES | web，可选 | 卡片的通知任务类型，逗号分隔；默认仅 `SERVICE_TICKET`。填 `ALL` 表示全部任务类型，未列入的类型回退为文本通知。 |
| WECOM_BOT_WS_URL | worker，可选 | 通常留空，由官方 SDK 连接 wss://openws.work.weixin.qq.com。私有部署使用企微管理员确认的 WSS 地址。 |
| WECOM_BOT_MEDIA_HOSTS | web 和 worker，可选 | 经过管理员核验的精确企微媒体 HTTPS 主机名，逗号分隔。留空只登记消息类型，不下载原件。不要填通配符、任意网盘或发送者提供的网址。 |
| APP_PUBLIC_URL | web，可选 | 成员手机可访问的 HTTPS SocialTask 根地址，用于详情/复杂表单。打开详情按原有网页认证规则登录。 |
| WECOM_SLA_REMINDERS_ENABLED=true | web，可选 | 允许执行人 SLA 预警、违约通知进入出站队列；管理员多级升级维持工作台内提醒。 |

管理台选择 API 长连接方式。配置工作台的「人员」：成员的企微 UserID 唯一绑定一名启用人员，人员再关联启用的本地登录用户及角色。先让测试管理员和执行人分别与机器人单聊一次；这既能检查绑定，也建立本应用允许主动推送的目标。群 ID 和成员 ID 分开存储；机器人轮换后不同机器人的会话不会合并。

## 首次接入的操作步骤

按下面顺序走，机器人才能真正跑起来。前四步是数据与配置前置，缺任何一步，机器人都会拒绝该身份或推不出通知。

1. **拿到企微 UserID**。成员企微号在企微管理后台「通讯录」的成员详情里，或由成员在客户端「我的账号」查看。UserID 只允许字母、数字、下划线、点、@、减号。

2. **把管理员接到人员档案上**。机器人识别成员要求：人员档案为启用状态、企微 UserID 唯一命中、且该人员恰好关联一个启用中的登录账号。`bootstrap_admin()` 只写 `role` 不写 `person_id`，`POST /people/{id}/credentials` 又只能建 `person_type` 角色的账号，所以现成的 admin 账号默认在机器人侧不可识别。用仓库里的运维脚本一次完成绑定（可顺带重置密码）：

   ```bash
   node scripts/setup-bot-admin.mjs doctor          # 先看现状：账号、人员、通知队列
   node scripts/setup-bot-admin.mjs bind --userid <企微UserID> --password '<新密码>' --dry-run
   node scripts/setup-bot-admin.mjs bind --userid <企微UserID> --password '<新密码>'
   ```

   密码至少 16 个字符、不超过 72 字节，只允许字母数字与 `!@#$%^&*._-`。脚本从 Web 环境读取 CorpID，优先使用该企业内已确认 UserID 的人员。存在多个管理员或多个空白人员档案时，用 `--username` 和 `--person-no` 选择。历史 UserID 缺少企业来源时，先在「组织通讯录」核验企业归属。预览和正式绑定使用相同的数据库校验。

   执行人等其他成员在管理台「人员与账号」里填写「企业微信 UserID」即可（`PATCH /api/v1/people/{id}`，字段 `wecomUserId`）；一个 UserID 不能同时绑两个人。

3. **启动长连接 worker**。worker 不在 Web 进程里，需要单独常驻。先把机器人长连接凭证填进 `workers/wecom-bot/.env`（该文件已被 git 忽略，模板见同目录 `.env.example`），然后：

   ```bash
   bash scripts/start-bot-worker.sh
   ```

   脚本从 `apps/web/.env.local` 读取 `WECOM_BOT_ID` 与 `WECOM_BOT_BRIDGE_SECRET`（两端必须一致），从 `workers/wecom-bot/.env` 读取 `WECOM_BOT_SECRET`；密钥不经命令行参数，不会出现在进程列表或 shell 历史里。脚本先做一次配置校验再常驻，日志出现 `authenticated` 才算连上。

   `WECOM_BOT_SECRET` 是机器人的长连接凭证，只放 worker，不要放进 Web 环境；设置页的「Web 服务检测到 WECOM_BOT_SECRET」告警就是指这个。

   本地 Web 服务用 `bash scripts/start-web-local.sh` 启动：它跑的是 standalone 产物，与 Coze 部署是同一形态。停止时先按端口找到进程（Next 会把进程名改成 `next-server`，用 `pkill -f standalone/server.js` 匹配不到）：

   ```bash
   kill "$(lsof -nP -iTCP:3000 -sTCP:LISTEN -t | head -1)"
   ```

4. **让每个成员与机器人单聊一次**。这一步会建立 `wecom_conversations`（单聊），让机器人可以主动通知该成员。仅使用机器人时，未建单聊的成员需先完成这一步才能接收通知。设置页的「尚未与机器人单聊的成员」计数会随之下降。

5. **验证与管理**。设置页「Worker 在线状态」显示「在线 · 长连接已认证」后，在企微向机器人发送「帮助」查看命令表、发送「报单 打印机卡纸」登记报单。管理员可私聊发送「我的工单」「待派报单」查看队列。

   绑定和单聊补齐后，之前因未配置而停发的通知是终态，需要在工作台「私信工作台 → 任务通知 / 催办记录」里对它们点「重试」重新入队（对应 `POST /api/v1/notifications/{id}/retry`）。

## 员工和管理员如何操作

1. 员工私聊，或在机器人实际可接收消息的群里发 `报单 前台打印机无法联网`，拿到消息回执。群里看不到个人工单内容。
2. 管理员或经理单聊发 `待派报单`，选择报单；例如发 `派单 #18 KF01 | 前台打印机维修 | 24小时 | 高`。这里 #18 是**报单消息编号**；KF01 是现有在用客服/助理的**人员编号**（可发 `可派人员` 查询）。原消息只能派成一个工单，创建同时写入来源、SLA、通知和审计。也可直接发 `建单 KF01 | 前台打印机维修 | 无法联网 | 24小时 | 高`。
3. 已绑定的执行人收到通知卡片，或发 `我的工单` → 查看详情 → 提交结果。按提示发 `提交 #32@1 网线已更换，测试页打印正常`；#32 是**工单 ID**，@1 是卡片显示的**版本**。需要模板字段、素材或附件时，从 HTTPS 详情链接打开原移动表单；保留原有校验和权限。
4. 原建单管理员已绑定且仍具审核资格时，会收到待审核通知；其他获授权管理员也可发 `待审核`。点卡片通过，或发 `退回 #32 请补充测试结果`。需要转派时发 `转派 #32 KF02 现场值班交接`；取消需要确认。报单人可发 `我的报单` 查询进度，不会因此获得执行人的工单详情权限。
5. 工作台「消息」按会话显示通道；群聊逐条显示发送人。选择指定入站消息建单、标已读、回复文本和发送附件。在群里明确发送的工作台回复将面向整个群。人员分组和标签、群发受众预览与确认、SLA 配置和报表沿用现有管理页。

只接入智能机器人即可处理机器人会话、工单及内部通知，工作台可通过本地账号登录。主动通知（含内部群发）按成员路由。绑定有效且与当前机器人已建立单聊的成员由机器人投递。若另行启用并配齐自建应用出站，尚未建单聊且符合收件条件的成员可通过应用收到通知。机器人掉线时，已有机器人单聊的成员仍等待原通道投递。自建应用会话收发和企业微信 OAuth 登录使用各自的应用配置，微信客服使用独立授权和客服凭证。机器人不聚合企业全部聊天，不把内部工单详情发给外部客户。账号实际可触达范围、群内触发条件和平台配额须在目标企微租户验收。

## 投递、原件和运维

- 每个机器人只运行一个常驻实例。收到重复事件不会重复派单。卡片更新沿用本次回调的 req_id 和 task_id；临近 5 秒响应期限时改发一张新卡片。旧卡写操作重新检查操作者、归属和业务版本。
- worker 每 25 秒向 `heartbeat` 上报一次，记录在线/离线、最近领取投递时间和最近桥接错误；设置页的“配置齐备”只表示环境变量齐全，是否真的在线以心跳为准。超过 90 秒没有心跳显示离线，从未上报显示从未连接。startup 后先上报一次，无需等长连接认证。
- 工作台出站有请求幂等键；worker 领到一条唯一租约后才发送。SENT 表示平台 API 已接受，不能证明手机送达/已读；网络结果不明或租约过期进入 UNKNOWN，不能自动重发。管理员应对照企微记录人工核对。同一张通知不可由两个通道竞争发送。
- 可选入站原件只处理已绑定成员、已接收入站事件，最多三件，每件最多 4 MiB。只从官方回调的媒体字段取来源，用每件独立密钥解密；不将短期 URL 或密钥写入 SocialTask。原件以受限的数据库字节存储，独立于业务素材库，只通过管理员下载接口以附件形式返回。过期不可下载，调度清理物理字节。原消息保留/脱敏受 WECOM_RETENTION_DAYS 控制。关闭调度后须另行运行清理任务；容量按原件数量和保留天数估算。
- 出站附件复用工作台上传校验，机器人额外总上限 4 MiB。已确认完成/失败或结果未知后清理待发的原件；不持久化官方原始回调或认证帧。入站语音使用平台转写；并非所有文件格式都能作为工单模板附件。
- 工作台会话支持直接输入文字、点选表情、粘贴截图、拖入文件或点击回形针。PNG/JPEG 和 MP4 分别作为图片、视频发送。AMR-NB 作为语音发送，浏览器可解码的 60 秒以内音频会在本机转为企微语音。较长或无法转换的音频会标为「以文件发送」，保留原格式。文字与附件分别发送，发送附件后保留文字草稿。
- 当前页面可预览最近发送的八个附件。刷新页面后，自建应用已接受的图片、语音和视频可在企微临时素材的三天有效期内重新查看。机器人历史出站附件保留发送记录。对已经留存并仍在有效期内的入站原件，管理员可在消息内查看支持的格式或下载。
- /api/internal/wecom-bot/* 仅供私网调用。示例 Nginx 已拒绝公网访问；采用其他入口时设置相同规则。公网无需为机器人配置 HTTP 回调。关闭 worker 会停止主动投递；切换回原通道前先核对尚未送出的队列和 UNKNOWN，避免通道切换造成意外通知。

## Windows PowerShell：隔离验收（不会向企微发消息）

在仓库根目录、Node.js 22.13+（建议 24）、npm 和 Python 3 环境运行。首次安装依赖需能访问 npm registry。无需填写任何真实密钥。以下夹具在本机启动临时 Next、PostgreSQL 兼容引擎和模拟服务，不迁移实际 Supabase。

```powershell
npm.cmd --prefix apps/web ci
npm.cmd --prefix workers/wecom-bot ci
npm.cmd --prefix workers/wecom-bot test
node scripts/test-bot-engine.cjs
npm.cmd --prefix apps/web run typecheck
npm.cmd --prefix apps/web run build
$env:SOCIALTASK_BOT_QA = "1"
$env:SOCIALTASK_BOT_WIRE_QA = "1"
$env:SOCIALTASK_WECOM_QA = "1"
$env:SOCIALTASK_WORKBENCH_QA = "1"
$env:SOCIALTASK_REMINDERS_QA = "1"
node scripts/test-next-runtime.mjs
node --experimental-strip-types scripts/check-wecom-oauth.mjs
npm.cmd --prefix plugins/dsh-socialtask test
```

每项命令检查退出码；PowerShell 不会自动在上一条原生程序失败时停止。期望看到机器人收件、事务建单、旧卡处理、附件权限、通知回执与原应用回归均 PASS。

## 有授权后才进行的真实验收

在隔离企业/测试群、备用成员及隔离数据库执行。先备份并按 [迁移顺序](migration.md) 应用新版 SQL；新索引要求应用与数据库配套升级。保留实际密钥于私有配置，不要将文件纳入 Git。启动示例（这些命令会真的建立企微连接）：

```powershell
docker compose --env-file infra/.env -f infra/compose.yaml --profile wecom-bot up -d --build web
Invoke-RestMethod http://127.0.0.1:3000/api/v1/ready
docker compose --env-file infra/.env -f infra/compose.yaml --profile wecom-bot up -d --build scheduler wecom-bot
docker compose --env-file infra/.env -f infra/compose.yaml logs --tail=30 wecom-bot
```

先检查日志出现 authenticated，再用两名测试成员验证单聊、群报单、派单、卡片按钮、转派撤权、个人报单进度、原件下载权限、超时提醒和断线恢复。记录对应工单 ID、操作者、通知状态与手机实收截图；不要将密钥、真实客户内容或私密文件放入验收记录。

### 本次隔离环境证据

- [工作台桌面端](verification/wecom-bot/inbox-desktop.png)、[390px 移动视口](verification/wecom-bot/inbox-mobile.png)、[回复已入队](verification/wecom-bot/reply-queued.png)、[通道设置](verification/wecom-bot/settings.png)：真实 Linux headless Chromium 操作本机生产构建，画面内的成员、群、消息与附件全部是测试夹具。不是企微客户端截图。
- `SOCIALTASK_BOT_WIRE_QA=1` 连接实际 SDK、worker、Next 和 PGlite SQL，企微端为本机 WebSocket 服务器。外部限额、网络出口、企业权限、Windows 本机、Docker 实例、手机卡片显示和最终送达均不由该测试证明。
- 可选网页验收：准备 Python Playwright 及其 Chromium，设置 `SOCIALTASK_WECOM_BOT_UI_QA=1`、`QA_WECOM_UI_DIR`（可写的截图目录），然后运行以上 runtime 测试。可用 `QA_CHROMIUM` 指定浏览器二进制、`QA_PYTHON` 指定 Python 解释器。
