# SocialTask 插件：Windows 本地验收

> 命令面向 Windows PowerShell；本次未在 Windows 原生桌面执行，下面的预期结果均需在实际安装版本上记录。

核对基线：3cool-desktop `840708cfc6c527ff349dc2d1f9a571ac6148016d`；SocialTask `72d6f94212e5404d67f4c5737a993f4cebd79713` 加本次待审文档校正。桌面宿主源码版本不等于用户机器上的安装版本，先记录“关于”页面的实际版本、平台与架构。

## 1. 先区分包、环境和配置

复用同一 SocialTask 插件，有两个打包目标。`pack:3cool` 生成带 `dsh-desktop-workbenches` 客户端依赖声明和 `ctx.desktopWorkbenches.register` 注册逻辑的本地工作台包；`pack:desktop` 保留原通用 DSH 包。两个目标的包名和版本相同，必须分别放在 `3cool` 与 `generic` 目录；记录每个目标的 SHA-256，不能仅靠文件名辨认。

| 项目 | 所属环境 | 验收要求 |
|---|---|---|
| 终端 Node / npm | 本地测试与打包 | 记录实际版本；插件开发基线 Node 24.9+；不据终端版本推断桌面内置 Node 版本 |
| 3cool 内置 DSH / Node | 桌面安装与运行 | 使用该 Desktop 自带运行时；记录真实版本，不以全局安装的 npm DSH 替代 |
| `SOCIALTASK_APP_URL` | 启动 Desktop 的进程环境 | SocialTask 部署根 origin，如 `http://127.0.0.1:3000`；不能含凭据、查询、片段或子路径 |
| `APP_PUBLIC_URL` | SocialTask Web 服务端 | 与浏览器实际使用的公开 origin 一致；真实 OAuth 要求 HTTPS origin |
| `SESSION_COOKIE_SECURE` | SocialTask Web 服务端 | 本机 HTTP 测试为 `false`；HTTPS 为 `true` |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | SocialTask Web 服务端 | 使用验收实例；service role 不进入浏览器、插件或命令输出 |
| `BOOTSTRAP_ADMIN_USERNAME`、`BOOTSTRAP_ADMIN_PASSWORD` | SocialTask Web 服务端 | 仅空库首次管理员初始化；不是固定默认账号密码 |
| `WECOM_*` | SocialTask Web 服务端 | 本次本地验收保持真实外发与真实 OAuth 关闭 |
| DSH 模型 / 插件可选 LLM / SocialTask Web 模型 | 各自所属进程 | 三套配置独立；加载插件不要求配置真实模型或发送付费请求 |

最新 SocialTask 为 Next 单体加 Supabase HTTPS Data API/Storage；`API_BASE_URL`、`SOCIALTASK_API_BACKEND`、旧 Java 8080 地址不再是当前运行时配置。把 `SOCIALTASK_APP_URL` 写进 Web 服务的 `infra/.env` 不会自动设置另一个 Desktop 进程。

`localhost` 与 `127.0.0.1` 的 Cookie 不共享。验收全程统一一个 origin，包含协议、主机名和端口；不要在入口、登录及 API 检查中交替使用二者。

## 2. PowerShell：准备临时产物和检查包

在**已应用本次补丁**的 SocialTask 检出目录执行。这里创建的临时目录只隔离构建产物，不会自动隔离 Desktop profile。

```powershell
$ErrorActionPreference = 'Stop'
$repo = (Get-Location).Path
$qaRoot = Join-Path $env:TEMP ('socialtask-dsh-qa-' + [guid]::NewGuid().ToString('N'))
$threecoolOut = Join-Path $qaRoot '3cool'
$genericOut = Join-Path $qaRoot 'generic'
New-Item -ItemType Directory -Path $threecoolOut, $genericOut | Out-Null

git rev-parse HEAD
git status --short
node --version
npm.cmd --version

npm.cmd --prefix plugins/dsh-socialtask test
if ($LASTEXITCODE -ne 0) { throw '插件测试失败，停止安装。' }

npm.cmd --prefix plugins/dsh-socialtask run pack:3cool -- $threecoolOut
if ($LASTEXITCODE -ne 0) { throw '3cool 打包失败，停止安装。' }

# 只在需要对照通用 DSH 时生成，不能拿这个包代替 3cool 专用包。
npm.cmd --prefix plugins/dsh-socialtask run pack:desktop -- $genericOut
if ($LASTEXITCODE -ne 0) { throw '通用 DSH 打包失败。' }

$threecoolPackage = Join-Path $threecoolOut 'dsh-socialtask-0.2.3.tgz'
$genericPackage = Join-Path $genericOut 'dsh-socialtask-0.2.3.tgz'
Get-FileHash -Algorithm SHA256 -LiteralPath $threecoolPackage, $genericPackage

tar.exe -xOf $threecoolPackage package/package.json
if ($LASTEXITCODE -ne 0) { throw '无法读取包内 manifest。' }
```

预期：所有插件测试通过；两个产物分别存在；3cool 包的 `dsh.client.inject` 含 `dsh-desktop-workbenches`。固定桌面版本中的插件管理器对 `engines.dsh` 的范围不匹配可能仅给出警告，**没有警告阻断不等于接口兼容**，仍需完成后面的实际注册和界面检查。

如要复跑现有隔离 Web 认证和业务回归，可另行执行下列命令。该测试使用 PGlite、本地模拟 Data API/Storage 和真实 Next standalone；不代表真实 Supabase/企微或 Windows 桌面宿主已通过。

```powershell
$env:NEXT_TELEMETRY_DISABLED = '1'
npm.cmd --prefix apps/web ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw '锁定依赖安装失败。' }
npm.cmd --prefix apps/web run typecheck
if ($LASTEXITCODE -ne 0) { throw '类型检查失败。' }
npm.cmd --prefix apps/web run build
if ($LASTEXITCODE -ne 0) { throw 'Web 构建失败。' }
$env:SOCIALTASK_WORKBENCH_QA = '1'
$env:SOCIALTASK_REMINDERS_QA = '1'
# 不设置 SOCIALTASK_UI_QA / SOCIALTASK_DSH_QA / SOCIALTASK_FULL_UI_QA；
# 这些可选路径要求额外的 Python/浏览器，并非 Windows 本次已验证命令。
node scripts/test-next-runtime.mjs
if ($LASTEXITCODE -ne 0) { throw '隔离 Next 回归失败。' }
```

原始隔离回归曾在 Linux 通过，但复跑中也观察到后台调度器与手动 cron 争用租约的时序问题。若在附件调度断言失败，保留日志，不能把失败改写成通过；证据包另有使用外部调度模式的 HTTP 认证复核脚本。此处的 Windows 命令仍待实机执行。

## 3. 手动步骤：确认 profile、备份，再安装

1. 在目标 Desktop 查看实际版本，并确认当前会话能发现 `install_local_workbench`。指定源码版本有此工具，不保证用户机器上较旧二进制也有。
2. 优先使用已核实支持的独立 Desktop 测试 profile，或独立 Windows 测试账户。**仅设置 `$env:DSH_HOME` 不能证明 Desktop 已隔离**：该桌面源码会把子进程的 `DSH_HOME` 覆盖为应用实际 `userData/harness`。
3. 如在现有 profile 验收，先完整退出 Desktop，然后备份实际 profile 的完整目录，包含设置、插件清单、补丁与已安装包。指定提交的打包程序将 `userData` 设为应用数据目录下的 `3cool-desktop`，Harness 数据为其中的 `harness`，运行profile为`web`。Windows常规位置因此为 `$env:APPDATA\3cool-desktop\harness`，但仍以本机日志/诊断中实际 `DSH_HOME` 为准。不删除 profile，不执行重置，不以卸载现有插件作为默认升级步骤。
4. 设置入口环境后，从同一个 PowerShell 启动已确认路径的 Desktop 可执行文件。只关闭窗口但仍在托盘运行时，新进程可能复用旧实例，不能保证新变量生效。

以下命令需要填入经实际确认的路径；未确认不要执行：

```powershell
# 必须先通过应用菜单完整退出，备份不应发生在插件写入过程中。
$profileDirectory = Read-Host '输入已确认的 Desktop profile 完整目录'
if (-not (Test-Path -LiteralPath $profileDirectory -PathType Container)) {
    throw 'profile 目录不存在，请先确认实际目录。'
}
$backupDirectory = Join-Path $qaRoot 'desktop-profile-backup'
Copy-Item -LiteralPath $profileDirectory -Destination $backupDirectory -Recurse

$env:SOCIALTASK_APP_URL = 'http://127.0.0.1:3000'
$desktopExe = Read-Host '输入已确认的 Desktop .exe 完整路径'
if (-not (Test-Path -LiteralPath $desktopExe -PathType Leaf)) {
    throw 'Desktop 可执行文件不存在。'
}
# 核对 Desktop 自身的 Node，而不是上面的终端 Node。探测后恢复环境。
$previousRunAsNode = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $desktopExe -p 'JSON.stringify(process.versions)'
    if ($LASTEXITCODE -ne 0) { throw '无法读取 Desktop 内置运行时版本。' }
} finally {
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $previousRunAsNode, 'Process')
}
# 确认上面的 node 满足 24.9+ 后，再启动桌面界面。
Start-Process -FilePath $desktopExe
```

5. 在**目标 Desktop 内**让 Agent 使用实际安装工具，输入为上面 `$threecoolPackage` 展开的绝对路径。下面是工具参数示意，**不是 PowerShell 命令**：

```json
{
  "path": "C:\\实际临时目录\\3cool\\dsh-socialtask-0.2.3.tgz",
  "replace": false
}
```

6. 首次安装使用 `replace:false`。若已存在同名插件，先核对原安装来源、版本、备份和本次待替换文件；明确选择更新后再使用 `replace:true`。不能把“同名存在”直接处理成卸载、清空或强制替换。
7. 读取工具返回的 `application`：`applied` 后继续检查实际界面；`restart-required` 时在合适时机由用户重启宿主，再检查加载。`failed`、`cancelled`、`overridden` 均不算生效。安装返回成功不等于工作台能加载。
8. 旧版确实没有该工具时，才检查 **Desktop 自带**命令的实际帮助：

```powershell
$bundledDsh = Read-Host '输入已确认的 Desktop 自带 dsh 命令完整路径'
& $bundledDsh --version
& $bundledDsh plugin --help
```

按实际输出选择支持的本地包安装方式。本文不预设未经核对的 `--profile desktop` 等标志，也不使用全局 npm DSH 代替。若宿主拒绝安装，不通过 CLI、手改 profile 或关闭检查绕过；工具与命令均不可用时保留已校验的 tgz，并把安装记为阻塞。

## 4. PowerShell：检查独立 SocialTask 服务与未登录边界

以下为只读请求，指向自己的隔离验收服务。它们不会发送企微消息、请求模型或创建工单。

```powershell
$crm = 'http://127.0.0.1:3000'

curl.exe --silent --show-error --include "$crm/api/v1/health"
# 预期200，只证明进程存活。

curl.exe --silent --show-error --include "$crm/api/v1/ready"
# 预期200：数据库所需迁移和私有附件桶就绪；503记为阻塞。

curl.exe --silent --show-error --include "$crm/api/auth/session"
# 未登录预期401。

curl.exe --silent --show-error --include "$crm/api/proxy/me"
# 无Cookie预期401。

curl.exe --silent --show-error --include "$crm/api/v1/me"
# 无Bearer预期401。
```

`curl.exe` 默认退出码不能代替 HTTP 状态核验；查看响应首行。不要把返回 JSON 的健康检查当作工作台页面已加载，也不要把 `/health` 的 200 当作 `/ready` 已通过。

## 5. 手动步骤：工作台、认证和配置验收矩阵

| 检查项 | 操作 | 预期及必须保存的证据 |
|---|---|---|
| 本地包安装 | 调用安装工具后记录返回 | 包名、版本、目标tgz SHA-256、`application`状态；不含凭据 |
| 桌面注册 | 展开左侧栏，点击左上角当前工作台名称/切换区域，选择 SocialTask | 显示SocialTask工作台，宿主日志没有注册/依赖缺失；截取工作台和版本。未出现时到“工作台市场→已安装”核对状态；不寻找已移除的“插件市场”菜单 |
| 未配置状态 | 在隔离profile中移除入口变量后完整重启 | 明确显示未配置；不生成错误默认地址 |
| 合法地址 | 设置同一已知origin并重启 | 工作台仅显示该入口链接；点击前不会自动访问CRM |
| 外部打开 | 点击“打开 SocialTask 工作台” | 独立顶层页面打开；HTTPS 外链预期走系统浏览器，HTTP localhost/127.0.0.1 可能走 Electron 新窗口。记录实际窗口；没有iframe，不由插件接收密码 |
| 账号密码 | 用验收管理员/经理/执行人分别登录 | 管理员、经理进入`/admin`；执行人进入`/m`；页面业务数据仅来自隔离实例 |
| 会话复用 | 不退出当前窗口/浏览器，再从插件点击同一入口 | 同一浏览器会话环境的有效Cookie可复用；Electron 与外部浏览器之间不假定共享Cookie |
| 注销 | 在SocialTask页面退出后重新打开 | 返回登录页；受保护API未登录为401 |
| API边界 | 在浏览器Network观察请求 | 页面用`/api/proxy/*`与HttpOnly Cookie；机器`/api/v1/*`要求Bearer；插件无业务Token |
| 地址与Cookie | 检查实际URL和Cookie属性 | origin一致；HTTP本地测试不强制Secure，HTTPS应Secure；不混用localhost与127.0.0.1 |
| 失败后重试 | 入口请求暂时失败后切换离开、再切回工作台 | 3cool 保持面板挂载；重新激活应重新请求，隐藏时不主动请求 |
| 重启后加载 | 按安装结果所需重启 | 工作台仍注册、入口仍有效；记录是否需要重启与最终状态 |

地址配置中使用路径前缀如 `/crm` 不属于当前支持范围；SocialTask 的路由、API和OAuth均按根origin部署。插件只交付入口和本地工作流，不包含独立业务Web服务器、数据库、Java运行时或浏览器会话。

## 6. OAuth、真实系统及证据边界

普通 Windows 顶层页面按当前产品流程使用账号密码。固定宿主 `src/main/security-policy.ts` 将 HTTP localhost/127.0.0.1 视为可信，`src/main/security.ts` 对这些地址允许新窗口，对其他 HTTP(S) 地址调用系统浏览器；因此本机 HTTP 可能在 Electron 内打开，IPv6 `[::1]` 不在该可信主机列表。具体窗口、登录和Cookie复用需真机记录，不能从 `_blank` 推断系统浏览器已验证。登录页检测到企业微信容器的 `wxwork` 用户代理才提供企微免密入口；DSH账号、SocialTask账号、模型API Key彼此独立。本次不新增桌面扫码、DSH单点登录或插件Bearer代理。

企微真实OAuth需要HTTPS公开origin、应用可用配置、合规回调与已绑定且启用的人员账号。企微授权Cookie始终Secure；本机HTTP密码登录通过不证明OAuth可用。真实企微OAuth、消息收发、客户服务同步及真实模型均单独列待联调，不能用离线helper断言代替。

现有`check-wecom-oauth.mjs`的179项是mock fetch下的旧BFF helper断言；32项login-return断言验证共享回跳规则。二者不等于当前live route完整授权成功。本次实际Linux隔离测试、包校验及宿主模拟结果应由总报告单独记录；本文的Windows步骤保持“待执行”，执行者补入日期、实际版本、包hash、HTTP状态、界面截图和宿主日志后才可改变状态。

截图和日志不要包含密码、完整Session Cookie、Supabase service role、企微Secret、模型Key或宿主启动Token。安装失败时保存原因及当前状态；默认保留原profile和已备份内容，不自动发布、远程提交、推送或触发付费CI。
