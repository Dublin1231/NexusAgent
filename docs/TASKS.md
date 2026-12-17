# NexusAgent 后端对接任务拆分 v1.0

| 项 | 内容 |
|---|---|
| 版本 | v1.0（2026-11-25） |
| 配套 | `docs/ARCHITECTURE.md`（下称“架构”）、`docs/PRD.md`、总纲 v1 §三 |
| 目标 | 全部任务完成后：在 Windows 本机执行 `npm run dev:real`，用真实 Codex CLI / Claude Code 走通 PRD AC-29（总纲 1.6 MVP 标准），前端不再有任何 mock 数据 |

图例：**谁** C = Codex（编码）、A = AI Studio（前端微调）、Y = 你本人（Windows 实测或决策）。**规模** S ≤半天、M 1–3 天、L 约一周（粗估）。每个任务都要满足下面的通用完成标准（DoD）。

**通用 DoD**（每个任务都适用）
1. `npx tsc --noEmit` 0 错误；`npm test` 在 `better-sqlite3` 和 `node:sqlite` 两种驱动下都全绿；`npm run build` 通过；`npm run test:e2e` 通过。
2. 新接口有契约测试：成功、参数校验、鉴权、`40003`（如果涉及状态）、幂等（如果是 POST）。
3. 同步 `BACKEND_API_CONTRACT.md`、`docs/BACKEND_STATUS.md`（勾掉对应的未实现项）、`docs/FRONTEND_MOCK_GAPS.md`（勾掉对应的 mock 行）。
4. real 模式不出现演示内容（`realModeHonesty.test.ts` 加断言）。
5. 不引入未登记的依赖；新依赖写明许可证。

**通用前置条件（构建环境）**：构建和测试 Rust `nexus-procguard.exe`（`npm run build:procguard` / `npm run test:procguard`）需要 Rust stable（MSVC 工具链），本机通过 `winget install Rustlang.Rustup` 安装。

---

## 依赖总览

```
P1 清理收尾 ──┐
              ├─► P3a 基础设施（git/worktree/process/outbox/迁移）
P2 Windows 验证 ✅ + P2b 补测（Y）──┐ │
                     └─► P3b 真实适配器（Codex/Claude）◄─┘
                               │
                               ├─► P3c 编排（Dispatcher/Supervisor/策略/用量）
                               │          │
                               │          ├─► P4 Magpie 网关
                               │          └─► P5a 变更·合并·存证·待我决策·会话
                               │                     │
FE-00 拆 store ─► FE-01…FE-10（按域跟随后端接口完成） ─┴─► P5b 端到端验收 ─► P6 Electron
```

关键路径：**P2 ✅ → P2b（VR-212 Codex 已通过，预算已用完 8/8） + BE-310 Rust procguard → P3b → P3c → P5a → P5b**。P3a（除 BE-305 依赖 BE-310 外）和 FE-00 不依赖 P2，可以马上开始。**在 VR-212 Codex 通过前，暂停向 Codex 派发所有会执行命令的任务（不只是可写任务）；VR-212 Codex 已通过；S1 部分解除（1d95fc1）：Codex 只读 + 命令任务已放开；可写 / 需审批仍返回 42230，待 VR-210 托管 unelevated 验证 worktreeCompatible；P2b 预算已用完（8/8），再做真实调用需产品负责人重新批预算；Claude 不受影响**（Codex `processTreeKill` 已通过产品宿主复测；`worktreeCompatible` 的托管 unelevated 变体仍待 VR-210）。

---

## P1 清理与诚实化收尾｜C｜S

| ID | 任务 | 产出 / 文件 | 验收 |
|---|---|---|---|
| BE-101 | `.env.example` 改成 NexusAgent 变量（`NEXUS_*`），删掉 AI Studio 的变量；`NEXUS_ALLOWED_ROOTS` 在 real 模式默认取用户主目录 | `.env.example`、`server/config.ts`、`config.test.ts` | ✅ 已完成（2026-11-26）；不设 ROOTS 时可以打开主目录下的项目 |
| BE-102 | 新增 `scripts/doctor.ts` 和 `npm run doctor`：检查 Node 版本、Git ≥2.38、`codex`/`claude` 是否在 PATH 及版本、数据目录可写、端口可用 | `scripts/doctor.ts`、`package.json` | ✅ 已完成（2026-11-26）；输出就绪表，缺项给出修复建议 |
| BE-103 | `package.json` 增加 `dev:real`、`dev:fake`、`test:real-agents`；引入 `cross-env`；`name` 改成 `nexusagent-workbench` | `package.json` | ✅ 已完成（2026-11-26）；三条命令都能启动 |
| BE-103a | Agent 探测脚本在 Windows 上解析 `.cmd` 入口、`doctor` 消除 DEP0190 | `scripts/lib/resolveWindowsCommand.mjs`、`scripts/verify-agent-adapters.mjs`、`scripts/doctor.ts`、`resolveWindowsCommand.test.ts` | ✅ 已完成（2026-11-26） |
| BE-104 | `npm audit` 处理（目前 5 个，其中 1 个高危），记录无法修复的项 | `package-lock.json`、`docs/AUDIT_EXCEPTIONS.md` | ✅ 已完成（2026-11-26）；高危 0 |

依赖：无。

---

## P2 Windows 无头驱动验证（阻塞 P3b）｜Y + C｜M

C 写实验脚本，Y 在本机执行，结果写进 `AGENT_ADAPTER_VERIFICATION_REPORT.md` 的 Windows 版，并产出 `server/agents/capabilities.json` 和协议 fixture。**只读实验，不读登录文件。**

| ID | 实验 | 产出 | 验收 |
|---|---|---|---|
| VR-201 | Codex `app-server`：`initialize`/`thread/start`/`turn/start`，录下全部事件类型样例；对照用 `codex exec --json` 再录一份 | `server/agents/codex/fixtures/*.jsonl` | 每种事件至少 1 个样例 |
| VR-202 | Codex 审批：触发 `requestApproval`，分别回 accept/decline，观察 Agent 的行为 | 报告节 + fixture | 标“已验证 + 命令 + 输出”或“未验证” |
| VR-203 | Claude Agent SDK：`query()` + `canUseTool` 挂起 60 秒后再回 allow/deny；`interrupt()`；拿子进程 pid 的方法；对照 `claude -p --output-format stream-json` | `server/agents/claude/fixtures/*.jsonl` | 同上 |
| VR-204 | 用量字段：两者 token 用量出现在哪些事件里、字段名、是否累计值 | 报告节 | 列出字段路径 |
| VR-205 | 进程树终止：Agent 运行 `npm test` 这类会派生子进程的命令时，`taskkill /T /F` 是否有残留；Job Object 包装器原型（`nexus-procguard`）是否可行 | 报告节 + 原型 | 15 秒内 0 残留 |
| VR-206 | 登录态检测：`codex login status`、`claude` 零消耗探测命令；未登录时的输出 | 报告节 | 三态可区分，或标“unknown” |
| VR-207 | 经网关：env 注入 `OPENAI_BASE_URL`/`ANTHROPIC_BASE_URL` 后，app-server / SDK 模式是否生效（之前只验证过 CLI） | 报告节 | 是/否 |
| VR-208 | 会话续接：`thread/resume`、SDK `resume` 在进程被杀后能否续上 | 报告节 | 决定 S-13 是否进 MVP。**结果（2026-11-25）：两边都已验证，S-13 进入 MVP** |
| VR-209 | 汇总 `capabilities.json`（每项 verified/unverified + 证据锚点） | `server/agents/capabilities.json` | 由报告生成，字段齐全；**新增三项：`supportsNativeResume`、`approvalCallbacksAreLiveOnly`、`enforcement`（`native`/`client-boundary`）**（参照 `T3CODE_REFERENCE.md` §5.5） |

依赖：无。**这是目前最关键的一步。**如果 VR-201/203 的首选路径不可用，按架构 §5.3/§5.4 切到回退方案，并在 `capabilities.json` 里把 `approvalControl` 标为未验证。

**P2 结果（2026-11-25 已完成）**：真实调用 20/20。首选协议（Codex app-server、Claude Agent SDK）都可用，协议细节已写入架构 §5.2～§5.4、§7.1、§8.1。剩下 4 类未验证项转到 P2b。

---

## P2b Windows 补测（阻塞 Codex 命令执行任务）｜Y + C｜S

提示词见 `docs/P2B_WINDOWS_SUPPLEMENT_PROMPT.md`。本轮有效调用 `8/8`（尝试 `9`，`aws-quick/smart` 404 不计），**P2b 预算已用完（8/8）；VR-212 Codex 已通过，再做真实调用需产品负责人重新批预算**。

| ID | 实验 | 验收 / 当前结果（2026-11-25） | 阻塞 |
|---|---|---|---|
| VR-210 | worktree 兼容：在 `git worktree add` 出来的目录里，Codex（app-server，`workspace-write`）和 Claude（SDK）各改一个文件；然后由沙箱外的平台进程 `git add/commit`；检查 ACL、`git worktree remove` | **Claude：`verified`**；**Codex：拆分为 `verified (elevated, ~/.codex)` 与托管目录 + `unelevated` 下 `unverified`**。“Agent 只写、平台提交”成立；另证实 `icacls /remove:g *SID` 对无映射能力 SID 固定返回 `exit=1332` 无法清理 | 托管+unelevated worktree 写仍待 Codex 路径闭环；Claude 不受阻 |
| VR-211 | 网关隔离 + 沙箱边界：Codex 隔离 `CODEX_HOME`（固定 `%LOCALAPPDATA%`）+ `[windows] sandbox = "unelevated"`；Claude `settingSources: []` + 假 key | **两边 `customGateway = verified`（Q-G 撤销：网关模式下两边均无需本地登录态）**；零调用 `codex sandbox` 补测确认 `unelevated` 外部写入被拒边界成立。默认 `sandbox = "unelevated"`，**`elevated` 不排期（`path deny` 超时中断会造成宿主 ACL 半途写入）** | 已解除（AC-24） |
| VR-212 | procguard 原型接入真实 Agent：用 `CREATE_SUSPENDED` Job 包住真实 `claude.exe` 和 `codex.exe`，各跑一次 `npm test` 类任务后终止 | **`dry-run`（23ms）与 `Claude`（56ms）均已实测 `CREATE_SUSPENDED`（非 `adopt`），Claude `processTreeKill = verified (caveat: 子进程归属未经 Job 查询确认)`**（另零调用 `dry-run` 与 `bash.exe` 夹具已由 `QueryInformationJobObject`/`IsProcessInJob` 证实 `LimitFlags=0x2000` 无 breakaway 且断链子进程仍在 Job 内）；**Codex：processTreeKill = verified（2026-12-09，产品 nexus-procguard.exe，main 0ccadc1）**——codex 40004 与 node 39640/13788 均在 `memberPids`（seq=21），7 个成员无 breakaway，关闭 Job 650ms 后残留 0，未断流；证据文件 `p2b-vr212-codex.product-procguard.jsonl`，`p2b-vr212-codex.jsonl` 保留为旧一轮（网关断流）的非协议样本供测试使用；P2b 预算已用完（8/8），再做真实调用需产品负责人重新批预算 | 通过前暂停向 Codex 派发**所有会执行命令的任务**；VR-212 Codex 已通过；S1 部分解除（1d95fc1）：Codex 只读 + 命令任务已放开；可写 / 需审批仍返回 42230，待 VR-210 托管 unelevated 验证 worktreeCompatible；Claude 不受影响 |
| VR-213 | Codex `turn/steer`（可选）：运行中插入一条消息 | `unverified`（预算用尽未执行） | 不阻塞（FR-CHAT-06 有降级） |

---

## P3a 基础设施（可与 P2 并行）｜C｜L

| ID | 任务 | 产出 / 文件 | 验收 | 依赖 |
|---|---|---|---|---|
| BE-301 | 迁移 005–009（架构 §4.2；006 增加 `approval_mode`，009 重建 evidence 表、新增“审批记录”类型）：worktrees、changes、merges、goal_messages 卡片字段、notifications、approvals 运行关联、usage/pricing、run_steps、app_state、projects/evidence 字段；先比对现有列 | `server/db/migrations/005…009.sql`、`migrate.test.ts` | ✅ 已完成（2026-11-26）；两种驱动迁移通过；对已有库升级不丢数据 | — |
| BE-302 | Outbox：状态事件和 `sse_log` 在同一事务写入，提交后发布，启动时补发 `published=0` 的行 | `server/events/outbox.ts`、`server/db/migrations/010_outbox.sql`、改 `eventHub.ts`/`app.ts`/`migrate.test.ts` | ✅ 已完成（2026-11-27）；双驱动 220 tests（含 `outbox.test.ts` T1–T7 与 009→010 共 16 条）全过，事务内无 I/O；**备注**：完整接入 `ReconcileService` 并传入 `cancelProcessBound` 已由 BE-307 接入 ReconcileService | 301 |
| BE-303 | GitService：spawn 封装（`-c core.longpaths=true`、无交互）、isRepo/branch/head/dirty/resolveBaseRef/diffSummary/diffFile/log/mergeTree；启动时检测 Git 版本 | `server/git/*`、`server/test/git.test.ts`（临时仓库） | ✅ 已完成（2026-11-26）；对临时仓库所有方法有测试；输出和 `git diff --numstat` 一致 | — |
| BE-304 | WorktreeService：命名、路径、创建、复用、刷新、删除预检、删除（重试 + 原生删除 + prune，**回收前/后衔接 BE-310b 能力 SID ACL 清理**）、启动恢复、孤儿识别、自动清理 | `server/worktree/*`、`server/git/*`（扩展 worktree 原语）、改 `stateEvents.ts`/`eventHub.ts`/`app.ts`/`server.ts`、`worktree.test.ts` | ✅ 已完成（2026-11-27）；双驱动 252 tests（含 `worktree.test.ts` W1–W12 与 `git.test.ts` 新增原语）全过；`§6.1` 全行覆盖，创建失败清理半成品且绝不退回主检出；`40920` 区分 `dirty`/`unmerged_commits` | 301、303、310b |
| BE-305 | ProcessManager：统一 spawn（白名单 env、`windowsHide`、`shell:false`）、**原生可执行文件解析**（`.cmd` shim → `codex.exe`/`claude.exe`，失败不回退 `shell:true`）、pid 落盘、进程树终止（Windows 强制走 BE-310 的 Rust `nexus-procguard.exe`，**禁止 `adopt`**；taskkill + CIM 复核只用于开发期；POSIX 进程组）、优雅停止流程；沙箱残留能力 SID 不得用 `icacls /remove:g *SID` 清理 | `server/process/*`、`server/test/process.test.ts`（`server/test/fixtures/*` 派生子/孙及 PPID 断链假 Agent） | ✅ 已完成（2026-11-27）；Windows 本机 P1–P8 双驱动全过（CIM 复核 0 残留），P9（POSIX 进程组）在 Windows 标 skip 待 CI POSIX；**备注**：`reconcilePidRecords` 与 `runs.pid` 集成测试已由 BE-307 完成；`nexus-procguard.exe` 暂无优雅关 Job 控制通道，强杀 `guardPid` 会绕过 `--setup-grace-ms`（如需补通道归 `BE-310`）；`windowsProcess.ts` 的 `collectProcessTreePids` 目前只按 PPID 递归、未校验 `createdAt >= parent.createdAt`，生产侧待修；测试侧已由 BE-P2ID（`e6555d1`）、FIX-S2（`2ef4f3a`）改为按身份判定；生产侧 15 处待单独开后端单；Windows PID 复用到曾作为长驻进程（如 msedge）父进程的 PID 时，会误报 `AgentProcessTreeLeakError`，属既有代码问题，本次未触发、未改动 | 310 |
| BE-306 | 超时与心跳计时器：分级超时、扣除“待人工干预”时长、`last_output_at` 更新、无输出提示事件 | `server/process/timeouts.ts`、`server/test/timeouts.test.ts` | ✅ 已完成（2026-11-28）；假时钟覆盖 chat/coding/long、暂停扣除、turn 结束停表（收尾不计入，依据 T3 文档）与无输出提示；双驱动 328 tests 全过 | 305 |
| BE-307 | ReconcileService：启动时按架构 §7.3 六步恢复，在监听端口之前执行（接入 `BE-305` `reconcilePidRecords` 与 `BE-302` `outbox.recover({ cancelProcessBound })`） | `server/services/reconcileService.ts`、`server.ts`、`server/db/migrations/011_reconcile_runs.sql`、`server/startup.ts`、`server/worktree/scheduler.ts` | ✅ 已完成（2026-11-27）；双驱动 275 tests（273 pass / 2 skipped）全过，含迁移 `011_reconcile_runs.sql`、§7.3 六步恢复（仅第 1/2 步 fail-closed，第 4/5/6 步降级告警）、`WorktreeRemovalScheduler` 后台退避重试、S-13 `hasResumableInterruptedRun` 判定与 `runs.pid` 写库集成测试 | 302、304、305 |
| BE-308 | 日志：`redact()`、按天滚动的 JSON 日志、运行原始输出落盘 `runs/<runId>/` | `server/logging.ts`、`server/test/logging.test.ts` | ✅ 已完成（2026-11-28）；redact 规则表打码（`sk-xxx` 等）、按天滚动 JSON 日志与 `runs/<runId>` 输出落盘防穿越验证通过；双驱动 328 tests 全过 | — |
| BE-309 | 适配器接口改为 Adapter + Session（架构 §5.1），扩展事件类型（`item.started/completed`、`permission.*`、`usage.delta`）；FakeAgentAdapter 跟着改，并新增脚本：审批请求、用量、长时间无输出、非 0 退出、需强杀 | `server/agents/types.ts`、`server/agents/runEventValidator.ts`、`server/agents/fakeAgentAdapter.ts`、`server/test/adapterSession.test.ts`（调用方最小迁移：`server/services/runService.ts`、`server/test/units.test.ts`） | ✅ 已完成（2026-11-28）；现有测试与五个新脚本测试全过，双驱动 328 tests 全过 | — |
| BE-310 | **procguard（Windows 必选前置，P2/P2b 已定交付形态）**：**交付形态为独立 Rust `nexus-procguard.exe`**（`scripts/p2/p2b-job-host.ps1` PowerShell 版本仅作机制验证，不得交付）；**Agent 进程出生即在 Job 内**（`CREATE_SUSPENDED` → `CreateJobObject(KILL_ON_JOB_CLOSE)` → `AssignProcessToJobObject` → `ResumeThread`，或 `PROC_THREAD_ATTRIBUTE_JOB_LIST`），**禁止 `adopt`**；**Codex 沙箱 setup / ACL 写入阶段不得被 Job 强杀**；检测后端父进程存活并继承 stdio；提供给 BE-305 调用，Claude 经 `spawnClaudeCodeProcess` 接入 | `tools/procguard/*`（Rust crate）、预构建/构建脚本 | **分两段关单（2026-11-26 定）。第一段（W1）已完成（2026-11-26）**：不含/不提供 `adopt` 模式；复用 `scripts/p2/win-job-test.ps1` 断链进程树场景 0 残留；**保证 Codex 沙箱 setup/ACL 写入阶段不被 Job 强杀**；**运行时 `QueryInformationJobObject` 校验全部子进程在 Job 内（且无 `BREAKAWAY_OK`/`SILENT_BREAKAWAY_OK`）**。**第二段（W2，VR-212 复测）仍待 W2 完成**：真实 Claude 接入通过后去掉 `Claude processTreeKill` 的 caveat；VR-212 Claude & Codex（1 次复测）均通过；**备注**：`BE-305` 已确认当前 `nexus-procguard.exe` 无“优雅关 Job”通道（直接 `TerminateProcess` 会绕过 `--setup-grace-ms`），若需在强杀时保留 setup 宽限需后续在此补控制通道；**（2026-11-28 追加）补齐 `nexus-procguard.exe` 运行时 `JobObjectBasicProcessIdList` 查询接口后，去除 BE-316 的 `processTreeKill` caveat** | — |
| BE-310b | **Windows 能力 SID ACL 清理（挂载到卸载 / 回收流程）**：针对无 LSA 映射、导致 `icacls /remove:g *SID` 报 `1332` 的沙箱能力 SID，通过 Win32 ACL API（按二进制 SID 移除 `AccessRule`）实现安全清理；步骤：**① 先备份目标路径 SDDL → ② 只删产品自己添加的沙箱 SID ACE（不动基线已有 ACE）→ ③ 删后重新读取 DACL 校验 0 残留**；清理范围包含 worktree、托管目录及 **`%TEMP%`**（兜底未排除或历史残留情况）；挂载到 BE-304 worktree 回收与 APP-604 卸载流程 | `server/process/aclCleanup.ts`、`server/process/win32Acl.ps1`、`scripts/acl-cleanup-uninstall.ps1`、`server/test/aclCleanup.test.ts` | ✅ 已完成（2026-11-26）；单测/本机集成测试：对含无映射能力 SID 的测试目录与 `%TEMP%` 探测目录备份 SDDL → 按 SID 移除 → 校验该 ACE 消失且基线 ACE 与原权限未损 | — |
| BE-308b | `stateEvents.ts` 的 `redactPayload`/`redactText` 改为复用 `server/logging.ts` 的 `redact()`/`redactText()`（修 `sk-` 短 key 漏打码、Error/循环引用不处理） | `server/events/stateEvents.ts`、`server/test/stateEventsRedact.test.ts`、`server/test/migrate.test.ts`（同步新打码格式） | ✅ 已完成（2026-11-28）；复用 `server/logging.ts` 的 `redact()`/`redactText()` 并补齐短 key/Error/循环引用单测，双驱动 349 tests（347 pass / 2 skipped）全过；**备注**：stateEvents 占位符从 `[REDACTED]` 改为 `sk-****`/`****` 前缀格式，历史存证正文不可变仍自洽；客户端 `clientHash` 需按新 `redactText` 计算，FE-07 接入 BE-503 时扫一遍 `[REDACTED]` 字面量 | 308 |
| QA-W2a | 测试稳定性：procguard 写 job-info 改为「写临时文件 + 原子改名」（修 P8 读到半截 JSON）；`reconcile.test.ts` R1 去掉对固定 `stepDelayMs` 的时间依赖；不允许用读侧重试掩盖 | `tools/procguard/src/main.rs`、`server/test/reconcile.test.ts` | ✅ 已完成（2026-11-28）；job-info 原子写（临时文件+改名）、R1 去时间依赖，消除 P8/R1 竞态，读侧无重试；procguard 单测/集成测试与双驱动 349 tests（347 pass / 2 skipped）全过 | 305、307、310 |
| BE-310c | BE-310c（分支 `feat/be-310b-job-members`，合入 `4ab766c`；历史上误称 310b）：procguard job-info 运行期刷新 Job 成员 PID（`--job-info-interval-ms`，默认 0 时不变），processManager 保留 job-info 并提供 `readJobMembers`（源分支 @ `6401113`）。BE-310 第二段：Codex 一半已满足（2026-12-09 产品宿主 + Job 成员查询复测通过）；Claude 一半仍缺产品宿主复测，第二段暂不关闭；Codex 命令类任务已放开（1d95fc1） | ✅ 已完成（4ab766c） | 遗留：轮询（1000ms）会漏掉短命进程；`process-jobs/` 在自然退出和崩溃后都会残留，清理责任未定；`refreshFailures` 已在 VR-212 脚本单补上（`7d725b7`）；`updatedAt` 是毫秒级 epoch 数字；`thread::spawn` 失败时会泄漏句柄；~~P2 的断链断言对时序敏感，建议改成有界轮询~~；FIX-S2（`2ef4f3a`）改为按父子 `createdAt` 判定断链，未采用有界轮询 | — |
| BE-PID-PROD | **生产侧进程身份校验**：整改 `processManager.ts`、`codexAdapter.ts`、`claudeAdapter.ts` 中共 15 处只用 PID 号判断进程存活的 `isPidAlive` / `isPidAliveFn` 调用点，避免 PID 复用时误报泄漏或误杀 | `processManager.ts`、`codexAdapter.ts`、`claudeAdapter.ts` | BE-PID-PROD-a ✅ 已交付（2026-12-13，RC-1-B 合入 `merge/rc-1`）：Windows 终止与判活按 pid + createdAt 身份校验，POSIX 保持原语义；`server/test/processIdentity.test.ts`、`server/test/process.test.ts` 覆盖。<br>BE-PID-PROD-b ✅ 已交付（2026-12-13，RD-1-A 合入 `merge/rd-1`，提交 `0edf0a8`）：① `PidRecord` 声明可选 `guardCreatedAt`；② 旧记录缺 `guardCreatedAt` 时不按裸 PID 终止 guard，改为终止已校验的 root、由 Job 关闭收尾；③ Windows 下身份集合为空时 `stop()` 先等 child close（有界 `graceMs`，超时 fail-closed）再返回；④ capture 异常路径由 `server/test/process.test.ts`、`server/test/processIdentity.test.ts` 覆盖；⑤ 拿不到 CIM 快照时 `startedAt=null` + `identityUnknown`，reconcile 标 `leftover` 保留记录待人工确认，不再伪造 `now()`；⑥ CIM 读取改为 250ms 最小间隔 + 廉价 `isPidAlive` 预检 + 同一轮共用快照。RC-2 fix1 的 R4 实际耗时 2711087ms 已证实是 S3 睡眠所致（`rc-2-fix2-evidence.log`），不是代码回归 | BE-P2ID、FIX-S2、RC-2 fix2 |

---

## P3b 真实适配器｜C｜L

| ID | 任务 | 产出 / 文件 | 验收 | 依赖 |
|---|---|---|---|---|
| BE-311 | AdapterRegistry + 能力门禁：读 `capabilities.json`，`NEXUS_ADAPTER=auto/codex-cli/claude-code` 生效；放开 config 里的限制 | `server/agents/registry.ts`、`server/agents/capabilities.json`、`server/config.ts`、`server/worktree/worktreeService.ts`、`server/test/registry.test.ts`、`server/test/config.test.ts`、`server/test/worktree.test.ts` | ✅ 已完成（2026-11-28）；未验证能力在 API 里如实标注；**`enforcement` 未声明的一律按 `client-boundary` 处理**；`capabilities.json` 补齐 `supportsNativeResume` 等三字段后已将 `WorktreeService.loadDefaultResumeChecker` 收紧为严格要求 `supportsNativeResume === true`；双驱动 349 tests（347 pass / 2 skipped）全过；**备注**：`enforcement` 两家暂按 `client-boundary` 填（Codex 读边界/网络边界不成立，仅写边界成立；`elevated` 不排期），待 BE-314 实测后再评估 `native` | 304、309、VR-209 |
| BE-312 | detect：which/where + `--version` + 登录态探测，10 秒超时，并发检测；`GET /api/v1/agents/detect`、`/agents/:id/capabilities` | `server/agents/detect.ts`、`server/routes/agentRoutes.ts`、`server/app.ts`（挂路由）、`server/test/detect.test.ts`、`server/test/agentRoutes.test.ts` | ✅ 已完成（2026-11-28）；which/where + `--version` + 登录态三态探测（10 秒超时并发检测），不读任何登录文件（测试断言未访问凭据路径）；`GET /api/v1/agents/detect` 与 `/agents/:id/capabilities` 路由全过，双驱动 349 tests（347 pass / 2 skipped）全过；**备注**：依赖 BE-311 的 registry | 311、VR-206 |
| BE-313 | Codex 协议解码器（app-server 首选、exec-json 回退）：用 VR-201 的 fixture 回放，归一化成平台事件 | `server/agents/codex/codexProtocol.ts`、`server/agents/codex/codexProtocolTypes.ts`、`server/agents/codex/appServerProtocol.ts`、`server/agents/codex/execJsonProtocol.ts`、`server/test/codexProtocol.test.ts` | ✅ 已完成（2026-11-28）；fixture 回放测试 100% 覆盖已录事件（app-server + exec-json），双驱动 372 tests（370 pass / 2 skipped）全过；**备注**：`turn.status` 的 `interrupted` 场景目前通过 `{status: 'failed', outcome: 'interrupted'}` 表达，不在枚举里新增值；下游消费方（尤其 BE-324）必须读 `outcome` 字段才能分清“中断”和“真失败”，不能只看 `status` | VR-201/202/204 |
| BE-314 | CodexCliAdapter：会话生命周期、审批回传（**支持 `commandExecution` 白名单审批，不假设写入一定走 `fileChange`**）、steer、stop（协议取消 + 经 BE-310 Rust `nexus-procguard.exe` 出生即入 Job，禁止 `adopt`）、env 注入（**托管 `CODEX_HOME` 固定 `%LOCALAPPDATA%`**，禁止 `%TEMP%`；**托管 `config.toml` 显式 `[windows] sandbox = "unelevated"` 与 `[sandbox_workspace_write] exclude_tmpdir_env_var = true`**，**`elevated` 不排期（`path deny` 超时中断会造成宿主 ACL 半途写入），且不得对 `%USERPROFILE%` 及其祖先配置 `deny` 路径**；**`thread/start` 后校验 `sandbox.type === "workspaceWrite"` 与 `sandbox.excludeTmpdirEnvVar === true`，不符 fail closed**；**启动前零消耗校验模型在 `/v1/models`**；网关模式免本地登录态）、续接 | `server/agents/codex/codexAdapter.ts`、`server/test/codexAdapter.test.ts`、`server/test/codexAdapter.real.test.ts` | **✅ 已完成（2026-11-28）**：单测 8 + real 2（默认 skip，门禁 `NEXUS_REAL_AGENT_TESTS=1`）；**S1 门禁下真实测试限只读探测与单纯写文件两类，VR-212 Codex 通过前不放开一般命令执行**（2026-12-09 更新：S1 部分解除，Codex 只读 + 命令任务已放开，`1d95fc1`；可写仍待 VR-210）。单测覆盖 `sandbox.type`/`excludeTmpdirEnvVar` 不符 fail closed、`/v1/models` 缺失拦截、`commandExecution` 白名单审批、`CODEX_HOME` 路径校验与**禁止配置 `%USERPROFILE%` 及其祖先 `deny` 路径**；`test:real-agents`：只读与写文件（VR-212 Codex 通过后开放命令执行任务） | 313、305、310；命令执行任务需 VR-212 Codex 通过 |
| BE-315 | Claude 协议/驱动：Agent SDK（首选）+ stream-json（回退）；`canUseTool` 挂起、interrupt、拿 pid | `server/agents/claude/claudeProtocol.ts`、`server/agents/claude/claudeProtocolTypes.ts`、`server/agents/claude/agentSdkProtocol.ts`、`server/agents/claude/streamJsonProtocol.ts`、`server/test/claudeProtocol.test.ts` | 协议解码层已完成（2026-11-28）：`server/agents/claude/claudeProtocol.ts`、`claudeProtocolTypes.ts`、`agentSdkProtocol.ts`、`streamJsonProtocol.ts`、`server/test/claudeProtocol.test.ts`；真实进程拉起与 `canUseTool` 运行时挂起已随 BE-316 落地（2026-11-28）；`test:real-agents` 真实测试待 S6 门禁放开后验收 | VR-203/204 |
| BE-316 | ClaudeCodeAdapter：同 314；`spawnClaudeCodeProcess` 经 Rust `nexus-procguard.exe`（出生即入 Job，禁止 `adopt`）拉起原生 `claude.exe`；网关模式用 `settingSources: []` + 假 key（免本地登录态）+ 启动前零消耗校验模型在 `/v1/models` | `server/agents/claude/claudeAdapter.ts`、`server/test/claudeAdapter.test.ts`、`server/test/claudeAdapter.real.test.ts` | **✅ 已完成（2026-11-28）**：单测 7 + real 3（默认 skip，门禁 `NEXUS_REAL_AGENT_TESTS=1`）。同 314；`interrupt()` 抛错归类为用户终止；用量按架构 §8.1 口径；VR-210/211/212 已通过，不受 Codex 阻塞。<br>- **重要备注**：当前**未真正引入 `@anthropic-ai/claude-agent-sdk`**，走的是原生 `claude.exe` + 双向 stream-json 等价协议驱动，非 SDK `query()` 路径；SDK 钩子位置已预留，待许可确认后切换。<br>- **processTreeKill caveat 未能去除（2026-11-28）**：接口已提供（BE-310c），尚未用于真实 Codex 复测——`readJobMembers` 已能读取 Job 成员 PID；Codex 已用产品宿主 + Job 成员查询验证（2026-12-09），Codex 命令类任务已放开（1d95fc1），Claude 的 caveat 仍在，未用产品宿主复测；去除 caveat 仍以 BE-310 第二段关单为准 | 315、305、310 |

---

## P3c 编排与计量｜C｜L

| ID | 任务 | 产出 / 文件 | 验收 | 依赖 |
|---|---|---|---|---|
| BE-321 | PolicyEngine：DENY / APPROVAL / SENSITIVE / ALLOW 规则表（架构 §5.5），规则是数据，用户不能降级高危；**支持 `commandExecution` 按路径与命令白名单审批（不假设写入一定走 `fileChange`）**；权限模式 `on_request` / `full_access`：完全访问下 SENSITIVE 自动放行并留痕，APPROVAL 仍需审批 | `server/orchestrator/policyEngine.ts`、`server/orchestrator/policyRules.ts`、`server/test/policy.test.ts` | ✅ 已完成（2026-11-28）；每条规则正反例、Windows/POSIX `commandExecution` 路径与命令白名单审批（fail-closed）、`full_access` 下四类高危仍审批与覆盖只升不降验证通过；双驱动 328 tests 全过 | — |
| BE-322 | PromptBuilder：平台规则模板 + 任务规格 + 退回意见 + 前序任务摘要 | `server/orchestrator/promptBuilder.ts`、`server/orchestrator/promptTemplates.ts`、`server/test/promptBuilder.test.ts`、`server/test/__snapshots__/promptBuilder/*.snap.txt` | ✅ 已完成（2026-11-28）；平台规则模板、防注入定界、截断不切代理对与输出确定性快照测试全过；双驱动 328 tests 全过 | — |
| BE-323 | RunEventSink：AgentEvent → `run_events`、`run_steps` 投影、`run.step/run.log/run.usage` 事件（log 每 100ms 合并、内存环形缓冲） | `server/orchestrator/runEventSink.ts`、`server/test/runEventSink.test.ts` | ✅ 已完成（2026-11-28）；fake 脚本 1 万事件上屏延迟 ≤1 秒、环形缓冲与 100ms 日志合并验证通过，双驱动 372 tests（370 pass / 2 skipped）全过；**备注**：当前为纯内存投影模块，通过回调交付 `projectStep`/`emitLog`/`emitUsage`，不直接写 `run_events`/`run_steps` 或操作 Outbox，持久化与发布留给 BE-324 接线 | 309、302 |
| BE-324 | RunSupervisor：worktree 绑定 → createSession → 事件循环 → 权限请求走策略引擎和审批 → 超时/心跳 → 结束（自动快照提交 → 变更快照）→ 释放槽位；状态转换 `运行中⇄待人工干预` | `server/orchestrator/runSupervisor.ts`、改 `runService.ts`、`stateMachines.ts` | ✅ 324a/324b/324c 已完成（2026-11-28～11-29，已合入 main；324b: `feat/be-324b-run-lifecycle-wiring`，324c: `feat/be-324c-approval-wiring`）；fake 集成：成功 / 失败 / 超时 / 用户终止 / 审批通过 / 退回 / 拒绝七条路径，**外加「进程丢失后重启恢复」一条（副作用按 BE-302 分类处理）；`approvalCallbacksAreLiveOnly=true` 的 provider 进程一死，其审批单作废**（参照 `T3CODE_REFERENCE.md` §5.5）。**备注（迁移 011 已由 BE-307 落地，BE-324 不再新增 011）**：**同一 task 的 `ensureForTask` 必须串行（并发会撞 `worktrees.task_id` UNIQUE）**；接入可重放副作用时，复核 reconcile 第 5 步 `drainEffects()` 在 `listen` 之后才异步执行的时序；复核 `runService.execute` 中的 `!deps.adapterFactory` 保护<br>- 接线 timeouts：`turnStarted`/`turnEnded`/`pause`/`resume`/`onOutput`/`dispose` 时机见 BE-306 报告；无输出提示的 SSE 事件名待定<br>- 接线 logging：`server.ts` 根 logger、`createRunOutputSink`<br>- 接线 `PolicyEngine` + `PromptBuilder`；退回意见截断时保留最低额度<br>- `StopReason` 增加 `protocol_error`（事件校验失败不再用 `shutdown`）<br>- `permission.resolved` 的 `decision` 统一一种形态；`PermissionDecision` 为 Codex 扩展「本会话允许 / 中止 turn」（与 BE-313、BE-326 一起）<br>- 修改 `policyEngine` 必须先补正反例测试，并由审核方单独审<br>- 接线 RunEventSink：`runService.ts` 的 `handleEvent` 在哪里调用 `sink.consume()`、Express 路由怎么挂 `getLogs`、run 结束时调用 `dispose()`<br>- 接线 Codex/Claude 协议解码器到各自 Adapter（BE-314/BE-316）<br>- （2026-11-28 追加）接入 AdapterRegistry：注册 codex-cli / claude-code 两个 Adapter 到 `server/config.ts` 的 `adapterFactory`（当前 `NEXUS_ADAPTER=codex-cli/claude-code/auto` 尚未构造真实 Adapter）<br>- （2026-11-28 追加）BE-314/BE-316 各自独立实现了 procguard 调用封装，未复用 `processManager.ts`；后续评估是否下沉共享（含 BE-314 需要的 `--setup-grace-ms`/`--setup-ready-file`，当前 `processManager.ts` 未暴露）<br>- （2026-11-28 追加）【审核方补充】BE-314 `createSession` 中 `resolveNativeExecutable('codex')` 抛出的 `ExecutableResolutionError` 未映射为 `AgentAdapterError('AGENT_NOT_INSTALLED')`，原生异常直接冒到调用方（BE-316 已映射，BE-314 漏了），影响 `42210` 口径；`spawnFn` 也不在 `try` 内。开小修单，不随本批改<br>（2026-11-28 拆分）324a 已完成：adapterFactory 接 codex-cli / claude-code，auto 待 BE-325；createSession 传 workdir=项目根目录（worktree 独占目录待 324b）、permission=只读（按任务决定待 325）、approval_mode 继承 goal；start_failed 分类（AGENT_NOT_INSTALLED / AGENT_START_FAILED / ProcessTreeUnverifiedError）；StopReason 增 protocol_error；BE-314 AGENT_NOT_INSTALLED 未映射已修。goal-less 任务（goal_id 为 NULL）放行 workdir=''，有 goal 但项目目录缺失才 start_failed；Codex 运行时目录（dataDir/runtimeDir）待 324b 接 worktree 时统一定义。产出：server/agents/adapterFactory.ts、server/test/adapterFactory.test.ts、server/test/runService.test.ts、改 server/services/runService.ts、server/app.ts、server/config.ts、server/agents/types.ts、server/agents/codex/codexAdapter.ts。 | 304、306、321、323 |
| BE-325 | Dispatcher：派发前校验（git、执行者启用+登录[网关模式免本地登录]、预算、网关、**启动前零消耗校验模型在 `/v1/models`**、能力门禁 → `42210/42230`：**VR-212 Codex 通过前暂停向 Codex 派发所有会执行命令的任务，Claude 不受影响**）、槽位、队列（排位、取消、提到队首）、顺序拆分（前一个完成后派下一个） | `server/orchestrator/dispatcher.ts`、改 `slotService.ts`；`POST /goals/:id/dispatch`、`/runs/:id/cancel-queue`、`/promote` | ✅ 已完成（2026-11-29）；第 5 个运行排队且显示排位；前置任务完成后自动派发下一个；单测覆盖 Codex 命令执行任务被 42230 拦截而 Claude 正常派发、模型不在 `/v1/models` 时零消耗拦截<br>- （2026-11-28 追加）接入 AdapterRegistry：注册 codex-cli / claude-code 两个 Adapter 到 `server/config.ts` 的 `adapterFactory`（当前 `NEXUS_ADAPTER=codex-cli/claude-code/auto` 尚未构造真实 Adapter）<br>- （2026-11-28 追加）BE-314/BE-316 各自独立实现了 procguard 调用封装，未复用 `processManager.ts`；后续评估是否下沉共享（含 BE-314 需要的 `--setup-grace-ms`/`--setup-ready-file`，当前 `processManager.ts` 未暴露）<br>- （2026-11-28 追加）【审核方补充】BE-314 `createSession` 中 `resolveNativeExecutable('codex')` 抛出的 `ExecutableResolutionError` 未映射为 `AgentAdapterError('AGENT_NOT_INSTALLED')`，原生异常直接冒到调用方（BE-316 已映射，BE-314 漏了），影响 `42210` 口径；`spawnFn` 也不在 `try` 内。开小修单，不随本批改 | 324 |
| BE-333 | 派发响应返回分支名；run 事件携带 branch 与 queuePosition | 改 `server/orchestrator/dispatcher.ts`、`server/services/runService.ts`、`server/services/slotService.ts`、`server/test/dispatcher.test.ts`、`server/test/runService.test.ts`、`server/test/units.test.ts`；`DispatchResult.branch`、`run.started` payload `branch`、`run.queued`/`run.updated` payload `queuePosition` | 333a ✅ 已完成（2026-12-09 合入 main 2891264；源分支 `feat/be-dispatch-branch-queue-sse`，提交 7cead70）：`DispatchResult` / `DispatchRunItem.branch`（string \| null）；`run.queued` / `run.updated` 的 payload 带 queuePosition；`run.started` 的 payload 带 branch；SlotService 五种队列变化（入队、放行、cancel、promote、超时移除）都有回调。333b ✅ 已完成（2026-12-09 合入 main 1cdbef1；源分支 `feat/be-333b-run-read-model`，提交 2c45467）：按 OQ-07 维持「事件只通知、不带业务数据」，`RunDto` 增加计算字段 queuePosition（SlotService）与 branch（worktrees 表），bootstrap 返回活跃 runs，requeue 补发 `run.queued`，前端 `STREAM_EVENT_TYPES` 加 `run.updated`。遗留：前端 store 还没消费 `snap.runs`（留给 FE-03/FE-04）；`RealRunSnapshot` 是手写的 RunDto 镜像；requeue 幂等测试只覆盖「已结束」路径，「已在队列或正在执行」时不补发事件这条没有测到。FE-03 依赖 333b（后端部分已就绪）。 | 325；被 FE-03 依赖 |
| BE-326 | ApprovalFlow 接线：审批决策 → 回传给挂起的 hooks（allow / deny+意见 / deny+interrupt）；运行中断时待审批单的处理；USER-only 保持 | 改 `domainService.ts` 审批部分 | ✅ 已完成（2026-11-29）；AC-11/12/13 自动化<br>（2026-11-30 决策）运行类审批单（`run_id` 非空）禁止 `decision=驳回` 与重新提交，合法决策只有 `已批准`/`已拒绝`；`ApprovalDto` 暴露 `runId` 供前端隐藏重新提交按钮；`resubmitApproval` 对 `run_id` 非空的历史 `已驳回` 脏数据防御性拒绝 | 324 |
| BE-327 | UsageService + 价格表：`usage.delta` 入账（来源优先级、`price_known`、`local_day`；订阅来源只记 token、金额为 0、不参与预算判定）、`runs` 汇总字段、内置价格种子、`GET/PUT /pricing`、`GET /budget/today` | `server/services/usageService.ts`、`budgetService.ts` | ✅ 已完成（2026-12-01，`feat/be-327-usage-service`，提交 2489883，待合入 main）：`recordUsage` 已接真实调用方（`runService.emitUsage` → 写 `usage_records` 并累加 `runs` 四列，同一事务），`budgetService.recordUsage` 已迁入 `usageService` 并删除；`/budget/today` 按原文新增，复用 `budgetService.status()`（ARCHITECTURE §6 路由表亦列此项）；订阅判定改用 `AGENT_CATALOG.kind === 'subscription'` + `vendorId` 覆盖——§8.2 的“vendor_id 为空 = 订阅”因 `executors.provider_id` 是来源枚举而无法反推；**内置 6 条价格为占位值，需人工核实替换**；实现按真实列名 `local_date`（原文写 `local_day`）。**备注（W1 遗留）**：`usage_records.source` 已放宽到可写 `agent_event`。**备注（P3）**：`runService` 的 `usage_source` 由最后一次事件覆盖而非聚合，多来源 run 只保留最后来源。**备注（P2）**：厂商专属定价不可达，单开 BE-332 | 301、323 |
| BE-328 | BudgetGate 运行中闸门：80% 一次性提醒、100% 软停（Q-03 可配置）、补齐拦截入口（messages/steer） | 改 `budgetService.ts`（`checkAfterUsage`/`appendBudgetUpdated`）、`runService.ts`（`activeSessions` Map、`stopAllForBudget`） | ✅ 已完成（2026-12-04，合入 main `17ed3eb`）；AC-20/21/22 自动化见 `server/test/budgetGate.test.ts`（4 用例）。**与提示词/架构的偏离**：①去重状态实际落在 `app_state` 表（008 迁移既有表），不是提示词建议的 `settings`（`settings.set` 类型被 `BackendSettings` 锁死，加内部键会污染公开结构）；②无现成可遍历的活跃会话注册表，`runService.ts` 新增服务内 `activeSessions: Map<runId, AgentSession>`，不是全局单例；③`notifications` 表 real 模式无读取接口（bootstrap 固定 `[]`），预算提醒只走 SSE（`budget.updated`），未写入 `notifications`；④`budget.updated` 事件只带 `event_type`，无 `usedRmb/limitRmb/level` 载荷（`sse_log`/`StreamEvent` 本身不带业务 payload，与 `project.created` 等既有事件一致，前端靠重拉 `GET /budget`，非本批引入的新欠账，§3.3 事件表待标注）。<br>**遗留**：§8.3「每分钟检查跨天」未实现（仅在下次入账时重判去重键）；`messages`/`steer` real 模式尚无对应入口（只有 demo 专用路由，未改动）；`app_state.budget.notifiedLevelKey` 为内部键未对外暴露，清理需手工 | 327、325 |
| BE-329 | GoalProjector：threadStatus 自动推导、`last_activity_at` | `server/services/goalProjector.ts`、改 `domainService.ts`（任务创建/状态变更/审批创建与决策接线）、`runService.ts`（入队/开始/待人工干预/终态接线）、新增 `server/db/migrations/014_goals_thread_status_done.sql`（CHECK 扩展加 `done`，保留既有列/索引/触发器）| ✅ 已完成（2026-12-04，合入 main `8a395d2`）；优先级 running > pending_approval > done > idle，零任务不判 done，仅状态变化时递增 version 并写 `goal.updated`；`done` 已同步到类型、API 过滤白名单（`THREAD_STATUSES`）与前端状态映射；单测 + 集成 + 迁移测试覆盖，双驱动全量通过。**遗留（P2）**：升级到 014 后，存量目标的 `thread_status`/`last_activity_at` 不会自动回填，需等下一次任务/运行/审批变化才会投影到正确值；新建目标不受影响，未做一次性回填脚本。**遗留（P3）**：`decideSplit`（接受拆分/继续独立）走 `bumpGoal` 只更新 `updated_at`，未调用投影，不刷新 `last_activity_at`（不影响 `threadStatus` 正确性）| 324 |
| BE-330 | 拆分规划：`classifyGoal` 移到后端 `splitPlanner`，卡片标“规则判定”；预计用量“暂无法估算”；（可选）Agent 只读规划运行 | `server/orchestrator/splitPlanner.ts`、改 `domainService.ts`（导入来源切换，事件 payload `isDemoRule` 改为 `ruleSource`）、`dispatchPlan.ts`（`usageMultiplier` 恒为 `null`，reason 归一化）、`RouterDispatchCard.tsx`（徽标改“规则判定”，空值渲染“暂无法估算”）、`src/types/platform.ts`（`usageMultiplier: number \| null`）、新增 `server/db/migrations/015_split_suggestions_usage_multiplier_null.sql` | FR-SPLIT-01/02；✅ 已完成（2026-12-05，合入 main `c7ed28e`）；三个判断：①前端 `workbenchHelpers.ts` 的 `classifyGoal` 副本**保留**，仅作 demo 使用，函数注释标注“real 以后端为准”，`server/test/splitPlanner.test.ts` 有前后端防分叉断言；②`usageMultiplier` 持久化选**方案 A**，新增 015 迁移让该列可空，旧行假倍数（原步骤数）统一置 `NULL`，保留 `ix_split_suggestions_goal` 与其他列；③P50/P90 与可选 Agent 只读规划运行本批**未做**，符合 MVP 范围。AC-05 e2e 已从 `test.fixme` 激活为真实测试（real 模式+fake adapter+临时库），断言卡片显示“暂无法估算”且不出现“倍”。**遗留**：前端 demo-only `classifyGoal` 副本与后端规则仍是两份实现，长期应由 FE-03 删除或合并；拆分卡以外的“演示规则”文案（派发卡、独立完成提示）未动；`docs/DOMAIN_MODEL.md`、`docs/BACKEND_STATUS.md`、`docs/FRONTEND_MOCK_GAPS.md` 的 `isDemoRule` 旧描述已随本次文档对齐一并更正 | 325 |
| BE-331 | willExecuteCommand 持久化与全链路传递：`AgentTaskInput` 新增字段、`runs` 表 012 迁移、Dispatcher→RunService.start→execute→createSession 打通、requeue 不丢失、codexAdapter 门禁改用传入值 | `server/agents/types.ts`、`server/db/migrations/012_runs_will_execute_command.sql`、改 `dispatcher.ts`、`runService.ts`、`codexAdapter.ts` | ✅ 已完成（2026-11-30，合入 main `3f0c6d3`）；**编号说明**：该项历史分支名为 `feat/be-327-will-execute-command-wiring`，与本表 BE-327（UsageService）编号冲突，为避免下游按编号误派活，此处补记为 BE-331；BE-327 本体仍为 UsageService，状态见下 | 324、325 |
| BE-332 | executor→vendor 映射缺失：`pricing.vendor_id` 维度在数据模型里没有写入来源，厂商专属覆盖价在运行链路不可达（`runService` 恒传 `vendorId=null`；`executors` 表无 `vendor_id` 列）。| 新增 `server/db/migrations/013_executors_vendor_id.sql`；改 `server/services/catalogService.ts`（创建/编辑校验：仅 `provider_id='custom-api'` 可绑定 `vendorId`，须指向存在且未软删除的 `model_vendors`）、`server/orchestrator/executorResolver.ts`（`ExecutorRow` 补 `vendor_id`）、`server/services/runService.ts`（`execute()` 内 `UPDATE runs SET executor_id=... WHERE executor_id IS NULL` 补齐此前从未写入的 `runs.executor_id`，`emitUsage` 据此把 `executor.vendor_id` 传给 `usageService.recordUsage`）、`server/routes/m3Routes.ts` | ✅ 已完成（2026-12-04，合入 main `68d00c7`）；P2 已解决，端到端验证厂商专属价优先于全局价命中（见 `server/test/executorVendor.test.ts` 4 用例）。**API 契约变更**：`PATCH /executors/:id` 把 `providerId` 从 `custom-api` 改为其他值时，若未同时传 `vendorId: null` 清空绑定，返回 422（`rule=only-for-custom-api`）；调用方（含前端）切换 provider 时需显式清空 `vendorId`。**同步修正**：`docs/ARCHITECTURE.md` §8.2 末句"该映射缺口见 TASKS.md BE-332"已改为"已由 BE-332 补齐" | BE-327（2026-12-01 发现并定方向） |

P3 整体验收（总纲 P3）：用真实 Codex 在独立 worktree 完成一个小任务；强制终止后无残留进程；预算随真实用量变化。

---

## P4 Magpie 网关｜C｜M

| ID | 任务 | 产出 / 文件 | 验收 | 依赖 |
|---|---|---|---|---|
| BE-401 | Magpie 资源固定：`resources/magpie/0.1.4651/` + SHA256SUMS，启动前校验 | `server/gateway/magpieVerify.ts` | 篡改后拒绝启动<br>401a 已完成（2026-12-09，合入 main `fdbce1c`；源分支 `feat/be-401-magpie-verify`，提交 `94644ed`）：资源固定 + SHA256 校验（篡改/缺失/缺登记/多余文件均判定失败）<br>- 判断点：对「多余文件」采用严格拒绝策略<br>401b ✅ 已交付（RH-1a `2854576`，合并 `83f1e7a`）：real 段启动 `GatewayManager` 前校验资源，校验失败不拉起进程，`GET /gateway` 返回 `reasonCode`，`POST /gateway/start` 返回 422 / `42201`；当前用替身网关验证，真实 Magpie 二进制资源见 402b-2 | — |
| BE-402 | GatewayManager：空闲端口、启动、`/api/hello` 健康检查、崩溃重启、数据目录 ACL 收紧、随后端退出 | `server/gateway/magpieManager.ts` | 启停 10 次无残留<br>402a 已合入（2026-12-10，M1-1 `408c1a3`；源分支 `feat/be-402`，提交 `06e5971`）：GatewayManager 生命周期与数据目录 ACL，使用 fake ProcessManager 验证<br>402b-1 ✅ 已交付（RH-1a `2854576`，合并 `83f1e7a`）：生产接线、`:0` 动态端口、读取并校验 `gateway.json`、每次拉起生成 Admin Key 且只在内存、运行期 Admin 端点注册与就绪后待同步重试；替身网关覆盖启停 10 次无残留、崩溃重启、资源校验失败与 demo 不注册<br>**402b-2 已决（2026-12-15）**：版本固定 v0.1.4651，用官方 release 的 `magpie-cli-windows-amd64.exe`；exe 不进 git，计划在 `.gitignore` 加 `resources/magpie/*/*.exe`。由用户本机下载、用 `Get-FileHash` 核对期望值 `d100a3a5bec1ab5d5978da66193f84d04ee1396f1f2f598df7d2903129445b28`，并用 `docs/MAGPIE_EMBED_SPIKE.md` §16.2 的固定公钥对官方 `SHA256SUMS` 做 ed25519 验签，验签记录写进文档；执行方不下载、不登记哈希。仓库内 `SHA256SUMS` 只保留 Windows exe 那一行、从官方清单原样摘出（`server/gateway/magpieVerify.ts:215-223` 要求清单里每个文件都存在，否则报 `FILE_MISSING`，严格校验不改）。`resources/magpie/0.1.4651/README.md` 用 `git mv` 挪到 `resources/magpie/README.md`，并改写其中「用官方 SHA256SUMS 原始字节覆盖」「删除本 README」两句。加 `.gitignore` 规则后，干净 checkout 下 `GET /gateway` 会从 `MANIFEST_EMPTY` 变成 `FILE_MISSING`；实现时先 grep 测试与 e2e 里写死的 `MANIFEST_EMPTY`（现有命中：`server/test/be404-gatewayRoutes.test.ts:291,314,395,414`、`server/test/rh1a-gatewayWiring.test.ts:403,411,417`、`server/test/magpieVerify.test.ts:116`）。允许实跑生产 ACL（`icacls`），范围只限 NexusAgent 测试数据目录，不得涉及 `%USERPROFILE%` 及其祖先目录；不得碰承载对话通道的那个 Magpie，实测一律用新的数据目录和 `:0` 动态端口。分两段：**402b-2a 零消耗**（`MAGPIE_ADMIN_KEY`、`:0`、`gateway.json`、`/api/hello`、启停 10 次无残留、ACL 实际生效、NOTICE 第三方许可清单）；**402b-2b** 经网关真实调用模型，预算未批，不安排。「启动时是否自动拉起网关」仍待定，2a 实测后再报给用户。402b-2a 降级为「MVP-0 闭环后再做」：只有 CHAT 调研证明闭环必须走网关时才提前。当前 `SHA256SUMS` 仍为空、`GET /gateway` 为 `MANIFEST_EMPTY`，不得把替身网关结果当成真实 Magpie 已验证 | 305 |
| BE-403 | 厂商同步：`model_vendors`/`provider_secrets` 通过 Admin API 写入 Magpie；Admin Key 只在后端 | 改 `catalogService.ts`、`secretStore.ts` | AC-23：接口、日志、界面都不出现完整 Key<br>403a ✅ 已合入（2026-12-11，M1-2 `eb99710`）：厂商新建/修改/删除在事务提交后同步 Magpie，密钥随 `provider_secrets` 更新；网关失败记录待同步并在恢复后重试，接口/日志/SSE/待同步快照不出现完整 Key 或 Admin Key<br>403b ✅ 已交付（RH-1a `2854576`，合并 `83f1e7a`）：real 启动注册动态网关地址与内存 Admin Key，网关就绪后重试待同步项；替身网关验证运行期端点注册、待同步重试与 Key 脱敏。真实 Magpie 是否按该 Admin 契约工作待 402b-2 实测 | 402 |
| BE-404 | `GET /gateway`、`POST /gateway/start|stop`、`POST /model-providers/:id/test` | `gatewayRoutes.ts` | 契约测试<br>404a ✅ 已合入（2026-12-11，M1-2 `eb99710`）：`GET /gateway`、`POST /gateway/start|stop`、`POST /model-providers/:id/test` 路由与契约测试完成；fake `GatewayManager` 覆盖启停，模型连通测试覆盖协议、鉴权、超时与错误脱敏<br>404b ✅ 已交付（RH-1a `2854576`，合并 `83f1e7a`）：real 段注册真实 `GatewayManager`；`GET /gateway` 返回 `unavailable:<code>` 与 `reasonCode`（当前 `MANIFEST_EMPTY`），启停失败返回 422 / `42201`；替身网关覆盖真实路由接线，demo 不挂载网关路由 | 402 |
| BE-405 | envInjector：按执行者 × 厂商生成子进程 env 与托管配置（Codex 托管 `CODEX_HOME` 固定 `%LOCALAPPDATA%` + 显式 `[windows] sandbox = "unelevated"` + **`[sandbox_workspace_write] exclude_tmpdir_env_var = true`** + `env_key` 假 key + 清 `OPENAI_*`；**严禁对 `%USERPROFILE%` 及其祖先配置 `deny` 路径**；Claude `settingSources: []` + `ANTHROPIC_BASE_URL` + 假 key + 清 `ANTHROPIC_AUTH_TOKEN`；均设 `NO_PROXY`；**网关模式下两边均无需本地登录态**；启动前零消耗校验 `/v1/models`；**R-14：注入真实 key 时须为服务端有额度上限、可撤销的子 key**）；接入 RunSupervisor | `server/gateway/envInjector.ts` | AC-24：Codex CLI 与 Claude 经网关免本地登录态完成任务，用量记在该厂商下；单测校验托管 `CODEX_HOME` 不落入 `%TEMP%`、显式含 `exclude_tmpdir_env_var = true` 且**不得出现 `%USERPROFILE%` 或其祖先的 `deny` 路径**；**网关真实 key 须为有额度上限的子 key，文档注明不可本地保护**<br>405a ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/be-405a`，提交 `5830028`）：envInjector 纯数据生成；Codex/Claude 适配器支持显式注入，覆盖托管 `CODEX_HOME`、`config.toml`、`OPENAI_*`/`ANTHROPIC_AUTH_TOKEN` 清理、`NO_PROXY`、缺少 `LOCALAPPDATA` fail closed；P4 `kill ESRCH` 本次只做串行复跑，根因未修，归下一次进程类测试专项<br>405b-a ✅ 已交付（2026-12-15 RI 批，功能提交 `f266d7e`、合并提交 `7118cad`）：real 生产链路经 `createLiveEnvInjector` 实时读取运行中 `GatewayManager` 的 `actualPort` 注入 Codex/Claude，网关重启换端口后新运行拿新值、已启动运行不受影响；派发前置校验在网关非 running 时 fail-closed（42210 / `gateway_down`）；demo 行为不变；注入 key 不进运行快照/事件/SSE/接口/日志<br>405b-b ✅ 已交付（2026-12-15 RI 批返工，功能提交 `8c358c2`、合并提交 `9538755`）：cli 认证模式下 Codex/Claude 适配器不再调用 `envInjector.forRun`，网关未运行不影响本地登录态运行；网关模式的 fail-closed 保持不变<br>405b-c 未交付：真实 Magpie 子 key（有额度上限、可撤销）与按 `NEXUS_RUN_ID` 关联用量，契约未定义，待 402b-2 实测；当前真实资源为 `MANIFEST_EMPTY` | 402、324 |
| BE-406 | 网关用量关联（按运行 key 或时间窗口），`source=gateway` | 改 `usageService.ts` | 同一运行两个来源的偏差写入诊断<br>406a ✅ 已交付（2026-12-15 RI 批，功能提交 `82b6fb3`、合并提交 `ce50244`）：`usageService.recordGatewayRunUsage` 按 `runId` 关联 run/task/project，写 `source='gateway'`；`runService.recordGatewayUsage` 为唯一入账接缝；同一运行两来源偏差 >10% 写 `run_diagnostics` kind=`usage.gateway_deviation`；预算按 `local_date` SUM 不过滤 source，网关金额计入当日 `usedRmb`<br>406b 未交付：生产拉取触发器（Magpie 用量查询端点契约未定义，待 402b-2 实测） | 327、405 |

---

## P5a 业务闭环接口｜C｜L

| ID | 任务 | 产出 / 文件 | 验收 | 依赖 |
|---|---|---|---|---|
| BE-501 | ChangeService：运行结束快照、`GET /tasks/:id/changes`、`/changes/file`（截断/二进制）、`POST /changes/revert` | `changeService.ts`、`changeRoutes.ts` | AC-15 前半：diff 和 `git diff` 一致；**快照用临时 `GIT_INDEX_FILE` 生成，不碰用户暂存区；撤销前确认 worktree 为独占；`index.lock` 被占用时单独报错**（参照 `T3CODE_REFERENCE.md` §5.5）<br>501a 已完成（2026-12-09，合入 main `fdbce1c`；源分支 `feat/be-501-change-service`，提交 `3586c71`）：读接口 / 文件级 diff / 折叠与二进制 / index.lock 独立报错 / 临时索引撤销<br>- 遗留（归 501a）：`assertSafeRelativePath` 不做 Windows 反斜杠归一化<br>- 遗留（归 501a）：`revert-incomplete` 在 update-ref 之后抛出，抛出前没有调用 `syncWorktreeState`，head_commit 会是旧值<br>501b 已合入（2026-12-10，M1-1 `408c1a3`；源分支 `feat/be-501b`，提交 `159623d`）：临时 `GIT_INDEX_FILE` 快照、文件级摘要、预暂存文件保护、`changes` 表写入、`change.updated`、`index.lock` 失败事件；`changeRoutes` 已在 `server/app.ts` 注册<br>- 待决（归 501b）：目前只在 `succeeded` 时自动快照，与 ARCHITECTURE「运行结束快照」的写法有差异<br>- 关联遗留（归 501b）：~~BE-502 的合并状态更新还没做~~ 已由 502（M1-2，`eb99710`）补齐 | 303、324 |
| BE-502 | MergeService：预检（脏、目标分支前进、merge-tree 冲突）→ 合并审批单 → 批准后执行 `--no-ff`/squash → 冲突中止 + 三选项 → 成功后任务完成、worktree 标 merged | `mergeService.ts`、`POST /tasks/:id/merge-request`、`/merge-conflict/resolve` | AC-15、AC-16；**预检覆盖 hooks 三个来源（`.git/hooks`、husky 类转发脚本、`git config` 的 `hook.*`），读取失败按高危走审批；合并请求带派发时记录的目标分支 HEAD，执行时变了就拒绝并转冲突处理；合并前 `update-ref` 记下原 HEAD；合并后重读目标分支，确认合入才标为已合并**（参照 `T3CODE_REFERENCE.md` §5.5）<br>502 ✅ 已完成（2026-12-11，M1-2 `eb99710`）：预检、三来源 hooks、审批、`--no-ff`/squash、合并前 `update-ref`、合并后重读、任务完成与 worktree/changes 状态、冲突三选项及解除后重试均已有自动化覆盖 | 501、326 |
| BE-503 | 存证自动登记：合并 Diff、运行报告、审批记录（新增类型 `审批记录`，迁移 009）；`save-evidence`；归档/批量归档；`/content`；`/goals/:id/evidence-chain`；“存证缺失”检测 | 改 `evidenceService.ts` | AC-17、AC-18、AC-19<br>503a ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/be-503`，提交 `457f642`）：六种运行终态自动登记运行报告；合并成功后登记代码 Diff、运行报告与审批记录；迁移 017 建立来源幂等账本；哈希由服务端计算，重复事件、重启与 stop 均有测试；API 白名单已接受「审批记录」<br>503b ✅ 已完成（2026-12-11，M1-4 `b3efcc3`；源分支 `feat/be-503b`，提交 `6455f78`）：`POST /runs/:id/save-evidence`（服务端计算哈希，幂等）、单个和批量归档（只写 `archived_at`，不物理删除）、`GET /evidence/archived/list`、`/evidence/:id/content`、`/goals/:id/evidence-chain`、`/goals/:id/evidence-missing`；路由在 `server/routes/evidenceExtraRoutes.ts`，由 W 在 `server/app.ts` 的 real 段注册<br>- 现状（归 503b）：前端 FE-07 默认从普通 `GET /evidence` 列表过滤 `archivedAt`；服务端未传 `archived` 时目前返回全部（含已归档），默认是否排除已归档存证仍待决 | 502 |
| BE-504 | ConversationService：会话列表（搜索/置顶/归档）、消息分页、卡片消息由各 Flow 写入（拆分卡、派发卡、步骤摘要、审批卡、完成、错误）；`POST messages` real 实现（steer 或下一轮）；`PATCH /goals/:id` | `conversationService.ts`、`conversationRoutes.ts` | FR-CHAT-02/04/06/08<br>504a 已完成（2026-12-09，合入 main `fdbce1c`；源分支 `feat/be-504-conversation-service`，提交 `92c60d6`）：列表搜索/置顶/归档、seq 分页、白名单元数据更新<br>504b ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/be-504b`，提交 `1840214`）：六类卡片幂等投影；`POST /conversations/:id/messages` 实现运行中 steer 与下一轮降级、显式 run 不存在返回 404；`PATCH /goals/:id` 白名单更新；`conversationRoutes` 已注册；504a 的 `listGoals` N+1 已改为批量查询 | 325、329 |
| BE-505 | 目标上下文接口：`/goals/:id/context`、`/subagents`、`/search` | 同上 | FR-CHAT-07/12/17<br>505 ✅ 已完成（2026-12-11，M1-4 `b3efcc3`；源分支 `feat/be-505`，提交 `f9483d9`、`2b945f5`）：`/goals/:id/context`、`/subagents`（含用量回退）、`/search`（SQL 严格限定 `goal_id`，不读文件系统、凭据和 `file_path`）<br>- 前端接入另列（FE-03 / FE-02） | 504 |
| BE-506 | 任务补充接口：列表过滤、`/commits`、`/deliverables`、worktree 字段；只开放 取消/重试/确认验收 | 改 `domainRoutes.ts` | FR-TASK-01/05/09<br>506a ✅ 已完成（2026-12-11，M1-4 `b3efcc3`；源分支 `feat/be-506`，提交 `aabcff5`）：列表过滤（`q`、`executorId`/`ownerId`、`goalId`）、`GET /tasks/:id/commits`、`/deliverables`、worktree 字段、受限 `PATCH /tasks/:id/state`<br>506b 部分交付（M1-5 合并 `c4638c2`；源分支 `feat/be-506b`，提交 `a1d1783`，后续修复 `27cb757`、`99265af`、`88135d1`）：cancel / retry 状态机与 hook 已接通；cancel 会取消排队运行并终止活跃运行；retry 经 Dispatcher 重新派发；无目标任务 retry 返回 404 / `40400` fail-closed；deliverables 已分页；commits 收敛到 `base_commit..head_commit`，返回 `historyBounded` 与 `boundaryReason`<br>506b-close 已合入（M1-6 合并 `65c5621`；源分支 `feat/be-506b-close`，提交 `85b999d`）：移除 `domainRoutes` 注册与无调用方的 `changeTaskStatus`；旧接口返回 404 / `40400` 且 status、version 不变（`be506-task-api.test.ts:160`）；前端改走 `PATCH /tasks/:id/state`<br>506b 待决：retry 先派发、后做带 version 条件的 UPDATE，并发冲突时派发不会撤回；deliverables 对已归档项的默认过滤口径并入 BE-503b 待决 | 304、503 |
| BE-507 | InboxService（查询聚合 + 排序 + 等待时长）、`inbox.updated` 防抖；NotificationService 落库；`GET /notifications`、`read-all` 落库；S-02：阻塞解除按原因分类，涉及凭据、外网、删除的生成审批单，非高危的（例如依赖已完成）允许一键解除，**凭据类阻塞生成的审批单 `action_kind = credential`；后端在解除接口内校验 `block_kind`，非 `dependency` 一律拒绝一键解除**；S-13（VR-208 已验证，进 MVP）：可续接的中断运行列入待我决策，条件为 `session_ref` 存在、`resume=verified`、**`supportsNativeResume=true`**、原 worktree 未删除且**为该 run 独占（非独占不做文件级恢复）**，续接用 `runs.cwd`；**门禁约束：Codex 命令类任务需 VR-212 Codex 通过才可派发（阻塞解除重派发与 S-13 续接命中时返回 `42230`，Claude 不受影响）** | `inboxService.ts`、`notificationService.ts`、`inboxRoutes.ts`、`POST /tasks/:id/unblock` | AC-14；FR-INBOX-01～06；单测验证 VR-212 Codex 未通过前 Codex 命令类任务重派发/续接返回 `42230`<br>507a ✅ 已合入（2026-12-11，M1-2 `eb99710`）：Inbox 聚合/排序/等待时长、`inbox.updated` 防抖、通知落库与 read-all、S-02 分类解除、S-13 条件筛选与 `42230` 门禁、`POST /tasks/:id/unblock`<br>507b 已交付：S-13 的真实续接执行由 BE-508b（M1-4 `b3efcc3`，提交 `0a8187a`）完成，前端由 FE-06b（M1-5 `36d4548`，提交 `d7db1a7`）接入<br>- 测试稳定性（已销项）：原 `streamApi.test.ts` 的 `waitFor(length === 2)` 会被 300ms 防抖的 `inbox.updated` 干扰，`ad9fad7` 已改为按 `task.created` 的 revision 2/3 精确断言；关闭阶段 inbox 防抖与事件投影统一经 `stopRuntimeServices` 先停 inbox/投影器、最后关 db（`5e884f3`、`ad9fad7`），由 `m1-3-shutdown.test.ts` 与 `streamApi.test.ts` 覆盖 | 326 |
| BE-508 | 运行补充接口：`/runs/:id/steps`、`/logs`、`/events/:seq`、过滤、`resume`（门禁） | 改 `m3Routes.ts` | FR-RUN-01/02/10<br>508a 已合入（2026-12-10，M1-1 `408c1a3`；源分支 `feat/be-508`，提交 `5a33405`）：运行列表（分页对象）、`steps`、`logs`、单事件、排队位<br>508b ✅ 已完成（2026-12-11，M1-4 `b3efcc3`；源分支 `feat/be-508b`，提交 `0a8187a`）：`POST /runs/:id/resume`、S-13 门禁（real 注入 `assertRunResumeAllowed`，demo 和未注入时 fail-closed）、`42230` 正反测试、先排队取得槽位再建会话、`run_steps` 承载审批请求和结果以及错误步骤<br>508c 待办：真实 Codex thread / Claude session 原生续接实测（需要真实 CLI 调用；P2b 预算已用完，需产品负责人重新批预算）<br>契约变更：`GET /runs` 已改为分页对象，前端已由 FE-04a（M1-2，`eb99710`）适配 | 323 |
| BE-509 | 项目与外壳：`/projects/:id/refresh|archive`、`last_opened_at` 排序、`/app-state/:key`、bootstrap 扩充、执行者删除、`/worktrees` 和清理 | `appStateRoutes.ts`、`worktreeRoutes.ts` 等 | AC-25；FR-ONB-01/06。**备注（BE-304 遗留）**：路由层把 `WorktreePrecheckError` 映射成 HTTP 409 + `40920` + `reason`；在 `src/shared/apiContracts.ts` 补上 `40920` 和 `42230`；设置页展示 `orphanedDiskWorktrees`；保留天数做成可配置<br>509a 已合入（2026-12-10，M1-1 `408c1a3`；源分支 `feat/be-509`，提交 `d56c1e6`）：refresh/archive、按 `last_opened_at` 排序、app-state、执行者软删除、`/worktrees` 和 cleanup、`40920`、`worktreeRetentionDays`<br>509b ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/be-509b`，提交 `ca0f3fd`）：bootstrap 增加 `orphanedDiskWorktrees`/`worktreeRetentionDays`；启动自动清理按保留天数与 `40920` 严格判定并保留 S-13 可续接项；demo wrapper 转发 refresh/archive；`orphanedDiskWorktrees` 前端展示归 FE-08a<br>遗留：`be509-worktrees.test.ts:180` 偶发 `skipped`≠`removed`，失败方向安全，复跑通过；与 P4 `kill ESRCH` 一起归下一次进程类测试专项 | 304 |
| BE-510 | demo 统一：demo 模式改用 fake adapter 驱动真实接口；删除 `@google/genai`、`geminiRoutes`、`demoLegacyRoutes`、`demoStore` 中被替代的部分 | 多文件 | demo/real 走同一代码路径；依赖里没有 Gemini<br>510a 已合入（M1-6 合并 `06577b5`；源分支 `feat/be-510a`，提交 `5d9386e`）：移除 `@google/genai`、`geminiRoutes.ts`、`/api/gemini` 挂载与 `ctx.ai`，`demoLegacy` 的 AI 分支删除；前端工作流生成与对话入口如实显示未接入；验收里的「依赖里没有 Gemini」已满足<br>510b 按子单拆分（RF 批，2026-12-13/14）：<br>- 510b-1 steer 真路由 ✅ 已交付（RF-1 `eec2af1`）：`POST /api/v1/runs/:id/steer` 接 `RunService.steer`，删 legacy 回显，前端运行页 real steer 接线<br>- 510b-2 删 legacy 死路由 ✅ 已交付（RF-1 `eec2af1`）：删除 6 条死路由，`demoLegacy` 只剩 `POST /conversations/:id/messages`、`PATCH /notifications/read-all` 2 条<br>- 510b-3 demo 挂真实路由 + bootstrap 统一 + 种子补齐 ✅ 已交付（RF-2 `a3efecd`）：demo 挂载真实会话/收件箱路由与种子，bootstrap 两模式共用同一构造；`server/routes/demoLegacyRoutes.ts` 整份删除<br>- 510b-4a 前端 `dataMode` / `apiBacked` 拆分 ✅ 已交付（RF-3 `7217dbb`）：收件箱经 `apiBackedStores` / `readApiBacked()` 走 API，demo 也订阅 SSE<br>- 510b-4b ✅ 已交付（RG 批 2026-12-15，合并 `950c507`）：demo 下预算、设置、存证、收件箱、目标、运行六个 store 全部经 `apiBacked` 走同一接口（`src/stores/platformStores.ts:39-46`）；`saveRunStepAsEvidence` 成功后经 `refreshEvidenceList` 重拉存证列表。原范围：把其余 store 从 `isRealMode` 分支迁移到 `apiBacked`。已交付：六个 store 的 demo 分支统一走 API，组件门禁改用 `apiBacked` 标志。未交付/遗留：demo 下新建任务入口仍禁用；任务进度仍显示「进度未接入」；`createTaskFromInput` 没有后端接口<br>- 510b-5a ✅ 已交付（功能提交 `ea445d6`；合并提交 `16dcd4b`）：`ServerDemoStore` 死字段清理，demoStore 不再承载消费方状态<br>- 510b-5 本体 ✅ 已交付（RH-1c `d38682e`，合并 `05e5b22`）：`demoStore` 收敛为纯种子构造，不保存模块级可变状态、不提供变更方法；bootstrap 两模式统一从 DB/服务层读取<br>- 整行状态：510a 与 510b-1～5 已交付；4b 条目列出的 demo 新建任务、进度接入与 `createTaskFromInput` 仍是跨项遗留，不标整行完成<br>- 说明：Gemini CLI 作为外部 Agent 产品名保留 | 504 |

**测试稳定性（M1-3 遗留 / M1-5 收口，2026-12-11）**

- `stopRuntimeServices` 已统一关闭顺序：先停 inbox 防抖与事件投影，最后关闭数据库（`5e884f3`、`ad9fad7`，测试 `m1-3-shutdown.test.ts`）。
- SSE revision 断言已稳定：`ad9fad7` 改为按 `task.created` 的明确 revision 断言，不再等待会被 `inbox.updated` 干扰的总事件数。
- 旅程 B e2e 已修正：`2a68cdf` 覆盖刷新后派发卡恢复与派发夹具，`92eb90c` 修正元素定位、排队断言与关闭顺序；AC-06/07 已是真实用例。
- 仍未销项：BE-405a 验证中的 P4 `kill ESRCH` 只做过串行复跑，根因未修；`be509-worktrees.test.ts:180` 仍偶发 `skipped`≠`removed`。两项留到下一次进程类测试专项处理。

---

## 前端接入（随后端接口完成逐个切换）｜C + A

| ID | 任务 | 内容 | 验收 | 依赖 |
|---|---|---|---|---|
| FE-00 | 拆分 `PlatformContext`（纯重构，不改 UI） | 按域拆成 stores/hooks；统一 `sseClient`（lastEventId、退避重连、`40903` 刷新快照、按 version 去重）；`realDataApi` 按域拆文件 | ✅ 已完成（2026-11-26）；现有测试和 e2e 全绿；UI 截图对比无变化 | — |
| FE-01 | 全局 | 项目列表/刷新/归档、最近项目改用后端、引导状态改用 app-state、预算胶囊三态 + 明细、断线提示；S-07 引导第 3 步预算预填 ¥20（可改），不设上限需显式点「不设上限」 | FR-ONB、FR-BGT-02/03/06；AC-01～03<br>01a ✅ 已合入（2026-12-11，M1-2 `eb99710`）：项目列表/打开/刷新/归档走真实接口，最近项目按后端 `last_opened_at`，引导状态改 app-state，预算胶囊三态与明细、S-07 预算预填、断线提示已接入<br>01b-a ✅ 已交付（2026-12-15 RI 批，功能提交 `82af399`、合并提交 `a1e307b`）：real 下引导页接 `GET /agents/detect`，按 `loginState` 展示已登录/未登录/未知/失败，接口不可用如实提示；demo 保持 `apiBacked` 规则<br>01b-b 未交付：真实 Magpie 资源（402b-2）；其他 Provider 检测（无适配器时保持「接入方式待验证」） | BE-509、327 |
| FE-02 | 任务 | 列表/详情/提交/交付物/日志、依赖图、去掉标题匹配回退、进度改“已完成 n 步 · 用时 x” | FR-TASK 全部<br>FE-02a 已合入（M1-6 合并 `da3f044`；源分支 `feat/fe-02`，提交 `1803b4a`）：详情、commits（`historyBounded` / `boundaryReason` 文案）、交付物分页、运行日志；real 下只剩 cancel / retry / accept 三种 state 动作；40400、40900、42230 原文透传；进度改为「已完成 n 步 · 用时 x」；去掉运行日志的标题匹配回退；依赖基础分层视图<br>未交付：依赖图拓扑布局（无对应后端字段，界面如实显示「拓扑布局未接入」）；real 新建任务仍禁用；本单未新增 e2e<br>FE-02b 侦察（2026-12-15 RI-1d，只读无提交）：PRD FR-TASK-04（docs/PRD.md:305）要求「新建任务等同新建目标并派发」，而 FRONTEND_MOCK_GAPS 指向的待接线接口 `POST /tasks` 不派发，语义冲突；后端可复用 `POST /goals` + `POST /goals/:id/dispatch`（已有预检与能力门禁），无需新接口。方案 A（纯前端走 goal+dispatch，推荐）/ B（改造 `POST /tasks` 支持派发，需产品先定义任务与 goal 关系）/ C（进度后端化，ARCH:633 `progress{stepsDone,elapsedMs}`）。7 项待决见 OQ-15～OQ-21 | BE-506、508 |
| FE-03 | 对话 | 会话列表、消息分页、卡片渲染（真实 payload）、起始页提交 → goals、拆分确认 → dispatch、42210 原因 + 跳转、进行中追加消息（steer / 下一轮提示）、输入框权限模式选择器（完全访问 / 按需确认）接 `goals.approvalMode`；S-10 派发卡加一行摘要（项目、分支、执行者、权限、超时档、预算余额）；派发卡摘要行要包含「防误写 + 高危审批 + 进程可回收」完整口径（来自 FE-10 走查项）；S-14 起始页 3 个示例目标胶囊（点击只填入，不派发） | FR-CHAT、FR-SPLIT；AC-04～08<br>03a ✅ 已交付（2026-12-13，RE-2 A 提交 `3dfeab3`，合并 `ed1266a`）：输入框权限模式选择器接 `goals.approvalMode`，默认 `on_request`，非法值返回 `40002`；后端 Goal DTO 与 `PATCH /goals/:id` 白名单已加入 `approvalMode`；派发摘要显示真实权限<br>03b-a ✅ 已交付（2026-12-13，RE-2 B 提交 `0fc6f16`，合并 `0ee9724`）：目标内搜索已接入 `GoalContextPopover`（结果列表、空态、错误态、跳转目标计算）<br>03b-b 未交付：点击搜索结果打开共享右侧页需要改 `ChatModule`；加载更多需要 API 分页<br>其余已交付（M1-3 `b20845d` + M1-5 `19481ae`；源分支 `feat/fe-03`，提交 `57267e9`，修复 `2a68cdf`、`92eb90c`）：real 会话列表/消息分页/卡片 payload、起始页提交 → goals、拆分确认 → dispatch、42210 原因提示与跳转、进行中追加消息、S-10 摘要行与完整安全口径、S-14 建议胶囊；`e2e/journey-b.spec.ts` AC-06/07 已激活，覆盖刷新后派发卡恢复和排队位 | BE-504、505、325、333 |
| FE-04 | 运行 | 列表分段、步骤时间线（虚拟列表 + 展开原始事件）、只读日志流、用量来源标注、终止确认、排位/取消/提到队首、干预框按能力门禁 | FR-RUN 全部；AC-09/10<br>04a ✅ 已合入（2026-12-11，M1-2 `eb99710`）：real 运行列表/详情/分页、步骤时间线与原始事件、只读日志、用量来源、终止、排队位/取消/提到队首、steer 能力查询与门禁展示<br>04b-1 ✅ 已交付（M1-5 `3f4250d`；源分支 `feat/fe-04b`，提交 `3a43d24`）：运行步骤「保存为存证」已接 `POST /runs/:id/save-evidence`，服务端计算哈希并按幂等结果提示<br>04b-2 ✅ 已交付（RF-1 `eec2af1`）：real 运行页 steer 接 `POST /runs/:id/steer`，按 `steerCapability.loaded` / `verified` 门禁，未通过只 toast 不请求后端<br>04b 未交付：real 下发起新运行仍未接入；暂停/继续按 PRD 属 MVP 不做，RC1-A 已交付 real 下隐藏暂停控件（`e2e/real-mode-text.spec.ts:89,178`）；后端没有 `PATCH /runs/:id/state`，UI 仍提示「发起新运行 · 未接入」 | BE-508、325 |
| FE-05 | 变更与合并 | 文件列表、单文件 diff（折叠/二进制）、撤销确认、合并确认框（S-15）、冲突三选项 | FR-CHG；AC-15/16<br>05 ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/fe-05`，提交 `cf4707a`）：real 从 `GET /tasks/:id/changes` 拉取文件列表与单文件 diff，覆盖折叠、二进制、截断；撤销走应用内确认后调用 `POST /changes/revert`；合并确认框调用 `POST /tasks/:id/merge-request`；`40910/40911` 原文与 extra 保留，冲突三选项均接真实路由；`changesApi`/`mergeApi`/`fe05-changes-merge` 测试覆盖 | BE-501、502 |
| FE-06 | 审批与待我决策 | 审批卡字段齐全、退回必填、拒绝二次确认、待我决策聚合与排序、顶栏下拉（高风险只能看详情）、通知列表；S-11 高风险审批要先展开命令原文，「批准放行」才可点；S-02 涉及凭据、外网、删除的阻塞解除改走审批，只有非高危阻塞保留一键解除；**文案约束（R-13）：网络未在 OS 层拦截，S-02「外网审批」仅覆盖可识别命令，UI 文案不得表述为“隔离外网”**；S-13「被中断的运行 · 继续」入口（按能力门禁显示：**`supportsNativeResume=true` 且 VR-208 实测通过才显示**）；**Codex 命令类任务需 VR-212 Codex 通过才可派发**（门禁禁用重派发/继续按钮并处理 `42230` 提示文案：“Codex 进程树隔离尚未验证通过，暂不可派发命令类任务（42230），请改用 Claude Code 或等待 VR-212 通过”；Claude 不受影响）。`AgentsModule.tsx` 权限选项已由 P2 收尾改名（'无限制沙箱执行'→'仅保留高危审批'、'完全开放外网'→'高危命令审批放行' 等），语义已变；BE-507 接入时选项值须与后端策略枚举一一对齐，并确认是否需要恢复'完全开放'类选项。审批卡需为 `credential` 类型提供独立文案。 | FR-APV、FR-INBOX；AC-11～14；全页文案扫描无“隔离外网”表述<br>06a ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/fe-06`，提交 `dc12cf2`）：审批字段、退回必填、拒绝二次确认、Inbox 聚合/排序/等待时长、顶栏高风险仅看详情、通知列表与 read-all、S-11 命令原文展开门禁、S-02 分类审批与仅 dependency 一键解除、credential 独立文案、`42230` 原文提示；real 拒绝/通知/收件箱与源码禁词测试覆盖<br>06b-1 已交付（M1-5 `36d4548`；源分支 `feat/fe-06b`，提交 `d7db1a7`）：S-13 real「被中断的运行 · 继续」已接 `POST /runs/:id/resume`，按 `canResume` / `supportsNativeResume` / `actions` 门禁显示；成功后刷新 run 与 inbox；`42230` 原文提示且不追加本地错误码，含防重复提交测试<br>06b-2 未交付：`AgentsModule.tsx` 的权限/审批选项与后端策略枚举仍未真实对齐，是否恢复「完全开放」类选项待后端接口与产品确认 | BE-507、326 |
| FE-07 | 存证 | 列表/筛选/搜索、核验弹窗、归档替代删除（S-05）、证据链总览、无图显示“无预览”、存证缺失补齐。**备注（W1 遗留）**：`EVIDENCE_TYPES` 和 `EvidenceFile['type']` 增加 `'审批记录'` | FR-EVD；AC-17～19<br>07 ✅ 已完成（M1-5 `16c9248`；源分支 `feat/fe-07`，提交 `cbc9cd5`）：real 列表/筛选/搜索、两个真实归档入口与批量归档、已归档筛选、核验弹窗与 SHA-256 一致性检查、正文读取与「无预览」、目标证据链总览、缺失检测与「立即补齐存证」跳转；真实列表默认过滤 `archivedAt`；`EVIDENCE_TYPES` 与 `EvidenceFile['type']` 已包含「审批记录」；API/store 测试覆盖 | BE-503 |
| FE-08 | 设置 | 执行者检测（真实三态 + 能力门禁）、网关启停/测试、价格表、超时、worktree 列表与清理、合并策略、关闭策略 | FR-SET；AC-23～25<br>08a ✅ 已完成（2026-12-11，M1-3 `b20845d`；源分支 `feat/fe-08`，提交 `020ceac`，文案修正 `fb28602`）：执行者检测真实三态与能力门禁、价格表读写、超时/合并/关闭策略 real 文案、worktree 列表/清理/`40920`/`orphanedDiskWorktrees`、执行者删除、模型来源自定义厂商与连接测试、网关状态/启停接口接线<br>08b-a ✅ 已交付（2026-12-15 RI 批，功能提交 `82af399`、合并提交 `a1e307b`）：real 网关状态卡展示 `status`/`availability`/`installation` 与原因码（如 `MANIFEST_EMPTY`）；资源校验未通过时启动入口禁用，`lifecycle=failed` 且资源可用时允许重试；启停走真实接口并如实展示 422 / `42201`<br>08b-b 未交付：真实 Magpie 资源与真实启停（402b-2），当前 `gateway=unavailable:MANIFEST_EMPTY` | BE-312、404、509 |
| FE-09 | 编排 | real 模式加预览横幅“可浏览模板，暂不可运行”（S-03） | FR-WF；✅ 已完成（2026-12-09，提交 a6facf1、5a1b4ce，合入 2891264）：real 模式预览横幅、禁用单步调试与试运行入口、编排页 AC-27；?dev=1 例外：real + ?dev=1 下运行入口仍可用 | — |
| FE-10 | real 隐藏项 | 只在 demo 或 `?dev=1` 下出现；dev-only 控件（模拟全流转、实时沙箱仿真、设置的扩展 / 开发分区）只在 `?dev=1` 下显示；real 下即使带 `?dev=1` 也不显示伪造数据（Gemini 兜底、资料页演示统计、存证「演示」角标、开发者开关）；走查项：'防误写 + 高危审批 + 进程可回收'口径只在设置页与派发卡完整展示，其他位置改用短说法 | AC-27：全页面文字扫描无“演示/仿真/模拟”；10a 已完成（2026-12-09，提交 8d598de，合入 2891264）：real 模式隐藏 demo/dev 专属入口、页面文字扫描通过；走查 H4：基线 5 处（AuthModal:904、SpaceAndCodexModals:515、AgentsModule:1623/1714、SettingsModule:2299），4 处已改成短说法，SettingsModule:2303 保留；派发卡（RouterDispatchCard）当前没有这句完整口径，随 FE-03 S-10 摘要行处理。<br>10b 已交付并合入（2026-12-10，子单 a1、a2a–a2e、a3、a4、b；集成合并提交 `5273016`）：real 下删除 / 批量清理入口隐藏，不物理删除（AC-19）；撤销 / 停止隐藏；检查更新、检测登录态、2FA、API key 复制改为禁用或「未接入」，由 e2e 矩阵 `e2e/real-mode-interactions.spec.ts` 覆盖。<br>无 content 时下载按钮禁用：real 不可达，仅源码守卫（`POST /api/v1/evidence` 的 content 必填）。<br>后续项：需后端接口的撤销、停止、刷新、清空记忆、2FA、检查更新、登录态检测、API key。 | — |

### RC-2 合并对齐（2026-12-13）

| ID | 任务 | 内容 | 验收 / 状态 | 依赖 |
|---|---|---|---|---|
| RC1-A | AC-27 运行页（real） | real 下隐藏暂停控件；AC-27 扩展到运行详情、步骤展开（含原始事件加载完成）和运行日志弹层 | RC1-A-a ✅ 已交付（2026-12-13，合入 `merge/rc-1`）：real 下暂停控件隐藏，`e2e/real-mode-text.spec.ts:89` 覆盖运行详情/步骤展开/运行日志弹层，`:178` 为 demo 正向对照；「日志文案」一项经核实是 RC-0 误判，`RunsModule.tsx:1207` 在 demo 分支，real 下不可达，无需修改。<br>RC1-A-b 未交付：real 下「发起新运行」仍未接入（FE-04） | FE-04 |
| RC1-C | 运行中终止 | 运行中终止先落「已终止 / cancelled」终态，再对活动会话执行 `stop('user', 5000)`；`createSession` 窗口内只 stop 新会话，不写 `run.started`，不产生第二终态 | ✅ 已交付（2026-12-13，合入 `merge/rc-1`）：`server/test/rc1c-terminate-active.test.ts:270`（活动会话只 stop 一次、只落一个 cancelled 终态）、`:303`（createSession 窗口）、`:336`（resume 建会话窗口）、`:455`（终止与自然结束并发只落一个终态） | BE-324 |
| RC-FE-2 | real+dev 26 处分类复核 | RC-0 报告的 real+dev 26 处文案/控件，动手前必须按渲染分支（`isRealDataMode` / `dataMode` 三元或条件、dev 判断）重新核对分类 | ✅ 已交付（2026-12-13，RD-1-D 合入 `merge/rd-1`，提交 `2089cf3`，只改 `docs/FRONTEND_MOCK_GAPS.md`）：按渲染分支复核 145 处「演示/仿真/模拟」命中——real 默认可见 0 处、仅 real+`?dev=1` 26 处、`AgentsModule.tsx` 未挂载死代码 3 处、有 real/demo 分支保护的 demo 侧 25 处、仅 demo 60 处、测试 9 处、注释/类型 22 处；并确认 `?dev=1` 不是数据模式开关。遗留：`AgentsModule.tsx` 未挂载死代码（待决） | RC-0 |
| RC-FE-3 | real 假存证 | `src/components/modules/FilesModule.tsx:409-414,523-530` 的「登记存证」在 real 下生成本地假存证（`ev-${Date.now()}` 加固定 hash） | RC-FE-3-a ✅ 已交付（2026-12-13，RD-1-B 合入 `merge/rd-1`，提交 `32289f9`）：real 下隐藏「登记存证」入口，不再生成本地假存证；demo 保留入口。`src/components/modules/FilesModule.test.tsx` 覆盖 real 不渲染 / demo 渲染，`e2e/real-mode-interactions.spec.ts:207` 断言 real `toHaveCount(0)`、demo 可见。<br>RC-FE-3-b 待产品决定：real 下是否需要真实的登记存证入口 | — |
| RC-BE-4 | e2e 关闭期 `inbox.updated` 发布失败 | e2e 服务关闭时出现 `inbox.updated 发布失败 The database connection is not open`（`rc-2-fix2-e2e.log:40`） | ✅ 已交付（2026-12-13，RD-1-C 合入 `merge/rd-1`，提交 `ac51cef`）：real 模式把 `db.close` 收敛为唯一关闭入口，先 `stopRuntimeServices` 停 inbox / 存证自动登记 / 会话卡片再关库，只关库的调用方也不再触发该错误；`server/test/rd1c-inbox-shutdown.test.ts` 覆盖关闭前更新照常发布、有待发更新时直接关库不产生发布尝试与错误输出；e2e 全量签名计数 0（`rd-2-r-e2e.log`）。遗留：属组装层耦合（改写 `db.close`） | BE-507 |

- R4 偶发失败事件：`rc-2-fix1-test-default.log:611` 的 R4 耗时 2711087ms；`rc-2-fix2-evidence.log` 证实 S3 睡眠 09:44:02–10:29:09 覆盖执行窗口；`rc-2-fix2-r4-diag-1..5.log` 五次定向诊断全通过；fix2 已补 `[R4 diag]` 与失败时 `steps` 详情，按环境事件处理，不计代码回归。

### RD-2 合并收口与遗留（2026-12-13）

- 合并子单：A `0edf0a8`（BE-PID-PROD-b）、B `32289f9`（RC-FE-3 real 假存证）、C `ac51cef`（RC-BE-4 inbox 关闭顺序）、D `2089cf3`（RC-FE-2 复核）、E `830462d`（QA-504-b listener）；测试时序收口 `e4d1131`。
- 遗留：
  - 文件页「登记存证」在 real 下隐藏（待产品决定是否提供真实登记入口）。
  - `AgentsModule.tsx` 未挂载死代码（待决）。
  - C 以改写 `db.close` 收敛关闭入口，属组装层耦合。
  - E 每次 listener 枚举约 1s。
  - `rd-1-a-npmci.log` 末行缺 `EXIT`。
  - RB-1B 全量负载下曾超时（`rd-2-test-default.log:968`），已改为「正确性 + 存活」语义（30s 上限），延迟由 `t.diagnostic` 观测。
  - 全量测试并发度偏高（准备阶段约 9.8s），可以考虑限制 `--test-concurrency`，待议。
  - RD-2 run2 违规复跑（已披露）。
  - 诊断修正曾经 stash 中转。
  - P2 全量首轮仍出现强杀后 16 个 PID 残留（`rd-2-r-test-default.log:502`），复跑通过；属已知 P2 抖动，根因已由 RE-1 修复（`8ede6a9`，合并 `efb4b94`）：进程树遍历改为按父子 createdAt 校验，不再把 PID 复用后的无关进程计入。

---

**M1-5 集成分支收口（2026-12-11）**

- 合并子单：A `c4638c2`（BE-506b）、B `381b79a`（test-stab）、C `16c9248`（FE-07）、E `36d4548`（FE-06b）、F `3f4250d`（FE-04b）、D `19481ae`（FE-03）。
- 后续修复与验证提交：`3f16dc5` wire(M1-5) 接通任务副作用依赖与存证共享入口；`27cb757` 允许无目标绑定任务重试并保留 fail-closed 门禁；`d4c1647` 对齐 legacy BE-506 测试；`ea3b430` 修复 AC-06/07 real 派发前置；`342ce1b` 补 retry 依赖测试 seed；`99265af` 恢复无目标任务 retry fail-closed；`c535820` 通过 app 层验证 retry 派发契约；`23e604f` 对齐 retry 目标绑定契约；`9e08bc2` 补派发卡持久化复现用例；`88135d1` 持久化拆分派发卡并回写派发结果；`3cde8d7` 支持 fake 适配器注入能力声明；`2a68cdf` 刷新后恢复派发卡并修正旅程 B 派发夹具；`13ebdcb` 修正 retry 派发替身可选参数类型；`457946a` 去除新增测试文件 BOM；`92eb90c` 修正旅程 B 定位、排队断言与关闭顺序。
- 验证结论：`457946a` 在 better-sqlite3 与 node:sqlite 两种驱动下均为 tests 748 / pass 741 / fail 0。最终 HEAD 全套验证结果待本单第 2 步完成后写入交付报告，不在已提交文档中回改。
- 待决清单：
  1. 无目标任务 retry 返回 404/40400 是否作为正式契约。
  2. ARCHITECTURE.md 说「进行中」可以重试，代码只允许从「已阻塞」「已完成」发起 retry，以哪边为准。
  3. retry 先派发、后做带 version 条件的 UPDATE，并发冲突时派发不会撤回。
  4. ~~approvalMode：03a 未交付，DB 列 goals.approval_mode 已存在，DTO 和 PATCH 都没有。~~ 已由 RE-2 A（`3dfeab3`，合并 `ed1266a`）交付。
  5. S-10 摘要有一部分来自前端 store；dispatch_card 更新在事务之外，也没有 SSE 推送。
  6. BE-503b 服务端默认是否排除已归档存证。
  7. 测试侧遗留：workbenchHelpers.m15-r2.test.ts 只是回归守卫，不能复现原问题，而且含 1 个 CRLF；C 的 e2e 由 W 补写；AC-11 仍是 fixme（e2e/approvals.spec.ts:266）。

**M1-6 集成分支收口（2026-12-12）**

- 合并子单：A `65c5621`（BE-506b-close，源分支 `feat/be-506b-close`，提交 `85b999d`）、B `06577b5`（BE-510a，源分支 `feat/be-510a`，提交 `5d9386e`）、C `da3f044`（FE-02，源分支 `feat/fe-02`，提交 `1803b4a`）。
- W 提交：`9870229` test(M1-6/W) 移除 e2e 对旧任务状态接口的前置调用。
- 验证结论：`9870229`（STATUS=CLEAN）在 better-sqlite3 与 node:sqlite 两种驱动下均为 tests 755 / pass 748 / fail 0 / skipped 7（`m1-6-merge-verify.log:837-845`、`m1-6-merge-verify-nodesqlite-r2.log:843-851`）；build `EXIT=0`（`m1-6-merge-build.log:32`）；e2e 20 passed / 1 skipped（`m1-6-merge-e2e.log:56-59`）。
- 本收口提交：见 `git log`。

**RA 批次收口（2026-12-12）**

- RA-0：已完成（2026-12-12；无代码提交，基线 `32ae692`）：完成版本、托管 home、登录态与预算核查，并按批准重建 `%LOCALAPPDATA%\nexus-p2b\call-budget.json`。
- RA-1A：已完成（实现 `50a6880`，合并 `f0ff858`）：增加显式 `gateway|cli` 认证模式。
- RA-1B：已完成（实现 `ea6c934`，合并 `340cf3a`）：增加 VR-210 托管 `CODEX_HOME` + `unelevated` 变体。
- RA-1C：已完成（实现 `90e524c`，合并 `29792f4`）：增加 VR-212 Claude Job 成员与 flags 断言。
- RA-1D：已完成（`674fce9`，合并 `0424d87`）：增加 QA-502 旅程 B 产品 HTTP 驱动。
- RA-2：已完成（修复 `195c261`，证据 `921ced9`）：VR-210 managed-unelevated gateway 与 VR-212 Claude product-procguard 实测通过。
- RA-3：已完成（`8d785d4`、`18f2a7a`、`a43836b`、`52ceabb`、`a211c78`）：记录能力证据、加固 QA-502 驱动并走产品审批流。
- RA-4a：已完成（`3d6c557`）：Codex `commandExecution` APPROVAL 接入产品审批流。
- RA-4b：已执行，未形成提交：真实 Codex 旅程首轮暴露任务仍停在「待开始」、merge-request 返回 409；问题由 RA-4c 修复。
- RA-4c：部分完成（`1a81e1a`、`0ab472b`）：修复 run.started 时任务推进，并补删除待审批窗口断言；Codex 旅程 B 4/4 通过，Claude 仍因 PowerShell 命令提取失败。
- RA-4d：已完成（`8c3a6af`）：Claude PowerShell `input.command` 进入策略与审批；Claude 旅程 B 重跑 4/4 通过。

**RA 遗留与待决**

- ~~approvals 表和 `ApprovalDto` 没有 `ruleId`；PolicyEngine 已产出规则 ID，但审批链路未持久化或暴露。~~ 已由 RB-1B（`c0c4140`）解决。
- ~~运行成功且有变更后，平台仍不会自动生成合并审批（`docs/ARCHITECTURE.md:315`）；当前需显式调用 `POST /tasks/:id/merge-request`。~~ 已由 RB-2b（`b94c5e1`、`4ec1d03`）解决。
- 任务在 run.started 时提升为「进行中」并 `version + 1`；前端若携带旧 version 提交会收到 409，需要先刷新。
- Claude PowerShell 的 `item.started.detail.input` 仍为空对象；真实命令在 `can_use_tool.input.command`，策略与审批侧已提取，但事件展示尚未补齐。
- Claude `cli` 模式预检会误报 `loggedIn=true`；真实 SDK/headless 会话返回 `Not logged in`。
- CLI 版本漂移：`server/agents/capabilities.json` 的 Codex/Claude 版本未随本机 `codex-cli 0.175.0`、Claude CLI 2.1.337 更新；本单不改 `capabilities.json`。
- ~~`POST /api/v1/runs` 直接调用 `runs.start`，绕过 `Dispatcher.precheckGoal`，缺少目标级派发前置校验。~~ 已由 RB-1C（`be4b166`）解决。
- Claude final adjustment 双计、SSE costRmb 为空；已由 RB-1D（`39149ec`）和 RB-2a（`994b4e8`）解决。
- Claude Agent SDK（专有许可）是否允许进入根依赖仍沿用「需要你决定的事」第 5 条；BE-315 的排期取决于该决定。
  - **已决（2026-12-15）**：MVP 不引入 `@anthropic-ai/claude-agent-sdk`，继续用原生 `claude.exe` stream-json，复用用户本机安装的版本、不打包；BE-315 的 SDK 路径冻结，MVP 之后再评估（记录见 `docs/ARCHITECTURE.md` §5.4、R-11）。

**RB 批次**

- RB-0：已完成（`3358e29`）：补录 2026-12-12 RA 复盘沉淀的项目规则。
- RB-1D：已完成（`39149ec`）：Claude 最终用量改为增量调整，避免 final adjustment 重复计入。
- RB-1B：已完成（`c0c4140`）：迁移 018 持久化审批 `ruleId`，并通过 `ApprovalDto` / API 暴露。
- RB-1C：已完成（`be4b166`、`3e6d1d2`）：`POST /runs` 先走任务级派发前置校验并统一返回 42210 原因；补足 GoalProjector 集成测试等待超时。
- RB-2a：已完成（`994b4e8`）：SSE 用量成本改为与 usage 记录同一计算口径，修复 `costRmb` 为空。
- RB-2b：部分完成（`b94c5e1`、`4ec1d03`）：运行成功、Git 仓库、有 worktree 且有 pending changes 时由 SYSTEM 自动生成合并审批，migration 019 保证每任务最多一张待审批合并单，合并审批被拒或驳回后任务回到「进行中」并可重派发，另补并发去重测试。未交付：自动建单失败路径没有失败注入测试；决定 7 采用收敛条件（见「RB 遗留与待决」a）。

**RB 遗留与待决**

- a) 只读任务成功后，任务一直停在「进行中」，没有终态，需要产品在 M3 QA-501 之前定下来；当前由 `isTaskDispatchable` 的「有成功运行就不可派发，除非之后有更晚的合并被拒或驳回」兜底。
- b) `POST /runs` 对外行为变化：无适配器时由 42201 改为 42210/`agent_unavailable`；goal-less 返回 42210/`no_goal`；非 Git 返回 42210/`not_git`；命令类任务同样受派发前置校验约束。
- c) 派发循环中，有存活运行时的 reason 由 `agent_unavailable` 改为 `no_tasks`。
- d) 唯一冲突兜底靠匹配 SQLite 报错文本，没有跨进程测试。
- e) 如果历史库已有重复的待审批合并单，migration 019 会失败，没有迁移前清洗。
- f) `remainingTasks` 对每个任务单独查询（N+1）；自动建单在运行槽位释放前执行。
- g) 上一批 42 个清理对象被执行策略拒绝，仍然保留。
- h) 派发前置校验按自由文本推断 `willExecuteCommand`，判不出时按会执行命令处理（fail-closed）。fake 适配器的 `processTreeKill=false`，所以测试夹具必须使用带只读线索的 prompt。用户在界面上写的 prompt，如果不带只读线索，也会按命令类任务受能力门禁约束（只对 fake 和未验证的适配器生效）。

**RE 批次（2026-12-13）**

- RE-1：已完成（`8ede6a9`，合并 `efb4b94`）：进程树遍历按父子 `createdAt` 校验，防 PID 复用误纳无关进程。
- RE-2 A：已完成（`3dfeab3`，合并 `ed1266a`）：FE-03a approvalMode 前后端打通。
- RE-2 B：已完成（`0fc6f16`，合并 `0ee9724`）：FE-03b-a 目标内搜索接入弹层。
- RE-2 C：已完成（`e509f85`，合并 `4718787`）：模型来源与执行者列表过滤分页。
- RE-2 D：已完成（`6e5d6bc`，合并 `4b007f9`）：前端接收 `change.updated` 刷新变更列表。
- RE-2 E：只读 recon，无代码提交（产出 `_logs/re-2-e-recon.log`）。
- RE-2F：已完成（`9aa8d86`，合并 `f1f4723`）：设置页模型来源初始 tab 不再依赖接口返回顺序。
- 合并与验证：`merge/re-2` = `f1f4723`；两种驱动 `npm test` 均 tests 885 / pass 877 / fail 0 / cancelled 0 / skipped 8（`_logs/re-2-f-m-test-default.log:982-990`）；e2e 1 skipped / 22 passed，`EXIT=0`（`_logs/re-2-f-m-e2e.log:62-64`）。

**RE 遗留与待决**

1. 进程树遍历在根进程已退出时不再纳入后代，泄漏检测变弱，靠 Job 兜底；48844 被复用一环是推断出来的；系统时间回拨时会漏掉后代；真实 claude 残留用例没有运行。
2. `ARCHITECTURE.md:433`「默认值取自设置」没有落实，当前固定为 `on_request`（待决）。demo 下新建目标会跟随选择器。运行中修改权限模式的语义：已启动的运行用自己的快照；排队未启动的运行读到新值；resume 优先用快照。
3. 03b-b 和搜索分页：点击搜索结果打开共享右侧页需要改 `ChatModule`；加载更多需要 API 分页。
4. 两个列表接口统一返回分页对象；模型来源按 `id` 升序，tab 的显示顺序对用户可见。初始 tab 是 `useState` 的初值，store 晚于组件挂载加载完时不会更新。其他顺序依赖点：`SettingsModule.tsx:614`、`SettingsModule.tsx:2374-2379`、`DirectThreadComponents.tsx:861`、`settingsStore.ts:642`、demo 下的 `SettingsModule.tsx:586-590`。
5. #21-b：`changesStore` 是单例，组件卸载时把 activeTask 置空，同屏有多个变更视图时会互相干扰。
6. 流程偏离：D 越出白名单改了 `RightPanelTabViews.tsx`（已接受）；B 修了 `kinds` 改为逗号拼接的真实缺陷（已接受）；C 首轮误在主仓库跑了 `npm ci`；`re-2-f-final-audit.log:24` 日志拼行。
7. BE-510b 拆单建议（原文摘自 `_logs/re-2-e-recon.log`）：
   - 510b-1 steer 真路由：新增 `POST /api/v1/runs/:id/steer`，接 `RunService.steer`，删 legacy 回显（`:138`）。
   - 510b-2 死路由与 agents 决策：删 3 条已被遮蔽的 legacy，决定 `POST /agents` 删除或实现（`:139`）。
   - 510b-3 demo 挂真实路由 + bootstrap 统一 + 种子补齐（`:140`）。
   - 510b-4 前端 demo 走 API：拆 `dataMode` 与 `apiBacked`，保留 demo 文案/入口（`:141`）。
   - 510b-5 demoStore 收敛：bootstrap 不再返回 store，`demoStore` 只保留种子源或删除（`:142`）。
   - 推荐顺序：510b-2 → 510b-1 → 510b-3 → 510b-4 → 510b-5（`:144`）。

---

## P5b 端到端验收｜C + Y｜M

| ID | 任务 | 验收 |
|---|---|---|
| QA-501 | Playwright（fake adapter）覆盖旅程 A/B/C/D/E；AC-01～AC-28 每条映射到用例 ID（见附录） | 全绿 |
| QA-502 | 真实 Agent 冒烟脚本 `test:real-agents`：Codex 和 Claude 各跑一遍旅程 B（只读任务 + 写文件任务 + 触发删除审批 + 合并 + 存证核验） | a 段已完成（gateway，2026-12-12）：Codex 与 Claude 各跑真实五步；Codex 4/4，证据 `C:/Users/35647/AppData/Local/nexus-p2b/qa502/2026-12-12T08-36-54-923Z-005fdb`；Claude 4/4，证据 `C:/Users/35647/AppData/Local/nexus-p2b/qa502/2026-12-12T09-04-48-126Z-977fef`；预算 seq 17-19 / 23-25。b 段未验证（cli）：Claude cli 预检误报已登录；Codex cli 需要用户亲手登录 cli-shared。 |
| QA-503 | 故障演练：运行中杀后端进程 → 重启恢复；断网 10 秒 → SSE 续传（AC-26）；预算 ¥1 → 软停 | QA-503-a ✅ 已交付（2026-12-13，RC-1-F 合入 `merge/rc-1`）：服务端故障演练由 `server/test/qa503-fault-drills.test.ts:242`（重启中断标为已终止）、`:300`（SSE 续传补齐断线事件且无缺失无重复）、`:371`（超窗 409 与 40903）、`:404`（预算软停）、`:463`（100% 时 40904）覆盖。<br>QA-503-b 未开始：浏览器侧断网 10 秒恢复、运行中杀进程/重启恢复的 e2e |
| QA-504 | 安全扫描：日志/响应里的 Key；只监听回环；Origin 伪造请求被拒 | QA-504-a ✅ 已交付（2026-12-13，RC-1-E 合入 `merge/rc-1`）：Origin 写路由动态枚举抽样（`server/test/qa504-security-matrix.test.ts:184`）、非回环绑定拒绝（`:285`）、Key 脱敏（`:354`、`:382`）由 `server/test/qa504-security-matrix.test.ts` 覆盖。<br>QA-504-b ✅ 已交付（2026-12-13，RD-1-E 合入 `merge/rd-1`，提交 `830462d`）：`server/test/qa504b-listeners.test.ts` 对 real / demo 运行中的实际监听套接字逐个核对绑定地址，含 real、demo 正向对照与非回环反证三条。遗留：每次 listener 枚举约 1s |
| QA-505 | 你亲手跑一遍（总纲 1.6） | 签字确认 MVP |

---

## P6 Electron 壳与发布｜C + Y｜L

| ID | 任务 | 验收 |
|---|---|---|
| APP-601 | `electron/main.ts`：选端口、fork 后端、健康检查、窗口、崩溃重启 | 双击启动可用 |
| APP-602 | 托盘 + 关闭三选一（可记住）+ `POST /system/shutdown` 优雅退出 | AC-28 |
| APP-603 | 原生通知（审批、待干预、运行失败、预算 80%/100%，可关闭，S-09） | 点通知能定位到原线程 |
| APP-604 | 打包：electron-builder NSIS、`better-sqlite3` 重编或回退 `node:sqlite`、Magpie 资源、Rust `nexus-procguard.exe`；**卸载流程挂载 BE-310b 清理托管目录/worktree 残留能力 SID ACE** | 干净机器能安装并干净卸载。**备注（W1 遗留）**：打包 `acl-cleanup-uninstall.ps1` 和 `win32Acl.ps1`；`%TEMP%` 历史残留由用户确认后删除 |
| APP-605 | ACL 收紧（数据目录、secret.key、magpie）、DPAPI 评估 | 其他用户读不到 |
| APP-606 | 签名与自更新策略（按 Q-07） | 决策记录。**已决（2026-12-15）**：MVP 只给用户自己和熟人用，不买代码签名证书、不做自更新，安装包附 SHA256 供核对；对外分发前重新决策（见 PRD Q-07） |
| APP-607 | AC-29：干净 Windows 机器上 Codex 和 Claude 各走一遍旅程 B | MVP 完成。**已决（2026-12-15）新增验收**：未签名的安装包、`nexus-procguard.exe`、Electron 主程序在 Defender 默认设置下不被拦截；被拦截就重开 Q-07 |

---

## CHAT 主线（MVP-0｜2026-12-15 已决）

> 产品核心：NexusAgent 要做成「和用户现在用的转发器一样、Orca 式的多角色 Agent」。MVP-0 由五项组成——L1 real 模式打开 Git 项目、在对话框输入一句话就拉起绑定 worktree 的 Agent 会话（Codex 优先）、文字流式进现有 agent 气泡（UI 不变）；L2 同一对话继续发消息进入同一会话的下一个 turn、上下文连续；L3 turn 内可读文件、改文件、跑命令，高危命令弹审批卡、批准后继续，用量计入预算；L4 多角色——审核方会话（只读）写提示词、执行方会话执行并交报告、审核方抽查后判定通过 / 不通过 / 需要用户决定，通过前自动进入下一轮，遇人工闸门停下；L5 变更列表能看到执行方改动，合并由用户在合并确认框里点头。
>
> 交付顺序：**单角色（L1+L2+L3+L5）= MVP-0a** 先单独跑通并验收（用户消息原样作为 turn 发出，体验等同直接用 Codex CLI）；**多角色（L4）= MVP-0b** 随后再做。认证先走 cli 登录态（用户本机已登录的 Codex / Claude），不等 Magpie。入口复用对话框里现有的模式切换控件，默认单角色。

| ID | 任务 | 验收 / 已决要点 |
|---|---|---|
| CHAT-1 | 单角色对话（MVP-0a） | **状态（2026-12-17）：fake e2e 验收完成，待用户亲手真实运行**（已拆单，由 RJ-1～RM-1 推进）。<br>- **已决（2026-12-15）**：一个对话对应一个 Agent 会话，绑定当前目标的 worktree；复用 goal/run 模型，作为长时间存活的 run，每个 turn 写成 `run_steps`，审批、用量、存证沿用现有链路。<br>- 每条消息就是一个 turn，流式文字进现有 agent 气泡；工具调用、命令、审批在同一个对话流里按顺序出现。<br>- UI 不变：新增状态提示用现有系统消息样式。<br>- 权限沿用输入框的「完全访问 / 按需确认」，设置在 turn 上；高危命令照常走审批卡。<br>- 空闲超时用 `server/process/timeouts.ts:11-15` 的 chat 档回收进程，下次发消息走原生 resume（508b）；应用关闭后不保留进程。<br>- 起始页「建目标 → 拆分 → 派发」保留并存。<br>- 每个 turn 计入预算，到 100% 不再发新 turn。<br>- 模型选择器要如实化：`src/stores/settingsStore.ts:206` 写死了 `'gpt-5.3-codex'`；`applySettingsSnapshot`（`src/stores/settingsStore.ts:644-652`）在当前来源还在列表里时不更新模型。没有可用模型时如实显示。<br>- 单角色体验等同直接用 Codex CLI：不改写用户消息，不额外拆分。 |
| CHAT-2 | 多角色自动循环（MVP-0b） | **已决（2026-12-15），待调研拆单**：<br>- 审核方 + 执行方两个角色顺序循环。<br>- 人工闸门：快进 main 与 push、任何删除操作、高危审批、预算到 80% / 100%、审核方判定「需要用户决定」的事项。<br>- 熔断：每个目标最多 10 轮；连续 2 轮审核不通过就停（借鉴 `docs/ORCA_REFERENCE.md` §3 的 circuit breaker）。<br>- 每个角色单独选执行者；审核方会话只读，走已放开的只读任务能力门禁。<br>- 依赖 CHAT-1a / 1b；UI 不变。<br>- 多执行方并行仍放 V1.1。 |
| RJ-1 | 推进 L1（CHAT-1a 首 turn 原样发出、chat 不自动 requestMerge）+ Fake 扩展 | merge/rj-1 ade82551af0d4e6bccf02fda7f3ac9dca44d9650；fake e2e 已覆盖（e2e/chat-mvp0a.spec.ts）；遗留：多轮会话（CHAT-1c）、流式气泡（CHAT-1b）、模型选择器如实化（B6） |
| RK-1 | 推进 L1 流式（CHAT-1b）+ L5 变更与合并（CHAT-1e） | merge/rk-1 11354b29f44b182cb2c8eaa205ba0f7b037e713c；fake e2e 已覆盖（e2e/chat-mvp0a.spec.ts）；遗留：CHAT-1c 多轮会话、B6 模型选择器如实化、CHAT-1f chat e2e |
| RL-1 | 推进 L2（CHAT-1c 闭环临时方案待补：每 turn 一个 run、chat_sessions 加 thread/resume 续上下文）+ L3 内联审批卡（CHAT-1d，P-03 突破 FE-06 冻结）+ B6 模型选择器如实化 | merge/rl-1 d09b6c9；fake e2e 已覆盖（e2e/chat-mvp0a.spec.ts）；遗留：长活 run + run_steps（MVP-0a 之后）、CHAT-1f chat e2e、cli 认证模式未下发前端、ChatModule 多角色选择器写死（CHAT-2）、session_ref 为空的对话恢复入口、对话展示层 goal.model 回退（conversationService，仅 UI） |
| RM-1 | MVP-0a 验收：CHAT-1f fake e2e 覆盖 L1～L5（e2e/chat-mvp0a.spec.ts） | merge/rm-1 c1d7f22（含 AC-07 常驻诊断 fd37d08）；fake e2e 覆盖 L1～L5 通过（e2e/chat-mvp0a.spec.ts），fake e2e 验收完成，待用户亲手真实运行；遗留：起始页首条消息不启动 chat turn（OQ-18）、初次 run DTO cwd 为空（e2e 改读 worktrees API）、合并需再批准合并审批卡、流式中间态断言依赖 stepDelayMs=1200、journey-b AC-07 偶发失败（rm-1-v2-e2e.log:74-77，约 1/24，复跑 13 次不复现，已并入常驻诊断）、`spawn git ENOENT` 观察项（rm-1-merge-e2e.log:133） |

---

## 排期建议（单人 + Codex，粗估）

> ⚠️ **本节排期已过时（2026-12-09 起由 [`docs/ROADMAP.md`](./ROADMAP.md) 取代）**：阶段、顺序、日期以 ROADMAP 为准；下表仅保留作历史参考。任务状态仍以本文件各任务行为准。

| 周 | 并行线 1（后端） | 并行线 2 | 你（Y） |
|---|---|---|---|
| W1 | P1、BE-301～305、**BE-310 Rust procguard（第一段）**、**BE-310b**；顺序：① P1 / 301 / 303 / 310 / 310b（已完成）→ ② 302（依赖 301）、305（依赖 310，均已完成）→ ③ 304（依赖 301、303、310b，已完成） | FE-00（已完成） | P2 ✅；P2b 主体完成（**VR-212 Codex 已通过**，预算已用完 8/8） |
| W2 | **BE-310 第二段关单**（VR-212 复测通过、去掉 Claude caveat）、BE-306～309、BE-311～313 | FE-01、FE-09、FE-10 | VR-212 Codex 已通过（预算 8/8 用完）；BE-310 成品复测待 Claude 产品宿主，需重新批预算；确认 Claude SDK 许可 |
| W3 | BE-314～316、BE-321～325 | FE-02 | 真实适配器冒烟 |
| W4 | BE-326～330、P4 | FE-03、FE-04 | — |
| W5 | P5a | FE-05～FE-08 | — |
| W6 | QA-501～504 | 修缺陷 | QA-502、QA-505 |
| W7–8 | P6 | — | APP-607 |

---

## 需要你决定的事（按紧急程度）

1. **P2 实验由你在本机执行**（W1 开始）：我提供脚本，你跑完把输出发回来。
2. ~~PRD Q-01～Q-09~~ **已决（2026-11-25）**：全部按推荐选项，已写进 PRD 第 11 章；S-01～S-15 已全部采纳（PRD 第 10 章）。
   - **Q-07 已决（2026-12-15）**：MVP 只给用户自己和熟人用，不买代码签名证书、不做自更新，安装包附 SHA256 供核对；对外分发前重新决策（记录见 `docs/PRD.md` Q-07、本文件 APP-606 / APP-607）。
3. ~~新增四项~~ **已决（2026-11-25）**：Q-A 订阅不计入预算；Q-B 新增“审批记录”；Q-C 快照固定开启（Q-F 取代“可关闭”）；Q-D 按权限模式决定（按需确认要审批，完全访问自动放行）。
   **Q-E 已决**：完全访问下四类高危（合并、发布、删除、外网写入）仍须审批，只有依赖安装和关键写入自动放行。
4. ~~procguard 是否自建~~ **已决（2026-11-25）**：**交付形态为 Rust `nexus-procguard.exe`**（PowerShell 版本仅作机制验证）；Agent 进程出生即在 Job 内（`CREATE_SUSPENDED` 或 `PROC_THREAD_ATTRIBUTE_JOB_LIST`），**禁止 `adopt`**；签名随安装包（Q-07）。
5. **Claude Agent SDK 许可**：专有许可（All rights reserved）。工程推荐是只作控制层依赖、复用用户本机的 `claude.exe`、安装包不打包二进制（架构 §5.4、R-11）；集成条款请你看原文确认。
   - **已决（2026-12-15）**：MVP 不引入 `@anthropic-ai/claude-agent-sdk`，继续用原生 `claude.exe` stream-json，复用用户本机安装的版本、不打包；BE-315 的 SDK 路径冻结，MVP 之后再评估。QA 固定一个已验证的 claude 版本范围，范围外如实报「未验证」（记录见 `docs/ARCHITECTURE.md` §5.4、R-11）。
6. ~~Q-F 自动快照开关~~ **已决（2026-11-25）**：取消开关，快照固定开启；历史整洁靠 Q-06 squash。
7. **P2b 补测与沙箱决策（2026-11-26 收尾更新）**：
   - 默认 `sandbox = "unelevated"`（零调用 `codex sandbox` 已证实外部写入被拒）；**`elevated` 不排期（`path deny` 超时中断会造成宿主 ACL 半途写入，且本机未发现针对 `CodexSandboxOffline` 的出站阻断规则，离线账户直连成功）**；产品不得对 `%USERPROFILE%` 及其祖先配置 `deny` 路径（BE-314/BE-405）；Codex 沙箱 setup/ACL 写入阶段不得被 Job 强杀（BE-310）。
   - **Q-G 已撤销**：网关模式下两边均无需本地登录态。
   - **VR-212 Codex 通过前暂停向 Codex 派发所有会执行命令的任务**；VR-212 Codex 已通过；S1 部分解除（1d95fc1）：Codex 只读 + 命令任务已放开；可写 / 需审批仍返回 42230，待 VR-210 托管 unelevated 验证 worktreeCompatible；P2b 预算已用完（8/8），再做真实调用需产品负责人重新批预算；Claude 不受影响。实验根目录只剩 `%LOCALAPPDATA%\nexus-p2b`（`H:\nexus-p2b-clean`、`H:\nexus-p2b-strict` 已不存在），保留待产品负责人决定。

---

## 附录：PRD 验收项 → 任务映射

| AC | 后端任务 | 前端任务 | 用例 |
|---|---|---|---|
| AC-01～03（引导/检测/项目） | BE-312、509 | FE-01、FE-08 | e2e/onboarding |
| AC-04～07（目标持久化/拆分/派发/排队） | BE-325、330、504 | FE-03 | e2e/journey-b |
| AC-08（步骤实时） | BE-305、324、508 | FE-04 | e2e/runs |
| AC-09（用量与顶栏金额） | BE-324、327、508 | FE-04、FE-01 | e2e/runs、e2e/budget |
| AC-10（终止） | BE-305、324、508 | FE-04 | e2e/runs、real-agents |
| AC-11～14（审批） | BE-326、507 | FE-06 | e2e/approvals |
| AC-15～16（变更/合并/冲突） | BE-501、502 | FE-05 | server/test/merge、e2e/merge |
| AC-17～19（存证） | BE-503 | FE-07 | e2e/evidence |
| AC-20～22（预算） | BE-327、328 | FE-01 | e2e/budget |
| AC-23～25（Key/网关/worktree） | BE-403、405、304 | FE-08 | security scan、real-agents |
| AC-26（断线续传） | BE-302 | FE-00 | e2e/reconnect |
| AC-27（诚实） | 全部 | FE-10 | e2e/real-mode-text.spec.ts、e2e/workflows-preview.spec.ts |
| AC-28（关闭策略） | — | APP-602 | 手动 |
| AC-29（全链路） | 全部 | 全部 | QA-505、APP-607 |

> 注：2026-11-25 已对照 PRD 第 8 章原文核对 AC-01～AC-29。修正：AC-08（步骤实时出现）原归在派发组，实为运行页，改归 FE-04；AC-09（用量金额）同时涉及顶栏预算，补 FE-01、BE-327。其余分组与原文一致。

---

## RF 遗留与待决（2026-12-14，RF 批合并后）

### 待决

1. `POST /api/v1/agents` 是否提供持久化。当前未挂载，命中 `/api/v1` 统一 404 包络（`40400`）；智能体仍为前端本地数据。
2. `docs/ARCHITECTURE.md:431` 写「权限模式默认值取自设置」，尚未落实；当前默认固定 `on_request`（RE-2 已记录同一条）。
3. 只读任务成功后没有终态，需在 M3 QA-501 前定。
4. retry 契约三项：先派发后做带 version 条件的 UPDATE，并发冲突时不撤回；deliverables 对已归档项的默认过滤口径；commits 的历史边界口径（与 BE-506b 待决同源）。
5. 文件页「登记存证」在 real 下隐藏（`FilesModule.tsx` 的 real 守卫）；`AgentsModule.tsx` 是未挂载死代码，是否删除待定。
6. 全量测试并发度 `--test-concurrency`：当前串行，`process.test.ts` 对时序敏感。
7. goals 的 demo 回复语义：`src/stores/goalsStore.ts:339-346` 在非 real 下 `appendGoalMessage` 直接返回 `null`，不产生任何回复。
8. runs 的 demo 非终态种子策略：`server/db/demoSeed.ts:151-153` 只写终态运行（`已完成` / `已终止`），非终态种子没有 `activeSession`，会被误当成可执行运行。
9. demo 阻塞任务没有 `block_kind`，回落为 `'other'`（`server/services/inboxService.ts:220-222`）；demo 下点「一键授权解除阻塞」会生成审批单并返回 `409`（`:646-654`），本地任务不更新，与按钮文案语义不一致。

### 遗留

- `validateCreateAgentReq` / `CreateAgentReq` 是死代码（`src/shared/apiContracts.ts:253-263`，仅 `chatHelpers.test.ts` 引用）。
- `InboxModule` 的 steer 入口本身没有能力门禁；实际下发由 `runsStore.sendRunInstruction` 按 `steerCapability.loaded/status` 拦截并 toast，不请求后端（`src/components/modules/InboxModule.tsx:828-852`、`src/stores/runsStore.ts:538-552`）。
- `ProjectTopBar` / `DirectThreadComponents` 仍用 `isRealDataMode` 控制 inbox（`ProjectTopBar.tsx:176-202`、`DirectThreadComponents.tsx:831-836`），未跟 RF-3 的 `apiBacked` 对齐。
- `runsStore` 的 `apiBacked` 已声明但未消费（`src/stores/runsStore.ts:83,144`）。
- real 下 `refreshApiBackedStores` 会在 `refreshRealSnapshot()` 之后再发一次 inbox 和 notifications 请求（`src/stores/platformStores.ts:185-205`）。
- demo 也订阅 SSE（`src/context/PlatformContext.tsx:82,108-118`），只是 `apiBackedStores.inboxStore` 为真时启用。
- claude、codex 两份内联 `describeFetchErrorCause` 重复（`server/agents/claude/claudeAdapter.ts:350-357`、`server/agents/codex/codexAdapter.ts:513-520`）。

### RF-FIX1 结论

- 根因：网关 `/v1/models` 启动前预检复用了 keep-alive 池化连接，正好撞上服务端空闲关闭，导致 `fetch failed`。
- 修复：预检请求显式 `Connection: close`，不复用池化连接；错误文案追加 `err.cause`（name / code / message）便于定位。
- 回归：`server/test/rf-fix1-gateway-keepalive.test.ts`（6 条），提交 `caa38e8`。

---

## RH 遗留与待决（2026-12-15，RH 批合并后）

### 待决

- `timeout_class` 动态选档：待决：需产品定义。RH-1b 侦察确认 Task / Goal / Dispatch 都没有超时档承载字段，`runService.ts` 当前固定 `coding`；来源、迁移、缺省/非法值、不可变性和 `runTimeoutsMs` 接线五项见 `_logs/rh-1b-report.log:18-42`，并同步在 OQ-03 与 BACKEND_STATUS 第九节第 4 项。

### 遗留

- RH-1b-L1：派发卡超时档没有真实来源，固定显示「默认超时档」（`src/components/modules/RouterDispatchCard.tsx:56`）；需等后端契约落地后再接。
- demo 子智能体面板 @demo 正向对照：demo 不可达，仅源码守卫。demo 已走 `apiBacked`（`src/stores/platformStores.ts:39-46`），`ChatModule` 把 `goalsApiBacked` 传给 `buildGoalSubAgents`（`ChatModule.tsx:360-369`），后者在 `isRealMode` 时直接返回空列表（`src/utils/sidebarHelpers.ts:1352-1361`），空态由 `RightPanelTabViews.tsx:400-413` 无条件渲染；`e2e/real-mode-interactions.spec.ts:153-162,343-357` 的 @demo 只覆盖空态。

---

## RM 遗留与待决（2026-12-17，RM 批合并后）

### 遗留

- 起始页首条消息只建目标、不启动 chat turn（OQ-18）：`src/stores/goalsStore.ts:483-496` 只调用 `goalsApi.createGoal`；`server/services/domainService.ts:745-766` 只写 `goal.created`、建任务与派发卡，不建 chat run；首 turn 由线程 composer 触发（已在 RM-1 行登记）。
- 首启 run 的 `runs.cwd` 为空：`server/services/runService.ts:1441-1453` 的 INSERT 不含 `cwd`，只有 resume 分支 `:1183-1190` 写入；需后端补字段，或维持读 `/worktrees`（已在 RM-1 行登记）。
- 合并确认只创建审批单，还要再批准合并审批卡（已在 RM-1 行登记）。
- 流式中间态断言依赖 `stepDelayMs=1200`，有时间敏感性（已在 RM-1 行登记）。
- journey-b AC-07 偶发失败：`_logs/rm-1-v2-e2e.log:74-77`，约 1/24，rm-1d 复跑 13 次不复现，常驻诊断已并入 `fd37d08` / `c1d7f22`（已在 RM-1 行登记）。
- `spawn git ENOENT` 观察项：`_logs/rm-1-merge-e2e.log:133`，后续复发时按该次日志取证（已在 RM-1 行登记）。
- `text-stream` 没有服务端回放：本批新增登记，MVP-0b 前后补。长活 run + `run_steps`（MVP-0a 之后）、cli 认证模式未下发前端、`ChatModule` 多角色选择器写死（CHAT-2）、`session_ref` 为空时没有恢复入口，均已在 RL-1 行登记，不重复展开。
- 用户亲手做一次真实运行：MVP-0a 验收的剩余部分，尚未执行；在此之前 MVP-0a 不整行标 ✅。
