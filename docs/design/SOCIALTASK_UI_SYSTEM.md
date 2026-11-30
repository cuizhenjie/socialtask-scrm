# SocialTask SCRM · 3COOL UI 系统（V2）

## 参考与取舍

- [OpenDesign 的 Claude 参考](https://github.com/nexu-io/open-design/blob/main/design-systems/claude/DESIGN.md)：温润的浅色底、清晰文字层级、低干扰容器。
- [OpenDesign 的 Linear 参考](https://github.com/nexu-io/open-design/blob/main/design-systems/linear-app/DESIGN.md)：短导航、紧凑而可扫描的队列、状态就地标示。
- Stitch 的早期三栏私信和工单队列稿保留业务布局，本轮将同一套视觉语法扩展到已有页面。未复制外部品牌资产、营销文案、字体文件或生成稿 HTML。
- 产品名称与图标保持 3COOL SocialTask。页面显示的数据来自现有接口，指标未读取时不以 0 代替；未验证的企业微信连接不展示成在线。

## 设计令牌

| 角色 | 色值 | 用法 |
| :--- | :--- | :--- |
| 画布 | `#f5f3ee` | 全站背景 |
| 表面 | `#fffefa` | 表单、表格、对话 |
| 侧栏 | `#efede5` | 分组导航、移动首页头部 |
| 强调色 | `#964a32` | 唯一主按钮、当前入口 |
| 文字 | `#282722` | 关键任务、标题及正文 |
| 次级文字 | `#635e55` | 辅助信息与边界说明 |
| 线条 | `#dfdad0` | 分隔、字段边界 |
| 成功／提醒／风险 | `#236147`、`#804905`、`#922f36` | 仅表达实际业务状态，配中文文本 |
| 形状 | 8–12 px | 控件、表格与卡片 |

`workspace-system.css` 定义这些语义令牌，覆盖旧视觉层；登录、微信内 H5 和后台共享系统字体，不依赖远程资源。

## 页面结构与状态

| 页面组 | 路由 | 组成 |
| :--- | :--- | :--- |
| 运营 | `/admin`、`/admin/messages`、`/admin/kf`、`/admin/tasks` | 总览和真实快照；内部私信三栏；独立客服渠道；可筛选工单队列 |
| 私域及内容 | `/admin/people`、`/admin/customers`、`/admin/content`、`/admin/batches`、`/admin/works`、`/admin/comments` | 统一表格框架、查询/重置、状态、结果范围及空态 |
| 工单及治理 | `/admin/ticket-templates`、`/admin/sla`、`/admin/reports`、`/admin/audit`、`/admin/settings` | 字段分组、策略、统计、审计、连接设置 |
| 登录及执行 | `/login`、`/m`、`/m/tasks/[id]` | 密码/企微授权原入口、移动任务列表、任务详情和原提交手段 |

根路径是跳转入口，无独立内容页。共 18 个用户可见页面。

`PageFrame` 标记页面内容区域；`SummaryBand` 只显示已读取、口径明确的实际快照；`BrandMark` 用在后台、登录与执行端。复用已有 `Ui` 的页头、状态、表格、表单、弹窗、焦点与提示。桌面分组导航支持折叠；窄屏采用抽屉导航、独立工作区和可滚动表格。交互保留原 API/表单角色，不新造 WeCom 已读、在线、外部私聊或实时 SLA 算法。

## 复核

```sh
cd apps/web && npm ci && cd ../..
make test
SOCIALTASK_FULL_UI_QA=1 SOCIALTASK_UI_QA=1 \
  QA_CHROMIUM=/path/to/chrome-headless-shell \
  QA_FULL_UI_DIR=/absolute/evidence/full \
  QA_EVIDENCE_DIR=/absolute/evidence/flows \
  node scripts/test-next-runtime.mjs
```

需要 Python Playwright、cryptography 和 Chromium/Chrome Headless Shell。浏览器验收通过隔离 Next App 和 PGlite/PostgREST HTTP 测试夹具登录。不使用真实企微、方舟、扣子数据，也不测试生产部署。

## 验收记录

基线 `f84dc282dfdf555441b05948a8a6472e89394693`。Stitch 草稿项目号 `9247393789685747796`，四组画板按上表覆盖 4 + 6 + 5 + 3 个页面。Stitch 出图采用其自选强调色；运行代码把参考布局与 3COOL 暖中性色令牌结合。画板里的已读、客服回复、外部平台自动同步、在线计数等为概念示意，未接入代码。

- 本地 `make test` 通过。部署检查和隔离 HTTP 场景通过，其中 HTTP 场景 7/7，包含工单、回调、媒体/附件和调度；OAuth 离线检查仍不代表真实企微入口验收。
- 40/40 个 Chromium 页面抓取检查通过：18 个页面 × 桌面/手机，另外包含桌面/手机两端各一组已选会话与待提交工单状态。检查页面标题、加载完成、全页没有横向溢出、浏览器错误、提交表单与动态图片字段。
- 另外通过原有隔离交互测试，包括快速切换会话、从消息建单并保留来源、工单筛选与深链接、手机返回焦点、卡片回跳、合成任务提交及审核。
- 所有截图使用合成数据；未验证真实企微、方舟或扣子部署；未推送、未部署。
