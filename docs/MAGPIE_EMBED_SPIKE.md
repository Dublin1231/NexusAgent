# Magpie 内置可行性 Spike 报告

- **日期**：2026-11-21（初版）；2026-11-23（§16 D 发布级补充验证完成）
- **范围**：在 Windows 本机验证把 Magpie 作为 NexusAgent 内置模型网关的可行性；只做隔离测试，不改产品代码。
- **结论**：**需要小改后内置**。纯网关、动态端口、健康检查、协议转换、管理 API、provider CRUD、Claude Code 已验证可用；release CLI 的下载、SHA256、ed25519 签名和直接运行已在 §16 补齐。Codex CLI 0.171.0 在 Magpie `0.1.4624` 上失败，在 `0.1.4650` / `0.1.4651` 上复测成功；Codex 桌面版仍未验证。Electron 打包、长期更新行为和部分 Windows 权限项仍未完成。

> 本报告取代此前“平台不内置网关、不维护网关代码”的相关写法。平台仍然不直接调用上游模型 API；上游调用由内置 Magpie 子进程完成。

---

## 0. 七个问题的直接回答

| # | 问题 | 结论 | 证据位置 |
| :--- | :--- | :--- | :--- |
| 1 | 有没有只跑网关、不带 UI 的启动方式 | **有**。`magpie serve` 就是纯网关；`--web` 才额外带 Web 页面 | §4 |
| 2 | 有没有 HTTP 管理接口或配置文件 | **都有**。`/v1/magpie/admin/` 管理 API；配置目录 `~/.config/magpie`，`providers.json` 存 provider 和 Key | §2、§8 |
| 3 | 自定义 Base URL 的 provider 怎么加 | CLI：`magpie provider add "<名称>" url=<OpenAI 兼容> anthropic=<Anthropic 兼容> key=… models=…`；平台日常 CRUD 建议统一走 HTTP `provider/save` | §8 |
| 4 | Windows 安装/分发形态，能否随 Electron 打包 | **可以随包分发单文件 exe**。`magpie-cli-windows-amd64.exe` 实测下载为 104,743,936 bytes，SHA256 与 release `SHA256SUMS` 一致，`SHA256SUMS.sig` 用固定公钥验签通过；exe 无 Authenticode 签名。Electron 打包仍未验证 | §3、§16 |
| 5 | Codex 桌面版 / Codex CLI 走 Magpie 是否可用 | **Codex CLI 0.171.0 在 Magpie `0.1.4650` / `0.1.4651` 上实测通过**；旧版 `0.1.4624` 同一配置返回 502。Codex 桌面版未测试 | §7、§16 |
| 6 | 后端能否稳定启动/停止/健康检查/增删 provider，3425 被占怎么办 | **能**：子进程管理 + `/api/hello` 或 `magpie healthcheck`；provider CRUD 走 HTTP 管理 API。**3425 被占时 Magpie 不退出，而是等待**；平台应使用 `MAGPIE_ADDR=127.0.0.1:0` 动态端口，读 `gateway.json` 实际地址 | §8、§9、§16 |
| 7 | 结论分档 | **需要小改后内置**。核心可行；剩余阻塞项是 Codex 桌面版、Electron 打包、长期更新行为、ACL 加固和其他 agent 接入 | §11、§16 |

---

## 1. 测试环境与证据

| 项目 | 值 |
| :--- | :--- |
| 操作系统 | Microsoft Windows 11 专业工作站版，10.0.26200，x64 |
| Node.js | v25.8.2 |
| Codex CLI | `codex-cli 0.171.0` |
| Claude Code | `2.1.330 (Claude Code)` |
| Magpie 本机安装版 | 初版测试时 `0.1.4624`；D 补充验证时安装版已更新为 `0.1.4650` |
| Magpie 源码检查版本 | commit `9924a48bbf7a53521ddeafb439eff455e1aa23a0`（tag `v0.1.4625`） |
| Magpie release（D 实测） | `v0.1.4651`，asset `magpie-cli-windows-amd64.exe`，104,743,936 bytes |
| Magpie 官方 release（收尾时） | API 显示 `v0.1.4711` 已发布；**未下载、未验证** |
| 用户现有 Magpie | 用户自己的 Magpie 实例；**本次未停止、未修改** |
| 临时证据目录（初版） | `C:\Users\35647\AppData\Local\Temp\nexusagent-magpie-spike-20261121-122006` |
| 临时证据目录（D） | `C:\Users\35647\AppData\Local\Temp\nexusagent-magpie-d-20261121-183500` |

测试全程使用隔离的 `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`XDG_CACHE_HOME`、`XDG_DATA_HOME`、`XDG_STATE_HOME`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR`。临时目录中的 Key 全部是假 Key，本报告不包含任何真实 Key。

> 版本差异说明：初版以本机 `0.1.4624` 的实测为准；D 补充验证改用 release `0.1.4651`，并在本机安装版 `0.1.4650` 上做对照。收尾时官方已发布 `0.1.4711`，未验证。Codex 的失败/成功结论必须带版本号，不能把 `0.1.4624` 的失败外推到 `0.1.4650+`。

---

## 2. 文档、许可证与架构边界

### 2.1 已阅读的文档

- 官方仓库：`https://github.com/yetone/magpie`
- `docs/reference.md`：网关、provider、管理 API、配置目录、环境变量、更新机制。
- `LICENSE`：MIT。

### 2.2 许可证

`LICENSE` 原文关键行：

```text
MIT License

Copyright (c) 2026 yetone
```

MIT 允许打包再分发，但必须在分发物中保留版权声明和许可声明。内置实现需要：

- 随应用附带 Magpie 的 `LICENSE` 文本；
- 增加 `NOTICE` 或第三方许可清单，写明 Magpie 版本、来源、许可证；
- 如果修改了 Magpie 源码，需在 NOTICE 中说明修改内容（本次未修改）。

### 2.3 纯网关与配置

`magpie serve --help` 的关键输出：

```text
magpie serve [--web[=host:port]] [--tls-cert <file> --tls-key <file>]
  run the gateway alone (the app runs it too); --web serves magpie web's page too,
  from the same process (127.0.0.1:3430 unless told)
```

结论：

- `magpie serve` = 纯网关，不启动桌面 UI。
- 默认监听 `127.0.0.1:3425`；`MAGPIE_ADDR` 可改。
- 配置目录是 `~/.config/magpie`，`XDG_CONFIG_HOME` 会被尊重。
- `providers.json` 存 provider 和 Key；官方文档写明 Key 包含在文件中、文件权限为 `0600`。
- `gateway.json` 是运行中网关写下的实际地址、PID、角色和版本，可作为诊断信息。

### 2.4 架构边界

内置后：

- 平台负责启动/停止 Magpie 子进程、保存 provider 配置、把网关地址按进程注入给 agent。
- 平台**不直接调用上游模型 API**；上游调用、协议转换、账号/Key 路由由 Magpie 完成。
- 平台**不调用** `magpie claude/codex <model>` 这类会改写 agent 全局配置的命令。
- 平台**不读取** Codex/Claude Code 的登录凭据；内置启动必须设置 `MAGPIE_NO_ACCOUNTS=1`。

---

## 3. Windows 获取与分发

### 3.1 官方 release 元数据

通过 GitHub Release API 读取 `v0.1.4626`：

| 文件 | 大小（bytes） | 说明 |
| :--- | ---: | :--- |
| `magpie-cli-windows-amd64.exe` | 104,427,520 | 终端/CLI 构建，适合只跑网关 |
| `magpie-windows-amd64.exe` | 110,246,912 | 完整 Windows 构建 |
| `magpie-cli-windows-arm64.exe` | 95,561,216 | ARM64 CLI |
| `magpie-windows-arm64.exe` | 101,071,872 | ARM64 完整构建 |
| `SHA256SUMS` | 1,351 | 哈希清单 |
| `SHA256SUMS.sig` | 89 | 签名 |

release 同时提供 `SHA256SUMS` 和 `.sig`，说明官方支持下载后做哈希与签名校验。

### 3.2 本机安装版

本机安装目录：`%LOCALAPPDATA%\Programs\magpie`

| 文件 | 大小（bytes） | PE subsystem | 用途 |
| :--- | ---: | :--- | :--- |
| `magpie.exe` | 110,232,576 | 2（GUI） | 启动 `serve` 可用；`--version` 无输出 |
| `magpie.com` | 1,899,037 | 3（Console） | CLI 输出正常；`magpie.com --version` 输出 `magpie 0.1.4624` |

实测：

```powershell
& "$env:LOCALAPPDATA\Programs\magpie\magpie.com" --version
# magpie 0.1.4624

& "$env:LOCALAPPDATA\Programs\magpie\magpie.exe" --version
# 无输出，exit 0
```

结论：

- Windows 安装版**不需要管理员权限**即可运行 `serve`；安装目录在用户 `LOCALAPPDATA` 下。
- 如果平台要调用 CLI（例如首次创建管理员 gateway key），**必须使用 `magpie.com`**，不能假设 `magpie.exe` 会输出 CLI 文本。
- 如果打包的是 release 的 `magpie-cli-windows-amd64.exe`，需要单独验证它是否同时具备 `serve` 和 CLI 输出能力；本次**未完成该文件的下载和运行验证**。

### 3.3 未完成的下载/哈希验证

本次从 GitHub release 实际下载 `magpie-cli-windows-amd64.exe` 多次超时，未完成：

- 单文件下载；
- `SHA256SUMS` 哈希比对；
- `SHA256SUMS.sig` 签名校验；
- 在干净目录中直接运行 release CLI 构建。

因此，“release 单文件可直接随 Electron 分发”目前只有**元数据证据**，没有**下载后运行证据**。这是打包前必须补做的一步。

### 3.4 升级与自动更新

Magpie 自带自动更新机制；官方文档描述了 Stable/Daily 通道、`MAGPIE_UPDATE_FEED`、`updateSource` 等设置。内置场景需要确认：

- 如何关闭 Magpie 自更新，避免它替换随应用分发的二进制；
- 或者如何把更新交给 NexusAgent 的安装器统一管理；
- 升级后如何校验版本、许可证和配置兼容性。

本次**未验证**关闭自动更新的具体配置项，也未验证升级后对 provider 配置的兼容性。

---

## 4. 纯网关启动、动态端口与健康检查

### 4.1 启动命令

在隔离环境中：

```powershell
$env:MAGPIE_ADDR = '127.0.0.1:0'
$env:MAGPIE_NO_ACCOUNTS = '1'
$env:MAGPIE_NO_STATS = '1'
$env:DO_NOT_TRACK = '1'
$env:MAGPIE_PARTNERS = 'off'

& "$env:LOCALAPPDATA\Programs\magpie\magpie.exe" serve
```

`MAGPIE_ADDR=127.0.0.1:0` 表示让操作系统分配空闲端口。

### 4.2 动态端口

实测结果：

```text
stdout: magpie gateway on http://127.0.0.1:0
gateway.json: {"addr":"127.0.0.1:64288","pid":36136,"serves":"serve",
               "version":"0.1.4624","started":"2026-11-21T05:12:47Z",...}
```

关键点：

- **stdout 打印的是配置值 `127.0.0.1:0`，不是实际端口**。
- 实际端口只出现在 `gateway.json` 或 `magpie status --json` 中。
- 平台不能从 stdout 解析端口；必须读 `gateway.json` 或调用 `magpie status --json`。

### 4.3 健康检查

```powershell
& "$env:LOCALAPPDATA\Programs\magpie\magpie.com" healthcheck --addr 127.0.0.1:64288
# 无输出，exit 0

& "$env:LOCALAPPDATA\Programs\magpie\magpie.com" status --json --addr 127.0.0.1:64288
```

`status --json` 实测输出（节选）：

```json
{
  "running": true,
  "url": "http://127.0.0.1:64288",
  "addr": "127.0.0.1:64288",
  "role": "serve",
  "pid": 36136,
  "version": "0.1.4624",
  "started": "2026-11-21T05:12:47Z",
  "file": "...\\config\\magpie\\gateway.json"
}
```

后端实现建议：

- 启动子进程后，轮询 `GET http://127.0.0.1:<实际端口>/api/hello`，直到 200 或超时。
- 也可以调用 `magpie.com healthcheck --addr <实际地址>`，但需要额外管理 CLI 进程；HTTP 轮询更直接。
- **不能只看子进程是否存活**：端口被占时 Magpie 会保持进程存活但不提供服务（见 §9）。

### 4.4 账号发现关闭

```powershell
$env:MAGPIE_NO_ACCOUNTS = '1'
& "$env:LOCALAPPDATA\Programs\magpie\magpie.com" accounts discovery
```

实测输出：

```text
account discovery is off for this run: MAGPIE_NO_ACCOUNTS is set (saved: on)
```

这证明 `MAGPIE_NO_ACCOUNTS=1` 对当前进程生效，且不会改写用户保存的设置。

### 4.5 是否改动 agent 配置

本次做了启动前后目录快照，但结果必须如实说明：

- `.claude` 快照未变化。
- 真实 `.codex` 快照在测试期间有变化，但宿主 Codex 本身也在运行，**不能据此证明是 Magpie 改的**。
- 源码显示 `magpie serve` 会启动：
  - `agent.KeepCodexDaemonCurrent`
  - `agent.KeepCodexRolloutsPortable`
  - `daemon.Mend()`

其中前两个会接触 Codex home：前者可能检查/重启 Codex app-server，后者可能整理 Codex rollouts。`MAGPIE_NO_ACCOUNTS=1` **只关闭登录凭据发现，不会关闭这些后台任务**。

因此：

> 不能用“真实目录快照没变化”证明零副作用。内置时必须给 Magpie 子进程隔离 `HOME`、`USERPROFILE`、`XDG_*` 和 `CODEX_HOME`，让它的 `~/.codex` 指向平台自己的目录。

---

## 5. 协议转换测试

测试拓扑：

```text
curl / Codex / Claude
        ↓
Magpie 127.0.0.1:13425
        ↓
本地 mock 127.0.0.1:18080（OpenAI Chat Completions）
```

Provider 配置（通过管理 API 写入，临时假 Key）：

```json
{
  "id": "spike",
  "name": "Spike Mock",
  "chat": "http://127.0.0.1:18080/v1",
  "models": ["mock-model"]
}
```

### 5.1 OpenAI Chat Completions

```powershell
curl.exe -sS -w "`nHTTP_STATUS=%{http_code}`n" `
  -H "Authorization: Bearer magpie" `
  -H "Content-Type: application/json" `
  -d '{"model":"spike/mock-model","messages":[{"role":"user","content":"spike openai"}]}' `
  http://127.0.0.1:13425/v1/chat/completions
```

结果：`HTTP_STATUS=200`，返回 `MAGPIE_SPIKE_OK`。

### 5.2 Anthropic Messages

```powershell
curl.exe -sS -w "`nHTTP_STATUS=%{http_code}`n" `
  -H "x-api-key: magpie" `
  -H "anthropic-version: 2023-06-01" `
  -H "Content-Type: application/json" `
  -d '{"model":"spike/mock-model","max_tokens":64,"messages":[{"role":"user","content":"spike anthropic"}]}' `
  http://127.0.0.1:13425/v1/messages
```

结果：`HTTP_STATUS=200`，返回 Anthropic Messages 格式，文本 `MAGPIE_SPIKE_OK`。

### 5.3 OpenAI Responses（非流式）

```powershell
curl.exe -sS -w "`nHTTP_STATUS=%{http_code}`n" `
  -H "Authorization: Bearer magpie" `
  -H "Content-Type: application/json" `
  -d '{"model":"spike/mock-model","input":"spike responses"}' `
  http://127.0.0.1:13425/v1/responses
```

结果：`HTTP_STATUS=200`，返回 `object: "response"`，文本 `MAGPIE_SPIKE_OK`。

### 5.4 OpenAI Responses（流式）

```powershell
curl.exe -sS -N -w "`nHTTP_STATUS=%{http_code}`n" `
  -H "Authorization: Bearer magpie" `
  -H "Content-Type: application/json" `
  -d '{"model":"spike/mock-model","input":"spike responses stream","stream":true}' `
  http://127.0.0.1:13425/v1/responses
```

结果：`HTTP_STATUS=200`，SSE 事件依次包含：

```text
response.created
response.in_progress
response.output_item.added
response.content_part.added
response.output_text.delta
response.output_text.done
response.content_part.done
response.output_item.done
response.completed
```

### 5.5 结论

Magpie 能把 OpenAI Chat、Anthropic Messages、OpenAI Responses 三种客户端协议统一转换成上游 OpenAI Chat Completions 请求。mock 日志显示：

- Chat 请求 → 上游 `/v1/chat/completions`
- Anthropic 请求 → 上游 `/v1/chat/completions`
- Responses 请求 → 上游 `/v1/chat/completions`

这说明“协议转换器”这一层是可行的。

---

## 6. Claude Code 验证

### 6.1 隔离环境

```powershell
$env:ANTHROPIC_BASE_URL = 'http://127.0.0.1:13425'
$env:ANTHROPIC_API_KEY = 'magpie'
$env:CLAUDE_CONFIG_DIR = '<隔离目录>\.claude'
$env:ANTHROPIC_MODEL = 'spike/mock-model'
```

命令：

```powershell
claude.exe -p "Reply with exactly MAGPIE_SPIKE_OK and do not use any tools." `
  --bare --model spike/mock-model --output-format json --no-session-persistence
```

### 6.2 结果

退出码 `0`，JSON 结果关键字段：

```json
{
  "subtype": "success",
  "result": "MAGPIE_SPIKE_OK",
  "is_error": false,
  "num_turns": 1
}
```

日志中出现一条非致命警告：

```text
[claude-code:unrecognized_model] {"model":"spike/mock-model","query_source":"sdk"}
```

但任务实际成功。结论：

- **Claude Code 2.1.330 可以走 Magpie**；
- 通过环境变量按进程注入即可，不需要改 Claude Code 的全局配置；
- 该结论只覆盖 Anthropic Messages 协议和本次最小任务，不覆盖长会话、工具调用、图片、MCP 等全部能力。

---

## 7. Codex CLI：0.1.4624 失败记录（§16 已复测 0.1.4650/0.1.4651 成功）

> 本节记录的是初版在 Magpie `0.1.4624` 上的失败。§16 用同一 Codex CLI 0.171.0、同一 Responses 请求形态在 `0.1.4650` / `0.1.4651` 上复测成功，因此最终能力矩阵以 §16 为准；本节保留为回归证据。

### 7.1 版本与配置

```text
codex-cli 0.171.0
```

使用的隔离 `config.toml`：

```toml
model = "spike/mock-model"
model_provider = "magpie"

[model_providers.magpie]
name = "Magpie"
base_url = "http://127.0.0.1:13425/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
supports_websockets = false
```

命令：

```powershell
codex.exe exec --ephemeral --skip-git-repo-check -s read-only `
  --disable responses_websockets `
  "Reply with exactly MAGPIE_SPIKE_OK and do not use any tools."
```

### 7.2 实测结果

```text
OpenAI Codex v0.171.0
model: spike/mock-model
provider: magpie
warning: Model metadata for `spike/mock-model` not found. Defaulting to fallback metadata...
ERROR: Reconnecting... 1/5
ERROR: Reconnecting... 2/5
ERROR: Reconnecting... 3/5
ERROR: Reconnecting... 4/5
ERROR: Reconnecting... 5/5
ERROR: unexpected status 502 Bad Gateway: Unknown error, url: http://127.0.0.1:13425/v1/responses
ERROR: unexpected status 502 Bad Gateway: Unknown error, url: http://127.0.0.1:13425/v1/responses
RESULT={"code":1,"signal":null}
```

同时：

- mock 的上游请求日志中没有出现这次 Codex 的请求；
- 说明请求到达了 Magpie 的 `/v1/responses`，但没有成功转发到上游 mock；
- Magpie 返回的是 502 空响应，Codex 显示为 `Unknown error`。

### 7.3 已排除的简单方案

| 尝试 | 结果 |
| :--- | :--- |
| 只设置 `OPENAI_BASE_URL`，不配置 provider | Codex 仍访问官方 `api.openai.com`，返回 401 |
| `wire_api = "chat"` | Codex 直接拒绝：`` `wire_api = "chat"` is no longer supported. How to fix: set `wire_api = "responses"` `` |
| `supports_websockets = false` | 仍然重连失败 |
| `--disable responses_websockets` | 仍然重连失败 |
| 在 Codex 与 Magpie 之间加日志代理 | 代理看到连接，但没有记录到完整 `/v1/responses` 请求；根因未定位 |

### 7.4 结论（仅适用于 0.1.4624）

- **Magpie `0.1.4624` 下，Codex CLI 0.171.0 不能标记为 `supportsCustomGateway: "verified"`。**
- 该版本应标 `unverified`，并在详情中写明“0.1.4624 实测失败”；如果产品要求二值，该版本应为 `no`。
- §16 已在 `0.1.4650` / `0.1.4651` 上复测成功；最终矩阵见 §16，不再使用本节的旧结论。
- Codex 桌面版未测试；不能把 CLI 的结果直接外推到桌面版。
- 不能写“所有 agent 都能走网关”。

---

## 8. 管理 API 与 provider CRUD

### 8.1 管理员 Key 引导

管理 API 需要管理员 gateway key。实测流程：

```powershell
& "$env:LOCALAPPDATA\Programs\magpie\magpie.com" gateway-key add spike-admin
& "$env:LOCALAPPDATA\Programs\magpie\magpie.com" gateway-key admin <id> local
```

注意：

- Windows 上必须用 `magpie.com`，不能用 `magpie.exe` 执行 CLI。
- 管理 API 本身不能给 Key 提升管理员权限；管理员级别只能通过 CLI 或 GUI 设置。
- 因此平台需要**一次性 CLI 引导**创建管理员 Key，之后日常 provider CRUD 全部走 HTTP。
- 管理员 Key 是强凭据，只存后端，不能下发到前端，也不能写日志。

### 8.2 鉴权实测

管理 API 基址：`http://127.0.0.1:<port>/v1/magpie/admin`

| 请求 | 结果 |
| :--- | :--- |
| `GET /providers`，无 Key | `401` |
| `GET /providers`，普通 Key | `403` |
| `GET /providers`，管理员 Key | `200` |
| `GET /providers`，管理员 Key + 浏览器 `Origin` | `403` |

结论：

- 后端调用管理 API 时不要带 `Origin`；
- 普通 gateway key 不能管理 provider；
- 管理员 Key 必须单独保存。

### 8.3 provider 增删改查

实测路由：

| 路由 | 作用 | 实测 |
| :--- | :--- | :--- |
| `GET /providers` | 列出 provider，Key 遮罩 | `200` |
| `POST /provider/save` | 新建或更新 provider | `200` |
| `POST /provider/test` | 测试 provider | `200` |
| `POST /provider/delete` | 删除 provider | `200` |

保存双协议 provider 的请求体（临时假 Key，不展示真实值）：

```json
{
  "id": "dual-spike",
  "name": "Dual Spike",
  "chat": "http://127.0.0.1:18080/v1",
  "anthropic": "http://127.0.0.1:18080",
  "key": "<临时假 Key>",
  "models": ["mock-model"],
  "new": true
}
```

`provider/test` 的两种用法：

1. **测试指定模型**：

```json
{ "id": "dual-spike", "test": ["mock-model"] }
```

实测只返回 `chat` 一项，说明它按“模型”测试，不会自动覆盖所有协议。

2. **测试该 provider 的所有协议**（不传 `test`）：

```json
{ "id": "dual-spike" }
```

实测返回：

```json
{
  "results": [
    { "protocol": "chat", "ok": true, "status": 200, "ms": 1, "model": "mock-model" },
    { "protocol": "anthropic", "ok": true, "status": 200, "ms": 1, "model": "mock-model" }
  ]
}
```

结论：

- 平台“测试连接”应该调用**不传 `test`** 的形式，才能同时验证 OpenAI 兼容和 Anthropic 兼容两个协议。
- 如果要测试单个模型，再传 `test: [model]`。

### 8.4 失败原因

用一个不可达的 Base URL 测试：

```json
{
  "id": "bad-spike",
  "name": "Bad Spike",
  "chat": "http://127.0.0.1:18082/v1",
  "key": "<临时假 Key>",
  "models": ["mock-model"],
  "new": true
}
```

`provider/test` 返回 `ok: false`，错误为：

```text
dial tcp 127.0.0.1:18082: connectex: No connection could be made because the target machine actively refused it.
```

说明前端可以拿到可读的失败原因，用于“失败 + 原因”展示。

### 8.5 Key 遮罩

`GET /providers` 返回的 provider JSON 中：

```json
{
  "key": { "set": true, "masked": "sk-…" }
}
```

实测 `GET /providers` 的响应正文**不包含完整 Key**。这满足“前端只显示已配置/末四位”的要求。

### 8.6 CLI 自定义 provider（补充验证）

在隔离配置目录中实测：

```powershell
magpie.com provider add "CLI Spike" `
  url=http://127.0.0.1:18080/v1 `
  anthropic=http://127.0.0.1:18080 `
  key=<临时假 Key> `
  models=mock-model
```

结果：

- 成功添加，id 为 `cli-spike`；
- `magpie.com provider cli-spike` 显示 `chat`、`anthropic` 两个地址；
- Key 显示为遮罩（仅保留可识别的前后缀）；
- 删除成功。

说明 CLI 也支持自定义 Base URL provider。但平台日常 CRUD 仍建议统一走 HTTP 管理 API，避免 CLI 和 HTTP 两套通道同时改配置。

### 8.7 启动/停止/健康检查

Magpie 没有“HTTP 启动/停止网关”的接口。网关就是 `magpie serve` 进程本身。

平台实现方式：

- **启动**：`spawn(magpie.exe, ["serve"], { env })`；
- **停止**：终止该子进程（Windows 下终止进程树）；
- **健康检查**：轮询 `/api/hello`，或调用 `magpie.com healthcheck --addr`；
- **诊断**：`magpie.com status --json --addr` 或读 `gateway.json`；
- **provider CRUD**：HTTP 管理 API。

---

## 9. 端口冲突与进程生命周期

### 9.1 端口被非 Magpie 程序占用

测试：先用 PowerShell 监听 `127.0.0.1:13426`，再启动 `MAGPIE_ADDR=127.0.0.1:13426 magpie serve`。

结果：

```text
! another program has http://127.0.0.1:13426: this one serves it once that one stops, and does nothing till then
! port 13426 is held by pwsh (pid 39588)
```

关键：

- 进程**没有退出**；
- 它在等待占用者停止；
- 在这段时间内它不提供服务；
- 平台如果只看“子进程存活”会误判为启动成功。

### 9.2 端口被另一个 Magpie 占用

测试：用户现有 Magpie 正在 `127.0.0.1:3425`（PID 34244），再启动一个 `MAGPIE_ADDR=127.0.0.1:3425 magpie serve`。

结果：

```text
! another magpie serves the gateway on http://127.0.0.1:3425 (app, 0.1.4624, pid 34244):
  this one serves it once that one stops, and does nothing till then
```

关键：

- 同样不退出、不报错退出码；
- 平台必须通过健康检查判断“是否真的可用”；
- 不能杀掉用户已有的 Magpie（本次测试也没有杀）。

### 9.3 推荐处理

1. **优先动态端口**：`MAGPIE_ADDR=127.0.0.1:0`，从 `gateway.json` / `status --json` 读实际端口。
2. **健康检查超时**：例如 10 秒内 `/api/hello` 未返回 200，就判定启动失败。
3. **失败文案**：区分“端口被占用”“进程启动失败”“健康检查超时”，不要静默重试。
4. **固定端口场景**：启动前先探测端口；被占用就直接报错，或改用动态端口，不要依赖 Magpie 的等待行为。
5. **崩溃重启**：平台监督子进程，设置重启上限（例如 60 秒内最多 3 次）；超限后报“网关异常”，停止自动重启。

---

## 10. 安全、Key 与隔离

### 10.1 不读 agent 登录凭据

- 启动 Magpie 时必须设置 `MAGPIE_NO_ACCOUNTS=1`。
- 不要调用 `magpie accounts discovery on`。
- 不要调用 `magpie claude/codex <model>`，这些命令会改写 agent 自己的配置。

### 10.2 必须隔离的目录

`MAGPIE_NO_ACCOUNTS=1` 不阻止 `serve` 的 Codex 后台任务。内置时必须给子进程设置：

```text
HOME=<平台目录>\home
USERPROFILE=<平台目录>\home
XDG_CONFIG_HOME=<平台目录>\config
XDG_CACHE_HOME=<平台目录>\cache
XDG_DATA_HOME=<平台目录>\data
XDG_STATE_HOME=<平台目录>\state
CODEX_HOME=<平台目录>\home\.codex
```

如果平台自己启动 Claude Code，再给它设置独立的 `CLAUDE_CONFIG_DIR`。Magpie 自身只需要 `HOME`/`USERPROFILE` 隔离即可覆盖 `~/.claude`。

### 10.3 Key 存储

- `providers.json` 会保存 provider Key；官方文档写明文件包含 Key、权限 `0600`。
- Windows 没有 Unix `0600` 的等价语义；**Windows ACL 本次未验证**。
- 平台应把隔离配置目录放在只有当前用户可访问的位置，并显式设置 ACL。
- 前端只显示“已配置 / 末四位”；完整 Key 只在后端内存/后端配置中存在。
- 日志、错误报告、崩溃转储、遥测中不得出现完整 Key。
- `GET /v1/magpie/admin/providers` 返回遮罩 Key；实测未返回完整 Key。

### 10.4 管理员 Key

- 管理员 Key 能增删 provider、账号和 gateway key，属于高权限凭据。
- 只存后端；优先放 OS 凭据存储（Windows Credential Manager）。
- 不写前端 `localStorage`，不写 URL，不写日志。
- 后端调用管理 API 时不要带浏览器 `Origin`，否则会被 403。

### 10.5 本机信任边界

Magpie 默认在 loopback 上接受任意本地调用（默认 token `magpie`）。这意味着：

- 本机其他进程理论上可以调用网关；
- 对桌面应用来说，这是可接受的本地信任边界；
- 如果需要更强的隔离，可以为每个 agent 创建独立 gateway key，并按进程注入；这属于后续增强，不是第一版必需。

### 10.6 遥测

本次测试使用了：

```text
MAGPIE_NO_STATS=1
DO_NOT_TRACK=1
MAGPIE_PARTNERS=off
```

建议内置实现沿用，避免随应用分发时产生额外的统计/合作方请求。具体语义以 Magpie 文档为准；本次只验证了这些变量可以被设置，未逐项审计其网络行为。

---

## 11. 推荐实现方式与结论

### 11.1 结论分档

**需要小改后内置**。

> 以下分档基于 2026-11-21 初版；§16 已补齐 release、Codex CLI、ACL 和自更新开关。Codex CLI 已从失败转为通过，但桌面版、Electron 打包和长期更新仍未验证。

不是“可直接内置”，因为：

- Codex 桌面版未验证；
- Electron 打包策略未验证；
- `magpie serve` 有 Codex 后台副作用，必须隔离；
- 管理员 Key 需要一次性 CLI 引导；
- 默认 ACL 不是“仅当前用户”，需要平台显式收紧；
- 自更新的长期网络行为未做长时间观测。

也不是“不建议内置”，因为：

- 纯网关模式可用；
- 动态端口和健康检查可用；
- 管理 API 和 provider CRUD 可用；
- 双协议 provider 测试可用；
- Claude Code 实测可用；
- Codex CLI 0.171.0 在 `0.1.4650+` 实测可用；
- 协议转换覆盖 OpenAI Chat / Anthropic / Responses。

### 11.2 需要的小改

1. **子进程监督器**
   - 启动 `magpie.exe serve`；
   - 设置 `MAGPIE_ADDR=127.0.0.1:0`；
   - 轮询 `/api/hello`，超时报“启动失败”；
   - 崩溃重启有上限，超限报“网关异常”。

2. **目录隔离**
   - 设置 `HOME`、`USERPROFILE`、`XDG_*`、`CODEX_HOME`；
   - 设置 `MAGPIE_NO_ACCOUNTS=1`；
   - 不调用任何会改写 agent 全局配置的 Magpie 命令。

3. **provider CRUD 单通道**
   - 日常增删改查只走 HTTP `/v1/magpie/admin/provider/*`；
   - CLI 只用于首次创建/授权管理员 Key；
   - 不把 CLI 和 HTTP 混用于同一类写操作。

4. **agent 能力门禁**
   - Claude Code：`verified`；
   - Codex CLI：`verified`（0.171.0 + Magpie `0.1.4650`/`0.1.4651`）；Codex 桌面版 `unverified`；
   - 其他 agent：`unverified`；
   - 不写“所有 agent 都能走网关”。

5. **按进程注入环境变量**
   - Claude Code：`ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`；
   - Codex CLI：通过按进程的 `CODEX_HOME` + 生成的 provider 配置注入；不改全局 `~/.codex/config.toml`；桌面版未验证；
   - 其他 agent 按各自协议注入，未验证前不承诺。

6. **Key 与日志**
   - 后端保存完整 Key；
   - 前端只显示遮罩；
   - 日志/报告/遥测不出现完整 Key；
   - 配置目录设置 Windows ACL。

7. **打包与许可**
   - 附带 Magpie `LICENSE` 和 `NOTICE`；
   - 确认 release CLI exe 的下载、哈希、签名和运行；
   - 确认如何关闭/托管 Magpie 自更新；
   - 确认安装包体积增量（单文件约 104–110 MB）。

### 11.3 如果 Codex 支持是硬要求

如果产品必须支持 Codex 桌面版自定义网关：

- 先补 Codex 桌面版实测；在实测前把桌面版标 `unverified`；
- 或让 Codex 桌面版继续使用它自己的官方/原生 provider，只把 Codex CLI、Claude Code 等已验证路径接入内置网关；
- 不要为了“看起来都支持”而把桌面版标成 `verified`。

---

## 12. Agent 能力矩阵（建议值）

| Agent | `supportsCustomGateway` | 依据 |
| :--- | :--- | :--- |
| Claude Code | `verified` | 2.1.330 实测成功 |
| Codex CLI | `verified` | 0.171.0 + Magpie `0.1.4650` / `0.1.4651` 实测成功；`0.1.4624` 曾失败。成功测试禁用了插件市场同步，只覆盖模型请求路径（§16.8） |
| Codex 桌面版 | `unverified` | 未测试；不能把 CLI 结果外推到桌面版 |
| Gemini CLI | `unverified` | 未测试 |
| Cursor | `unverified` | 未测试 |
| Antigravity | `unverified` | 未测试 |
| Qoder | `unverified` | 未测试 |
| TRAE | `unverified` | 未测试 |
| Kiro | `unverified` | 未测试 |
| OpenCode | `unverified` | 未测试 |
| 自定义模型（网关层） | `verified` | Chat / Anthropic / Responses 三种协议 + provider CRUD 实测 |

前端展示建议：

- `verified`：显示“已验证”，可选用；
- `unverified`：显示“未验证”，允许用户手动尝试，但不承诺；
- `no`：显示“不支持”，不提供自动接入。

---

## 13. 未验证清单

以下清单区分“已完成”和“仍未完成”。D 补充验证的完整证据见 §16。

- [x] release `magpie-cli-windows-amd64.exe` 的实际下载、SHA256 校验、`SHA256SUMS.sig` 验签和直接运行；exe 无 Authenticode 签名。
- [ ] `go install github.com/yetone/magpie@latest` 在 Windows 上的构建/运行。
- [x] release CLI 构建同时具备 `serve`、`healthcheck`、`status --json` 和 CLI 文本输出；无需 `magpie.com`。
- [x] Codex 502 的版本定位：`0.1.4624` 失败，`0.1.4650` / `0.1.4651` 同一请求成功；上游 mock 在成功版本收到 `responses→chat` 请求。
- [ ] Codex 桌面版（Windows 应用）经 Magpie 的可用性。
- [ ] Gemini CLI、Cursor、Antigravity、Qoder、TRAE、Kiro、OpenCode 的实际接入。
- [ ] Electron 打包、安装器、代码签名、ARM64、杀毒软件误报。
- [x] Magpie 自更新关闭开关：`noAutoUpdate` / `noAutoDownload` 已写入并验证设置生效；长时间不下载/不替换未验证。
- [x] Windows ACL 实际权限：默认隔离目录继承了 `CodexSandboxUsers` 等组，不是“仅当前用户”；显式 `icacls /inheritance:r /grant:r` 后可收紧到当前用户。
- [ ] 多实例/并发网关管理、长时间运行稳定性、CPU/内存占用。
- [ ] 管理 API 在局域网 `admin any` 模式下的行为。
- [x] `MAGPIE_NO_ACCOUNTS=1` 与 `accounts discovery off` 均已确认；未逐代码路径审计所有登录读取路径。
- [x] 隔离运行期间对真实 `.codex` / `.claude` 做了句柄审计：未发现 Magpie 进程树打开真实目录；宿主 Codex 同时运行，真实 `.codex` 的元数据变化不能归因给 Magpie。

---

## 14. 给后续实现的硬性约束

以下约束来自本次 spike，建议直接写进后端/前端实现：

1. 只绑定 `127.0.0.1`，禁止 `0.0.0.0`。
2. 只用 `MAGPIE_ADDR=127.0.0.1:0` 或平台选定的 loopback 端口，不默认占用 3425。
3. 启动时必须设置 `MAGPIE_NO_ACCOUNTS=1`，并隔离 `HOME`/`USERPROFILE`/`XDG_*`/`CODEX_HOME`。
4. 不调用 `magpie claude/codex <model>`，不改 agent 全局配置。
5. 不读取、不输出 agent 登录凭据。
6. provider CRUD 统一走 HTTP 管理 API；CLI 只做一次性管理员 Key 引导。
7. 前端只显示 Key 遮罩；完整 Key 只在后端。
8. 健康检查以 `/api/hello` 为准，不以子进程存活为准。
9. Codex CLI 0.171.0 + Magpie `0.1.4650+` 可标 `verified`；Codex 桌面版在实测前必须保持 `unverified`，不得把 CLI 结果外推到桌面版。
10. 随包附带 MIT LICENSE/NOTICE，并确认升级策略。

---

## 15. 本次证据文件（临时目录）

临时目录：`C:\Users\35647\AppData\Local\Temp\nexusagent-magpie-spike-20261121-122006`

关键文件：

| 文件 | 内容 |
| :--- | :--- |
| `out\protocol-openai-chat.txt` | OpenAI Chat 请求/响应 |
| `out\protocol-anthropic.txt` | Anthropic Messages 请求/响应 |
| `out\protocol-responses.txt` | OpenAI Responses 非流式 |
| `out\protocol-responses-stream.txt` | OpenAI Responses 流式事件 |
| `out\claude-cli-harness.txt` | Claude Code 成功结果 |
| `out\codex-cli-responses.txt` | Codex Responses 502 失败 |
| `out\codex-cli-harness.txt` | Codex `wire_api=chat` 被拒绝 |
| `logs\admin-serve.err.log` | 管理 API 鉴权/操作日志 |
| `logs\port-dynamic.out.log` | 动态端口启动输出 |
| `logs\port-conflict.out.log` | 3425 被现有 Magpie 占用时的等待日志 |
| `logs\port-occupied.out.log` | 13426 被普通程序占用时的等待日志 |
| `config\magpie\gateway.json` | 实际监听地址/PID |
| `config\magpie\providers.json` | 隔离测试 provider 配置（假 Key） |
| `repo\docs\reference.md` | 官方参考文档 |
| `repo\LICENSE` | MIT 许可证 |

临时目录仅用于本次 spike，可随时清理；清理前请确认没有需要留档的测试输出。

---

## 16. D 发布级补充验证（2026-11-21 启动，2026-11-23 完成）

### 16.1 结论

**结论仍为“需要小改后内置”**，但阻塞项已经从“release 未验证、Codex 完全不可用”缩小为：

- Codex **桌面版**未验证；
- Electron 打包/安装器/代码签名未验证；
- 默认 ACL 不是“仅当前用户”，平台必须显式收紧；
- 自更新开关已确认，但长时间“不下载/不替换”未观测；
- 其他 agent 未接入验证。

Codex 的最终判断是：

- **Codex CLI 0.171.0 + Magpie `0.1.4650` / `0.1.4651`：可用**，同一 Responses 请求实测成功；该测试禁用了 Codex 插件市场同步，只覆盖模型请求路径，默认启动链路仍未验证（§16.8）；
- **Magpie `0.1.4624`：不可用**，同一配置返回空 502；
- **Codex 桌面版：未验证**，不能把 CLI 的结论外推到桌面版。

收尾时 GitHub release API 已显示 `v0.1.4711`；本次只验证 `v0.1.4651`，没有把 `0.1.4711` 当作已验证版本。

### 16.2 下载、SHA256 与 ed25519 签名

release 元数据（验证时）：

| 项目 | 值 |
| :--- | :--- |
| tag | `v0.1.4651` |
| asset | `magpie-cli-windows-amd64.exe` |
| size | `104,743,936` bytes |
| `SHA256SUMS` | 1,351 bytes |
| `SHA256SUMS.sig` | 89 bytes |

直连 GitHub 下载超时；改用镜像前缀 `https://ghproxy.net/` 下载后，仍用 release 自带的 `SHA256SUMS` 和固定公钥验签，不信任镜像本身。

实测：

```text
actual SHA256 = d100a3a5bec1ab5d5978da66193f84d04ee1396f1f2f598df7d2903129445b28
SHA256SUMS    = d100a3a5bec1ab5d5978da66193f84d04ee1396f1f2f598df7d2903129445b28  magpie-cli-windows-amd64.exe
match         = true
```

签名验证使用 ed25519，不需要 minisign：

- 公钥 raw 32 bytes，base64：`3XuYQEohIRDF+zxGQry1iXGZ1cfKYFX3vsST6GSSbYQ=`
- 签名消息：`magpie release 0.1.4651\n` + `SHA256SUMS` 原始字节
- `SHA256SUMS.sig`：base64 的 64 字节 ed25519 签名
- 结果：`signatureValid: true`

注意：

- exe **没有 Authenticode 签名**（`Get-AuthenticodeSignature` 返回 `NotSigned`）；Windows SmartScreen/杀毒软件可能提示，不能把 ed25519 验签等同于 Windows 代码签名。
- `SHA256SUMS` 必须按原始字节读取，不能额外增删换行。
- 镜像只解决下载可达性；哈希和签名必须以固定公钥为准。

### 16.3 干净目录直接运行 release CLI

把 release exe 复制到临时目录后，不安装、不使用安装器、不需要管理员权限，直接运行：

```powershell
magpie.exe --version
magpie.exe serve
magpie.exe healthcheck --addr 127.0.0.1:<port>
magpie.exe status --json
```

实测结果：

- `--version`：`magpie 0.1.4651`；
- `serve`：成功启动纯网关，动态端口例如 `127.0.0.1:51342` / `127.0.0.1:60416`；
- `GET /api/hello`：`200`，返回 `{"name":"magpie","version":"0.1.4651"}`；
- `healthcheck --addr`：exit `0`；
- `status --json`：`running: true`、`role: "serve"`、版本 `0.1.4651`、地址为实际动态端口。

补充：`status --json` 不传 `--addr` 时，可能探测默认 `127.0.0.1:3425`，从而报告用户机器上已有的 Magpie 实例，而不是当前隔离实例。平台实现必须显式传 `--addr <实际动态端口>`，或直接读取自己的 `gateway.json`；不能依赖默认端口状态。

这说明 release CLI 单文件可以随 Electron 分发；但 Electron 打包本身仍未验证。

### 16.4 自更新与账号发现

在隔离配置中执行：

```powershell
magpie.exe update auto off notify
magpie.exe accounts discovery off
```

结果：

- `settings.json` 写入 `"noAutoUpdate": true`、`"noAutoDownload": true`；
- `accounts discovery off` 写入 `"noAccountDiscovery": true`；
- 启动时同时设置 `MAGPIE_NO_ACCOUNTS=1`；
- 短时运行前后 release exe 的 SHA256 未变化。

源码路径也确认了 `noAutoUpdate` / `noAutoDownload` 会被 `serve` 的 remote-update 分支检查。但“长时间运行绝不下载/替换”没有做长时间观测，不能写成完全验证。

`MAGPIE_NO_ACCOUNTS=1` 只关闭账号发现，不会关闭 `KeepCodexDaemonCurrent`、`KeepCodexRolloutsPortable` 和 `daemon.Mend()`；因此目录隔离仍然是硬要求。

### 16.5 隔离与真实目录审计

启动 Magpie 时隔离了：

```text
HOME
USERPROFILE
XDG_CONFIG_HOME
XDG_CACHE_HOME
XDG_DATA_HOME
XDG_STATE_HOME
CODEX_HOME
CLAUDE_CONFIG_DIR
```

并设置 `MAGPIE_NO_ACCOUNTS=1`。

句柄审计：启动隔离 Magpie，等待 12 秒，遍历 Magpie 进程树（示例 PID `35288` 及其子进程），用 Sysinternals Handle 查询句柄：

```text
realAgentDirHandleHits = 0
```

没有发现 Magpie 进程树打开真实 `C:\Users\<user>\.codex` 或 `.claude`。

真实目录元数据对比（只比较路径、大小、修改时间，不读取文件内容）：

- 启动前：52,945 个文件；
- 启动后：52,945 个文件；
- 有 10 个元数据变化，全部位于 `~/.codex`（宿主 Codex 同时运行产生的日志、global-state、sandbox 日志等）；
- `~/.claude` 未变化。

因此不能声称“真实 `.codex` 绝对零修改”；能确认的是：

- Magpie 在隔离环境运行；
- 句柄审计未发现 Magpie 打开真实 agent 目录；
- 真实 `~/.codex` 的观测变化可由宿主 Codex 解释，不能归因给 Magpie。

生产实现仍应使用独立配置目录和独立 ACL，不要依赖“环境变量看起来生效”作为唯一保证。

### 16.6 Windows ACL

默认隔离目录的实际 ACL（继承自临时目录）：

```text
zhaixx\CodexSandboxUsers:(I)(OI)(CI)(M)
NT AUTHORITY\SYSTEM:(I)(OI)(CI)(F)
BUILTIN\Administrators:(I)(OI)(CI)(F)
ZHAIXX\35647:(I)(OI)(CI)(F)
```

`providers.json` 也继承了 `CodexSandboxUsers:(I)(M)`，**不是“仅当前用户可访问”**。

显式收紧测试：

```powershell
icacls <config-dir> /inheritance:r /grant:r "$env:USERNAME:(OI)(CI)F"
```

结果：

```text
<config-dir> ZHAIXX\35647:(OI)(CI)(F)
providers.json ZHAIXX\35647:(I)(F)
```

说明 ACL 可以收紧到当前用户；平台实现必须在创建目录后显式设置，不能依赖默认继承。`providers.json` 含 API Key，至少要对配置目录整体收紧，而不是只改文件。

### 16.7 管理 API 与 provider CRUD

管理员 Key 仍需一次性 CLI 引导；日常 CRUD 只走 HTTP，避免 CLI 与 HTTP 混用：

```text
GET  /v1/magpie/admin/providers
POST /v1/magpie/admin/provider/save
POST /v1/magpie/admin/provider/test
POST /v1/magpie/admin/provider/delete
```

鉴权实测：

| 请求 | 结果 |
| :--- | :--- |
| 无 Key | `401` |
| 管理员 Key + 浏览器 `Origin` | `403` |
| 管理员 Key、无 `Origin` | `200` |

CRUD 实测（release `0.1.4651`，临时假 Key）：

- `provider/save`：`200`；
- `provider/test`（不传 `test`，测试所有协议）：`200`，返回 `protocol: "chat"`、`ok: true`、`status: 200`；
- `provider/delete`：`200`；
- 删除后 `GET /providers` 只剩原 provider；
- `GET /providers` 返回的 Key 是 `{set: true, masked: "sk-…xxxx"}`，不包含完整 Key。

结论：后端可以稳定地通过 HTTP 完成 provider 增删改查；管理员 Key 只应保存在后端，不能下发前端。

### 16.8 协议转换、Codex 与 Claude Code

release `0.1.4651` 的三种客户端协议均实测 `200`：

- OpenAI Chat Completions；
- Anthropic Messages；
- OpenAI Responses（非流式）。

Codex CLI 0.171.0 的实测请求（只记录字段名，不记录字段值/Key）：

```text
POST /v1/responses
keys: client_metadata, include, input, model, parallel_tool_calls,
      prompt_cache_key, reasoning, store, stream, tool_choice, tools
store: false
include: ["reasoning.encrypted_content"]
reasoning: ["summary"]
tools: function, namespace, web_search
stream: true
```

Magpie 将该 Responses 请求转换为上游 Chat Completions，mock 收到：

```text
POST /v1/chat/completions
model: mock-model
stream: true
```

返回 `200`，Codex 输出 `MAGPIE_D_OK`。

这次成功测试对 Codex 启动参数做了收敛：`--disable plugins --disable remote_plugin --disable apps --disable recommended_plugins`，并把 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 指向不可用地址、`NO_PROXY=127.0.0.1,localhost`。原因是隔离网络下 Codex 默认启动会尝试同步 plugin marketplace 并挂起。因此这里只证明 Codex 的模型请求路径（`/v1/responses` → Magpie → 上游 Chat）可用；默认 Codex 启动、插件市场同步与完整交互链路仍未验证。

版本对照：

| Magpie | Codex CLI | 结果 |
| :--- | :--- | :--- |
| `0.1.4624`（初版本机安装版） | 0.171.0 | `/v1/responses` 空 502；上游 mock 未收到请求 |
| `0.1.4650`（D 对照安装版） | 0.171.0 | 成功，`MAGPIE_D_OK` |
| `0.1.4651`（D release CLI） | 0.171.0 | 成功，`MAGPIE_D_OK`；上游收到 `responses→chat` |

因此 502 不是“上游 mock 不支持 Responses”，也不是 Codex 的 `wire_api` 配置错误；同一配置在 `0.1.4650+` 可用，失败集中在 `0.1.4624`。GitHub issues 中能搜到 `#409`、`#3135` 等 502 讨论，但它们主要针对 Codex 原生 ChatGPT `/backend-api/codex/responses` 路由，不能直接当作本次 provider 路由的根因结论。

Claude Code 2.1.330 复测：

```text
ANTHROPIC_BASE_URL=http://127.0.0.1:<port>
ANTHROPIC_API_KEY=magpie
model=d-mock/mock-model
```

输出 `MAGPIE_D_OK`。Claude Code 对未知模型给出上下文窗口警告，但不影响最小请求。

### 16.9 端口占用

用普通程序占用 `127.0.0.1:60501`，再让 Magpie `serve` 使用同一端口：

- Magpie 进程保持存活；
- 没有生成新的 `gateway.json`；
- 日志明确写出“另一个程序占用该地址，等它停止后才服务”；
- `/api/hello` 不可用。

因此不能以“子进程还活着”判断启动成功；必须用 `/api/hello` 或 `healthcheck` 做超时健康检查。生产建议使用 `MAGPIE_ADDR=127.0.0.1:0` 动态端口，并读取 `gateway.json` 的实际地址。

### 16.10 最终三档判断

**仍需小改后内置**，不是“可直接内置”：

- 需要显式 ACL 收紧；
- 需要关闭自更新并固定随包版本；
- 需要健康检查超时和端口冲突错误；
- 需要隔离目录，不能只设 `MAGPIE_NO_ACCOUNTS=1`；
- Codex 桌面版未验证；
- Electron 打包、安装器、代码签名未验证。

也不是“不建议内置”：

- release 单文件可下载、可验签、可直接运行；
- 纯网关、动态端口、健康检查、管理 API、provider CRUD 均可用；
- Chat / Anthropic / Responses 转换可用；
- Claude Code 可用；
- Codex CLI 在 `0.1.4650+` 可用。

### 16.11 仍未验证

- `v0.1.4711`（收尾时最新 release）未下载/未运行；
- Codex 桌面版（Windows 应用）经 Magpie；
- Electron 打包、安装器、代码签名、ARM64、杀毒软件误报；
- 自更新长时间不下载/不替换；
- Codex 默认启动（插件市场同步）在隔离网络下的完整链路；本次成功只覆盖模型请求路径；
- 管理 API 的 `admin any` 局域网模式；
- `go install` 构建；
- 多实例/并发、长时间 CPU/内存稳定性；
- Gemini CLI、Cursor、Antigravity、Qoder、TRAE、Kiro、OpenCode；
- 真实 Key 在后端存储介质的加密/权限实现（本报告只验证了 Magpie 的 Key 遮罩和配置目录 ACL）。

### 16.12 D 证据目录

临时目录：`C:\Users\35647\AppData\Local\Temp\nexusagent-magpie-d-20261121-183500`

| 文件/目录 | 内容 |
| :--- | :--- |
| `magpie-cli-windows-amd64.exe` | release `v0.1.4651` 单文件 |
| `SHA256SUMS` / `SHA256SUMS.sig` | release 哈希与 ed25519 签名 |
| `verify-sig.mjs` | 固定公钥验签脚本 |
| `run\logs\serve3.out.log` / `serve3.err.log` | release 动态端口启动与调试日志 |
| `run\logs\proxy-fields.jsonl` | Codex `/v1/responses` 字段名/路径，已脱敏 |
| `run\logs\mock-fields.jsonl` | 上游 Chat 请求字段名，已脱敏 |
| `run\logs\codex-exec-d4.txt` | Codex CLI 0.1.4651 成功输出 |
| `run\logs\claude-d.txt` | Claude Code 成功输出 |
| `old-0.1.4624\logs\codex-old.txt` | `0.1.4650` 对照成功输出 |
| `run\config\magpie\providers.json` | 隔离 provider（临时假 Key） |
| `run\config\magpie\settings.json` | 自更新/账号发现关闭设置 |
| `isolation\before.txt` / `after-real.txt` | 真实目录元数据快照（无文件内容） |
| `acl-test` | ACL 收紧测试目录 |

临时目录仅用于本次 spike；清理前请确认没有需要留档的证据。

