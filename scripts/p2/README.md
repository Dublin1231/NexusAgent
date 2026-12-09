# P2 Windows 无头驱动验证脚本说明

本目录脚本用于验证 NexusAgent 控制层在 Windows 本机无头驱动 Codex CLI 与 Claude Code 的真实能力。
所有实验均在 `%TEMP%\nexus-p2\`、`H:\nexus-p2b-clean\`、`H:\nexus-p2b-strict\` 的实验仓库内执行，**不读取凭据文件、不修改 Agent 全局配置、不使用任何 bypass 参数**。

## 脚本清单与用途

| 脚本 | 对应任务 | 用途 | 运行命令示例 |
|---|---|---|---|
| `00-env.ps1` | 第 0 步 | 盘点 Windows / Node / Git / Codex / Claude 版本与 `--help` 关键参数原文（0 模型调用） | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/p2/00-env.ps1` |
| `lib/common.mjs` | 公共库 | 解析原生 `codex.exe` / `claude.exe`（绕过 `.cmd` shim 满足 `shell:false`）、递归脱敏、初始化 `%TEMP%\nexus-p2\` 临时仓库 | 被各 `.mjs` 引用 |
| `codex-appserver.mjs` | VR-201 | `codex.exe app-server` 双向 JSON-RPC 实验（含 `--interrupt-after-delta` 中断测试），录盘至 `server/agents/codex/fixtures/` | `node scripts/p2/codex-appserver.mjs` |
| `codex-exec.mjs` | VR-201 | `codex.exe exec --json` 对照实验，录盘至 `server/agents/codex/fixtures/exec-basic.jsonl` | `node scripts/p2/codex-exec.mjs` |
| `codex-approval.mjs` | VR-202 | 在 `approvalPolicy=untrusted` + `sandbox=workspace-write` 下测试命令与文件修改审批（`allow` / `decline` / `delay60` / `filechange`） | `node scripts/p2/codex-approval.mjs --mode allow` |
| `claude-sdk-lab/` | VR-203 | 独立 npm 实验目录（未污染根目录 `package.json`），安装 `@anthropic-ai/claude-agent-sdk` | `cd scripts/p2/claude-sdk-lab && npm install` |
| `claude-sdk.mjs` | VR-203 | 验证 Claude Agent SDK：`query()`、`canUseTool`（`allow`/`deny`/`delay60`）、`spawnClaudeCodeProcess` 拿 PID、`AsyncIterable` steer、`interrupt()` | `node scripts/p2/claude-sdk.mjs --mode basic` |
| `claude-cli.mjs` | VR-203 | `claude.exe -p --output-format stream-json --input-format stream-json --verbose` 对照实验 | `node scripts/p2/claude-cli.mjs` |
| `fake-tree.mjs` | VR-205 | 假 Agent 多层进程树（`node -> cmd -> node -> ping -t`） | `node scripts/p2/fake-tree.mjs` |
| `win-taskkill-test.ps1` | VR-205 | 方法 A：对 `fake-tree.mjs` 执行 `taskkill /T /F` 并用 `Win32_Process` 递归检漏 | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/p2/win-taskkill-test.ps1` |
| `win-job-test.ps1` | VR-205 | 方法 B 原型：`CreateProcess(CREATE_SUSPENDED)` + `CreateJobObject(KILL_ON_JOB_CLOSE)` + `AssignProcessToJobObject` 验证整树回收 | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/p2/win-job-test.ps1` |
| `real-tree-kill.mjs` | VR-205 | 对运行 `npm test`（`setInterval`）的真实 Codex / Claude 进程树执行 `taskkill /T /F`，检验 15s 内残留 | `node scripts/p2/real-tree-kill.mjs --target claude` |
| `login-check.mjs` | VR-206 | 零消耗登录态三态检测（`codex login status` 与 `claude auth status`，含隔离空 home 模拟未登录） | `node scripts/p2/login-check.mjs` |
| `gateway-verify.mjs` | VR-207 | 注入子进程 `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` 经本地探针转发至 `127.0.0.1:3425` Magpie，并对照 `magpie usage --csv` | `node scripts/p2/gateway-verify.mjs` |
| `resume-verify.mjs` | VR-208 | 进程结束/强杀后，验证 Codex `thread/resume` 与 Claude SDK `resume` 是否恢复历史对话上下文 | `node scripts/p2/resume-verify.mjs` |

## P2b 脚本（2026-11-25）

| 脚本 | 对应任务 | 用途 | 运行命令示例 |
|---|---|---|---|
| `p2b-setup.mjs` | P2b 第 0 步 | 建立 clean / strict / temp 三套实验根、main worktree 与 ACL 基线快照（0 调用） | `node scripts/p2/p2b-setup.mjs --root clean` |
| `p2b-lib.mjs` | 公共库 | P2b 路径与预算、ACL 快照/差异、Git 完整性快照、Magpie usage 读取、递归脱敏（含会话日志路径与 SID 域名段） | 被各 P2b `.mjs` 引用 |
| `p2b-vr210-worktree.mjs` | VR-210 | 在真实 `git worktree` 内让 Codex / Claude 写 `a.txt`，记录平台快照提交、worktree 状态与运行前后 ACL 差异 | `node scripts/p2/p2b-vr210-worktree.mjs --root clean --agent both` |
| `p2b-vr211-gateway.mjs` | VR-211 | 托管 `CODEX_HOME`（`%LOCALAPPDATA%`）+ 显式 `[windows] sandbox` + `env_key` 假 key + `NO_PROXY`；C / C2 两版注入方案与 Claude `settingSources: []` | `node scripts/p2/p2b-vr211-gateway.mjs --phase run-c2` |
| `p2b-vr212-procguard.mjs` | VR-212 | 默认使用产品 `nexus-procguard.exe`（`CREATE_SUSPENDED → AssignProcessToJobObject → 写 job-info → ResumeThread`）；Codex 支持 `--preflight-only` 零调用预检，正式跑记录 Job 成员、终止耗时、15 秒双口径残留、`index.lock` | `node scripts/p2/p2b-vr212-procguard.mjs --agent codex --preflight-only`<br>`node scripts/p2/p2b-vr212-procguard.mjs --agent codex` |
| `p2b-job-host.ps1` | VR-212 | Job 包装器：`CreateProcessW(CREATE_SUSPENDED)` + `CreateJobObject(KILL_ON_JOB_CLOSE)`，继承 Node stdio，控制指令走 loopback TCP | 由 `p2b-vr212-procguard.mjs` 拉起 |
| `p2b-readiness.mjs` | 零调用补查 | 读取 `windowsSandbox/readiness` 与 `[windows] sandbox`，并检查模型是否在 `/v1/models` 中 | `node scripts/p2/p2b-readiness.mjs --codex-home "%LOCALAPPDATA%\nexus-p2b\codex-home-c" --gateway http://127.0.0.1:3425 --model workbuddy-ai/deepseek-v4.1-flash-sg` |
| `p2b-redteam-checks.mjs` | P2b 红队 | 验证沙箱令牌身份、Git hook 拦截（普通 vs hardened）、`.git/config` 与 hooks 的 SHA-256 完整性检测 | `node scripts/p2/p2b-redteam-checks.mjs --clean-probe` |

### VR-212 复测：先预检，再正式跑

默认宿主是产品 `tools/procguard/bin/nexus-procguard.exe`。预检只做零调用检查（config.toml 的 `base_url` 端口、`/v1/models` 含目标模型、`thread/start` 的沙箱字段、job-info 的 Job 成员与 `limitFlags`），不调用 `turn/start`，不扣调用预算：

```powershell
node scripts/p2/p2b-vr212-procguard.mjs --agent codex --preflight-only
```

预检通过后再正式复测（会消耗 1 次有效调用）：

```powershell
node scripts/p2/p2b-vr212-procguard.mjs --agent codex
```

`--mechanism-only` 只用于机制对照，会退回 PowerShell `p2b-job-host.ps1`，summary 里 `productHost=false`；正式复测不要加这个参数。
