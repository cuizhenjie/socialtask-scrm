# SocialTask SCRM · Stitch 全量 UI 重绘与落地规划（2026-12-06）

Stitch 项目：`SocialTask 3COOL · 全站组件系统 V2（验收草稿）`（`projects/9247393789685747796`）。
设计系统：**Quiet Tech Enterprise**（`assets/22c3c7d761e94f1d8f19d4dd28b2c727`，LIGHT / Plus Jakarta Sans + Inter / 8px 圆角 / 主色 `#003db0` 系）。
本规划只约束视觉与布局落地方式，**不改变任何 API 契约、鉴权规则、数据库迁移与权限模型**（同 [DESIGN.md](../DESIGN.md) 约束）。

## 1. 交付物清单

| 产物 | 位置 |
|---|---|
| 21 屏生成提示词清单 | `.stitch/screens-manifest.json` |
| 21 套设计稿（HTML + 截图 PNG） | `.stitch/designs/{slug}.html` `.stitch/designs/{slug}.png` |
| 屏幕元数据（slug ↔ 路由 ↔ Stitch screen ID） | `.stitch/metadata.json` |
| 每屏 AI 描述与改进建议 | `.stitch/gen/{slug}.json`（`outputComponents.text`） |
| 本规划 | `docs/planning/UI_STITCH_LANDING.md` |

配额消耗：21 次生成（免费档 350/月的 ~6%），编辑/变体另计。

## 2. 屏幕清单与路由映射

| slug | 页面 | 路由 | 设备 | 落地复杂度 |
|---|---|---|---|---|
| 01-dashboard | 客户与工单看板 | `/admin` | 桌面 | 中（KPI 卡 + 进度 + 提醒三区） |
| 02-customers | 客户档案 | `/admin/customers` | 桌面 | 中（筛选 + 表格 + 批量条） |
| 03-customer-detail | 客户详情 | `/admin/customers/[id]` | 桌面 | 高（头部卡 + 双栏 + 内联编辑） |
| 04-people | 企微组织架构 | `/admin/people` | 桌面 | 中（树 + 表 + 同步抽屉） |
| 05-kf-inbox | 微信客服会话 | `/admin/kf` | 桌面 | **最高**（三栏 + 48h 窗口/轮次配额 + 建单引用） |
| 06-messages | 企微内部消息 | `/admin/messages` | 桌面 | 低（表格 + 详情抽屉） |
| 07-tasks | 工单中心 | `/admin/tasks` | 桌面 | 高（状态页签 + 建单/驳回双弹窗） |
| 08-sla | SLA 提醒策略 | `/admin/sla` | 桌面 | 中（策略矩阵内联编辑） |
| 09-reports | 工单统计 | `/admin/reports` | 桌面 | 中（汇总瓦片 + 分组表，静态数值） |
| 10-ticket-templates | 工单模板 | `/admin/ticket-templates` | 桌面 | 中（卡片 + 半屏编辑器 + 版本史） |
| 11-works | 作品库 | `/admin/works` | 桌面 | 中（卡片/表格双视图 + 详情抽屉） |
| 12-comments | 评论库 | `/admin/comments` | 桌面 | 高（多筛选 + 核对抽屉 + 建单动作） |
| 13-audit | 审计日志 | `/admin/audit` | 桌面 | 低（表格 + 行内展开 diff） |
| 14-settings | 全局设置 | `/admin/settings` | 桌面 | 低（分区卡片） |
| 15-login | 登录页 | `/login` | 桌面 | 低（居中卡 + 企微 OAuth 卡） |
| 16-accounts | 接入账号 | `/admin/accounts` | 桌面 | 低（授权卡 + 范围抽屉） |
| 17-batches | 群发批次 | `/admin/batches` | 桌面 | 中（批次表 + 逐客回执明细） |
| 18-followups | 跟进记录 | `/admin/followups` | 桌面 | 中（按日分组时间线） |
| 19-content | 内容采集接入 | `/admin/content` | 桌面 | 中（双接入路径 + 分页契约面板） |
| 20-mobile-tasks | 移动任务列表 | `/m` | 移动 | 中（筛选 chips + 底部导航） |
| 21-mobile-task-detail | 移动任务详情 | `/m/tasks/[id]` | 移动 | 中（步骤指示 + 底部操作条） |

> 质量说明：**2026-12-07 已完成 21/21 屏逐屏视觉验收，全部 PASS，零阻断问题**。非阻断观察项（落地时处理，无需重生成）：
> 1. 部分屏侧栏品牌标显示「企微SCRM」而非 SocialTask SCRM —— 实现用真实 BrandMark 组件，不受影响；
> 2. 设计稿侧栏只画了 4 个分组名、未展开 13 个叶子链接 —— 落地按 AdminShell 现有 13 项分组导航实现；
> 3. 06-messages 回执抽屉含「重新发送」按钮 —— 实际重发受企微平台约束，落地时按现有发送可靠性逻辑呈现；
> 4. 11-works 封面为示意图、15-login 账号框为邮箱样式 —— 实际数据/账号字段按现有 API。

## 3. 主题令牌映射（旧 → 新）

Quiet Tech Enterprise 取代 `docs/DESIGN.md` 现行令牌；`apps/web/src/app/redesign.css` 是唯一改令牌入口：

| 角色 | 旧值（现行代码） | 新值（Stitch DS） | 动作 |
|---|---|---|---|
| 导航底色 | `#111c35`/`#192744` | 深色导航轨（DS inverse `#2d3135` 系） | redesign.css 变量替换 |
| 主色 | `#245deb` | `#003db0`（hover/active 用 `#2055d6`/`#b5c4ff` 层级） | 变量替换 |
| 工作区 | `#f2f5fa` | DS surface 层级（近 `#f6f8fb`） | 变量替换 |
| 成功/预警/危险 | `#087b5d`/`#a65b09`/`#b42338` | DS 语义色 + 低饱和 tint chip 双编码 | 语义 chip 组件统一 |
| 圆角 | 7–12px | 8px（ROUND_EIGHT） | 变量替换 |
| 字体 | 系统栈 | Plus Jakarta Sans（标题）+ Inter（正文）| **保留系统栈中文回退**，英文标题字体做渐进增强，不引入远程字体依赖 |

### 3.1 令牌落地记录（2026-12-08）

令牌改动只落在 `apps/web/src/app/redesign.css`：原 `:root` 改为 `html:root`，用更高特异性压过后加载的 `workspace-system.css` 同名 `:root`，使 DS 值真正落到界面上；类名与其它文件均未改动。

| 角色 | 落地值 | 说明 |
|---|---|---|
| 令牌入口 | `html:root` | 同一处同时维护 `--primary` 等应用级别名与 `--st-*`（被 `workspace-system.css` 直接消费）两组变量，避免两套令牌并存 |
| 导航底色 | `--st-sidebar:#2d3135` | 深色导航轨（DS inverse-surface 系），并同步导航文字、悬停、选中态的对比色与左侧指示条 |
| 主色 | `--primary:#003db0`（文字/链接）、`--st-accent:#2055d6`（填充/指示器） | DS primary 与 primary-container 分工：链接与正文强调用 primary，按钮、选中态与焦点环用 primary-container |
| 工作区 | `--bg/--st-canvas:#f3f6fb`、面板 `#fff`、发丝边框 `#e2e8f0` | DS Base Canvas 与 hairline 边框层级 |
| 成功 | `--green:#004d62`，tint `#b9eaff` | DS tertiary 家族（tertiary-fixed / on-tertiary-fixed-variant） |
| 预警 | `--orange:#92400e`，tint `#fef3c7` | DS 未定义暖色，按同一语义族取 amber |
| 危险 | `--red:#b91c1c`，tint `#fef2f2` | DS Failed chip 规范（与 DS error `#ba1a1a` 同色系） |
| 进行中 / 中性 | tint `#eff6ff` / `#f1f5f9` | DS Active / Pending chip 规范 |
| 圆角 | `--radius:8px` | DS ROUND_EIGHT |
| 字体 | 标题 `Plus Jakarta Sans`，正文 `Inter` | 均保留 `-apple-system … PingFang SC / Microsoft YaHei / Noto Sans CJK SC` 中文回退，不加载远程字体 |
| 品牌标 | `.brand-mark` 背景 `#003db0`、圆角 8px | DS 主色 |

状态 chip 统一为「低饱和 tint 背景 + 对比文字色」，并保留 `.pill:before` 圆点与文字标签，满足 DS 的「explicit status icon (or dot) + textual status label」双编码要求，状态不单靠颜色区分。

## 4. 落地阶段（P0 → P2）

**P0 — 地基（1 次提交）**
1. `redesign.css` 令牌替换（§3 映射表全局变量级切换，不改类名）。**✅ 已执行（2026-12-07，未提交）**：`:root` 主色 `#245deb→#003db0`（hover `#00329a`、focus `#2055d6`）、侧栏底 `#111c35→#161d2c`（渐变/边框/悬停整套对齐）、`--radius 12→8px`、字体栈首位加 Plus Jakarta Sans（系统栈回退，零依赖）；散点硬编码主色 13 处同步（kpi/pill/进度条/未读徽标/链接蓝/深色氛围渐变/移动端头部）；中性化旧「Workstream Synapse」路由级主色覆盖（保留 `--st-work-*` 表面变量）。旧令牌全仓 src 零残留。
2. `AdminShell.tsx` 对齐新 DS：样式随令牌自动生效，结构无需改动（分组导航/折叠逻辑不变）。
3. 抽查 3 屏（01/07/15）真实浏览器回归：**⚠️ 受阻**——`make dev` 后全部路由 500，`[db] api_exec 42703 undefined_column`，为 `.env.local` 工作区 schema 与当前迁移不匹配的既有环境问题（与令牌无关）；已验证 `/login` 编译通过（678 modules，CSS 语法有效）+ `npm run typecheck` 绿。浏览器回归待按 `docs/migration.md` 准备有效工作区后补做。

**P1 — 高价值页面（每屏独立提交）**
按复杂度序：`05-kf-inbox`（三栏断点 1180/620 规则已在 DS 风格指南中定义）→ `07-tasks`（状态页签 + 双弹窗组件化）→ `03-customer-detail`（内联编辑态）→ `12-comments`（核对抽屉）。每屏：Stitch HTML 仅作布局参照，组件仍从 `components/ui` 共享件出，不整页复制 HTML。

- **✅ `05-kf-inbox`（2026-12-08）**：改为「客户会话列表 / 会话内容 / 上下文」三栏，复用 `.inbox-grid.inbox-redesign` 的 DS 断点（>1180 三栏；768–1180 双栏且上下文区降级为列表下方的三列卡片区；<620 分离视图并复用 `.inbox-back` / `.is-thread-open` 返回键）。48 小时回复窗口与单轮 5 条配额、只读增量同步、回复状态 chip、建单引用（`/admin/tasks?customerId=`）、渠道未配置态、分页与 `listVersion`/`messageVersion` 防串会话、`replyKey` 幂等全部保留。
- **✅ `12-comments`（2026-12-08）**：核对抽屉落地，抽屉组件抽到 `components/Ui.tsx` 的 `Drawer`（与 `Modal` 共用焦点陷阱）供后续屏复用；抽屉内展开评论原文、来源作品、候选客户与所选客户详情，确认客户后进入评论回复工单。
- ⬜ `07-tasks`、`03-customer-detail`：待落地。

**P2 — 其余 16 屏铺开 + 移动端**
低复杂度页（06/13/14/15/16）批量刷；`20/21` 移动端按 44px 触达 + 安全区规则落地；`08/09/10/11/17/18/19` 表格/卡片页复用 P1 已产出的 Table/Status/Drawer 组件。

**验收门（每阶段）**
- 真实 React + 隔离运行时浏览器验收（同 NEXT_DELIVERY P0「全量真实浏览器回归」条款，**不得把静态截图当业务通过**）。
- UI 离线布局 123 项检查保持通过；`make test` 绿。
- 不为美学改 API；不为未实现能力画假控件（DS 稿中「发送失败原因」等均为已有真实状态的呈现）。

## 5. 风险与边界

| 风险 | 处置 |
|---|---|
| Stitch 稿含示意数据（如 12,480 客户） | 仅作布局参照；Dashboard 数字全部来自现有 API（DESIGN.md 既有约束） |
| DS 主色与代码差异较大 | §3 映射一次切换，避免逐屏混色；切换当次提交全量截图比对 |
| 05-kf-inbox 三栏响应式复杂 | 严格按 DS 风格指南断点（>1180 三栏 / 768-1180 双栏 / <620 分离视图+返回键） |
| quota：后续编辑/变体消耗 | 每屏改稿先在本地 HTML 标注再回 Stitch 精修，避免重复整屏重生成 |
| 字体许可 | 不引入远程字体，Jakarta/Inter 仅作 font-family 声明首选项，回退系统栈 |
