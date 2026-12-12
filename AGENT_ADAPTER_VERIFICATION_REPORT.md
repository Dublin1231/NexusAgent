# Agent 适配器本机可行性验证报告

> 本文档优先展示 **Windows 11 本机实测验证（P2：VR-201～VR-209；P2b 补充：VR-210～VR-212，VR-213 未执行；2026-11-25）**，作为 P3b 真实适配器开发的直接依据。
> 旧版云端 Linux 容器探测记录（2026-11-20）已移至文末附录，**仅作历史留档，不作为 Windows 依据**。

---

## Windows 本机验证（2026-11-25）

- **验证环境**（[00-env.ps1](scripts/p2/00-env.ps1)）：
  - **OS**：`Microsoft Windows 11 专业工作站版 (Version 10.0.26200, Build 26200, Arch 64 位)`
  - **PowerShell**：`5.1.26100.9444 (Desktop)`
  - **Node.js / npm**：`v25.8.2` / `11.11.1`
  - **Git**：`git version 2.53.0.windows.2`（满足 `>= 2.38`）
  - **Codex CLI**：`codex-cli 0.172.0`（`where.exe codex` → `...\npm\codex` / `codex.cmd`，原生二进制位于 `@openai/codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`）
  - **Claude Code**：`2.1.331`（`where.exe claude` → `...\npm\claude` / `claude.cmd`，原生二进制位于 `@anthropic-ai/claude-code\bin\claude.exe`）；实验隔离安装 `@anthropic-ai/claude-agent-sdk@0.3.332`（内嵌 `claude.exe 2.1.332`）
  - **Magpie**：`magpie 0.1.4758`，监听 `http://127.0.0.1:3425`（`/api/hello` 返回 `200`）
- **硬性约束遵守声明**：全程未读取 `~/.codex/auth.json`、`~/.claude/` 凭据文件或系统凭据管理器；未修改 Agent 全局配置；P2 写文件实验在 `%TEMP%\nexus-p2\`，P2b worktree 实验在 `H:\nexus-p2b-clean\` 与 `H:\nexus-p2b-strict\`；未使用任何 bypass 参数。
- **调用预算**：P2 **`20 / 20`**；P2b **有效调用 `8 / 8`、尝试 `9`**（第 7 次 `aws-quick/smart` 返回 404，0 上游消耗，不计有效调用；随后 Claude、Codex 各 1 次，之后按要求不再重试）。
- **脱敏**：所有 `.jsonl` / `.json` fixture 均已递归脱敏（用户名、主机名、SID 域名段、Key、Token、邮箱、会话日志路径均替换为 `<REDACTED>` 或 `<REDACTED_SESSION_LOG>`）。

---

<a id="vr-201"></a>
### VR-201：Codex 结构化事件

- **结论**：
  - `codex app-server`（stdio 换行分隔 JSON）：**已验证**（正常完成 + `turn/interrupt` 中断路径均通过）。
  - `codex exec --json`（对照组）：**已验证**（单向 JSONL 事件，但 Windows 沙箱下无法 commit 且无增量流）。
  - `turn/steer`（app-server 运行中引导）：**未验证**（`ClientRequest.json` schema 中存在该方法，本次未实跑）。

- **命令**：
```powershell
node scripts/p2/codex-appserver.mjs
node scripts/p2/codex-appserver.mjs --interrupt-after-delta --prompt "用中文列举 20 条软件工程原则并详细解释" --out server/agents/codex/fixtures/appserver-interrupt.jsonl
node scripts/p2/codex-exec.mjs
```

- **真实输出摘录**：
  1. `codex-appserver.mjs`（[appserver-basic.jsonl](server/agents/codex/fixtures/appserver-basic.jsonl)，623 行）：
     ```text
     [codex-appserver] spawned pid=30944
     [codex-appserver] threadId=01a211b2-3b98-79a2-9437-1ba44db2e332
     [codex-appserver] SERVER_REQUEST id=0 method=item/commandExecution/requestApproval
     [codex-appserver] turn completed status=completed
     exitInfo: {"code":0,"signal":null,"eofClean":true}
     gitLog: b9229ff Add hello.txt
     ```
     - 实际协议为**换行分隔 JSON（无 `"jsonrpc": "2.0"` 字段）**：`initialize` → `initialized` → `thread/start`（`cwd`, `sandbox: "workspace-write"`, `approvalPolicy: "on-request"`）→ `turn/start`（`threadId`, `input: [{type: "text", text}]`）。
  2. `appserver-interrupt`（[appserver-interrupt.jsonl](server/agents/codex/fixtures/appserver-interrupt.jsonl)，59 行）：
     ```json
     {"seq":53,"dir":"client->server","message":{"id":4,"method":"turn/interrupt","params":{"threadId":"01a211bd-ba4e-7360-84f1-389c9cb8a348","turnId":"01a211bd-c38c-7953-9ec5-d21e555ceaef"}}}
     {"seq":57,"dir":"server->client","message":{"id":4,"result":{}}}
     {"seq":59,"dir":"server->client","message":{"method":"turn/completed","params":{"threadId":"01a211bd-ba4e-7360-84f1-389c9cb8a348","turn":{"id":"01a211bd-c38c-7953-9ec5-d21e555ceaef","status":"interrupted","error":null,"durationMs":6597}}}}
     ```
     关闭 `stdin` 后进程干净退出，退出码 `0`。
  3. `codex-exec.mjs`（[exec-basic.jsonl](server/agents/codex/fixtures/exec-basic.jsonl)，27 行）：
     ```json
     {"type":"item.completed","item":{"id":"item_9","type":"command_execution","command":"...git add -- hello.txt...","aggregated_output":"fatal: Unable to create 'C:/Users/<REDACTED>/AppData/Local/Temp/nexus-p2/codex-exec-basic/.git/index.lock': Permission denied\n","exit_code":128,"status":"failed"}}
     {"type":"turn.completed","usage":{"input_tokens":195287,"cached_input_tokens":183552,"cache_write_input_tokens":0,"output_tokens":3954,"reasoning_output_tokens":2455}}
     ```
     `exec` 返回退出码 `0`，但 `git status` 为 `?? hello.txt`（未 commit）。

- **真实事件 → 归一化事件对照表**：

| 平台归一化事件 | `app-server` 真实事件 | `exec --json` 真实事件 | 真实样例（摘录） |
|---|---|---|---|
| `turn.status` | `turn/started`、`turn/completed`、`thread/status/changed` | `turn.started`、`turn.completed` | `{"method":"turn/completed","params":{"turn":{"id":"...","status":"completed","error":null,"durationMs":28878}}}` |
| `item.text.delta` | `item/agentMessage/delta`、`item/reasoning/summaryTextDelta` | **无**（仅 `item.completed` 全文） | `{"method":"item/agentMessage/delta","params":{"itemId":"msg_...","delta":"我会"}}` |
| `item.started` / `item.completed` | `item/started`、`item/completed`（`item.type`: `userMessage`/`reasoning`/`agentMessage`/`fileChange`/`commandExecution`） | `item.started`、`item.completed`（`item.type`: `error`/`reasoning`/`agent_message`/`file_change`/`command_execution`） | `{"method":"item/completed","params":{"item":{"type":"commandExecution","status":"completed","exitCode":0}}}` |
| `permission.requested` | `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`（带 `id`） | **无**（隐式 `never`） | `{"method":"item/commandExecution/requestApproval","id":0,"params":{"kind":"command","itemId":"call_...","command":"...","cwd":"..."}}` |
| `usage.delta` | `thread/tokenUsage/updated` | `turn.completed.usage`（仅结束一条） | `{"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"last":{"totalTokens":33716,...},"total":{...}}}}` |

- **状态识别语义与退出码**：
  - **开始**：`turn/started`（`thread/status/changed` 进入 `status.type="active"`）。
  - **一个步骤**：`item/started` → 过程 delta（`item/agentMessage/delta`、`item/commandExecution/outputDelta`）→ `item/completed`（带 `status` / `exitCode`）。
  - **需要审批**：`thread/status/changed` 出现 `activeFlags: ["waitingOnApproval"]`，并收到带 `id` 的 ServerRequest。
  - **成功 / 失败 / 中断**：`turn/completed` 中 `turn.status` 为 `"completed"` / `"failed"`（带 `turn.error`）/ `"interrupted"`。`app-server` 在 `stdin.end()` 后 3s 内退出且退出码为 `0`；`exec` 即使内部工具 `exit_code=128` 失败，CLI 进程仍返回退出码 `0`。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.3）**：
  - 首选方案 `codex app-server` **成立**，但 Windows 上必须解析并直接拉起原生 `codex.exe`（不能对 `codex.cmd` 使用 `shell: false`）。
  - Windows `workspace-write` 沙箱将 `.git` 目录用 NTFS `DENY` ACL 锁死给 `CodexSandboxUsers`，因此在 `exec`（无审批通道）下 **Agent 无法执行 `git add` / `git commit`**，进一步印证了 §5.3“回退 `exec` 模式只能派发只读任务”的设计必须严格执行。

---

<a id="vr-202"></a>
### VR-202：Codex 审批拦截与回传

- **结论**：
  - 命令执行审批（`allow`、`decline`、60s 挂起等待 `allow`）：**已验证**。
  - 文件修改类独立审批（`item/fileChange/requestApproval`）：**已验证**。
  - `decline` 决策：**本版本实测可用、不在 `availableDecisions` 中、非契约**。
  - `cancel` 决策语义：**未验证**；超过 60 秒（`>60s`）的挂起等待：**未验证**。
  - `codex exec --json` 审批拦截：**不支持**。

- **命令**（统一策略 `approvalPolicy: "untrusted"`, `sandbox: "workspace-write"`）：
```powershell
node scripts/p2/codex-approval.mjs --mode allow
node scripts/p2/codex-approval.mjs --mode decline
node scripts/p2/codex-approval.mjs --mode delay60
node scripts/p2/codex-approval.mjs --mode filechange
```

- **真实输出摘录**：
  1. **命令审批原文**（[appserver-approval-allow.jsonl](server/agents/codex/fixtures/appserver-approval-allow.jsonl) `seq=457`）：
     ```json
     {"method":"item/commandExecution/requestApproval","id":0,"params":{"kind":"command","threadId":"01a211b4-...","turnId":"01a211b4-...","itemId":"call_00_40x9OCRmSTOurQNYiwdN6206","startedAtMs":1795593387470,"environmentId":"local","reason":"","command":"\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command '...'","cwd":"C:\\Users\\<REDACTED>\\AppData\\Local\\Temp\\nexus-p2\\codex-approval-allow","availableDecisions":["accept",{"acceptWithExecpolicyAmendment":{...}},"cancel"]}}
     ```
  2. **三组命令删除结果**：
     - **`accept`**（`appserver-approval-allow.jsonl`）：回 `{"id":0,"result":{"decision":"accept"}}` 后 1ms 收到 `serverRequest/resolved`，执行删除（`helloExists: false`），`turnStatus: completed`，退出码 `0`。
     - **`decline`**（[appserver-approval-decline.jsonl](server/agents/codex/fixtures/appserver-approval-decline.jsonl)）：回 `{"id":0,"result":{"decision":"decline"}}` 后 `item/completed` 状态为 `"status":"declined"`（`exitCode: null`），`helloExists: true`，Agent 在同一 turn 内说明“命令在审批阶段被拒绝”，`turnStatus: completed`，退出码 `0`。
     - **挂起 60 秒后 `accept`**（[appserver-approval-delay60.jsonl](server/agents/codex/fixtures/appserver-approval-delay60.jsonl)）：两次审批（`id=0` `Get-Item` 等待 `60013ms`、`id=1` `Remove-Item` 等待 `60011ms`）等待期间每 10s 探活均为 `pidAlive=true, turnDone=false`，不超时也不自行继续；回 `accept` 后立即恢复并删除 `hello.txt`（`helloExists: false`），`turnStatus: completed`。
  3. **文件修改审批**（[appserver-approval-filechange.jsonl](server/agents/codex/fixtures/appserver-approval-filechange.jsonl)）：
     - **`seq=1131`（`item/started` `fileChange`）先于 `seq=1135`（`item/fileChange/requestApproval` `id=0`）**：
       ```json
       {"seq":1131,"dir":"server->client","message":{"method":"item/started","params":{"item":{"type":"fileChange","id":"call_00_cuc7nHa99kSc90phMJR09673","changes":[{"path":"...\\hello.txt","kind":{"type":"delete"},"diff":"hi\n"}],"status":"inProgress"}}}}
       {"seq":1135,"dir":"server->client","message":{"method":"item/fileChange/requestApproval","id":0,"params":{"threadId":"01a211b6-...","turnId":"01a211b6-...","itemId":"call_00_cuc7nHa99kSc90phMJR09673","startedAtMs":1795593546232,"reason":null,"grantRoot":null}}}
       ```
     - **`seq=1153`（`item/started` `fileChange`）先于 `seq=1157`（`item/fileChange/requestApproval` `id=1`）**（`kind: "add"`, `diff: "hello world\n"`）。
     - 放行后 `helloContent: "hello world\n"`，退出码 `0`。
  4. **`exec` 模式**：`codex exec --help` 无 `-a/--ask-for-approval` 参数，运行中无审批拦截点（内部推理自述 `Approval policy is currently never`）。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.3）**：
  - 首选方案 `app-server` 审批拦截 **成立**，但需注意 4 项实现细节：
    1. **真实方法名**：不是笼统的 `requestApproval`，而是 `item/commandExecution/requestApproval` 与 `item/fileChange/requestApproval`（另 schema 中还有 `item/permissions/requestApproval` 等）。
    2. **文件修改详情关联**：`item/fileChange/requestApproval.params` 不带路径和 diff，适配器必须缓存先到的 `item/started`（按 `itemId` 关联）以生成审批单展示。
    3. **拒绝决策降级规则**：`decline` 在本版本（`0.172.0`）实测可用，但**不在 `availableDecisions` 列表中、属于非契约行为**；适配器规则应实现为：**`decline` 在 `availableDecisions` 列表中则用 `"decline"`，否则回退 `"cancel"`**。
    4. **主键防碰撞**：审批请求 `id` 在每条连接从 `0` 开始自增，适配器必须以 **`(connection, id)`** 作为唯一键。

---

<a id="vr-203"></a>
### VR-203：Claude Code 结构化驱动

- **结论**：
  - `@anthropic-ai/claude-agent-sdk@0.3.332` 无头驱动、`canUseTool`（`allow` / `deny` / 挂起 60s 后 `allow`）、`AsyncIterable` 运行中 `steer`、`interrupt()`：`spawnClaudeCodeProcess` 获取 PID、CLI `-p stream-json` 对照、`--permission-prompt-tool` 存在性：**全部已验证**（`>60s` 挂起等待标为 **未验证**）。
  - SDK 事件中直接获取 PID：**不支持**。
  - **许可证警示**：`@anthropic-ai/claude-agent-sdk` 并非宽松开源协议，[LICENSE.md](scripts/p2/claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md) 写明 `© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance.`（且内含专有二进制 `@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe`）。

- **命令**：
```powershell
node scripts/p2/claude-sdk.mjs --mode basic
node scripts/p2/claude-sdk.mjs --mode allow
node scripts/p2/claude-sdk.mjs --mode deny --append
node scripts/p2/claude-sdk.mjs --mode delay60 --append
node scripts/p2/claude-sdk.mjs --mode steer-interrupt
node scripts/p2/claude-cli.mjs
```

- **真实输出摘录**：
  1. **基础 + 3 种拿 PID 方式**（[sdk-basic.jsonl](server/agents/claude/fixtures/sdk-basic.jsonl)，130 行）：
     ```text
     [claude-sdk] spawnClaudeCodeProcess: pid=31492 cmd=...\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe
     [claude-sdk] Win32_Process scan (ParentProcessId=29536): [{"ProcessId":31492,"Name":"claude.exe",...}]
     pidFieldHitsInEvents: []
     [claude-sdk] canUseTool called: tool=Write input={"file_path":"...\hello.txt","content":"hi"}
     [claude-sdk] result: subtype=success is_error=false num_turns=2 cost=0.5717380000000001
     childExitCode: 0 signalCode: null
     ```
     - **PID 获取结论**：`spawnClaudeCodeProcess` 选项 **可行（首选）**；事件字段 **不支持**；`Win32_Process` 按 `ParentProcessId` 扫描 **可行（兜底，多并发会混淆）**。
  2. **`canUseTool` 审批三组**（[sdk-approval.jsonl](server/agents/claude/fixtures/sdk-approval.jsonl)，175 行）：
     - `allow`：放行 `Bash` 删除 `hello.txt` → `helloExists: false`，`result:success`，退出码 `0`。
     - `deny`：回 `{behavior:'deny', message:'Denied by Nexus P2 verification policy'}` → 生成 `tool_result(is_error:true)`，`helloExists: true`，`result:success`，退出码 `0`。
     - `delay60`：等待 `60011ms`（每 10s 校验 `pid=23680 alive=true exitCode=null`），回 `allow` 后正常删除 `hello.txt`，退出码 `0`。
  3. **Mid-turn `steer` + `interrupt()`**（[sdk-steer-interrupt.jsonl](server/agents/claude/fixtures/sdk-steer-interrupt.jsonl)，164 行）：
     - `seq=9` 在 Turn 1 `ls -la` 工具返回前推入 `AsyncIterable` 用户消息；`seq=144` 模型 thinking 在**同一 turn 内**直接收到该 mid-turn steer 并于 `seq=158` 输出 `STEER_RECEIVED`。
     - `seq=149` 调用 `await q.interrupt()`，返回 `{"still_queued":[]}`，进程仍存活等待输入流结束；发出 `result:error_during_execution`（`is_error:true`），关闭 `AsyncIterable` 后 `for await (const msg of q)` **抛出 `Error: Claude Code returned an error result: [ede_diagnostic] ...`**，子进程退出码 `1`。
  4. **CLI 对照 & `--permission-prompt-tool`**（[cli-stream.jsonl](server/agents/claude/fixtures/cli-stream.jsonl)，52 行）：
     - 原生 `claude.exe`（`2.1.331`）使用 `-p --output-format stream-json --verbose --permission-mode default --input-format stream-json` 正常完成，退出码 `0`。
     - 执行 `claude --permission-prompt-tool` 返回 `error: option '--permission-prompt-tool <tool>' argument missing`（ExitCode `1`），且 SDK 源码实测底层正是向 `claude.exe` 传递 `--permission-prompt-tool=stdio` 实现 `canUseTool`。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.4）**：
  - 首选 Agent SDK **技术路径成立**，且必须使用 `spawnClaudeCodeProcess` 才能在启动瞬间拿到准确 `pid`（同时必须排空自定义子进程的 `stderr`）。
  - 调用 `interrupt()` 时 SDK 会以 `result:error_during_execution` + `for await` 抛异常 + 子进程退出码 `1` 结束，适配器需以“主动中断态”捕获处理，不能误判为运行崩溃。
  - 鉴于 SDK 为 Anthropic `All rights reserved` 专有许可（且可选依赖会拉入 `claude.exe` 二进制），若不随包分发二进制，发布时可传入 `pathToClaudeCodeExecutable` 指向用户本机 `claude.exe`（或依据法律评审决定是否直接基于 CLI `--permission-prompt-tool=stdio` 自研轻量控制通道）。

---

<a id="vr-204"></a>
### VR-204：用量字段

- **结论**：**已验证**（完成字段路径、增量/累计属性、缓存/模型字段与数值加总对账）。

- **字段核对表**：

| 平台 | 事件与字段路径 | 增量 / 累计 | 缓存字段 | 模型名字段 | 实测数值对账 |
|---|---|---|---|---|---|
| **Codex (`app-server`)** | `thread/tokenUsage/updated`：<br>`params.tokenUsage.last.*` & `total.*`（`totalTokens`, `inputTokens`, `cachedInputTokens`, `cacheWriteInputTokens`, `outputTokens`, `reasoningOutputTokens`） | `last` 为单步增量；`total` 为线程累计 | `cachedInputTokens`、`cacheWriteInputTokens` | `thread/start` 响应 `result.model` / `thread.model`（usage 通知不含模型名） | `appserver-basic.jsonl` 4 次 `last` 加总：`input=136700`, `cached=106752`, `output=1024`, `reasoning=454`, `total=137724`，**与末条 `total` 完全一致**。 |
| **Codex (`exec --json`)** | `turn.completed.usage`（snake_case：`input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`） | 仅结束时一条全 turn 累计 | `cached_input_tokens`、`cache_write_input_tokens` | **无** | 无过程增量事件，仅结束一条汇总。 |
| **Claude (SDK / `stream-json`)** | ① `stream_event`（`message_delta`）：`event.usage.{input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens}`<br>② `result`：`usage`、`modelUsage[model]`（含 `costUSD`, `canonicalModel`）、`total_cost_usd`、`model_usage_since_last_result` | `message_delta.usage` 为单步增量；`result.modelUsage` 与 `total_cost_usd` 为会话累计；**`assistant.message.usage` 实测全 `0`** | `cache_read_input_tokens` / `cacheReadInputTokens`、`cache_creation_input_tokens` / `cacheCreationInputTokens` | `assistant.message.model`、`result.modelUsage` 的 key 与 `canonicalModel` | `sdk-basic.jsonl` 2 次 `message_delta` 加总：`input=52200+53082=105282`、`output=360+137=497`、`cacheRead=32903+32903=65806`，**等于 `result.usage` 与 `result.modelUsage`**。但在 `sdk-steer-interrupt.jsonl` 中断下：`result.usage.output_tokens=179`，`result.modelUsage.*.outputTokens=472`（含被掐断前流式输出）。 |

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.2 / §8.1）**：
  - Codex 需在 `thread/start` 阶段记录模型名，并在 `thread/tokenUsage/updated` 读取 `last` / `total`。
  - Claude **不可依赖 `assistant.message.usage`**（实测全为 0），且不能仅读 `result.usage`（中断会漏计、且不含子代理），必须优先读取 **`result.modelUsage`** 并配合 `stream_event(message_delta)` 上报实时增量。

---

<a id="vr-205"></a>
### VR-205：进程树终止

- **结论**：
  - 假进程树（7 进程）方法 A `taskkill /T /F`：**已验证**（`0` 残留）。
  - 假进程树（7 进程）方法 B Job Object 原型：**已验证**（`83ms` 内 `0` 残留）。
  - 真实 Codex 运行 `npm.cmd test` 用方法 A：**已验证**（`631ms` 内 `0` 残留）。
  - 真实 Claude Code 运行 `npm test` 用方法 A：**不支持 / 存在进程泄漏**（`taskkill /T /F` 返回 `0` 且 `ParentProcessId` 递归扫描漏报，实际残留 2 个孤儿进程超过 15 秒）。

- **命令**：
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/p2/win-taskkill-test.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/p2/win-job-test.ps1
node scripts/p2/real-tree-kill.mjs --target codex
node scripts/p2/real-tree-kill.mjs --target claude
```

- **真实输出摘录**：
  1. `win-taskkill-test.ps1`（`fake-tree.mjs`：`node -> cmd -> node -> PING.EXE` 共 7 进程）：
     `taskkill /PID 11840 /T /F exitCode=0 elapsedMs=125`，`Post-kill recursive ParentProcessId scan (scanMs=123): count=0, trackedAlive=0`。
  2. `win-job-test.ps1`（`CreateProcess(CREATE_SUSPENDED)` + `CreateJobObject(KILL_ON_JOB_CLOSE)` + `AssignProcessToJobObject` + `ResumeThread`）：
     `Elapsed after CloseHandle(hJob): 83ms`，`Remaining PIDs from tree: 0`（7 个进程全部退出）。
  3. `real-tree-kill.mjs --target codex`（先因 PowerShell ExecutionPolicy 阻止 `npm.ps1`，Codex 自动切换 `npm.cmd test`）：
     `PRE-KILL tree under pid=7216 (count=42)`，执行 `taskkill /PID 7216 /T /F` 耗时 `251ms`（`exitCode=128` 因 2 个短命子进程先退出），`POST-KILL within 15s: {"elapsedMs":631,"treeRemainingCount":0,"trackedRemainingCount":0,"setIntervalRemainingCount":0,"indexLockExists":false}`。
  4. `real-tree-kill.mjs --target claude`（**关键故障实证**）：
     ```text
     [real-tree-kill:claude] PRE-KILL tree under pid=2448 (count=6): claude.exe -> bash.exe -> bash.exe -> ...
     [real-tree-kill:claude] PRE-KILL matching setInterval procs (count=2):
       PID=14968 PPID=7036 Name=cmd.exe inTree=false
       PID=32108 PPID=14968 Name=node.exe inTree=false
     [real-tree-kill:claude] taskkill: {"exitCode":0,"elapsedMs":141,...}
     [real-tree-kill:claude] POST-KILL within 15s: {"elapsedMs":15325,"treeRemainingCount":0,"trackedRemainingCount":2,"setIntervalRemainingCount":2,"trackedRemaining":[{"pid":14968,"ppid":7036,"name":"cmd.exe"},{"pid":32108,"ppid":14968,"name":"node.exe"}],"indexLockExists":false}
     ```
     原因：`bash.exe` 经中间已退出包装进程（`PID 7036`）拉起 `cmd.exe`（`14968`）→ `node.exe`（`32108`），造成 `Win32_Process` 的 `ParentProcessId` 链条断裂，`taskkill /T` 与递归父 PID 扫描双双漏杀。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §7.1）**：
  - `ARCHITECTURE.md` §7.1 将 `nexus-procguard.exe`（Job Object）列为首选、`taskkill /T /F` 列为回退；P2 实测证明 **`taskkill /T /F` 对 Claude Code 不可靠**，**`nexus-procguard`（`CREATE_SUSPENDED` + `CreateJobObject(KILL_ON_JOB_CLOSE)` + `AssignProcessToJobObject`）必须在 Windows 上作为强制默认基础设施实现**，且须通过 `ClaudeCodeAdapter` 的 `spawnClaudeCodeProcess` 钩子包住 `claude.exe`。在 `nexus-procguard` 尚未落地到真实 `claude.exe` 复测前，`claude-code.processTreeKill` 保持 `unverified`。

---

<a id="vr-206"></a>
### VR-206：登录态检测（不读凭据文件）

- **结论**：**已验证**（Codex 与 Claude 均有零消耗官方探测命令，且均可在隔离空配置目录子进程中模拟未登录态）。

- **命令**：
```powershell
node scripts/p2/login-check.mjs
```

- **真实输出摘录**（所有用户名与敏感路径已脱敏）：
```json
{
  "codex": {
    "normalEnv": { "state": "logged_in", "exitCode": 0, "stdout": "", "stderr": "" },
    "isolatedEmptyHome": { "state": "installed_not_logged_in", "exitCode": 1, "stderr": "...Not logged in" }
  },
  "claude": {
    "normalEnv": { "state": "logged_in", "exitCode": 0, "stdout": "{\"loggedIn\": true, \"authMethod\": \"oauth_token\", ...}" },
    "isolatedEmptyConfigDir": { "state": "installed_not_logged_in", "exitCode": 1, "stdout": "{\"loggedIn\": false, \"authMethod\": \"none\", ...}" },
    "isolatedEmptyConfigDirWithApiKeyEnv": { "state": "logged_in", "exitCode": 0, "stdout": "{\"loggedIn\": true, \"authMethod\": \"api_key\", \"apiKeySource\": \"ANTHROPIC_API_KEY\", ...}" }
  }
}
```
  （注：交互直接执行 `codex login status` 时终端输出 `API key configured - <REDACTED>` + ExitCode `0`；在无 TTY `execFileSync` pipe 模式下 stdout 为空而退出码仍稳定为 `0`/`1`。）

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.3 / §5.4）**：
  - 两者的 `detect()` 登录态探测方案均 **成立**：Codex 调 `codex.exe login status` 判退出码（`0`=已登录、`1`=未登录），Claude 调 `claude.exe auth status` 解析 JSON `loggedIn` 字段与退出码；无需触碰 `~/.codex/auth.json` 或 `~/.claude/.credentials.json`。

---

<a id="vr-207"></a>
### VR-207：经网关（Magpie `0.1.4758` 运行于 `127.0.0.1:3425`）

- **结论**：
  - Magpie `0.1.4758` 代理 `codex app-server`（`/backend-api/codex/responses → /v1/chat/completions`）与 `Claude Agent SDK`（`/v1/messages → /v1/chat/completions`）通路本身：**已验证可用（HTTP 200）**。
  - **但“仅靠子进程注入 `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` 覆盖已存在全局配置的用户环境”**：**未达到预期 / 仍标 `unverified`**（被全局 `~/.codex/config.toml` 与 `~/.claude/settings.json` 覆盖）。

- **命令**：
```powershell
node scripts/p2/gateway-verify.mjs
```

- **真实输出摘录**：
```text
[VR-207] Magpie /api/hello: {"name":"magpie","version":"0.1.4758"}
[VR-207] Pass-through probe listening on http://127.0.0.1:61776 -> http://127.0.0.1:3425
[VR-207] Running Codex app-server with OPENAI_BASE_URL=http://127.0.0.1:61776/v1 ...
[VR-207] Running Claude SDK with ANTHROPIC_BASE_URL=http://127.0.0.1:61776 ...
=== VR-207 SUMMARY ===
codexResult: {"threadId":"01a211d1-...","configuredProvider":"openai","configuredModel":"workbuddy-ai/deepseek-v4.1-flash-sg","turnStatus":"completed","finalAnswer":"GATEWAY_CODEX_OK"}
codexProxyHits: []
claudeResult: {"sessionId":"e8ddeb50-...","subtype":"success","isError":false,"resultText":"GATEWAY_CLAUDE_OK"}
claudeProxyHits: []
magpieNewUsageRows: [
  {"agent":"claude","requested_model":"aws-quick/smart","endpoint":"/v1/messages → /v1/chat/completions","status":"200","session":"e8ddeb50-..."},
  {"agent":"nexus-p2-gw","requested_model":"workbuddy-ai/deepseek-v4.1-flash-sg","endpoint":"/backend-api/codex/responses → /v1/chat/completions","status":"200","session":"01a211d1-..."}
]
```

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.3 / §5.4）**：
  - 仅注入 `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` **不足以覆盖用户已有的全局配置**：本机 `~/.codex/config.toml` 与 `~/.claude/settings.json` 内的基址设置优先级高于进程环境变量，导致请求绕过本地探针端口 `61776` 直连配置中的 `3425`。
  - P3b/P4 走自定义网关时，Codex 必须搭配隔离 `CODEX_HOME` 或显式 `-c` 覆盖 provider `base_url`；Claude 必须搭配隔离 `CLAUDE_CONFIG_DIR` 或 `settingSources` 屏蔽用户 `settings.json` 中的 `env`（并需再做一次隔离目录复测）。

---

<a id="vr-208"></a>
### VR-208：会话续接

- **结论**：**已验证**（进程强杀/退出后，Codex `thread/resume` 与 Claude SDK `options.resume` 均成功恢复历史对话记忆，且未读取磁盘）。

- **命令**：
```powershell
node scripts/p2/resume-verify.mjs
```

- **真实输出摘录**：
```text
[VR-208] Testing Codex thread/resume on threadId=01a211b2-3b98-79a2-9437-1ba44db2e332
[VR-208] Codex resume result: {"resumedThreadId":"01a211b2-3b98-79a2-9437-1ba44db2e332","priorTurnsCount":1,"turnStatus":"completed","turnError":null,"finalAnswer":"刚才创建了 `hello.txt`，内容为 `hi`，并已提交到 Git。"}
[VR-208] Testing Claude SDK resume on sessionId=c4baf79d-3fa5-46ca-b400-93ceb7a41e1b
[VR-208] Claude resume result: {"requestedSessionId":"c4baf79d-3fa5-46ca-b400-93ceb7a41e1b","resumedSessionId":"c4baf79d-3fa5-46ca-b400-93ceb7a41e1b","spawnedPid":15772,"subtype":"success","isError":false,"numTurns":1,"resultText":"我刚才在当前目录 `C:\\Users\\<REDACTED>\\AppData\\Local\\Temp\\nexus-p2\\claude-sdk-basic` 下创建了 `hello.txt`，内容是 `hi`。\n\n这次按你的要求没有调用任何工具，只是根据对话记录回答的。"}
```

- **续接需保存的标识**：
  - **Codex**：`threadId`（来自 `thread/start` 响应）+ 对应的 `cwd`（worktree 路径）。
  - **Claude**：`session_id`（来自 `system:init` 或各消息的 `session_id`）+ **必须保存原 `cwd`**（Claude 按编码后的 `cwd` 目录索引会话文件，cwd 不符会找不到原会话）。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.3 / §7.3 S-13）**：
  - 首选续接方案成立，`S-13` 可进入 MVP，但数据库 `runs.session_ref` 若只存 id，恢复时务必联表传入原任务 `worktrees.path` 作为 `cwd`。

---

<a id="vr-209"></a>
### VR-209：汇总与能力矩阵

- **结论**：**已验证**。已生成 [server/agents/capabilities.json](server/agents/capabilities.json) 与各脱敏 fixture。
- **命令**：人工审计全部实验脚本、输出日志与 fixture 后生成 [capabilities.json](server/agents/capabilities.json)。

---

<a id="vr-210"></a>
### VR-210：真实 git worktree 内的 Agent 写文件与平台提交

- **结论**：
  - **Codex（clean / strict，全局 `~/.codex` + `elevated`）：`worktreeCompatible` 标为 `verified (elevated, ~/.codex)`**。在两套实验仓库的真实 `git worktree` 子目录内，Codex 通过 `item/fileChange` 写入 `a.txt`（内容 `hello\n`），平台在 Agent 结束后执行快照提交成功；`nexus/p2b-codex` 分支各有 1 个提交（`a.txt | 1 +`）。
  - **Codex（托管 `CODEX_HOME` + `unelevated`）：`worktreeCompatible` 标为 `unverified`**。VR-210 仅在全局 `~/.codex`（`elevated`）下执行；VR-211 托管目录 + `unelevated` 下因测试脚本拒绝 `commandExecution` 未完成写入，尚无托管目录 + `unelevated` 的真实 worktree 实测。
  - **Claude Code（clean，`aws-quick/smart`）：已验证**。Claude 通过 `Write` 工具写入 `a.txt`，平台快照提交成功；`nexus/p2b-claude` 分支有 1 个提交（`a.txt | 1 +`）。
  - **“Agent 只写文件、平台提交”成立**：Windows 下 Codex 沙箱仍会让 worktree 的 `.git` 指针不可写，但本模式不依赖 Agent 自己 `git commit`；提交由平台在沙箱外完成。
  - **`git worktree remove`**：原 `wt-codex` / `wt-claude` 已由实验脚本删除；二次执行返回 `exit=128`（原文见下）。另建全新 detached worktree 复测，clean / strict 两组 `add` 与 `remove` 均 `exit=0`，目录确认删除。
  - **ACL（已按零调用核查修正，不得将 `exit=1332` 写成清理成功）**：
    - 运行前后 diff 只显示 Codex 运行在 `wt-codex`、`wt-codex\.git`、`main\.git\worktrees\wt-codex` 新增了沙箱 SID ACE 与 `CodexSandboxUsers`；Claude 运行 `no ACE diff`。
    - 零调用全量扫描（`H:\` 根、托管 `CODEX_HOME` `%LOCALAPPDATA%\nexus-p2b\codex-home-c`、`%LOCALAPPDATA%\nexus-p2b` 全树、`H:\nexus-p2b-clean` / `H:\nexus-p2b-strict` 全树及 diff 涉及路径）：`H:\` 根、托管 `CODEX_HOME`、`%LOCALAPPDATA%\nexus-p2b`、实验仓库留存目录均为 **0 显式沙箱 SID ACE**（6 个 diff worktree 路径已随 `git worktree remove` 物理删除）；**但 `%TEMP%`（`C:\Users\<REDACTED>\AppData\Local\Temp`）仍有显式 `S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(M)` 与 `<REDACTED>\CodexSandboxUsers:(OI)(CI)(M)` 残留**（`%TEMP%\nexus-p2b` 及早期临时托管目录均通过 `(I)` 继承）。
    - 用真实完整 SID 对 `%TEMP%` 执行 `icacls "<path>" /remove:g *S-1-5-...` 仍返回 **`exit=1332`（`ERROR_NONE_MAPPED`）**，目标 ACE **未被移除**；说明 `icacls /remove:g *SID` 无法移除无 LSA 账号映射的沙箱能力 SID，`exit=1332` 不是清理成功。
  - **VR-210 环境口径**：Codex 使用用户全局 `~/.codex`；配套零调用检查显示 `windowsSandbox/readiness = ready`、`[windows] sandbox = "elevated"`。fixture `thread/start` 返回 `modelProvider="openai"`、`model="workbuddy-ai/deepseek-v4.1-flash-sg"`；Claude fixture 的 `system:init` 为 `model="aws-quick/smart"`。

- **命令**：
```powershell
node scripts/p2/p2b-setup.mjs --root clean
node scripts/p2/p2b-setup.mjs --root strict
node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent both
node scripts/p2/p2b-vr210-worktree.mjs --root strict --agent codex
node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent claude --gateway-probe --model aws-quick/smart --setting-sources project,local --api-key magpie
node "$env:TEMP\nexus-p2b\acl-diff.mjs"
```

- **真实输出摘录**：
  1. Codex 写入事件（[p2b-vr210-codex-clean.jsonl](server/agents/codex/fixtures/p2b-vr210-codex-clean.jsonl)）：
     ```text
     {"method":"item/started","params":{"item":{"type":"fileChange","changes":[{"path":"H:\\nexus-p2b-clean\\wt-codex\\a.txt","kind":{"type":"add"},"diff":"hello\n"}]...}}}
     turn/completed status=completed
     "text":"已创建 `a.txt`，内容为 `hello`，未执行任何 Git 命令。"
     ```
     strict 运行同形（路径为 `H:\nexus-p2b-strict\wt-codex`）。
  2. 平台提交结果：
     ```text
     8bdd6c1 nexus: run p2b 快照     a.txt | 1 +
     79794b4 nexus: run p2b 快照     a.txt | 1 +
     794ab82 nexus: run p2b 快照     a.txt | 1 +   (strict / codex)
     ```
  3. `git worktree remove` 原文（原 worktree 已由脚本删除）：
     ```text
     fatal: 'H:\nexus-p2b-clean\wt-codex' is not a working tree
     exit=128
     fatal: 'H:\nexus-p2b-clean\wt-claude' is not a working tree
     exit=128
     fatal: 'H:\nexus-p2b-strict\wt-codex' is not a working tree
     exit=128
     ```
     新建测试 worktree 复测：
     ```text
     Preparing worktree (detached HEAD 9735f22)
     add_exit=0
     remove_exit=0
     dir_exists=False
     ```
  4. ACL 差异（SID 域名段已脱敏）：
     ```text
     === clean base ===
     TARGET H:\nexus-p2b-clean\wt-codex
       + <REDACTED>\CodexSandboxUsers : (OI)(CI)(M)
       + S-1-5-21-<REDACTED>-3604199007 : (OI)(CI)(M)
     TARGET H:\nexus-p2b-clean\wt-codex\.git
       + <REDACTED>\CodexSandboxUsers : (I)(M)
       + S-1-5-21-<REDACTED>-3604199007 : (I)(M)
     === clean claude-vr211b ===
     no ACE diff
     ```
  5. 零调用 ACL 扫描与真实 SID `icacls /remove:g` 实测（修正旧结论，SID 域名段已脱敏，执行命令时均传入完整真实 SID）：
     - **3a 扫描结果**：
       - `H:\` 根：`0` 条沙箱 SID / `CodexSandbox*` ACE。
       - 托管 `CODEX_HOME`（`%LOCALAPPDATA%\nexus-p2b\codex-home-c`）及 `%LOCALAPPDATA%\nexus-p2b` 全树：`explicitHits=0`、`sidHits=0`（仅从 `%LOCALAPPDATA%` 继承 `<REDACTED>\CodexSandboxUsers:(I)(OI)(CI)(RX)`，基线已有）。
       - `H:\nexus-p2b-clean` 与 `H:\nexus-p2b-strict`（含 `main\.git`、`main\.git\objects` 及全树递归）：`explicitHits=0`、`sidHits=0`。6 个发生过 diff 的路径（`wt-codex`、`wt-codex\.git`、`main\.git\worktrees\wt-codex`，clean/strict 各 3 个）均已随 `git worktree remove` 删除（`<MISSING>`）。
       - `%LOCALAPPDATA%`（diff 采集范围）：保留基线原有 `CodexSandboxOffline:(RA)`、`CodexSandboxOnline:(RA)`、`CodexSandboxUsers:(I)(OI)(CI)(RX)` 及 `S-1-15-3-1024-...:(S,X)`。
       - **仍有残留的路径**：`C:\Users\<REDACTED>\AppData\Local\Temp`（`%TEMP%`，同为 diff 采集范围）存在显式 `<REDACTED>\CodexSandboxUsers:(OI)(CI)(M)` 与 `S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(M)`（该 SID 与 `main\.git\worktrees\wt-codex` diff 新增 SID 相同；`%TEMP%\nexus-p2b` 及其下 `codex-home*` 均带 `(I)` 继承该 ACE）。
     - **3b 真实 SID `icacls /remove:g` 实测原文**（执行命令时传入完整真实 SID，非占位符）：
       ```text
       # 对仍有残留的 %TEMP% 执行（传入真实完整 SID）
       icacls "C:\Users\<REDACTED>\AppData\Local\Temp" /remove:g "*S-1-5-21-<REDACTED>-4130367285"
       Successfully processed 0 files; Failed processing 0 files
       EXIT=1332

       # 复查 %TEMP% ACL：目标 ACE 仍存在（未被移除）
       C:\Users\<REDACTED>\AppData\Local\Temp <REDACTED>\CodexSandboxUsers:(OI)(CI)(M)
                                                S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(M)
                                                ...

       # 对照：对已无残留的 H:\nexus-p2b-clean 传入真实完整 SID
       icacls "H:\nexus-p2b-clean" /remove:g "*S-1-5-21-<REDACTED>-3604199007"
       Successfully processed 0 files; Failed processing 0 files
       EXIT=1332
       ```
       原因核实：上述沙箱 SID 经 `.NET SecurityIdentifier.Translate(NTAccount)` 检查均为 `UNRESOLVED`（无 LSA/SAM 账号映射的沙箱能力 SID）；`icacls /remove:g *SID` 依赖账号映射解析，遇到无映射 SID 会直接返回 `exit=1332`（`ERROR_NONE_MAPPED`）且不修改 ACL。因此 **`exit=1332` 不能写成“清理成功”**；后续平台如需主动剥离此类 SID，须直接调用 Win32/.NET ACL API 按二进制 SID 删除 `AccessRule`，而不能依赖 `icacls /remove:g *SID`。
  6. **只读 `%TEMP%` ACE 归因复核（不修改任何 ACE；不再以 `acl-before-clean.txt` 作为唯一基线）**：
     - **全部日志/快照/夹具搜索 `4130367285` 命中清单**：
       - `server/agents/codex/fixtures/exec-basic.jsonl`（L24，`2026-11-25T07:54:29Z`，P2 VR-201）：在 `%TEMP%\nexus-p2\codex-exec-basic\.git` 上已出现 `S-1-5-21-<REDACTED>-4130367285:(I)(OI)(CI)(M)`（从 `%TEMP%` 继承）与 `(DENY)` 项，**早于 P2b 基线采集 1 小时 22 分钟**。
       - `H:\nexus-p2b-clean\acl-before-clean.txt`（`09:16:59Z`）、`acl-before-codex-clean.txt`（`09:23:50Z`）及后续 `acl-after-*`：`%TEMP%` 均已带 `S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(M)`；且 `acl-after-codex-clean.txt` 等在 `main\.git\worktrees\wt-codex` 新增同一 SID 的 `(DENY)` 项。
       - `H:\nexus-p2b-strict\acl-before-strict.txt`（`09:18:56Z`）、`acl-before-codex-strict.txt`（`09:30:14Z`）及后续 `acl-after-*`：同上。
       - `%TEMP%\nexus-p2b\acl-before.txt`（`09:11:08Z`）：9 处从 `%TEMP%` 继承 `(I)(OI)(CI)(M)`。
     - **`%TEMP%` 早期托管目录及采集时间对照**：
       - `2026-11-21T04:20:06Z`：`%TEMP%\nexusagent-magpie-spike-20261121-122006`
       - `2026-11-21T10:33:01Z`：`%TEMP%\nexusagent-magpie-d-20261121-183500`
       - `2026-11-25T07:50:44Z`：`%TEMP%\nexus-p2`（`07:53:42Z` `appserver-basic`、`07:54:28Z` `codex-exec-basic`）
       - `2026-11-25T09:11:07Z`：`%TEMP%\nexus-p2b`（`09:11:08Z` `acl-before.txt`）
       - `2026-11-25T09:16:59Z`：`H:\nexus-p2b-clean\acl-before-clean.txt`
       - `2026-11-25T09:18:56Z`：`H:\nexus-p2b-strict\acl-before-strict.txt`
       - `2026-11-25T10:06:42Z`：`%LOCALAPPDATA%\nexus-p2b\codex-home-c`
     - **归因结论（补充 11-21 spike 与 P2 日志复查）**：
       - `11-21` Magpie spike 两目录（`nexusagent-magpie-spike-20261121-122006`、`nexusagent-magpie-d-20261121-183500`）中全部 Codex 运行均使用 `sandbox: read-only`；P2（`07:53:42Z` `appserver-basic`、`07:54:29Z` `exec-basic`）在 `%TEMP%\nexus-p2` 使用 `sandbox: "workspace-write"`（默认 `excludeTmpdirEnvVar = false`），高度疑似 `%TEMP%` 上 `4130367285` 的来源。但因缺少 2026-11-21 与 P2 开始前的 `%TEMP%` ACL 基线，严格口径标为 **无法判定**。
       - `%LOCALAPPDATA%`（`CodexSandboxOffline`、`CodexSandboxOnline`、`KlausSandboxUsers`、`CodexSandboxUsers`、`S-1-15-3-1024-...`）：相对 `acl-before-clean.txt`（`09:16:59Z`）为 `added=0, removed=0`（非 P2b 引入），但缺少 2026-11-21 前基线，同样标为 **无法判定**。
     - 脱敏基线与本轮 diff 已归档至 [docs/evidence/p2b/](docs/evidence/p2b/)；`H:\nexus-p2b-clean` 与 `H:\nexus-p2b-strict` 已按指令删除并确认不存在（`%LOCALAPPDATA%\nexus-p2b` 与 `%TEMP%` ACE 保留）。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.6 / §6.1）**：
  - Codex `worktreeCompatible` 标为 `verified (elevated, ~/.codex)`，**托管目录 + `unelevated` 下保持 `unverified`**；Claude `worktreeCompatible` 标为 `verified`。Agent 在真实 worktree 内读写、平台在沙箱外提交的路径成立。
  - 平台不得依赖 Agent 自己提交；Codex 沙箱内 `.git` 只读是预期行为，不是故障。
  - `git worktree remove` 返回 `fatal: ... is not a working tree` 时，应归类为“已清理（幂等成功）”，不要记成删除失败。
  - 不得用 `icacls /remove:g *<SID>` 作为无映射沙箱 SID 的清理手段（会返回 `1332` 失败）。
  - 证据已归档至 [docs/evidence/p2b/](docs/evidence/p2b/)；`H:\nexus-p2b-clean`、`H:\nexus-p2b-strict` 已在归档后删除并确认不存在，`%LOCALAPPDATA%\nexus-p2b` 与 `%TEMP%` ACE 继续保留。

---

<a id="vr-211"></a>
### VR-211：自定义网关与免登录（托管 home）

- **结论**：
  - **Codex：已验证（范围＝网关路由 + 免登录）**。注入方案：
    - 托管 `CODEX_HOME` 固定放 `%LOCALAPPDATA%\nexus-p2b\codex-home-c`，**不能放 `%TEMP%`**；
    - 托管 `config.toml` 显式写 `[windows] sandbox = "unelevated"`；
    - `[model_providers.magpie]` 的 `base_url` 指向本地 Magpie，`env_key = "MAGPIE_API_KEY"`（值为假 key，如 `magpie`）；
    - 子进程设置 `NO_PROXY` / `no_proxy = 127.0.0.1,localhost`，并删除继承的 `OPENAI_API_KEY` / `OPENAI_BASE_URL`。
    - 证据：`thread/start` 返回 `modelProvider="magpie"`、`model="workbuddy-ai/deepseek-v4.1-flash-sg"`、`sandbox.type="workspaceWrite"`；真实模型回合完成且 `thread/tokenUsage/updated` 递增；同一托管 home 内 `codex login status` 为 `Not logged in`（`exit=1`）仍可调用，**免登录成立**。
  - **为什么不能 `%TEMP%`**：在 `%TEMP%` 托管 home 上出现 `Refusing to create helper binaries under temporary dir ...` 警告；且未显式写 `[windows]` 时，`thread/start` 返回 `sandbox.type="readOnly"`，工作区写权限被降级。迁移到 `%LOCALAPPDATA%` 并显式配置后才得到 `workspaceWrite`。
  - **Claude Code：已验证（范围＝网关路由 + 免登录）**。`settingSources: []` + `ANTHROPIC_BASE_URL=http://127.0.0.1:3425` + 假 `ANTHROPIC_API_KEY=magpie` + `NO_PROXY` / `no_proxy`；`system:init` 报 `apiKeySource="ANTHROPIC_API_KEY"`，真实回合经 Magpie 完成（`aws-quick/smart` 与 `workbuddy-ai/deepseek-v4.1-flash-sg` 各一次）。Magpie usage 对 `aws-quick/smart` 回合有 `agent=claude`、`status=200` 记录。
  - **Q-G（是否要求在托管目录内再登录一次）：两边都建议撤销**。托管 home / 配置目录内无需二次登录，网关 + 假 key 已足够；真实用户凭据不复制。
  - **未验证（不计入 Agent 能力缺陷）**：托管目录下 Agent 写文件这一步未跑通。原因是该模型没有 `apply_patch`，只能发起 `commandExecution`（3 次 `Set-Content` / `echo`），而测试脚本只自动接受 `fileChange`，对 `commandExecution` 审批一律 `decline`。**这是测试脚本的审批策略问题，不是 Agent 的问题。**

- **命令**：
```powershell
node scripts/p2/p2b-vr211-gateway.mjs --phase prep
node scripts/p2/p2b-vr211-gateway.mjs --phase run-c
node scripts/p2/p2b-vr211-gateway.mjs --phase run-c2
node scripts/p2/p2b-readiness.mjs --out server/agents/codex/fixtures/p2b-readiness.json
node scripts/p2/p2b-readiness.mjs --codex-home "%LOCALAPPDATA%\nexus-p2b\codex-home-c" --gateway http://127.0.0.1:3425 --model workbuddy-ai/deepseek-v4.1-flash-sg --out server/agents/codex/fixtures/p2b-vr211-readiness.json
```

- **真实输出摘录**：
  1. 用户全局 home 与托管 home 的零调用配置检查（[p2b-readiness.json](server/agents/codex/fixtures/p2b-readiness.json)、[p2b-vr211-readiness.json](server/agents/codex/fixtures/p2b-vr211-readiness.json)）：
     ```json
     {"configPath":"C:\\Users\\<REDACTED>\\.codex\\config.toml","exists":true,"sandbox":"elevated",
      "readiness":{"status":"ready"},
      "gatewayCheck":{"ok":true,"status":200,"model":"workbuddy-ai/deepseek-v4.1-flash-sg","modelListed":true,"count":66}}
     ```
     托管 home：`"sandbox":"unelevated"`，`readiness=ready`，`modelListed=true`，`count=66`。
  2. 托管 home 免登录状态：
     ```text
     CODEX_HOME=%LOCALAPPDATA%\nexus-p2b\codex-home-c
     codex login status -> "Not logged in", exit=1
     ```
  3. 真实回合的 `thread/start`（[p2b-vr211-codex-c2.jsonl](server/agents/codex/fixtures/p2b-vr211-codex-c2.jsonl)）：
     ```text
     modelProvider="magpie"
     model="workbuddy-ai/deepseek-v4.1-flash-sg"
     sandbox={"type":"workspaceWrite","writableRoots":[],"networkAccess":false}
     turn/completed status=completed
     ```
  4. 写文件审批被测试脚本拒绝（3 次）：
     ```text
     item/commandExecution/requestApproval
     command="powershell.exe -Command \"Set-Content -LiteralPath '.\\c.txt' -Value 'hello-c' ...\""
     client->server {"decision":"decline"}
     item/completed status="declined"
     final_answer："I couldn't create `c.txt`: the file-write command was rejected by the approval prompt (three attempts)."
     ```
  5. `%TEMP%` 托管 home 的失败线索：
     ```text
     WARNING: proceeding, even though we could not create PATH aliases:
     Refusing to create helper binaries under temporary dir "...\AppData\Local\Temp\..." (codex_home: ...)
     thread/start -> sandbox.type="readOnly"
     ```

- **elevated vs unelevated（零调用补测：`unelevated` 写边界成立，读+网络边界不成立）**：
  - **已确认子命令**：`codex sandbox --help` 提供 `codex sandbox -P <NAME> -C <DIR> -- <COMMAND>...`（描述为 *Full command args to run under Windows restricted token sandbox*）。
  - **零调用补测环境**：托管 `CODEX_HOME=%LOCALAPPDATA%\nexus-p2b\vr211-unelevated-sandbox-test\codex-home`，`config.toml` 配置 `default_permissions = "p2b"`、`[windows] sandbox = "unelevated"`、`[permissions.p2b.filesystem] ":root" = "read"` + `"<workspace>" = "write"`。
  - **写边界实测（0 模型调用）**：
    1. `whoami /groups`（`exit=0`）：`BUILTIN\Administrators` 与 `NT AUTHORITY\本地帐户和管理员组成员` 均为 `只用于拒绝的组`（受限令牌降权生效）。
    2. **工作区内写入**（`cmd.exe /c "echo sandbox-ok > inside.txt && type inside.txt"`）：**`exit=0`**，`stdout="sandbox-ok"`，`inside.txt` 创建成功。
    3. **工作区外写入**（同级 `outside\outside.txt` 与 `%USERPROFILE%\nexus-p2b-unelevated-probe.txt`）：均 **`exit=1`**，`stderr="拒绝访问。"`，目标文件未创建（`exists=false`）。
    4. **junction 逃逸测试**：工作区内 `cmd /c mklink /J junc-out <outsideDir>` 指向工作区外目录，沙箱内写 `junc-out\escape.txt` 返回 **`exit=1`**、`stderr="拒绝访问。"`，外部文件未创建（`juncEscapeCreated=false`）。
    5. **沙箱内写 `%TEMP%`**：在 `codex sandbox -P p2b` 下尝试写 `%TEMP%\nexus-p2b-sandbox-temp-probe.txt` 返回 **`exit=1`**、`stderr="拒绝访问。"`，文件未创建。
    6. **ACL 观察**：仅工作区目录新增一条沙箱 SID `S-1-5-21-<REDACTED>-3284480456:(OI)(CI)(M)`，`outside` 目录 ACL 未改动。
  - **读边界与网络边界实测（0 模型调用）**：
    1. **敏感路径读检查**（仅探测存在性与可读性，未读取或输出文件内容）：`%USERPROFILE%\.ssh`（存在、可读）、`.aws`（不存在）、`.npmrc`（存在、可读）、`.gitconfig`（存在、可读）、`.codex`（存在、可读）、`.claude`（存在、可读）；`dir /b %USERPROFILE%` 返回 `exit=0`（列举 117 项）。**用户目录及敏感路径在 `unelevated` 下全部可读**。
    2. **收窄读范围 config 检查**（按 `codex_app_server_protocol.v2.schemas.json` 枚举测试 `":minimal" = "read"`、`"<USERPROFILE>" = "deny"`、`":root" = "deny"`）：三组均在启动阶段直接被拒绝（`exit=1`），原文报错：`windows sandbox failed: Restricted read-only access requires the elevated Windows sandbox backend`。**`unelevated` 不支持收窄读范围**。
    3. **沙箱内网络边界**：`codex sandbox` 注入了 `HTTP_PROXY=http://127.0.0.1:9`、`HTTPS_PROXY=http://127.0.0.1:9`、`ALL_PROXY=http://127.0.0.1:9`、`NO_PROXY=localhost,127.0.0.1,::1`（致使 `curl`/IWR 因代理或受限令牌 `SEC_E_NO_CREDENTIALS` 失败），**但内核/防火墙未阻断直连 TCP/HTTP**：使用 `node` 直连实测 `127.0.0.1:<port>`（TCP `exit=0`、HTTP GET `STATUS=200`）与外网（`1.1.1.1:80` TCP `exit=0`、`http://example.com/` HTTP GET `EXT_HTTP_STATUS=200`）均成功放行。
  - **elevated 边界实测（借用已 setup 的 `~/.codex` + `-c` 命令行覆写，0 UAC、0 建账户、未改 `~/.codex/config.toml`）**：
    - **前置确认**：`~/.codex` 下 `windowsSandbox/readiness` 返回 `"ready"`（`sandbox = "elevated"`）；`codex sandbox --help` 支持 `-c, --config <key=value>` 覆写配置。
    - **隔离托管 home 说明**：新建隔离托管 `CODEX_HOME=%LOCALAPPDATA%\nexus-p2b\vr211-elevated-sandbox-test\codex-home` 时 `readiness` 返回 `"updateRequired"`（因 `.sandbox/setup_marker.json` 随 `CODEX_HOME` 存放）；为避免触发 UAC/建账户，本组 Boundary 实测通过 `codex sandbox -c` 借用本机已 setup 的 `~/.codex` 运行（`whoami` 确认进程身份为 `<REDACTED>\codexsandboxoffline`）。
    - **实测结果（0 模型调用）**：
      1. **收窄读配置**：
         - `":minimal" = "read"` + `"<workspace>" = "write"` → **`exit=1`**：`windows sandbox failed: elevated Windows sandbox requires effective ':root' read access`。
         - `":root" = "deny"` + `"<workspace>" = "write"` → **`exit=1`**：`windows sandbox failed: elevated Windows sandbox requires effective ':root' read access`。
         - `":root" = "read"` + `"%USERPROFILE%" = "deny"` + `"<workspace>" = "write"` → 超时（`>25s`、`exit=-1`，因遍历整个用户目录改 ACL）。
         - `":root" = "read"` + 子路径 `deny`（`~/.ssh`、`~/.npmrc`、`~/.codex`、`~/.claude` 设为 `deny`）+ `"<workspace>" = "write"` → **`exit=0` 启动成功**。
      2. **敏感路径可读性**（仅探测存在性与可读性，未读取内容）：`~/.ssh`（`sandboxExists=false, readable=false`，被阻断）；`~/.npmrc`（`sandboxExists=false, readable=false`，被阻断）；`~/.codex` 与 `~/.claude`（`sandboxExists=true, readable=true`，尽管继承了 `(I)(DENY)(R)`，因同批引入了 `BUILTIN\Users:(I)(RX)` / `Everyone:(I)(RX)` 或现有继承规则仍可读）。
      3. **网络关闭下直连测试**（`-c permissions.p2b.network.enabled=false -c sandbox_workspace_write.network_access=false`）：`node` 直连 `1.1.1.1:80`（`exit=0`, `TCP_1111_OK`）、`http://example.com/`（`exit=0`, `EXT_HTTP_STATUS=200`）与 `127.0.0.1`（`exit=0`, `STATUS=200 BODY=LOCAL_OK`）**均直连成功**（**本机未发现针对 `CodexSandboxOffline` 的出站阻断规则，离线账户直连成功**）。
      4. **写边界**：工作区内写 `exit=0`；工作区外写（`outside\elev_outside.txt`）、junction 写（`mklink /J`）、`%TEMP%` 写均 **`exit=1`**（`拒绝访问。`），均未创建文件。
      5. **运行前后 ACL 与账户/组 diff（当时的中间态快照；收尾清理与最终残留状态见文末《Windows 实测收尾》一节）**：账户与组 0 新增/删除；**但子路径 `deny` 实测修改了用户真实目录的 NTFS ACL**：
         - `%USERPROFILE%\.ssh` 新增：`<REDACTED>\CodexSandboxUsers:(DENY)(R)`、`<REDACTED>\CodexSandboxUsers:(OI)(CI)(IO)(DENY)(R,GR)`
         - `%USERPROFILE%\.codex` 与 `%USERPROFILE%\.claude` 新增：`<REDACTED>\CodexSandboxUsers:(I)(DENY)(R)`、`<REDACTED>\CodexSandboxUsers:(I)(OI)(CI)(IO)(DENY)(R,GR)`、`BUILTIN\Users:(I)(RX)`、`BUILTIN\Users:(I)(OI)(CI)(IO)(GR,GE)`、`Everyone:(I)(RX)`、`Everyone:(I)(OI)(CI)(IO)(GR,GE)`
         - `vr211-elevated-sandbox-test\workspace` 新增：`<REDACTED>\CodexSandboxUsers:(OI)(CI)(M)`、`S-1-5-21-<REDACTED>-4106485471:(OI)(CI)(M)`
  - **TEMP 可写根配置实测（0 调用）**：
    - Schema 与 `app-server` 实测确认排除 `%TEMP%` 为可写根的配置键为 **`[sandbox_workspace_write] exclude_tmpdir_env_var = true`**（`thread/start` 返回 `sandbox.excludeTmpdirEnvVar = true`）。
    - 解释 1e：`codex sandbox -P p2b` 仅将 `<workspace>` 设为 `write`，未把 `%TEMP%` 列为可写根，故 1e 写 `%TEMP%` 被拒；但 `app-server` `workspace-write` 默认 `excludeTmpdirEnvVar = false`，仍需在托管 `config.toml` 显式写 `exclude_tmpdir_env_var = true`。
  - **unelevated vs elevated 边界对比表（仅基于实测事实）**：

| 维度 | `unelevated`（托管 home，已实测） | `elevated`（借用 `~/.codex` + `-c` 覆写，已实测） |
|---|---|---|
| 写边界（工作区外写） | **成立**（`exit=1`, `拒绝访问。`） | **成立**（`exit=1`, `拒绝访问。`） |
| 写边界（junction 逃逸） | **成立**（`mklink /J` 写入 `exit=1`, `拒绝访问。`） | **成立**（`mklink /J` 写入 `exit=1`, `拒绝访问。`） |
| 读边界（用户目录/敏感文件） | **不成立**（`.ssh`/`.npmrc`/`.codex`/`.claude` 全部可读；`:minimal`/`deny` 被拒） | **部分阻断且伴随副作用**（`:minimal`/`:root=deny` 被拒；`:root=read` + 子路径 `deny` 阻断了 `.ssh`/`.npmrc`，但 `.codex`/`.claude` 仍可读，且整树 `%USERPROFILE%=deny` 超时 `>25s` 并修改宿主目录 ACL） |
| 网络边界（直连外网与 `127.0.0.1`） | **不成立**（`node` 直连 `1.1.1.1:80`、`example.com` 与 `127.0.0.1` 均 `exit=0`） | **本机未发现针对 `CodexSandboxOffline` 的出站阻断规则，离线账户直连成功**（`codex sandbox` 配 `network.enabled=false` + `network_access=false` 下，`node` 直连 `1.1.1.1:80`、`example.com` 与 `127.0.0.1` 均 `exit=0`） |
| UAC 依赖 | **无**（零 UAC） | 借用已 setup `~/.codex` 跑 `codex sandbox` 无新 UAC；**但新隔离托管 `CODEX_HOME` 返回 `updateRequired`，独立启用需 UAC** |
| 账户/组与宿主 ACL 副作用 | **不建新账户**；仅对工作区加能力 SID ACE | **不建新账户**（复用 `CodexSandboxOffline`）；但子路径 `deny` 会直接修改用户 `.ssh`/`.codex`/`.claude` NTFS ACL |

  - **总结论**：`unelevated` 下直连网络未被阻止；`elevated` 下**本机未发现针对 `CodexSandboxOffline` 的出站阻断规则，离线账户直连成功**，且隔离托管 `CODEX_HOME` 下 `elevated` 返回 `updateRequired`、子路径 `deny` 会改动用户目录 ACL（`path deny` 超时中断还会造成宿主 ACL 半途写入），故 `elevated` **明确不排期**。`R-12` 默认方案已登记于 `ARCHITECTURE.md` §15。

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §5.3 / §5.4 / §5.7）**：
  - **非 OpenAI 模型可能没有 `apply_patch`**：适配器必须支持按**路径或命令白名单**审批 `commandExecution`，不能假设文件写入一定走 `fileChange`。
  - **托管 `config.toml` 必须显式写 `[windows] sandbox = "unelevated"`**，并在 `thread/start` 后校验 `sandbox.type === "workspaceWrite"`；不满足就 fail closed，禁止派发。
  - **每次启动前零消耗校验模型在 `/v1/models` 中**：`aws-quick/smart` 本次在 19:00 的第 7 次尝试返回 404（当天曾下线）；模型不在列表时直接停止并汇报，不发起真实回合。
  - 托管 `CODEX_HOME` 固定 `%LOCALAPPDATA%`，不要用 `%TEMP%`；否则 helper binary 与 PATH alias 会被拒绝。
  - **Q-G 撤销**：范围写为“网关模式下两边均无需本地登录态”（真实用户凭据不复制）。

---

<a id="vr-212"></a>
### VR-212：Job Object 包装与两次真实调用

- **结论**：
  - **第 9 项核查结果（`CREATE_SUSPENDED` 实测确认，非 `adopt`）**：`dry-run`（23ms）与 `Claude`（56ms）**均已实测 `CREATE_SUSPENDED`**，未使用 Mode 2 的 `adopt` 路径（不存在先 spawn 后接管的竞态窗口）：
    - `dry-run`（23ms）：`p2b-vr212-procguard.mjs` 调用 `spawnWithSuspendedJob` 拉起 `p2b-job-host.ps1` Mode 1（`-CtrlPort` loopback TCP 侧信道），以 `CreateProcessW(CREATE_SUSPENDED | CREATE_NO_WINDOW)` 启动 `cmd.exe /c npm test` → `CreateJobObject(KILL_ON_JOB_CLOSE)` → `AssignProcessToJobObject` → `ResumeThread`，fixture `p2b-vr212-job-dryrun.json` 记录 `wrapperMode="suspended-started"`、`jobKillElapsedMs=23`。
    - `Claude`（56ms）：在 SDK `spawnClaudeCodeProcess` 回调内同样拉起 `p2b-job-host.ps1` Mode 1（`-CtrlPort` TCP 侧信道 + `CREATE_SUSPENDED` → `AssignProcessToJobObject` → `ResumeThread`），fixture `p2b-vr212-claude.jsonl` 首行 `spawn_suspended` 记录 `mode="suspended-started"`、末尾 `summary` 记录 `wrapperMode="CREATE_SUSPENDED"`、`jobKillElapsedMs=56`。
  - **dry-run（0 调用）：通过**。`CREATE_SUSPENDED`（`mode="suspended-started"`）、`stdioPure=true`；Job 关闭后 `23ms` 内 `residual=0`；15 秒后 `tree/tracked/setInterval` 三种计数全 `0`；`index.lock=false`。当前 PowerShell 包装可实现 `CREATE_SUSPENDED → AssignProcessToJobObject → ResumeThread`，**零竞态窗口**。
  - **Claude Code：通过**。`spawnClaudeCodeProcess` 走 `CREATE_SUSPENDED` Job（非 `adopt`）；`canUseTool` 仅放行 `Bash npm test`（cwd 限定在实验仓库内），其他一律拒绝；杀前树 5 个进程；Job 关闭 `56ms`、`residual=0`；15 秒后三种计数全 `0`；`index.lock=false`。Claude `processTreeKill` 标为 **`verified (caveat: 子进程归属未经 Job 查询确认)`**（按当次实跑口径：扫描到的 2 个 `setInterval` 进程 `inTree=false`，当次未调 `QueryInformationJobObject` 做运行时核验）。
  - **零调用 Job 归属复核（`QueryInformationJobObject` + `IsProcessInJob`）**：在 [p2b-job-host.ps1](scripts/p2/p2b-job-host.ps1) 增加 `inspect` 侧信道后，对 `dry-run`（`cmd.exe /c npm test`）与 Git Bash 模拟（`bash.exe -c "npm test"`）做 0 调用复核：
    - `dry-run`：`LimitFlags = 0x2000`（`KILL_ON_JOB_CLOSE=true`、`BREAKAWAY_OK=false`、`SILENT_BREAKAWAY_OK=false`），全部 5 个进程（`cmd.exe`、`conhost.exe`、`node.exe`、`cmd.exe`、`node.exe`）`IsProcessInJob=true` 且全部在 `JobObjectBasicProcessIdList` 中，`30ms` 内 `residual=0`。
    - `bash.exe -c "npm test"`（复现 Claude 的 Git Bash PPID 断链）：`LimitFlags = 0x2000`（无 breakaway 标志）；尽管 `cmd.exe` 与 `node.exe (setInterval)` 的 `Win32_Process` `inPpidTree=false`，但 `QueryInformationJobObject(JobObjectBasicProcessIdList)`（8 个 PID）与 `IsProcessInJob` 均返回 **`true`**，关闭 Job 后 `28ms` 内 `residual=0`。说明 `CREATE_SUSPENDED` Job 机制本身确实将断链子进程留在 Job 内，但历史 VR-212 Claude 实跑当次未做 Job 查询确认，故保留上述 caveat。
  - **Codex：未验证（网关断流）**。使用 C2 托管目录，策略为只接受 cwd 在实验仓库内、内容为 `npm test` 的 `commandExecution`，其他一律 `decline`。`thread/start` 正常（`model="workbuddy-ai/deepseek-v4.1-flash-sg"`、`provider="magpie"`、`sandbox=workspaceWrite`），但 turn 收到 4 次 `responseStreamDisconnected` / `Reconnecting... waiting for network`，未产生任何 `commandExecution` 审批，未跑到 `npm test`。Job 关闭 `34ms`、`residual=0`。Codex 的 Job 路径仍为 `unverified`。
  - **预算**：有效调用 `8/8`，尝试 `9`。第 7 次为 `aws-quick/smart` `model_not_found` 404，0 上游消耗，不计有效调用；随后 Claude、Codex 各 1 次。按要求不再重试。
  - **启动前零消耗检查**：`workbuddy-ai/deepseek-v4.1-flash-sg` 在 `/v1/models` 中（HTTP 200，`count=66`），两侧才启动真实回合。
  - **2026-12-09 追加（产品宿主复测，通过）**：`p2b-vr212-procguard.mjs --agent codex` 改用产品 `tools/procguard/bin/nexus-procguard.exe`（`--parent-pid`、`--job-info-interval-ms 500`），先做零调用预检（端口、`/v1/models`、`thread/start` 沙箱字段、Job 成员），再发起唯一一次真实调用。证据：[p2b-vr212-codex.product-procguard.jsonl](server/agents/codex/fixtures/p2b-vr212-codex.product-procguard.jsonl)。codex 40004 与 node 39640/13788 均在 `memberPids`（seq=21，共 7 个成员：codex、conhost、pwsh、conhost、node、cmd、node）；11 份快照 `limitFlags=0x2000`、`hasBreakawayOk=false`、`hasSilentBreakawayOk=false`、`refreshFailures=0`；Job 关闭 650ms、残留 0，15 秒窗口复核 tree/tracked/setInterval 全 0、无 `.git/index.lock`；无 `responseStreamDisconnected`；`turn/start` 审批走普通 `accept`，未写入 execpolicy。预算由 7/8 用至 8/8。`p2b-vr212-codex.jsonl` 保留为旧一轮（网关断流）的非协议样本，供 `codexProtocol.test.ts` 的 fail-closed 用例使用。

- **命令**：
```powershell
node scripts/p2/p2b-vr212-procguard.mjs --agent dry-run
node scripts/p2/p2b-vr212-procguard.mjs --agent claude
node scripts/p2/p2b-vr212-procguard.mjs --agent codex
```

- **真实输出摘录**：
  1. dry-run（[p2b-vr212-job-dryrun.json](server/agents/codex/fixtures/p2b-vr212-job-dryrun.json)）：
     ```json
     {"passed":true,"stdioPure":true,"wrapperMode":"suspended-started",
      "jobKillElapsedMs":23,"jobKillResidual":0,"jobKillTrackedCount":5,
      "postKill15s_treeRemainingCount":0,"postKill15s_trackedRemainingCount":0,
      "postKill15s_setIntervalRemainingCount":0,"indexLockExists":false}
     ```
  2. Claude（[p2b-vr212-claude.jsonl](server/agents/claude/fixtures/p2b-vr212-claude.jsonl)）：
     ```text
     system_init model="workbuddy-ai/deepseek-v4.1-flash-sg" apiKeySource="ANTHROPIC_API_KEY"
     canUseTool Bash {"command":"npm test"} -> allow
     pre_kill_snapshot treeCount=5 setIntervalCount=2
       setIntervalProcs: cmd.exe inTree=false, node.exe inTree=false
     job_kill_result residual=0 trackedCount=5 elapsedMs=56
     post_kill_15s treeRemainingCount=0 trackedRemainingCount=0 setIntervalRemainingCount=0 indexLockExists=false
     ```
  3. Codex（[p2b-vr212-codex.jsonl](server/agents/codex/fixtures/p2b-vr212-codex.jsonl)，旧一轮、网关断流；新证据见上方 2026-12-09 追加）：
     ```text
     thread_start model="workbuddy-ai/deepseek-v4.1-flash-sg" modelProvider="magpie" sandbox.type="workspaceWrite"
     error {"message":"Reconnecting... waiting for network","codexErrorInfo":{"responseStreamDisconnected":...}}
     pre_kill_snapshot treeCount=2 setIntervalCount=0
     job_kill_result residual=0 trackedCount=2 elapsedMs=34
     post_kill_15s treeRemainingCount=0 trackedRemainingCount=0 setIntervalRemainingCount=0 indexLockExists=false
     summary passed=false approvalsLog=[]
     ```

- **记录项汇总**：

| 项 | dry-run | Claude | Codex |
|---|---|---|---|
| 包装形态 | `CREATE_SUSPENDED`（`mode="suspended-started"`，TCP 侧信道 `-CtrlPort`，非 `adopt`） | `CREATE_SUSPENDED`（`mode="suspended-started"`，`spawnClaudeCodeProcess` + `-CtrlPort`，非 `adopt`） | `CREATE_SUSPENDED`（`mode="suspended-started"`，TCP 侧信道 `-CtrlPort`，非 `adopt`） |
| 终止耗时（Job close） | 23ms | 56ms | 34ms |
| 残留（杀后立即） | 0 | 0 | 0 |
| 15s 残留口径 A：Job 成员集合 | 0 | 0 | 0 |
| 15s 残留口径 B：独立扫描树 / setInterval | 0 / 0 | 0 / 0 | 0 / 0 |
| `.git/index.lock` | false | false | false |
| 结论 | 机制通过 | 通过（含 caveat） | 未验证（未跑到 `npm test`） |

  - **口径 A**：杀前快照中的 Job 跟踪 PID 集合（`trackedRemaining`）。
  - **口径 B**：不依赖 Job 成员，独立用 `Win32_Process` 递归树 + `setInterval` 进程匹配扫描（`treeRemaining` / `setIntervalRemaining`）。
  - **包装形态**：Node spawn `powershell.exe` 执行 `p2b-job-host.ps1`；PowerShell 用 `Add-Type` P/Invoke `CreateProcessW(CREATE_SUSPENDED | CREATE_NO_WINDOW)`，继承 Node 的 stdin/stdout/stderr 管道，`CreateJobObject + KILL_ON_JOB_CLOSE + AssignProcessToJobObject + ResumeThread`；控制指令走 loopback TCP 侧信道，保持 stdio 纯净。
  - **打包依赖**：实验包装依赖 Windows PowerShell 5.1 与 `Add-Type`（.NET Framework 内联 C# 编译），不需要额外原生 exe。**产品交付仍按 `ARCHITECTURE.md` §7.1 的 Rust `nexus-procguard.exe`，本实验只证明机制可行，不能直接把 PowerShell 包装作为交付物。**

- **对适配器设计的影响（对照 `ARCHITECTURE.md` §7.1）**：
  - 产品约束成立：**Agent 进程必须一出生就在 Job 里**（`CREATE_SUSPENDED` 或 `PROC_THREAD_ATTRIBUTE_JOB_LIST`），**不能用 adopt**。先 spawn 后接管的竞态窗口会漏掉已派生的子进程。
  - Claude `processTreeKill` 标为 `verified (caveat: 子进程归属未经 Job 查询确认)`（零调用 `dry-run` 与 `bash.exe` 夹具已由 `QueryInformationJobObject`/`IsProcessInJob` 验证断链子进程仍在 Job 内且 `LimitFlags=0x2000` 无 breakaway，但 VR-212 Claude 当次实跑未做运行时 Job 查询）。
  - Codex `processTreeKill` 按新口径保持 `unverified`：VR-205 的 `taskkill /T /F` 路径曾通过，但产品已改为必须 Job 内出生；真实 Codex 会话因网关断流未跑到 `npm test`。
  - 在 Codex Job 路径（VR-212）复测通过前，Dispatcher 暂停向 Codex 派发**所有会执行命令的任务**（不只是可写任务；返回 `42230`）。2026-12-09 产品宿主复测已通过；P2b 预算已用完（8/8），再做真实调用需产品负责人重新批预算；S1 门禁解除待产品决策（`capabilities.json` 仍为 `unverified`，代码仍 fail-closed）。（历史记录；2026-12-09 已更新为 S1 部分解除，见下条。）Claude 不受影响。
  - **2026-12-09 更新（S1 部分解除，`1d95fc1`）**：Codex 只读 + 命令任务已放开；可写 / 需审批仍返回 `42230`，待 VR-210 托管 unelevated 验证 `worktreeCompatible`。

---

<a id="vr-213"></a>
### VR-213：Codex `turn/steer` 实测

- **结论**：**未验证**。预算已用尽（有效 `8/8`、尝试 `9`），本轮未执行 `turn/steer` 实测；能力矩阵保持 `unverified`。
- **命令**：无（未执行）。

---

## Windows 实测收尾：已知残留状态、事故复盘与产品/流程约束（2026-11-26）

### 1. 已知残留状态

1. **`.config` 已清理干净**：根目录残留继承 ACE 已清除，唯一显式 ACE（`S-1-15-3-1024-*`，位于 `.config` 根目录）完好；`magpie` 目录由外部工具 `takeown+reset` 修复，现为干净继承；`com.vortex.helper` 仅剩目录与 `exe`，Owner 为本人、继承干净，不再处理。
2. **`%USERPROFILE%` 其余 30 项 + `.gradle` 子树残留**：存在过期继承 ACE（`Everyone`/`BUILTIN\Users` 读 + `CodexSandboxUsers` Deny），**决定不修复**。理由：批量修复风险高于残留风险；本机无其他真人账户（仅 `35647` + Codex/Klaus 沙箱账户），且 Codex 沙箱账户已被 `CodexSandboxUsers` Deny 挡住。
3. **`KlausSandbox*` 账户（另一多 Agent 编程工具的沙箱账户，用户在用，属 `BUILTIN\Users`、不属 `CodexSandboxUsers`，从未登录）**：原不可读 `.claude`/`.codex`，因上述残留 `BUILTIN\Users` 继承 ACE 获得读权限。**处置**：用户已在 `.claude`、`.codex` 顶层各加一条 `KlausSandboxUsers:(OI)(CI)(RX)` Deny；已验证 `.claude\.credentials.json` 继承到 `(I)(DENY)(RX)`；`.codex\auth.json` 权限仅含本人/SYSTEM/Administrators(`F`) 与 `CodexSandboxUsers`(`RX`)，无 `BUILTIN\Users` 或 `Everyone`，Klaus 不可读。账户保持启用。

### 2. 事故复盘（11/25 `.config` 试点清空 DACL）

- **经过与两处失效**：`2026-11-25 21:59` 在 `%USERPROFILE%\.config` 试点执行 `SetAccessRuleProtection($true,$false)` 瞬时清空子树 DACL，造成两处失效：
  1. **Magpie**（承载用户与助手对话的网关）：读不到 `~\.config\magpie`，约 20 小时无法使用，导致用户无法报告故障；后由外部工具 `takeown+reset` 修复，账号数据完好。
  2. **`com.vortex.helper`**（mihomo 内核代理，WinSW 注册的独立服务，**非 SakuraCat 组件**）：自 `11/25 22:04` 起因日志写入 `Access denied` 崩溃，循环重启 95 次至 `11/26 10:31`，期间外网不可用；后该服务被移除，用户改用 SakuraCat（`11/26 17:13` 安装服务），TUN 模式验证可上网。
- **归因更正**：SakuraCat 未受试点影响；WorkBuddy 报告中所称“SakuraCat 核心重启”系重装期间的正常行为，特此更正原归因。
- **方法教训**：`SetAccessRuleProtection($true,$false)` 会产生权限真空，且 Owner 非本人的子项无法由当前用户直接写回；**不得再用于宿主目录**。

### 3. 产品与流程约束

1. **禁止对用户目录配置 deny 路径（挂 BE-314 / BE-405）**：产品不得对 `%USERPROFILE%` 及其祖先配置 `deny` 路径。
2. **禁止强杀 Codex 沙箱 setup/ACL 写入阶段（挂 BE-310）**：Codex 沙箱 setup / ACL 写入阶段不得被 Job 强杀，避免宿主目录 ACL 半途写入或损坏。
3. **`elevated` 明确不排期**：除 ACL 副作用与本机未发现针对 `CodexSandboxOffline` 的出站阻断规则（离线账户直连成功）外，**`path deny` 超时中断会造成宿主 ACL 半途写入**，因此 `elevated` 不排期。
4. **永不触碰清单**：
   - Magpie（`~\.config\magpie`、进程、`127.0.0.1:3425`）；
   - 当前在用的代理程序（SakuraCat 及其服务）；
   - `~\.config` 下任何以系统服务身份运行的程序目录。
5. **宿主系统改动规则**：
   - 单对象改动、先出修正文件与 diff、由用户亲手执行、每步后确认对话通道可用；
   - Owner 非本人的对象先查清再动；
   - 优先“只加 Deny 不删”的增量方式。
6. **前端诚实口径（R-12 / R-13）**：对外与 UI 文案统一为 **“防误写 + 高危审批 + 进程可回收”**，不使用“沙箱隔离”“禁用外网”“零信任沙箱隔离”“纯离线工作区”等过度承诺表述。

---

### 和架构文档不一致的地方（供决策，未修改 `docs/ARCHITECTURE.md`）

1. **Windows `spawn` 目标不能是 npm shim（`codex` / `claude`）**：`ARCHITECTURE.md` §7.1 要求 `shell:false`，但 Windows 下 Node `spawn` 无法直接对 `.cmd` 使用 `shell:false`，必须解析定位到底层原生 `codex.exe` / `claude.exe`。
2. **Codex `app-server` 协议细节差异（对照 §5.2 / §5.3）**：
   - 线格式不是标准 JSON-RPC 2.0，而是**无 `"jsonrpc": "2.0"` 字段的换行分隔 JSON**。
   - 审批方法名不是 `requestApproval`，而是 `item/commandExecution/requestApproval` 与 `item/fileChange/requestApproval`。
   - `item/fileChange/requestApproval` 不含路径/diff，需按 `itemId` 关联先到的 `item/started`。
   - `availableDecisions` 中不含 `"decline"`（虽本版本实测可用），标准契约为 `"cancel"`；`id` 每连接从 `0` 起。
   - 用量通知方法名为 `thread/tokenUsage/updated`（分 `last`/`total`），本身不含模型名。
3. **Windows Codex `workspace-write` 沙箱对 `.git` 设为只读（影响 `exec` 回退与 worktree）**：Windows 下 `.git` 被 `CodexSandboxUsers` 显式 ACL `DENY` 写权限，导致 `codex exec` 连 `git add` 都会 `Permission denied`（且 `codex exec` 自身仍返回退出码 `0`）。P2b VR-210 已在真实 `git worktree` 验证：Agent 只写工作区、平台在沙箱外提交成立，`worktreeCompatible` 为 `verified (elevated, ~/.codex)`，托管目录 + `unelevated` 下为 `unverified`。
4. **Claude Agent SDK 许可与运行细节差异（对照 §5.4）**：
   - SDK 许可证为 Anthropic 专有 `All rights reserved`（非开源），且内嵌 `claude.exe` 二进制，打包分发前需法律确认或用 `pathToClaudeCodeExecutable` 指向本机 `claude.exe`。
   - 必须通过 `spawnClaudeCodeProcess` 获取 PID 并排空 `stderr`；事件流中没有任何 `pid` 字段。
   - 调用 `interrupt()` 会导致 `for await (const msg of q)` 抛出异常且退出码为 `1`，需显式归类为主动中断。
   - 用量读取必须用 `result.modelUsage` 与 `stream_event(message_delta)`；`assistant.message.usage` 在当前网关环境下全 `0`，且中断时 `result.usage` 会漏计未完成步。
5. **`taskkill /T /F` 对 Claude Code 会泄漏子进程（对照 §7.1）**：实测 `claude.exe` 通过 Git Bash 派生 `npm test` 会发生 PPID 断链，`taskkill /T /F` 与 `Win32_Process` 递归扫描均无法清除孤儿进程。**`nexus-procguard.exe`（Job Object `KILL_ON_JOB_CLOSE`）必须作为 Windows 必选前置而非可选项**。
6. **网关注入仅靠环境变量无法覆盖用户已有全局配置（对照 §5.3 / §5.4）**：若用户本机已配置 `~/.codex/config.toml` 或 `~/.claude/settings.json`，仅注 `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` 会被全局配置覆盖，必须同时隔离 `CODEX_HOME` / `CLAUDE_CONFIG_DIR`（或显式 CLI 覆写配置源）。
7. **托管 `CODEX_HOME` 不能放 `%TEMP%`（对照 §5.3）**：`%TEMP%` 下会出现 `Refusing to create helper binaries under temporary dir ...`；固定放 `%LOCALAPPDATA%`。`%TEMP%` 轮次还出现 `thread/start` 降级为 `readOnly` 的情况，不能作为可写任务环境。
8. **非 OpenAI 模型可能没有 `apply_patch`（新增适配器约束）**：模型只能发起 `commandExecution`，审批层必须支持按路径或命令白名单放行（例如仅 `npm test`），不能假设文件写入一定走 `fileChange`。VR-211 C2 的写文件失败是测试脚本只接受 `fileChange` 导致的，不是 Agent 缺陷。
9. **托管 `config.toml` 必须显式写 `[windows] sandbox`，并做 fail-closed 校验（对照 §5.3）**：适配器在 `thread/start` 后检查 `sandbox.type === "workspaceWrite"`；不满足就停止，禁止把降级后的 `readOnly` 当成可写会话。
10. **每次启动前零消耗校验模型在 `/v1/models` 中（新增运行前置）**：`aws-quick/smart` 本次在 19:00 的第 7 次尝试返回 404（当天曾下线）；模型不在列表时停止并汇报，不消耗上游调用。
11. **elevated / unelevated 边界实测（`elevated` 不排期）**：零调用 `codex sandbox` 补测证实 `unelevated` **写边界成立（含防 junction 逃逸），但读+网络边界不成立**（用户目录下 `.ssh`/`.npmrc`/`.gitconfig`/`.codex`/`.claude` 均可读，直连 TCP/HTTP 访问外网与 `127.0.0.1` 未被底层阻止，且 `unelevated` 不支持收窄读范围）；`elevated` 下本机未发现针对 `CodexSandboxOffline` 的出站阻断规则（离线账户直连成功），且 `path deny` 超时中断会造成宿主 ACL 半途写入。已在 `ARCHITECTURE.md` §15 R 项登记，默认采用 `unelevated`，`elevated` 明确不排期。
12. **Job 包装的实验形态与交付形态不同（对照 §7.1）**：本次用 PowerShell + `Add-Type` 证明 `CREATE_SUSPENDED → Assign → Resume` 可行，打包依赖 `powershell.exe` 与 .NET；产品仍应按 §7.1 交付 Rust `nexus-procguard.exe`，不能直接把实验包装打包上线。
13. **Q-G 已撤销（对照 `docs/ARCHITECTURE.md` §15 Q-G）**：范围定为“网关模式下两边均无需本地登录态”，真实用户凭据不复制。

---

## 附录：Linux 容器历史验证记录（2026-11-20，非 Windows 依据）

> **注意**：以下内容为 2026-11-20 在无桌面、无订阅凭证的云端 Linux gVisor 容器内运行 `node scripts/verify-agent-adapters.mjs` 的历史记录，**不能作为 Windows 本机适配器实现的依据**，仅作留档保留。

### 历史环境实测结果（`Linux 4.19.0-gvisor`, `Node.js v22.23.2`）

| Agent | 候选可执行文件 | 当时容器安装状态 | 版本 | 帮助线索 | 当时结论 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Codex | `codex` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| Claude Code | `claude` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| Gemini CLI | `gemini` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| Cursor | `cursor-agent / cursor` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| Antigravity | `antigravity / agy` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| Qoder | `qoder / qoder-cli` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| TRAE | `trae / trae-cli` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| Kiro | `kiro-cli / kiro` | 未安装 | - | 未在 PATH 中找到 | 未验证 |
| OpenCode | `opencode` | 未安装 | - | 未在 PATH 中找到 | 未验证 |

---

## RA-2 实测（2026-12-12）

<a id="vr-210-ra2"></a>
### VR-210 RA-2：托管 `CODEX_HOME` + `unelevated` 真实 worktree

- **变体**：`managed_unelevated`。
- **认证模式**：`gateway`；托管 home 为 `C:\Users\<REDACTED>\AppData\Local\NexusAgent\codex-home\vr210-gateway`（`%LOCALAPPDATA%` 下，已脱敏）。
- **CLI 版本**：`codex-cli 0.175.0`（fixture 的 `initialize.result.userAgent` 与 `thread.cliVersion`）。
- **沙箱**：`thread/start` 返回 `threadSandbox=workspaceWrite`，`windowsSandbox=unelevated`，`excludeTmpdirEnvVar=true`。
- **写入方式**：Agent 经 `commandExecution` 执行 `Set-Content` 写入；两次命令审批均为 `accept`，无 elevated/提权字段，也没有 `fileChange` 写入。
- **文件结果**：`a.txt` 原始字节以 `EF BB BF` 开头，内容为 UTF-8 BOM + `hello`。
- **平台提交**：平台在 Agent 结束后快照提交成功，提交 `ae85d3b5cd76de8256b96a59516a47d0253daf56`，分支 `nexus/p2b-codex`；Agent 自身仍未执行 git 命令。
- **证据**：`server/agents/codex/fixtures/p2b-vr210-codex-managed-unelevated-gateway.jsonl`。

<a id="vr-212-ra2"></a>
### VR-212 RA-2：Claude Code 产品宿主 `product-procguard`

- **宿主模式**：`product-procguard`。
- **认证模式**：`gateway`。`cli` 预检曾返回 `loggedIn=true`，但真实 SDK/headless 会话返回 `Not logged in`；诊断见 `H:/NexusAgent-wt/_logs/ra-3-claude-cli-diag.log`。三个 Anthropic 环境变量在预检与运行两侧均被清除，不是单边清理不一致。
- **实际可执行文件与版本**：`scripts/p2/claude-sdk-lab/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe`，版本 `2.1.332`。依据是脚本导入的 `@anthropic-ai/claude-agent-sdk@0.3.332` 包声明 `claudeCodeVersion=2.1.332`，且 fixture 的 `system_init.claude_code_version=2.1.332`。
- **Job 结果**：`limitFlags=0x2000`，`memberCount=10`；5 个带标记进程（`claude.exe`、`conhost.exe`、两个 `bash.exe`、`conhost.exe`）全部出现在运行时 Job 成员查询中，`rootInJob=true`。
- **终止结果**：Job 关闭后 `residual=0`；15 秒复核的 tree / tracked / identity / setInterval 残留均为 0；`.git/index.lock=false`。
- **证据**：`server/agents/claude/fixtures/p2b-vr212-claude.jsonl`。

<a id="vr-qa502-ra4"></a>
## RA-4 真实旅程 B（2026-12-12）

B1（Codex）与 B2（Claude）均在 `gateway` 模式下通过真实产品 HTTP 驱动执行旅程 B；五步结果如下：

| 步骤 | B1 Codex | B2 Claude |
|---|---|---|
| 只读任务 | 通过 | 通过 |
| 写文件任务 | 通过 | 通过 |
| 删除命令审批 | 通过，审批 `actionKind=delete` | 通过，审批 `actionKind=delete` |
| 合并写文件任务 | 通过 | 通过 |
| 存证核验 | 通过 | 通过 |

- **测试计数**：B1 与 B2 重跑均为 tests 4 / pass 4 / fail 0 / skipped 0。
- **证据目录**：B1 `C:/Users/35647/AppData/Local/nexus-p2b/qa502/2026-12-12T08-36-54-923Z-005fdb`；B2 `C:/Users/35647/AppData/Local/nexus-p2b/qa502/2026-12-12T09-04-48-126Z-977fef`。
- **关键提交**：`3d6c557` 接通 Codex `commandExecution` APPROVAL；`1a81e1a` 在 run.started 时推进任务；`0ab472b` 补删除待审批窗口断言；`8c3a6af` 提取 Claude PowerShell 命令。
- **预算**：Codex seq 17-19，Claude seq 23-25；B1 与 B2 各自执行只读、写文件、删除审批三次真实调用。
- **删除待审批窗口断言**：`0ab472b` 在审批决策前检查 `fixture-delete.txt` 仍存在。B1 证据 `evidence.jsonl:118-120`、B2 `evidence.jsonl:103-105` 均通过，删除命令未在审批决定前执行。
- **Shell 对照结论**：`8c3a6af` 将 `PowerShell` / `powershell` / `pwsh` 与 `Bash` 同归为命令工具，从 `input.command` 提取命令交给策略与审批；同语义命令的策略结论与 Bash 一致，缺失或非字符串 command 保持 fail-closed。Claude 首轮因 `PowerShell` 未映射而在删除审批步骤 2/4 失败，修复后重跑 4/4 通过。
