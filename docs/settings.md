# 全局设置

系统管理员在 `/admin/settings` 管理企业微信自建应用，查看机器人状态，并维护服务端模型配置。普通成员和经理无法读写此页的配置接口。

## 企业微信自建应用

1. 在自建应用面板选择要使用的功能。发送应用消息需要企业 ID（CorpID）、应用 AgentID 和 Secret。需要回复图片、语音或视频时开启媒体功能。要让成员从应用通知直接打开工单，再填写公网 HTTPS 根地址。未设置地址时，应用发送文字通知。
2. 接收应用消息还需要回调 Token、43 位 EncodingAESKey 和公网 HTTPS 地址。OAuth 登录也需要公网 HTTPS 地址。将页面生成的回调地址，以及对应的可信域名，填入企业微信管理后台。
3. 点击保存后再刷新页面，检查已启用的功能和凭据状态。新请求会读取已保存的配置。更新同一应用的普通字段时，将密钥输入框留空即可沿用现有值。
4. 使用连通检测验证凭据。服务端向企业微信申请访问令牌并查询应用信息，页面分别反馈凭据错误、应用权限及网络连接结果。

首次上线按[迁移说明](migration.md#旧企微成员和会话)升级数据库和 Web，再进入页面保存配置。在线保存新密钥前，给所有 Web 实例配置同一把 `SOCIALTASK_CONFIG_KEY`，值为 32 字节随机数的标准 Base64，可用 `openssl rand -base64 32` 生成。通过部署秘密管理器保存并备份该密钥。已有环境变量可继续用于初始配置。新写入的应用密钥、回调 Token 及 AES 密钥加密保存，页面和审计日志只记录凭据状态或配置版本。

同一应用可在线轮换 Secret。已有聊天记录属于原 AgentID，更换应用身份前需先迁移这些会话。已有独立机器人可以继续沿用原成员绑定、会话和待发队列，再单独接入自建应用。

## 企业微信智能机器人面板

机器人面板展示 `WECOM_BOT_ENABLED` 开关、`WECOM_BOT_ID`、桥接密钥（≥32 字符）是否就绪、worker 在线状态与最近心跳/最近领取/最近失败原因、卡片通知范围（`WECOM_BOT_CARD_TASK_TYPES`，默认仅 `SERVICE_TICKET`）、入站媒体原件留存（`WECOM_BOT_MEDIA_HOSTS`）、机器人原件保留周期、SLA 提醒开关、每日待办汇总卡片配置（`WECOM_DAILY_DIGEST_ENABLED`、`WECOM_DAILY_DIGEST_HOUR`、`WECOM_DAILY_DIGEST_WORKDAYS_ONLY`），以及两项路由就绪指标：**应用通道回落**（自建应用出站是否已配置）与**尚未与机器人单聊的成员数**。全部为本地检查，不连接企业微信。

SLA 提醒与每日汇总默认关闭；只配置机器人 ID/Secret 不会产生任何提醒，页面会提示并给出可复制的环境变量。`WECOM_BOT_SECRET` 只配置在 worker，Web 仅需 `WECOM_BOT_ENABLED`、`WECOM_BOT_ID` 和 `WECOM_BOT_BRIDGE_SECRET`；若 Web 环境误配 Secret，面板会显式告警。worker 每 25 秒写入一次心跳，超过 90 秒无心跳显示离线，从未上报显示从未连接。

机器人凭据真相源是环境变量（`WECOM_BOT_*`，见 .env.example），管理台不提供在线写入。原件保留周期优先读 `WECOM_BOT_MEDIA_RETENTION_DAYS`（1–3650），留空回落 `WECOM_RETENTION_DAYS`——两者独立：前者只管 `socialtask_bot_media` 原件过期，后者还驱动应用消息脱敏。启用机器人前先核对 `GET /api/v1/wecom/bot-reach` 的未建聊名单；未建聊成员的通知会回落自建应用通道，应用通道未配置时会收不到（详见 architecture.md 的双通道路由）。

## V9 服务端模型在线配置

部署管理员先通过秘密管理器设置 SOCIALTASK_CONFIG_KEY（32 个随机字节的标准 Base64，妥善备份，不提交仓库）及 SOCIALTASK_LLM_ALLOWED_ORIGINS（逗号分隔的准确 HTTPS origin，无路径、查询或凭据）。建议网络层仅允许访问批准的供应商/自建模型出口，避免 DNS 或代理误配置。管理台可保存启用状态、Base URL/Chat Completions 端点、Model ID、新 API Key 或清除密钥；乐观版本控制，AES-256-GCM 随机 nonce 和版本 AAD。变更端点需重新输入或显式清除密钥。主密钥遗失不能恢复旧密钥；部署主密钥轮换须先另行迁移/重新设置。

服务端模型与 DSH 宿主配置独立；管理员明确确认后可对已发布模板做脱敏评审，发送字段位置、阶段、类型、必填标志，不发送名称、键名、原文、附件或客户数据。无重定向、不自动重试、响应有界、不自动应用建议。


## 组织架构与客户联系

打开 `WECOM_ENABLED` 并配置 `WECOM_CORP_ID`。通讯录同步使用 `WECOM_AGENT_SECRET`，需要全企业范围时将目标部门和成员纳入应用可见范围。客户联系使用 `WECOM_CONTACT_SECRET`，如同一应用已获客户联系权限则可沿用应用 Secret。设置页展示这两项本地配置状态，实际授权以同步和群发接口响应为准。同步后的客户保留自己的业务分组、标签和外部渠道画像。
