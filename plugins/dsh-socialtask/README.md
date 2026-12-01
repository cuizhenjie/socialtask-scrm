# 3COOL · SocialTask SCRM

让 DSH 对话中的工单范围定义、素材字段设计和验收证据核对可以重复使用。借鉴 [歸藏设计](https://github.com/op7418/dsh-guizang-design)「插件包 + 随包技能 + 工作流」的组织方式，独立实现。没有引入参考插件的代码、资源或构建依赖。

## 安装与试用

本包是装入 **3cool Desktop、通用 DSH Desktop 或 Web** 的独立插件，不是独立 CRM 服务、Windows `.exe` 或 macOS `.dmg`。SocialTask Web 与 Supabase 仍需独立运行。插件没有构建依赖、安装脚本或原生模块；客户端使用宿主提供的 React，不随包复制 React。

| 打包命令 | 目标宿主 | 客户端入口 |
|---|---|---|
| `npm run pack:3cool -- ./dist/3cool` | 3cool-desktop `840708c` 的 Harness `0.2.2-alpha.2` | 本地工作台注册，复用同一入口面板 |
| `npm run pack:desktop -- ./dist/web` | 通用 DSH `>=0.2.2-rc.5 <0.3.0` | 原有侧栏面板 |

两个目标均输出 `dsh-socialtask-0.2.3.tgz`，包名与身份不变；必须分目录存放、核对目标和 SHA-256，选择与宿主对应的一份。3cool 目标只在临时打包目录调整模块依赖、客户端注册方式及引擎范围，不修改通用 Web 源码或要求 Web 安装桌面私有模块。CLI / 自行打包需要 Node.js 24.9+；桌面内置 Node 需另行核验，不以终端 Node 版本推断。

### 3cool Desktop：插件市场菜单移除后的本地安装

1. 在目标 Desktop 中确认 `install_local_workbench` 工具存在，并记录实际安装版本。不要沿用已移除的「插件市场 → 添加插件」路径。
2. 在独立测试环境核对产物；更新已有安装前先备份实际 profile。让 Desktop 内的 Agent 调用 `install_local_workbench`，参数为 `{"path":"<3cool 目标 tgz 的绝对路径>","replace":false}`。已有同名包且明确选择更新时才使用 `replace:true`，不默认卸载或重置。
3. 检查返回的 `application`：`applied` 后核验界面；仅 `restart-required` 才按提示重启 Harness。`failed`、`cancelled`、`overridden` 均不算已加载。
4. 展开侧栏，在「工作台」当前名称/切换区域选择 **SocialTask 工作台**。未显示时，到「工作台市场 → 已安装」检查本地条目和运行状态。无需重新加入已移除的插件市场菜单。
5. 旧版本没有该工具时，先查看 Desktop 自带命令的 `dsh plugin --help`，按实际支持的方式安装。3cool 固定提交运行 `web` profile，不能直接套用通用 Desktop 的 `--profile desktop`。不关闭兼容检查，也不绕过宿主拒绝。

该安装入口依据 [固定提交的本地安装工具](https://github.com/cuizhenjie/3cool-desktop/blob/840708cfc6c527ff349dc2d1f9a571ac6148016d/packages/dsh-desktop-workbenches/local-install-tool.mjs)。Windows 命令、备份、配置及验收矩阵见仓库 `docs/verification/SOCIALTASK_3COOL_WINDOWS.md`。Node 源码集成测试不等于 Windows Electron 原生验收。

### 通用 DSH Desktop / Web

通用宿主使用 `pack:desktop` 生成的 Web 目标包。仍有插件管理页的官方 Desktop 可通过「插件 → 添加插件」输入 tgz 的绝对本地路径；不要把这条路径当成 3cool 新版入口。依据：[官方插件安装对话框支持本地路径](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/client/ui-plugin-manager/README.md)。

Web 终端安装前先停止该 profile：

```sh
dsh plugin --profile web add "/absolute/path/web/dsh-socialtask-0.2.3.tgz"
dsh --profile web --dump-config
dsh --profile web
```


### 默认入口：SocialTask 工作台

- 3cool 在工作台切换区域打开「SocialTask 工作台」；通用 DSH 使用原侧栏项。插件显示同一个入口面板，不自动创建会话或改动默认聊天页。点击「打开 SocialTask 工作台」访问 SocialTask 顶层页面：未登录先到账号密码页，管理人员进入 /admin，执行人员进入 /m。已有同站会话会直接进入角色对应入口。原 /socialtask-account 命令仍可使用。
- DSH 启动环境需提供 SOCIALTASK_APP_URL，填经过核验的 SocialTask 部署根 origin（如 https://crm.example.test；仅本机可用 HTTP）。不支持 /crm 等子路径；旧 /login 和 /admin 输入归一化为根地址。不能带用户信息、查询、片段或令牌。修改启动环境后需完整退出再从同一环境启动 Desktop，确认变量实际传入；仅重启 Harness 不保证重新读取外部环境。
- SOCIALTASK_APP_URL 不等于服务端的 APP_PUBLIC_URL；只改 infra/.env 不会自动配置桌面进程。当前 Web API 是 Next + Supabase，不使用旧 Java API 地址。SocialTask 密码登录使用自己的 HttpOnly Cookie，/api/proxy 使用 Cookie，机器 /api/v1 使用 Bearer；DSH 登录不会签发 SocialTask 会话。普通系统浏览器不提供桌面扫码免登，真实企微 OAuth 仍需单独联调。
- 插件不会代理、嵌入或收集密码、令牌、Cookie，也不会自动打开外部地址。SocialTask 登录、DSH 登录和模型 API Key 各自独立。DSH Web 使用浏览器新标签；指定 3cool 版本的 HTTPS 外链预期走系统浏览器，HTTP localhost/127.0.0.1 可能走 Electron 新窗口，具体窗口与 Cookie 复用以真机为准。

### 工作流

- `/socialtask-ticket-template`：草拟模板、明确字段和审核规则、掌握版本升级；用内置工具检查 JSON。
- `/socialtask-acceptance`：区分模板、模拟企微、真机三套检查项；汇总已知失败和待补证据。
- 三个原生工具均为只读：工单检查只消费本次调用参数，账号入口只读取宿主配置的地址；不读取会话历史、真实后端、企微或素材文件，不替代真实业务验收。
- 插件图标使用 [三酷科技官网原版 Logo](https://www.3cool.cc/3cool.png)。

## 自定义模型地址、模型和密钥

**DSH 对话与技能**：设置 → Models → Add model provider → Custom model API，填 Provider ID、API 协议、Base URL、API 密钥，以及对应 Model ID。选择服务实际支持的协议，例如 OpenAI Chat Completions，并在对话模型选择器指定该模型。不要把密钥写入聊天、技能文件或仓库。对话本身按 DSH 的模型配置发送给所选供应商，该过程不由插件代理。详见 [DSH 模型指南](https://deepseek-harness.github.io/deepseek-harness/en/guide/providers)。

**插件的独立、可选人工评审命令**：通过 OpenAI Chat Completions 兼容网关辅助判断字段顺序与必填设置，不影响 DSH 的会话模型。默认关闭且未注册成 agent 工具，只有终端用户主动调用命令并确认脱敏才会尝试请求。仅外发字段位置、阶段、类型、是否必填，不发送模板名称、字段键名/标签、工单原文、素材、身份或会话历史。模型 ID 关联所选网关。Key 作为 Bearer 凭证仅发送到配置的单个地址；不跟随重定向，不重试。请信任你配置的服务并按其计费使用，未测试任何真实模型或密钥。

```sh
# 普通使用完全离线。也可将 node lib/cli.js 换成已安装的 dsh-socialtask 命令。
node lib/cli.js review-template < examples/material-template.json
printf '{}' | node lib/cli.js assess-evidence wecom-device
# 可选人工外部评审。密钥由环境/秘密管理器注入，不要写在命令历史或脚本中。
export SOCIALTASK_LLM_ENABLED=1
export SOCIALTASK_LLM_BASE_URL='https://gateway.example/v1'
# 或设置 SOCIALTASK_LLM_ENDPOINT='https://gateway.example/openai/chat/completions'
# BASE_URL 与 ENDPOINT 二选一；BASE_URL 会自动追加 /chat/completions，ENDPOINT 原样使用。
export SOCIALTASK_LLM_MODEL='your-model-id'
# 预先从秘密管理器注入 SOCIALTASK_LLM_API_KEY
node lib/cli.js model-review --approve-sanitized < examples/material-template.json
```

原生插件既不会自动发企微消息、操作生产后台或创建真实工单，也没有素材下载、落库、发布等运行时权限。真实联调另行授权和验收。

## 开发

```sh
npm test
npm run pack:3cool -- ./dist/3cool
npm run pack:desktop -- ./dist/web
```

两种目标都输出 `dsh-socialtask-0.2.3.tgz`，脚本核验图标、内含文件并打印目标和 SHA-256。包不需要在 npm 注册发布。测试会实际打包两个目标，核验桌面注册/注销、Web 独立依赖及源码不被打包流程改写。

参考 [DSH 打包安装](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish.html) 与 [DSH 原生工具接口](https://deepseek-harness.github.io/deepseek-harness/en/reference/cookbook/adding-a-tool)。

现有 CI 的 `socialtask-desktop-plugin` artifact 仍是 `pack:desktop` 的通用 Web 目标，不能据此宣称 3cool 原生安装通过。3cool 目标请用上面的 pack:3cool 本地生成；本次不改 CI、不触发远程构建。`node lib/cli.js model-config-check` 仅校验配置，返回脱敏状态，不请求模型。服务端管理台的 LLM 配置与 DSH 宿主完全独立。
