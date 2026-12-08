# SocialTask SCRM · REST API v1

接口前缀：`/api/v1`。均按 JSON 返回（附件 GET 除外）。登录返回随机 token，后续原生 API 使用 `Authorization: Bearer <token>`；Next.js 客户端使用同源 `/api/proxy/*`，**不在浏览器 JavaScript 中读取 Bearer token**。`GET /api/v1/ready` 按需检查 Supabase 与私有桶，可能唤醒工作区，不用作周期探针；`GET /api/v1/health` 仅检查进程。时间入参使用 ISO-8601 UTC，例如 `2026-11-25T10:00:00Z`。

## 路由与角色

| 模块 | 方法 | 路径 | 权限和说明 |
|---|---|---|---|
| 基础 | GET | `/health` | 公共健康探针 |
| 认证 | POST | `/auth/login` | 用户名+密码；返回有效期 12h 的临时会话 |
| 认证 | POST | `/auth/logout` | 撤销会话 |
| 认证 | GET | `/me` | 当前用户 |
| 人员 | GET | `/people` | 管理员/经理查询 |
| 人员 | GET | `/people/assignees` | 可分派在用人员（含 `tag_ids` 与 `tag_names`） |
| 人员 | POST | `/people` | 创建人员档案 |
| 人员 | POST | `/people/import` | 批量导入人员（单次最多 500 条，逐行校验，重复行不覆盖历史并返回失败明细） |
| 人员 | PATCH | `/people/{id}` | 更新人员状态/企业微信绑定 |
| 账号 | GET | `/people/{id}/accounts` | 人员社交账号档案 |
| 账号 | POST | `/people/{id}/accounts` | 新增抖音账号，保留历史 |
| 认证 | POST | `/people/{id}/credentials` | 为执行人创建登录账号 |
| 内容 | GET/POST | `/content-packages` | 创建/列表内容包 |
| 内容 | POST | `/content-packages/{id}/review` | 人工审核内容包 |
| 发布 | GET/POST | `/publish-batches` | 批量下发独立任务 |
| 任务 | GET | `/tasks` 或 `/me/tasks` | 管理员全部/执行人本人任务 |
| 任务 | GET | `/tasks/{id}` | 任务详情、素材、截图记录 |
| 任务 | DELETE | `/tasks/{id}` | 管理员或经理永久删除单张工单，保留删除审计、作品和客户联系证据。可通过查询参数 `expectedVersion` 指定打开详情时的版本，版本过期返回 409，工单不存在返回 404。 |
| 任务 | POST | `/tasks/{id}/submissions` | 本人提交结果 |
| 任务 | POST | `/tasks/{id}/review` | 管理员审核通过/退回 |
| 任务 | POST | `/tasks/{id}/transfer` | 管理员转派（保留日志） |
| 任务 | POST | `/tasks/{id}/cancel` | 管理员取消任务 |
| 作品 | GET | `/works` | 经回传建立的作品档案 |
| 评论 | GET | `/comments` | 真实评论列表 |
| 评论 | GET/POST | `/works/{id}/comments` | 查询/人工录入评论 |
| 评论 | POST | `/works/{id}/comment-tasks` | 官方助理评论工单 |
| 客户 | GET/POST | `/customers` | 客户档案与可靠身份去重 |
| 客户 | GET | `/customers/{id}` | 必要客户信息、来源及时间线 |
| 客户 | GET | `/customers/{id}/timeline` | 客户任务历史 |
| 客户 | POST | `/customers/{id}/contact-permission` | 更新真实联系依据 |
| 客户 | POST | `/customers/{id}/contact-rounds` | 作者+助理首次联系 |
| 客户 | POST | `/customers/{id}/do-not-contact` | 禁止后续联系并终止未执行任务 |
| 文件 | POST | `/attachments` | `multipart/form-data`, `file`, `purpose=CONTENT\|PRIVATE_MESSAGE`；返回 `retention_until`（若配置保留期） |
| 文件 | GET | `/attachments/{id}` | 私有附件下载（按用途授权；已过期清理返回 410） |
| 通知 | GET | `/notifications` | Outbox 发送状态 |
| 日志 | GET | `/audit-logs` | 管理员审计日志 |
| 运维 | POST | `/ops/tick` | 管理员手动触发催办/回访/SLA/通知/附件到期清理。响应含 `failed`（失败任务名数组）；有任务失败时同时含 `failures`（任务名到失败原因的映射，值为 JSON 字符串，含 `message` 及数据库错误 `code`/`cause`，用于定位 schema 漂移等问题） |
| 统计 | GET | `/dashboard` | 今日任务、客户等汇总 |

**异常约定**：401 未登录；403 越权（企业微信回调的签名或时间戳校验失败同样返回 403）；400 非法请求/素材/时间；404 记录不存在；409 业务状态冲突（重复作品、重复回访、不可提交等）。

## 示例：登录、创建人员、发布任务

```bash
BASE=http://127.0.0.1:3000/api/v1
curl -sS "$BASE/auth/login" -H 'Content-Type: application/json' \
  -d '{"username":"YOUR_ADMIN","password":"YOUR_SECRET"}'
# 从返回 JSON 中读取 access_token；以下示例将其放入 TOKEN 环境变量

curl -sS "$BASE/people" -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"personNo":"S001","name":"参与者001","personType":"creator","groupName":"第一组"}'

curl -sS "$BASE/content-packages" -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"真实内容审核样例","body":"已核实且不涉及虚假推广的内容","hashtags":"#记录","assetIds":[]}'

# 管理员先执行 /content-packages/{id}/review APPROVE，再下发批次
curl -sS "$BASE/publish-batches" -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"测试发布批次","contentId":1,"assigneeIds":[1],"deadline":"2026-12-01T10:00:00Z","reminderInterval":60,"reminderMax":10}'
```

## 任务状态和提交参数

统一状态：`PENDING → SUBMITTED → COMPLETED`，不通过则 `SUBMITTED → REWORK → SUBMITTED`。暂停：`PAUSED`，取消：`CANCELLED`，因客户回复/拒绝终止：`STOPPED`。每次提交新增 `task_submissions` 历史，`version` 自增。

- 作品发布：`POST /tasks/{id}/submissions`，body `{"payload":{"work_url":"https://www.douyin.com/video/<真实作品ID>"}}`，需按任务本人登录，作品链接去重。
- 官方助理评论：`{"payload":{"confirmed":true}}`，提交后管理员人工打开原评论区核验；不上传截图。
- 作者/助理及授权客服联系：先通过 `POST /attachments` 上传 `purpose=PRIVATE_MESSAGE` 的实际联系截图，随后 `{"payload":{"reply_status":"NO_REPLY"},"attachmentId":<图片ID>}`。状态为 `REPLIED | NO_REPLY | UNKNOWN | REFUSED`。
- 审核：`{"decision":"APPROVE"}` 或 `{"decision":"REJECT","reason":"需要重新核验"}`。
- 转派：`{"assigneeId":<人员ID>,"reason":"人工审核的转派原因","deadline":"2026-12-01T10:00:00Z"}`，其中截止日期可省略。

## 客户去重与后续联系

新建客户可提供 `externalUid` / `profileUrl`，只有明确 `identityVerified=true` 时才建立用于去重的哈希身份。如果缺失验证证据，不能根据昵称合并。一个客户可关联多个 `sourceWorkId` / 评论；身份产生冲突必须人工核验，系统不会自动覆盖档案。

联系任务必须存在有效的 `contactAllowed=true` 和说明性的 `consentBasis`；如客户明确拒绝，`do-not-contact` 将终止后续未执行任务。任一联系方反馈客户已回复/拒绝后，其他未执行的联系任务将立即停止。次日回访由服务端根据两条**已审核完成**的首轮任务和“都未回复”的结果进行判断，并要求合格的第三组授权客服。

本 API 不支持抖音自动登录、自动采集评论、自动发送私信，企业微信消息需要单独获授权、配置并联调。

---

## v1.1 新增：企业微信内部应用消息与聚合工作台

以下接口已编写，**未经企业微信真实账号授权、域名回调验证及线上请求验收**。本阶段只支持 `WECOM_APP` 自建应用内部成员的消息回调，**不读取客户联系的普通聊天、群聊或其他应用消息**。

| 方法 | 路径 | 鉴权 | 功能 |
|---|---|---|---|
| GET | `/wecom/config` | 管理员 | 返回出站开关、回调配置状态（不包含密钥） |
| PUT | `/settings/wecom-app` | 系统管理员 | 按配置版本保存应用标识、启用项、公网地址和只写凭据，版本冲突返回 409 |
| GET | `/wecom/callback?msg_signature=&timestamp=&nonce=&echostr=` | 微信签名 | 自建应用回调 URL 验证，返回解密 challenge；时间戳超出 300 秒窗口或签名错误返回 403 `invalid signature` |
| POST | `/wecom/callback?msg_signature=&timestamp=&nonce=` | 微信签名 | 解密应用内成员消息，按 MsgId 幂等入库，返回 `success`；时间戳超出 300 秒窗口或签名错误返回 403 `invalid callback` |
| GET | `/wecom/inbox/conversations?q=` | 管理员 | 内部成员会话列表、未读数 |
| GET | `/wecom/inbox/conversations/{id}/messages` | 管理员 | 最近 200 条消息，REDACTED 为保留来源 ID 的已清理正文 |
| GET | `/wecom/inbox/conversations/{id}/tickets` | 管理员 | 最近 50 条来源消息关联的工单摘要 |
| POST | `/wecom/inbox/conversations/{id}/tickets` | 管理员 | 复用 TicketIn，必填当前会话且未清理的入站 sourceMessageId，可带模板版本与下发字段 |
| POST | `/wecom/inbox/conversations/{id}/read` | 管理员 | 将该会话设为已读（工作台级别） |
| POST | `/wecom/inbox/conversations/{id}/reply` | 管理员 | 对**已绑定内部成员**发送企业微信自建应用文本消息 |
| POST | `/tickets` | 管理员 | 创建人工服务工单，支持 `sourceMessageId` 关联真实已接收消息 |
| POST | `/tickets/batch` | 管理员 | 批量创建服务工单，支持 `assigneeIds` 或 `groupId`/`groupName` + `tagId` 筛选（≤100 人），仅分配给在用客服/官方助理，支持模板与下发字段，写入 `ticket_batch` 审计 |
| POST | `/notifications/{id}/retry` | 管理员 | 将失败/未配置通知重新放入待发送队列 |
| GET | `/wecom/bot-reach` | 管理员 | 列出已绑定企微、在职、但尚未与当前机器人建立单聊的成员（启用前排障） |
| POST | `/notifications/internal-broadcast` | 管理员 | 按分组/标签筛选的**内部**群发（≤100 人、正文 ≤800 字符且 ≤2048 字节、排除 @all），仅经成员已建立的单聊通道投递 |

企业微信自建应用配置公网 HTTPS 地址后，工单通知通过 `textcard` 跳转到 `/m/tasks/{id}`。未设置可用地址时发送文字通知。机器人使用 `template_card`。会话历史和通知记录按当次尝试展示原卡片的标题、字段、按钮文案及发送状态。`SENT` 表示平台已接受，另记录平台返回的 `provider_msgid`。

### 通知双通道路由（启用智能机器人后）

启用 `WECOM_BOT_ENABLED=true` 后，通知队列按**收件人互补谓词**分流，两条谓词同源导出、构造上互斥：与机器人建立过单聊的成员由 wecom-bot worker 经长连接投递（`SENT` 仍只代表桥接回执），其余可送达成员回落自建应用通道；成员停用、绑定漂移、群发快照不符等仍为终态 `NOT_CONFIGURED`，不改道、不双发。应用通道未配置时，未建聊成员同样进入 `NOT_CONFIGURED`——启用机器人前用 `GET /wecom/bot-reach` 核对名单。

每日待办汇总通知（`DAILY_DIGEST` / `DAILY_DIGEST_ADMIN`）由 `WECOM_DAILY_DIGEST_ENABLED`、`WECOM_DAILY_DIGEST_HOUR`、`WECOM_DAILY_DIGEST_WORKDAYS_ONLY` 控制，按 `Asia/Shanghai` 自然日与 `event_key` 幂等入队并同样遵循双通道路由（机器人投递交互式待办汇总卡片，应用通道回落 `textcard`）。

### 机器人内部桥接（非公开 API）

`POST /api/internal/wecom-bot/{event,claim,ack,media}` 仅供 wecom-bot worker 调用：要求 `Authorization: Bearer <WECOM_BOT_BRIDGE_SECRET>`（timingSafeEqual）且 `X-Wecom-Bot-Id` 与服务端 `WECOM_BOT_ID` 一致；请求体有界（事件 32 KB、原件约 5.5 MB），字段经严格校验后进入 `socialtask_bot_receive` 等原子 RPC。该路径不在 `/api/v1` 路由清单内，nginx 默认无需放行。

### 企业微信回调配置

在 `infra/.env` 中配置：

```dotenv
WECOM_ENABLED=true
WECOM_CORP_ID=REPLACE_CORP_ID
WECOM_AGENT_ID=REPLACE_NUMERIC_AGENT_ID
WECOM_AGENT_SECRET=REPLACE_APP_SECRET
WECOM_CALLBACK_ENABLED=true
WECOM_CALLBACK_TOKEN=REPLACE_RANDOM_TOKEN
WECOM_ENCODING_AES_KEY=REPLACE_43_CHARACTER_KEY
WECOM_RETENTION_DAYS=90
APP_PUBLIC_URL=https://your-approved-domain.example
```

将企业微信自建应用接收消息 URL 配置为 `https://your-approved-domain.example/api/v1/wecom/callback`，由**你的 HTTPS 网关直接反代至 Next.js 3000**；现有 Next.js BFF 路由 `/api/proxy/` **不是回调接入地址**。回调必须经公网 HTTPS、管理后台中相同的 Token/AESKey、正确的企业 CorpID 验证。测试完成前保持 `WECOM_ENABLED=false` 和 `WECOM_CALLBACK_ENABLED=false`。

回调 `timestamp` 必须与服务器时间相差在 300 秒内：校验取绝对差，两端时钟的正常偏差（略早或略晚）都接受，超出窗口即按重放拒绝。拒绝时固定返回 403 与纯文本响应：GET 验证路径返回 `invalid signature`，POST 消息路径返回 `invalid callback`；签名校验失败时返回同样的响应体，因此仅凭响应体无法区分「签名错误」与「时间戳过期」。这类拒绝属于签名/时间戳校验失败，不是越权。

## v1.1 新增：SLA 策略、人员标签与工单统计

| 方法 | 路径 | 鉴权 | 功能 |
|---|---|---|---|
| GET/POST | `/sla/policies` | 管理员 | 查询、新建 SLA 策略 |
| PUT | `/sla/policies/{id}` | 管理员 | 更新策略（只影响之后新建任务） |
| GET | `/tasks/{id}/sla` | 管理员 | 工单 SLA 快照和响应/完成时间 |
| POST | `/tasks/{id}/priority` | 管理员 | 修改**未首次响应**任务的优先级并重算 SLA |
| GET | `/people/groups` | 管理员 | 分组字典及人数 |
| POST | `/people/groups` | 管理员 | 创建分组 `{name,description}` |
| GET | `/people/tags` | 管理员 | 标签字典及人数 |
| POST | `/people/tags` | 管理员 | 创建标签 `{name}` |
| PUT | `/people/{id}/tags` | 管理员 | 全量替换人员标签 `{tagIds:[1,2]}` |
| GET | `/people?q=&role=&group=&status=&tagId=` | 管理员 | 人员角色、分组、标签筛选 |
| GET | `/tasks?q=&type=&status=&group=&tagId=&priority=&sla=` | 管理员/本人 | 统一工单筛选，`sla=BREACHED/AT_RISK/ON_TRACK/MET` |
| GET | `/reports/tickets?from=&to=&group=&tagId=&type=&status=&priority=` | 管理员 | 按 `Asia/Shanghai` 北京时间口径统计工单量、完成、逾期、平均解决耗时、首次响应/解决违约、分组、标签（`by_tag`）、优先级、类型、人员绩效、日趋势与 CRM 转化漏斗（`crm_funnel`，含分群统计） |

示例 SLA：

```json
{
  "name":"官方客服工作时段 SLA",
  "taskType":"SERVICE_TICKET",
  "priority":"HIGH",
  "responseMinutes":30,
  "resolutionMinutes":240,
  "responseWarningMinutes":10,
  "resolutionWarningMinutes":30,
  "calendarMode":"BUSINESS_HOURS",
  "timezone":"Asia/Shanghai",
  "businessStart":"09:00",
  "businessEnd":"18:00",
  "workingDays":"1,2,3,4,5",
  "enabled":true
}
```

策略优先匹配 `task_type + priority`，缺省时采用 `ALL + priority`。首次响应取执行人第一次提交的时间，解决取管理员审批通过的时间。两个时钟都从工单创建时开始计算。业务截止另存于 `tasks.due_at`。工作日历可配置每周工作日、每日起止时间及指定的休息日和补班日。管理员可在工单中查看、暂停和恢复符合条件的 SLA 时钟。

首响和解决时限临近时产生 `SLA_RESPONSE_WARNING` 或 `SLA_RESOLUTION_WARNING`，超时后产生相应的 `BREACH` 通知，每个工单每类至多一次。开启 `WECOM_SLA_REMINDERS_ENABLED` 并配置成员通知渠道后，调度器向执行人发送预警和超时提醒。多级升级事件留在工作台供管理人员处理。

### 普通服务工单创建

`POST /tickets`

```json
{
  "title":"客户资料确认",
  "description":"来自企业微信应用内的内部员工请求，需核实材料",
  "assigneeId":42,
  "deadline":"2026-11-30T10:00:00Z",
  "priority":"HIGH",
  "sourceMessageId":108
}
```

普通服务工单由客服或官方助理执行，通过 `POST /tasks/{id}/submissions` 提交 `{"payload":{"notes":"已核实并回传处理结果"}}`，随后由管理员审核。`sourceMessageId` 仅可引用本系统已成功接收的内部应用消息。



## v1.1 新增：客户分组与客户标签（与人员标签独立）

`supabase/bootstrap.sql` 中的客户分类段落 在不影响现有客户身份、联系许可和来源关系的情况下增加客户分类字典及关联：

| 方法 | 路径 | 鉴权 | 作用 |
|---|---|---|---|
| GET | `/customers?q=&status=&segmentId=&tagId=` | 管理员 | 客户昵称、编号、客户分组、客户标签、状态组合筛选 |
| GET/POST | `/customers/segments` | 管理员 | 查看 / 新增客户业务分组 |
| GET/POST | `/customers/tags` | 管理员 | 查看 / 新增客户业务标签 |
| PUT | `/customers/{id}/classification` | 管理员 | 更新单个客户的分组与标签，写入审计日志 |

示例请求：

```http
PUT /api/v1/customers/42/classification
Content-Type: application/json

{"segmentId":2,"tagIds":[1,3]}
```

分组和标签用于本后台的客户分类。旧客户默认归入「未分组」。批量设置分组或追加标签使用 `POST /customers/classification`，提交 `customerIds`、可选 `segmentId` 和 `tagIds`。客户联系许可及拒联记录单独维护。

### 企微消息保留期与工单来源

超过 `WECOM_RETENTION_DAYS` 的未关联消息删除；已被工单引用的消息清除正文和 provider_msgid，保留来源行及 `REDACTED` 状态以满足外键和来源追溯。不会自动删除工单描述、处理结果或素材快照；工单保留周期另行制定。此逻辑不读取企微外部私聊。

## 全局设置

`GET /api/v1/settings`（仅 admin）：服务端环境配置状态、独立企微能力开关、外部渠道与宿主模型边界。不返回凭据，不调用外部接口。详见 [settings.md](settings.md)。

## 自建应用媒体及可靠发送（V6）

- `POST /wecom/inbox/conversations/{id}/reply`：`content` 与客户端生成的 UUID `requestId`；旧客户端不传时仍兼容，但不能跨请求去重。相同账号、会话、UUID 和内容在消息保留期内只产生一条持久化发送记录；更换内容返回 409。
- `POST /wecom/inbox/conversations/{id}/reply-media`：multipart `requestId`、`type`（image/voice/video/file）、`file`。图像和 AMR 2MB，其余按本系统 multipart 5MB 上限；媒体独立开关与出站开关须同时启用。
- `GET /wecom/inbox/messages/{id}/media`：管理员可下载本企业自建应用收到或已成功发送的图片、语音和视频。原件从固定的企微接口读取，有效期三天。请求返回附件，列表仅提供可用状态，平台媒体 ID 留在服务端。
- 发送前先提交 SENDING 记录。ACCEPTED 是平台接受，FAILED 是明确拒绝，UNKNOWN 是超时等不确定结果；进程异常遗留 SENDING 五分钟后展示 UNKNOWN。不自动重发，操作人员核对后再决定。自建应用普通入站回调不承诺接收文件。

## 企微客户、工单与内部数据治理

| 操作 | 请求 |
| --- | --- |
| 同步组织架构或外部联系人 | `POST /wecom/directory/{scope}/sync`，scope 为 `organization` 或 `customers`。首次不传 runId，后续携带返回的运行 ID 推进到完成。可通过同路径 GET 查询状态。 |
| 查询部门和客户 | `GET /wecom/directory/departments`、`GET /customers`。客户支持分组、标签、关键字和分页筛选。 |
| 维护客户分类与画像 | `POST /customers/classification` 批量分类。`PUT /customers/{id}/channel-profiles/{platform}` 维护该客户的渠道标识、昵称、头像与主页。 |
| 预览并派发客户工单 | `POST /tickets/customer-dispatch/preview` 传 customerIds 和可选 sourceCommentId。确认后向 `POST /tickets/customer-dispatch` 提交相同范围、预览返回的 selection、唯一 requestId、内部说明和客户可见正文 customerMessage。 |
| 查回执与执行状态 | 工单详情返回逐客户投递状态。调度器轮询群发结果，管理员也可调用 `POST /tasks/{id}/customer-delivery/sync`。审批和 SLA 使用各工单独立的工作流。 |
| 停止群发后的单客重派 | 当一个企微群发任务因客户撤回联系许可而整组停止，管理员可调用 `POST /tasks/{id}/customer-delivery/redispatch`，在原工单上重新派发。服务端再次校验收件客户仍有联系许可、跟进成员有效、原群发已停止且该客户的回执已确认未发送。 |
| 按客户范围统计 | `GET /dashboard?scope=customers` 与 `GET /reports/tickets?scope=customers`。看板每列展示至多四张工单，列标题统计全部匹配记录。 |
| 关联微信客服会话 | 系统管理员向 `PUT /kf/conversations/{peer}/customer` 提交 customerId 和 previousCustomerId，首次关联时后者为 null。用 `GET /kf/conversations?customerId=…` 定位会话。 |
| 导入、检索与定位评论 | `POST /governance/import`、`GET /works`、`GET /comments`。核对 `GET /comments/{id}/customers` 的结果，向 `POST /comments/{id}/customer` 提交已人工确认的客户。 |

采集服务的分页协议、断点恢复、认证与输入示例见[数据接入说明](content-archive.md)。

## 微信客服会话

系统管理员可调用 `GET /kf/state`、`GET /kf/conversations`、`GET /kf/conversations/{peer}/messages`、`POST /kf/sync`（`{"confirm":true}`）。同步以当前授权账号为范围，游标与整页数据同时提交。发送使用 `POST /kf/conversations/{peer}/reply`，传 `requestId`（UUID）和 `content`。响应包含本地消息 ID、`reply_state`、`reply_error`。重复请求沿用原请求 ID。[接入及状态说明](wechat-kf.md)

## SLA V8 日历、暂停与升级

策略 POST/PUT 新增 `closedDates`、`openDates`（逗号或换行分隔的本地 YYYY-MM-DD，最多各 730 日；仅 BUSINESS_HOURS）、`escalationMinutes`（违约后递增整数分钟，最多五级）。新工单快照日历、预警和升级参数。`POST /tasks/{id}/sla/pause` 传 `{"reason":"等待必要资料"}`，`POST /tasks/{id}/sla/resume` 无需请求体。管理员权限，未违约的活动任务可暂停；未结束阶段剩余工作时间原样恢复。暂停期间拒绝提交和审核，业务截止与业务催办独立。升级仅写 WORKBENCH 通知，唯一事件键保证不重复；不外发企业微信。`sla=CLOCK_PAUSED` 筛选及统计 summary.sla_paused 可用。历史 V8 前日历修改无法还原，迁移使用当时策略建立快照，不改旧到期时间或违约记录。

## 服务端 LLM 配置（V9）

`GET /settings/llm` 仅 admin 返回非秘密配置；`PUT /settings/llm` 提交 expectedVersion、enabled、url、baseUrl、model、可选 apiKey/clearKey。API Key 采用 AES-GCM 加密，不回显；端点必须属于部署允许名单，变更端点需重输或清除密钥。`POST /settings/llm/review` 接受 templateKey、version、approveSanitized=true，读取已发布模板，外发匿名字段结构，返回文本建议，绝不自动修改模板。默认未启用，无自动请求；详见 settings.md。


### 附件上传与重试

`POST /api/v1/attachments` 与浏览器同源 `POST /api/proxy/attachments` 接受一个
`multipart/form-data` 图片字段 `file` 和一个用途字段 `purpose`：
`CONTENT`（管理账号素材）或 `PRIVATE_MESSAGE`（联系任务截图）。单张 PNG/JPEG
上限 5 MB，宽高各至多 4096，且不超过 1200 万像素；按实际字节解码校验。
部署入口需允许至少 5 MB 加表单开销。若所选 Serverless 平台的 HTTP 请求上限更低，
实际可上传的文件上限受入口所限，或改用本项目的自托管入口。

建议发送 `Idempotency-Key: <UUID v4>`。同一用户重试同样的文件、文件名及用途，
成功时返回原附件 ID；换图复用同一个键返回 409。存储暂时不可用时可以原键重试，
未完成的上传 24 小时后由调度回收。已过期的截图不可作为新回执引用。
响应不返回存储凭据或公共 URL；下载仍经工单分派和截图授权校验。
