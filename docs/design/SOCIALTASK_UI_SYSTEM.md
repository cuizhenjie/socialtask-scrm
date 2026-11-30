# SocialTask SCRM · 3COOL UI 系统（V3 · 科技蓝）

## 参考与取舍

- [OpenDesign 的 Claude 参考](https://github.com/nexu-io/open-design/blob/main/design-systems/claude/DESIGN.md)：温润的浅色底、清晰文字层级、低干扰容器。
- [OpenDesign 的 Linear 参考](https://github.com/nexu-io/open-design/blob/main/design-systems/linear-app/DESIGN.md)：短导航、紧凑而可扫描的队列、状态就地标示。
- 通过 Stitch 原草稿的视觉变体保留三栏私信、客服独立渠道、工单处理队列、治理与移动执行的布局逻辑。代码按钴蓝与冷白令牌重绘，不嵌入生成稿 HTML、外部品牌资产或字体。
- 产品名称与图标保持 3COOL SocialTask。页面显示的数据来自现有接口，指标未读取时不以 0 代替；未验证的企业微信连接不展示成在线。

## 设计令牌

| 角色 | 色值 | 用法 |
| :--- | :--- | :--- |
| 画布 | `#f3f6fb` | 全站背景 |
| 表面 | `#ffffff` | 表单、表格、对话 |
| 侧栏 | `#edf3fc` | 分组导航、移动首页头部 |
| 强调色 | `#2055d6` | 唯一主按钮、当前入口 |
| 文字 | `#14223a` | 关键任务、标题及正文 |
| 次级文字 | `#4d5e77` | 辅助信息与边界说明 |
| 线条 | `#dce5f2` | 分隔、字段边界 |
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

## Canvas UI 及回退

- 采用 [Canvas UI · Wireframe Object](https://canvasui.dev/docs/components/wireframe-object) 官方 React/WebGL 源码（[registry](https://canvasui.dev/r/wireframe-object-react.json)，JSON SHA-256：`bd84e5e026f52ae2ec4611255e8ca9ed6569d58171373786426d10432dd491ac`），附[原许可](../../apps/web/public/third-party/CanvasUI-LICENSE.md)。锁定 three 和类型版本。授权含 Commons Clause，不作为独立组件包重新分发。
- 通过 `TechnologyArt` 将渲染器作为桌面登录页的惰性装饰层，只读取项目内自制 SVG；不栅格化、替换或捕获任何业务表单。加载/尺寸变化才绘制，不运行持续动画；不支持 WebGL、渲染失败、减少动态效果时自动显示内联静态线框。触屏与窄屏不加载 GPU 代码，登录表单始终是 HTML。
- 工作台、导航、会话、筛选、表格与移动端采用语义化 HTML 和统一的视觉令牌。科技蓝只用于强调、选中和入口；超时、提醒、成功各自保留状态文字与颜色。

## 复核

```sh
cd apps/web && npm ci && cd ../..
make test
SOCIALTASK_FULL_UI_QA=1 SOCIALTASK_UI_QA=1 QA_CANVAS_GL=1 \
  QA_CHROMIUM=/path/to/chrome-headless-shell \
  QA_FULL_UI_DIR=/absolute/evidence/full \
  QA_EVIDENCE_DIR=/absolute/evidence/flows \
  node scripts/test-next-runtime.mjs
```

需要 Python Playwright、cryptography 和 Chromium/Chrome Headless Shell。浏览器验收通过隔离 Next App 和 PGlite/PostgREST HTTP 测试夹具登录。不使用真实企微、方舟、扣子数据，也不测试生产部署。

## 验收边界

工程基线为上轮本地 UI V2（`aba7940`），远端基线为 `f84dc28`。Stitch 草稿项目号 `9247393789685747796`。部分变体画板未忠实地呈现钴蓝；验收最终颜色以真实运行截图为准。生成画板的会话文本、已读、客服回复及在线数据只是演示，不代表工程新增了相应能力。

所有截图使用 synthetic fixture。没有对真实企微、方舟或生产部署进行验收；没有提交到远端或部署。
