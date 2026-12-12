# SocialTask SCRM · 3COOL UI 系统（V4 · 客户与工单工作台）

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
| 侧栏 | `#13223c` | 分组导航与账号区 |
| 强调色 | `#2055d6` | 主操作和焦点 |
| 文字 | `#152743` | 关键任务、标题及正文 |
| 次级文字 | `#53647d` | 辅助信息与边界说明 |
| 线条 | `#dde5f0` | 分隔、字段边界 |
| 成功／提醒／风险 | `#116446`、`#924909`、`#b32636` | 仅表达实际业务状态，配中文文本 |
| 形状 | 8–12 px | 控件、表格与卡片 |

`redesign.css` 集中定义全局颜色、圆角和阴影，`workspace-system.css` 将其应用到页面与控件。登录、微信内 H5 和后台共享系统字体。

## 页面结构与状态

| 页面组 | 路由 | 组成 |
| :--- | :--- | :--- |
| 运营 | `/admin`、`/admin/messages`、`/admin/kf`、`/admin/tasks`、`/admin/followups` | 总览和真实快照；内部私信三栏；独立客服渠道、可筛选工单队列和次日回访 |
| 私域及内容 | `/admin/people`、`/admin/customers`、`/admin/customers/[id]`、`/admin/content`、`/admin/batches`、`/admin/works`、`/admin/comments` | 统一表格框架、查询/重置、状态、结果范围及空态 |
| 工单及治理 | `/admin/ticket-templates`、`/admin/sla`、`/admin/reports`、`/admin/audit`、`/admin/settings` | 字段分组、策略、统计、审计、连接设置 |
| 登录及执行 | `/login`、`/m`、`/m/tasks/[id]` | 密码/企微授权原入口、移动任务列表、任务详情和原提交手段 |

后台侧栏提供 16 个入口。另有客户详情、登录、执行人首页和任务详情。根路径和旧账号管理地址负责跳转，渠道身份在客户档案中查看。

## 交互规则

- 桌面导航记住折叠状态。使用 Ctrl K 或 ⌘ K 查找功能，方向键选择，回车打开。Esc 关闭后焦点回到原控件。移动导航打开时锁定背景滚动。
- 看板的数量按实际查询范围汇总，状态列只展示部分卡片。指标、列标题和任务卡保留下钻路径，返回看板时通过 URL 恢复统计范围。
- `RecordTable` 使用按需加载的 Semi Table，保留各业务页的查询和分页。宽度不超过 720 px 时同一行改为带字段名的纵向排列，工单队列保留专用卡片。平板上的宽表允许在表格内部滚动。
- 客户和工单搜索等待 220 毫秒后发起请求。清空和翻页立即查询。批量选择和单条编辑分别校验。新建客户默认不带上一次的身份或联系授权。
- 会话切换保留当前页面内的草稿，确认无权访问时清除对应内容。消息送达文案以渠道回执为准。
- 执行端按任务标题、编号或执行人查询。统计覆盖匹配的全量任务，待处理包含返工。每页 50 条，翻页时队列版本变化会重读首页。草稿按账号和任务隔离，打开旧草稿不延长七天保存期。
- 登录、表单和任务操作在视觉装饰资源不可用时仍应可用。附件正在上传时暂不能提交，重开表单或更换模板会丢弃不再适用的上传结果。

## Canvas UI 及回退

- 采用 [Canvas UI · Wireframe Object](https://canvasui.dev/docs/components/wireframe-object) 官方 React/WebGL 源码（[registry](https://canvasui.dev/r/wireframe-object-react.json)，JSON SHA-256：`bd84e5e026f52ae2ec4611255e8ca9ed6569d58171373786426d10432dd491ac`），附[原许可](../../apps/web/public/third-party/CanvasUI-LICENSE.md)。锁定 three 和类型版本。授权含 Commons Clause，不作为独立组件包重新分发。
- 通过 `TechnologyArt` 将渲染器作为桌面登录页的惰性装饰层，只读取项目内自制 SVG；不栅格化、替换或捕获任何业务表单。加载/尺寸变化才绘制，不运行持续动画；不支持 WebGL、渲染失败、减少动态效果时自动显示内联静态线框。触屏与窄屏不加载 GPU 代码，登录表单始终是 HTML。
- 工作台、导航、会话、筛选、表格与移动端采用语义化 HTML 和统一的视觉令牌。科技蓝用于强调、选中和入口。超时、提醒、成功各自保留状态文字与颜色。

## 复核

```sh
cd apps/web && npm ci && cd ../..
make test
QA_CANVAS_GL=1 make -o web-build test-browser
python3 scripts/check-ui-layout.py
```

先用 `make test` 构建当前版本。紧接着的浏览器测试复用该构建。源码变动后先重新构建。需要 Python Playwright、cryptography 和 Chromium。截图目录可用 `QA_FULL_UI_DIR` 和 `QA_EVIDENCE_DIR` 指定，`manifest.json` 记录页面和交互验收明细。

## 验收边界

浏览器使用本机构建的 Next 服务、隔离的 PGlite 数据库及合成账号。企微回调、外发和存储走隔离测试服务。移动视口和触控模拟只能验证浏览器行为，真机、真实企业消息投递与生产部署需要单独验收。
