# 全局设置中心（P1 第一阶段）

系统管理员访问 /admin/settings。GET /api/v1/settings 仅返回配置状态与非敏感运行参数，不返回 Secret、Callback Token、EncodingAESKey、CorpID 原值或模型密钥。普通成员和 manager 均返回 403。

当前配置真相源仍是服务端环境变量，沿用 infra/.env 与 .env.example，避免数据库与 Next.js 启动环境出现双重真相源。请在部署秘密管理器中修改，并重启受影响服务。页面“重新检查”只做本地格式与存在性检查，不连接外部服务；CONFIGURED 不代表提供方已接受。

DSH 宿主模型设置与 SocialTask 登录独立。插件已有 OpenAI Chat Completions 兼容 CLI，BASE_URL 与 ENDPOINT 二选一，MODEL 和 API_KEY 由宿主安全注入；默认关闭外发、人工批准脱敏结构。后端配置页不读取宿主秘密，也不伪造连接状态。

后续：如果需要在线修改密钥，必须提供外部主密钥、加密存储、版本控制、轮换后缓存失效、审计与回滚；本阶段不提供在线凭据写入。微信客服与会话存档需独立配置与许可。

## 企业微信智能机器人面板

配置页顶部有「当前通道最小集」，按机器人、自建应用、微信客服、运行策略分组折叠，逐项标注本通道必需/可选/其他通道，并显示当前模式与仍缺项数。机器人面板展示 `WECOM_BOT_ENABLED` 开关、`WECOM_BOT_ID`、桥接密钥（≥32 字符）是否就绪、worker 在线状态与最近心跳/最近领取/最近失败原因、卡片通知范围（`WECOM_BOT_CARD_TASK_TYPES`，默认仅 `SERVICE_TICKET`）、入站媒体原件留存（`WECOM_BOT_MEDIA_HOSTS`）、机器人原件保留周期、SLA 提醒开关、每日待办汇总卡片配置（`WECOM_DAILY_DIGEST_ENABLED`、`WECOM_DAILY_DIGEST_HOUR`、`WECOM_DAILY_DIGEST_WORKDAYS_ONLY`），以及两项路由就绪指标：**应用通道回落**（自建应用出站是否已配置）与**尚未与机器人单聊的成员数**。全部为本地检查，不连接企业微信。

SLA 提醒与每日汇总默认关闭；只配置机器人 ID/Secret 不会产生任何提醒，页面会提示并给出可复制的环境变量。`WECOM_BOT_SECRET` 只配置在 worker，Web 仅需 `WECOM_BOT_ENABLED`、`WECOM_BOT_ID` 和 `WECOM_BOT_BRIDGE_SECRET`；若 Web 环境误配 Secret，面板会显式告警。worker 每 25 秒写入一次心跳，超过 90 秒无心跳显示离线，从未上报显示从未连接。

机器人凭据真相源是环境变量（`WECOM_BOT_*`，见 .env.example），管理台不提供在线写入。原件保留周期优先读 `WECOM_BOT_MEDIA_RETENTION_DAYS`（1–3650），留空回落 `WECOM_RETENTION_DAYS`——两者独立：前者只管 `socialtask_bot_media` 原件过期，后者还驱动应用消息脱敏。启用机器人前先核对 `GET /api/v1/wecom/bot-reach` 的未建聊名单；未建聊成员的通知会回落自建应用通道，应用通道未配置时会收不到（详见 architecture.md 的双通道路由）。

## V9 服务端模型在线配置

部署管理员先通过秘密管理器设置 SOCIALTASK_CONFIG_KEY（32 个随机字节的标准 Base64，妥善备份，不提交仓库）及 SOCIALTASK_LLM_ALLOWED_ORIGINS（逗号分隔的准确 HTTPS origin，无路径、查询或凭据）。建议网络层仅允许访问批准的供应商/自建模型出口，避免 DNS 或代理误配置。管理台可保存启用状态、Base URL/Chat Completions 端点、Model ID、新 API Key 或清除密钥；乐观版本控制，AES-256-GCM 随机 nonce 和版本 AAD。变更端点需重新输入或显式清除密钥。主密钥遗失不能恢复旧密钥；部署主密钥轮换须先另行迁移/重新设置。

服务端模型与 DSH 宿主配置独立；管理员明确确认后可对已发布模板做脱敏评审，发送字段位置、阶段、类型、必填标志，不发送名称、键名、原文、附件或客户数据。无重定向、不自动重试、响应有界、不自动应用建议。未使用真实模型请求。企业微信在线凭据轮换仍未实现，避免跨企业身份误关联。


## 组织架构与客户联系

打开 `WECOM_ENABLED` 并配置 `WECOM_CORP_ID`。通讯录同步使用 `WECOM_AGENT_SECRET`，需要全企业范围时将目标部门和成员纳入应用可见范围。客户联系使用 `WECOM_CONTACT_SECRET`，如同一应用已获客户联系权限则可沿用应用 Secret。设置页展示这两项本地配置状态，实际授权以同步和群发接口响应为准。同步后的客户保留自己的业务分组、标签和外部渠道画像。
