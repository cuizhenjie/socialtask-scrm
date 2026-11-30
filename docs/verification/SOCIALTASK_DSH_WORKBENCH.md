# SocialTask DSH 工作台入口与功能验收

工程基线：`fa5d5d0261bbac43e79c3fc29410b4586c61cbd0`。插件版本 `0.2.2`。本次仅本地修改和测试，不发布 npm、不推 GitHub、不部署。

## 入口设计

参考 [歸藏设计固定提交的双端插件结构](https://github.com/op7418/dsh-guizang-design/tree/579c8e3441a88765224b0c2bfbaf50cf5614a225) 与 [官方 DSH 宿主固定版本](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5)。独立实现同名侧栏项、工作区面板、随包技能和本地安装包，不复用参考代码。插件默认页面是工作台入口，而不是聊天指令。不改变 DSH 宿主本身的默认首页。

DSH 侧栏 → SocialTask 工作台 → 打开工作台（顶层新页）→ 未登录时使用 SocialTask 账号密码。管理员及经理到 `/admin`；执行人到 `/m`。已登录可复用同站 Cookie。插件没有输入密码的控件、不会代理 CRM、不嵌入跨站 iframe。入口地址由宿主管理员通过 `SOCIALTASK_APP_URL` 配置；只允许 HTTPS 或本机 HTTP。不接受用户信息、查询、片段。宿主自身标识不属于插件页面。

## 验收与证据

- **实际 DSH Web 宿主**：用官方 `@deepseek-ai/dsh@0.2.2-rc.5` 将 `0.2.2.tgz` 安装到全新隔离 Web profile。Chromium 打开侧栏面板，再点击真实入口。宿主使用模拟启动凭据和不可用的本地模型地址，没有模型请求。
- **隔离业务动作**：人员加标签和筛选；客户建档/分层/授权/拒联及时间线；已审素材→发布批次→分配→提交作品→审核→登记评论；SLA 策略/暂停/恢复；工单汇总与审计；模型配置保存、脱敏、加密与版本冲突；未配置客服和未经确认模型调用的阻断。已有回归另含合成企微回调、消息建单、工单模板下发/回填及私有附件、调度和幂等。
- **范围边界**：覆盖全部 18 个页面和关键业务链，不代表 87 个接口的所有输入、并发和外部供应商已做逐项全路径验收。Windows/macOS Desktop 原生安装/系统浏览器桥接、真实企业微信 OAuth/消息收发/客服同步、真实模型、生产方舟存储未验证。没有使用真实客户数据，不发送任何消息。

## 逐项验收矩阵

| 工作台模块 | 验收路径 |
|---|---|
| 登录、总览、执行人任务列表 | 正式宿主侧栏进入；管理员、经理、执行人落地；登录态复用、退出、帐号不进入插件 |
| 私信工作台 | 合成签名回调与去重；快速切换不覆盖当前会话；从消息建单；来源关联；微信外发保持关闭 |
| 微信客服 | 独立模块可访问；未配置阻止同步与拉取；真实授权和消息待真机 |
| 工单中心、模板、任务详情 | 状态/优先级筛选、深链接、卡片回跳；表单字段下发/回填、提交、审核；附件上传、权限、查看及失效 |
| 人员与账号、客户管理 | 人员分组、标签、筛选；客户分层、标签、授权、拒联不可直接重开、时间线 |
| 素材、发布批次、作品、评论 | 素材审核、批次发单、执行权限、提交链接、审核、登记评论；另检验发布回滚 |
| SLA、统计、审计、待办催办 | SLA 暂停后不能提交、恢复可提交；报表、审计读回；旧单不堵塞应催办队列 |
| 全局设置 | 企业微信配置状态；模型 URL、模型 ID、假密钥密文及脱敏检查、陈旧版本冲突、无确认时不发请求 |

## TDD：已复现并在本地修复

| 项目 | 红：修复前 | 绿：修复后要求 |
|---|---|---|
| 发布批次，输入错误 | HTTP 400 后仍留下 1 个批次、1 条任务 | 无效优先级不落库 |
| 发布批次，中途写入失败 | 旧实现分开提交工单、SLA、通知和审计 | 注入第 2 条任务的写入失败后，批次、任务、SLA、通知、审计均无残留；撤销故障后重试仅生成 2 条任务，均匹配 HIGH 策略 |
| 催办队列 | 100 条已催完的逾期任务占满，下一条连续两轮未处理 | SQL 在 LIMIT 前筛掉无需动作的记录；跑两次调度，目标仅生成一次超时事件和一次催办事件 |
| 部署防线 | 缺少批量发布函数时仅检查一般数据库依赖 | readiness 返回 503，liveness 仍正常；迁移恢复后 readiness 正常 |

批次写入改为经现有 Supabase 网关的一次数据库事务；新版本上线前必须应用 `20261130_atomic_publish_batch.sql`。重试测试覆盖**已确认回滚后**重新提交，不等于已实现响应丢失后的幂等协议。催办不修改生产调度的启停策略。

## 复跑

在一次性目录准备 Node 24.9+、Python Playwright 与 cryptography、Chromium、官方 DSH。不要指向日常 DSH HOME 或真实 SocialTask。用本地打包命令生成 tarball，向隔离 Web profile 安装后再运行浏览器测试：

```sh
npm run pack:desktop --prefix plugins/dsh-socialtask -- /absolute/out
export DSH_HOME="$(mktemp -d)"
touch "$DSH_HOME/.socialtask-disposable"
dsh plugin --profile web add /absolute/out/dsh-socialtask-0.2.2.tgz
(cd apps/web && npm ci)
SOCIALTASK_DSH_QA=1 SOCIALTASK_UI_QA=1 SOCIALTASK_FULL_UI_QA=1 \
  QA_DSH_BIN="$(command -v dsh)" QA_DSH_HOME="$DSH_HOME" QA_DSH_EVIDENCE_DIR=/absolute/out/entry \
  QA_CHROMIUM=/path/to/chromium QA_FULL_UI_DIR=/absolute/out/full-ui QA_EVIDENCE_DIR=/absolute/out/flows make test
```

开启 `QA_CANVAS_GL=1` 还会检查登录页 WebGL 与回退。批次回滚、催办饥饿和工作台业务断言已并入本地 make test 和 CI 配置；DSH Web/浏览器端到端是显式启用的独立门禁。
