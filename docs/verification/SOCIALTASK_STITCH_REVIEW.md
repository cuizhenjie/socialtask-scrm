# SocialTask SCRM：Stitch 改版与代码审查

基线：`7839f8c9e081b160d795c062410a93b333aafe15`。范围：`/admin/messages`、`/admin/tasks`，保留现有 Next.js 路由、认证、企微通道、工单及 Supabase 接口。没有修改远程仓库或部署。

## Stitch 草稿与实现

- 独立 Stitch 草稿「SocialTask SCRM · 3COOL 工作台设计草稿」；项目编号 `2374310309170748675`，含私信和工单两张桌面概念稿，共用 Workstream Synapse 设计体系。源稿只使用虚构数据。
- 私信：连续三栏（会话队列、消息时间线、成员与关联工单），只有一个从消息建单入口。微信客服单独入口；仍只声明企业微信接口接受，不显示真实已读、在线状态或未经验证的实时指标。窄屏收进按会话进入/返回的布局，返回时恢复列表焦点。
- 工单：以状态快捷队列和复合筛选为主。搜索、类型、状态、分组、标签、优先级、SLA 仍使用原 API；支持一键清除，分开显示加载、失败、空态。移动端使用摘要列表，保留处理入口。工单深链接、模板、素材字段、审核和 SLA 处理仍走原有组件。
- 只提取 Stitch 的版式和配色，不把报告中的数字、会议/机器人按钮、参与者或管理操作占位搬进生产组件。没有引入远程字体、图片或生成稿脚本。Stitch 建议后续完善工单转交流程、无未读空态和详情抽屉；本次没有引入新的企业微信权限或功能。

## 已修复的工程门禁

[该基线的 GitHub CI](https://github.com/cuizhenjie/socialtask-scrm/actions/runs/46378702829) 在静态路由检查失败：企微诊断新增 1 条，旧断言仍要求恰好 86 条，因此没有进入其后的 HTTP 隔离回归。本补丁改用 87 条方法与路径的显式清单，区分缺失、多余、重复；未改业务 API。工单筛选同时加入请求顺序保护，较早返回的旧筛选结果不会覆盖当前队列。

## 待处理的审查项

| 优先级 | 发现与影响 | 建议 |
| --- | --- | --- |
| P1 | 批量发布在所有校验完成前执行写入；后续失败可能保留部分任务、批次和通知。[任务处理](https://github.com/cuizhenjie/socialtask-scrm/blob/7839f8c9e081b160d795c062410a93b333aafe15/apps/web/src/lib/api/handlers/task.ts#L538-L550) | 校验及发布放入受限事务 RPC；补失败回滚及幂等回归。 |
| P1 | SLA 催办先取最老 100 条，再在应用层排除已经处理且达到催办上限的记录，可能长期挡住后面的到期工单。[调度处理](https://github.com/cuizhenjie/socialtask-scrm/blob/7839f8c9e081b160d795c062410a93b333aafe15/apps/web/src/lib/api/handlers/ops.ts#L49-L66) | 在限制条数前筛选可行动记录，补稳定排序和队列不饥饿回归。 |
| P1 | 私信读取后直接清零整会话未读数，可能覆盖期间刚收到的消息；回调写入、媒体引用和未读更新也非同一事务。[读取标记](https://github.com/cuizhenjie/socialtask-scrm/blob/7839f8c9e081b160d795c062410a93b333aafe15/apps/web/src/lib/api/handlers/wecom.ts#L869-L873) | 以实际返回的消息水位标记已读；回调更新原子提交，验证失败后重试。 |
| 待验收 | 179 项离线 OAuth 断言覆盖的是原有 helper；当前 Next 入口调用另一组处理函数。[当前回调入口](https://github.com/cuizhenjie/socialtask-scrm/blob/7839f8c9e081b160d795c062410a93b333aafe15/apps/web/src/app/api/auth/wecom/callback/route.ts) | 补真实应用路由的模拟授权、Cookie、重放、身份绑定和工单回跳，然后再联调企业微信。 |

## 本地回归

```sh
cd apps/web && npm ci && cd ../..
make test
# 可选浏览器层：需 Python playwright + cryptography 和 Playwright Chromium。
SOCIALTASK_UI_QA=1 node scripts/test-next-runtime.mjs
# 系统浏览器可通过 QA_CHROMIUM=/path/to/chromium 显式选择。
```

`make test` 已通过：4 组 Compose 启动合同、Next 类型检查和生产构建、8 项部署静态检查、7 项隔离 Next HTTP 场景、32 项卡片回跳断言、179 项旧 OAuth helper 离线断言、13 项桌面插件测试。HTTP 场景覆盖合成企微回调→建单→审核、工单媒体字段和私有附件存储。浏览器测试不接触生产或真实企微。不将设计图或隔离测试当作真实企微、扣子、方舟或真机验收。

最终改版已在 Chromium Headless Shell 跑通 1440 px 桌面与 390 px 移动端：快速切换会话、从消息建单及来源关联、工单筛选/空态/清除、工单深链接、移动端 SLA 徽章与无横向溢出、返回会话列表时恢复焦点、账号登录后的卡片回跳。证据截图只含合成测试信息。
