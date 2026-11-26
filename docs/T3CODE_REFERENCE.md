# T3 Code 参考分析

> 版本依据：`pingdotgg/t3code` `main` 分支 @ `063c422e`（2026-11-26 浅克隆到 `H:\ref\t3code`）。§1–§5 来自 README + `docs/internals/01_architecture.md` + `docs/user/permission-modes.md`；**§5.5 为源码级核对**，与前文冲突时以 §5.5 为准。
> 与 `ORCA_REFERENCE.md` 并列，作为控制层设计的第二个对照物。

## 0. 结论速览

T3 Code 是开源（MIT）的「编码 Agent 控制平面」。它和 NexusAgent 高度同构：**Agent 在用户机器上跑、用用户自己的订阅、控制层只做派发/审批/工作树/存证**。最值得借鉴的是三块：

1. **事件溯源 + Outbox 的编排内核**（命令只决定事件、副作用在事务提交后异步执行、恢复时按效果类型分流：绑定进程的取消、幂等的重排，见 §5.5.1）——直接印证我们 BE-302 Outbox / BE-324 RunSupervisor 的设计，并补了一条我们没写清的规则。
2. **checkpoint 用隐藏 git ref，不在用户分支上加提交**——和我们 Q-C「快照固定开启」是两种取舍，值得记录为什么我们选不同的路。
3. **权限模式的分级表 + 各家 provider 的差异矩阵**——我们只有 `on_request` / `full_access` 两档，T3 的四档加逐 provider 回退表是 BE-321/BE-325 的好参照。

## 1. 它是什么

- 「The open-source control plane for coding agents」，MIT，约 8 万 star，1.4 万 fork。
- 支持的 Agent：Claude Code、Codex、Cursor、OpenCode、Grok Build、Antigravity、Kiro、Pi、Muse Code、fx，以及任何 [ACP](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md) Agent。
- 形态：桌面（macOS/Windows/Linux）+ Web + iOS/Android，一个 server 多个 client，客户端间看到同一批线程。
- 计费：**不转卖 token，驱动用户已经登录的 Agent**；这和我们的网关模式「用户自己的登录 / 订阅」一致。

## 2. 架构核心（来自 01_architecture.md）

### 2.1 所有权边界

| 层 | 职责 |
|---|---|
| Server（`apps/server`） | 拥有 provider 进程、终端、Git、checkpoint、持久状态、项目文件 |
| Client runtime（`packages/client-runtime`） | 连接管理与域状态，跨 web/desktop/mobile 复用，保证重连与多环境行为一致 |
| Contracts（`packages/contracts`） | 独立版本化的 server/client 之间的类型化线上契约；socket 认证不等于授权每个方法 |
| Providers（`packages/provider-*`） | 每家 provider 的协议与怪异行为藏在适配器后面；编排层只读 capabilities，不读 provider 名字 |

对照我们：`contracts` 对应我们的 `BACKEND_API_CONTRACT.md` + 前端类型；`provider-*` 对应 BE-311/313/314/315/316 + `capabilities.json`。方向一致。

### 2.2 持久化意图与副作用（最值得借鉴）

T3 的编排内核是这样分层：

1. **Orchestrator** 串行化命令、只决定事件，**不做任何 I/O**。
2. **EventSink** 把「事件 + 持久化投影 + 命令回执 + outbox 效果」**在同一个数据库事务里提交**，然后通知订阅者。
3. **EffectWorker** 在提交之后跑副作用，把结果作为新命令喂回来。

由此推出的规则：

- **命令确认 = 意图已提交**，不等于 provider/checkpoint/后续工作已经完成。
- 外部 I/O 绝不放进「命令决定」或「数据库事务」里。
- 挂在丢失的 provider 进程上的效果，在恢复时**退役（retire）而不是重放**。
- 事件日志只保留有界回放窗口，投影不能从日志重建；**保留的事件必须跨版本可解码**，schema 变更在启动时作用于存量历史，而不只是线上流量。

对照我们：BE-302 已要求「状态事件和 `sse_log` 同事务写入，提交后发布，启动补发」。T3 补上了两条我们没写明的：**恢复时退役而非重放**（避免重复副作用），以及**命令回执语义 = 意图已提交**（避免把「收到命令」误当「事情已办完」）。这两条建议写进 BE-302/BE-324 的验收或架构 §3.3。

### 2.3 turn 结束 vs checkpoint（两种取舍）

- 「provider 的 turn 结束」和「后续工作 settle（checkpoint/diff/PR 同步）」是**两个里程碑**；晚到的 settle 不能让客户端继续显示 provider 还在工作，也不能延长 provider 计时。
- checkpoint 用**隐藏 git ref** 存快照，**不在用户分支上加提交**。
- 撤销 checkpoint 前要先和 provider 的会话对齐：provider 不能回滚它的会话时，**在碰文件系统之前就拒绝撤销**。
- 线程的 settle 状态由 server 拥有，客户端渲染持久化的 settle 状态，而不是从本地时钟或 PR 缓存推导。

对照我们：我们用 Q-C「运行结束自动提交一个 `nexus: run <runId>` 快照」，是**真实提交**，不是隐藏 ref。两种路线的差异：真实提交让 diff/合并有确定基线（我们的选择），代价是分支历史里有快照提交（我们用 Q-06 squash 收口）；隐藏 ref 保持历史干净，代价是快照不参与普通提交图、revert 要额外协调。这个取舍已经做过了，T3 只是提供了反面参照。值得单独借的一条是：**「晚到的 settle 不得延长 provider 计时」**——我们 BE-306 超时扣除「待人工干预」，但没提「turn 已结束、快照还没做完」这段时间算不算。建议在 BE-306 里明确：turn 结束即停止 provider 计时，快照等收尾不计入。

### 2.4 桌面进程隔离

原生模块绝不在 Electron main 启动路径上加载；可能崩溃或卡死的原生能力（无障碍、窗口捕获）跑在隔离子进程或带 deadline 的 worker 里。

对照我们：APP-601/605 的 Electron 壳，可借鉴这条作为「进程隔离」验收项。

## 3. 权限模式（来自 permission-modes.md）

四种模式，按 thread 设置，默认 Full access（项目可覆盖默认）：

| 模式 | 行为 |
|---|---|
| Supervised | 命令与文件改动都要请求批准 |
| Auto-accept edits | 文件编辑自动批准；命令和其他动作可能仍要问 |
| Auto | 用 provider 自己的自动审查批准常规动作、问有风险的 |
| Full access | 命令与编辑都不弹批准 |

关键补充：

- **权限模式从不阻止 Agent 提问**。
- **子 Agent 的批准请求出现在父会话里，带上子 Agent 的名字**，不用切换线程就能批。
- **低于 Full access 时，内置 PR 工具的 push 若会跑本地 git hooks（pre-push / reference-transaction / hook.<name>.command），每次都弹窗**，列出分支和 hook 文件/命令，拒绝即取消 push，**没有「永远允许」**，Plan 模式也弹。
- 直接 shell 命令（`git push`、`gh pr create`）走 provider 自己的命令审批规则，不走上面的 hook 弹窗。
- 各家 provider 差异很大（Auto 模式：Codex/Claude/Cursor/Grok/Antigravity 支持、OpenCode 无等价物就回退到问；Claude 在 Full access 下仍可能被自己的设置拦；Codex 在 Full access 下跳过危险命令提示等）。见原文的 provider 差异表。

对照我们：

- 我们只有 `on_request` / `full_access` 两档。T3 的四档是更细的分级，但**不是必须照搬**——我们的 SENSITIVE/APPROVAL/DENY/ALLOW 四类规则（BE-321）比「按模式一刀切」更结构化。真正值得借的是 **「per-thread 权限模式 + 项目默认可覆盖 + 管理员可封顶」** 这个配置层级，映射到我们的 `approval_mode` 字段（已有）+ 一个「托管策略封顶」的缺口。
- **git hooks 保护**这一条直接命中我们 P2 红队发现：Agent 能篡改 `main\.git\hooks` 和 `.claude/settings.json` 里的 hooks。T3 的做法是「push 前发现会跑本地 hooks 就强制弹窗、无永远允许」。我们可以把等价物落到 BE-501/502（合并执行前）或 BE-321（push/merge 审批）：合并是平台在沙箱外执行的，执行前校验 hooks/config 完整性（这条我们已经在 P2 收尾定过「完整性校验」），再加上「发现本地 hook 即将执行就提示」，是对我们 R-15 的有力补充。

## 4. 与 NexusAgent 对照总表

| 方面 | T3 Code | NexusAgent | 结论 |
|---|---|---|---|
| 定位 | 开源控制平面 | 多智能体协同研发工作台 | 高度同构 |
| Agent 归属 | 用户机器 + 用户订阅 | 同 | 一致 |
| 计费 | 不转卖 token | 网关模式，用户登录/订阅 | 一致 |
| 编排内核 | 事件溯源 + Outbox + 副作用后置 | BE-302 Outbox + BE-324 Supervisor | 借鉴「恢复退役不重放」「回执=意图已提交」 |
| checkpoint | 隐藏 git ref | 真实快照提交 + squash 收口 | 两种取舍，已选真实提交 |
| 权限模式 | 四档 + per-provider 差异 | on_request/full_access + 四类规则 | 借鉴「配置层级」和「hook 强制确认」 |
| 多端/远程 | 桌面+Web+手机+远程 | 单机桌面（V1.1+ 才考虑） | 不借，超出范围 |
| 进程隔离 | 原生模块不占 main 启动路径 | APP-601/605 待做 | 借鉴为验收项 |

## 5. 不采用的部分

- **多设备 / 远程 / 云端控制**：超出现阶段单机定位（对应我们的 V1.2）。
- **Full access 作为默认**：我们默认是 `on_request`，安全第一，不跟它改成宽松默认。
- **隐藏 ref 快照**：已选真实提交方案（Q-C/Q-F），不回头。

## 5.5 源码级核对（@ 063c422e）

### 5.5.1 Outbox 恢复：不是「一律退役」，而是按效果类型分两类（修正 §2.2）

`apps/server/src/orchestration-v2/EffectOutbox.ts` 把每种效果类型显式归入两张白名单：

| 类别 | 常量 | 成员 | 进程丢失后 |
|---|---|---|---|
| 可安全重放 | `REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS` | `provider-runtime.continue`、`provider-session.detach`、`provider-thread.rollback`、`checkpoint.capture`、各类 `*.cleanup`、`thread-content.purge`、`thread-title.generate`、`delegated-tasks.stop` | `running` → 重新排回 `pending` |
| 绑定进程 | `PROCESS_BOUND_EFFECT_TYPES` | `provider-turn.start/interrupt/steer/restart`、`runtime-request.respond`、`provider-session.apply-model-selection/apply-thread-title` | `pending`/`running` → `cancelled`，写明原因 |

佐证：
- `reconcile-process-loss` 用两条 SQL 分别执行「取消」和「重排」（`EffectOutbox.ts` ~L555–585）。
- `EffectWorker.ts` ~L901 `recoverPostSuccessSettlement`：属于可重放类就 `requeueClaim`，否则 `terminalizeClaim`。
- `ProviderRuntimeRecoveryService.ts` ~L1036–1082：恢复时把「终结 run 的事件」和「取消绑定进程的效果」放进**同一次** `eventSink.commitCommand`（`cancelUnsettledEffects` 参数），没有事件时才单独 `cancelUnsettled`。

**对我们的含义**：BE-302/BE-324 不能只写「恢复时不重放」，要写成「**每种副作用类型必须声明可重放 / 绑定进程，未声明的不准入队**」；可重放类必须幂等（快照、清理、停止子任务），绑定进程类（启动 turn、回应审批）一律取消，并与终结事件同事务提交。

### 5.5.2 Checkpoint：隐藏 ref + 临时 index（确认 §2.3）

- ref 路径：`refs/t3/checkpoints/<base64url(threadId)>/turn/<n>`（`CheckpointStore.test.ts`、`storageCleanup.ts` L2042）。
- 构建快照时用临时 `GIT_INDEX_FILE`（`vcs/GitVcsDriverCore.ts` L4101/L4964、`GitVcsDriver.ts` L1406），**不碰用户的 index**。
- 清理用 `git update-ref --no-deref -z --stdin` 批量删 ref（`storageCleanup.ts` L2107）。

**对我们的含义**：我们选了真实快照提交（Q-C），这条不改；但「**用临时 index 生成快照，避免污染工作区暂存状态**」这个技巧与路线无关，可直接借给 BE-305 的快照实现。

### 5.5.3 回滚：先校验，后碰文件（确认 §2.3，补一条隔离规则）

`CheckpointRollbackService.ts` 在动文件之前依次拒绝：目标不完整（`rollback-target-invalid`）、活动 provider 已变（`active-provider-changed`）、provider turn 不可用（`provider-turn-unavailable`）。另有 `CheckpointRestoreSafety.ts`：**文件恢复要求隔离的 worktree**；工作区可能混有别的线程改动时，只允许回退对话、不恢复文件（`SHARED_WORKSPACE_RESTORE_MESSAGE`）。Git index 被锁时给单独的提示。

**对我们的含义**：我们一 run 一 worktree，天然满足隔离；但 S-13「中断续接」和未来的回退功能应写明「**非独占 worktree 不做文件级恢复**」，并把 `index.lock` 作为可识别的失败原因（本仓库 P2 期间就踩过）。

### 5.5.4 push 前 hooks 探测：比文档写的更严（确认 §3）

`vcs/GitVcsDriverCore.ts` ~L1116 起：
- 关注的 hook：`PUSH_HOOK_NAMES = ["pre-push", "reference-transaction"]`。
- 识别 husky 9 / Vite+ 的 shim（`. "$(dirname "$0")/h"`），追到真正执行的脚本。
- 读取 Git 2.54+ 的 `hook.<name>.command` 配置，**清掉 `GIT_CONFIG` 以读全部配置文件和 include**；拿不准的事件按「会触发」算（"a doubt counts as one"）。
- 配置读不出来就报错，**失败即关闭**，不默认放行。

**对我们的含义**：BE-501/502 的「合并前完整性校验」应覆盖三处来源：`.git/hooks/*`、husky 类 shim 指向的脚本、`git config` 里的 `hook.*` 段；读取失败按高危处理、走审批（S-02），不能静默跳过。这比我们 P2 收尾定的「校验 hooks 目录」范围更大。

### 5.5.5 合并 / PR：T3 不做本地合并，合并交给代码托管平台

- 源码里**没有本地 `git merge` 合到目标分支的实现**。唯一一处 `merge` 是 `GitVcsDriverCore.ts` ~L7095 的 `merge --ff-only`，用途是把检出移到 PR head，不是合并分支。
- 合并全部经 `pullRequest/PullRequestService.ts`（4.2 千行）调托管平台 API：`packages/source-control-*` 下有 GitHub、GitLab、Bitbucket、Azure DevOps、Forgejo 等驱动。
- 权限不够时给明确的拒绝文案（`ACTION_ACCESS_REFUSALS`，~L336），例如「You need write access on this repository to merge.」。
- **合并调用成功不等于已经合并**（~L4054）：平台可能只是把 PR 排进合并队列或打开自动合并，所以 T3 会重读一次 PR 状态，确认是 `merged` 才发「已合并」事件。
- 栈式 PR 操作必须带 `expectedStackHeads`，否则拒绝（~L2224），防止在别人推了新提交后误合并。
- `refreshCheckedOutBranch` 移动检出前，如果不是快进，就先把原 HEAD 记到 `refs/t3code/pre-refresh`，留一条回头路（~L7082）。

**对我们的含义**：我们是**本地合并**（平台在沙箱外执行 squash，Q-06），T3 这块不能直接照搬，但有三条可借：
1. **「操作已接受」和「结果已发生」分开记**：BE-501/502 合并完成后要重读目标分支，确认 HEAD 已经是新提交，再把 run 标为已合并。
2. **期望基线校验**：合并请求要带上派发时记录的目标分支 HEAD，执行时 HEAD 变了就拒绝，转去走冲突处理，不要静默合进去。对应我们的 FE-05 合并确认框。
3. **移动前先留 ref**：任何会改目标分支的操作，先 `update-ref` 记下原 HEAD，撤销时有确定的回退点。

### 5.5.6 Provider 适配层：按能力声明分支，不按 provider 名字

- 统一接口在 `packages/provider-core/src/server/ProviderAdapter.ts`：`ensureThread` / `resumeThread` / `startTurn` / `steerTurn` / `interruptTurn`，外加 MCP 的 `listTools` / `callTool` / `readResource`。
- 能力声明是结构化的（`packages/contracts/src/orchestrationV2.ts` L324–448），分 sessions、threads、turns、streaming、tools、approvals、planning、subagents、context、checkpointing、identity、runtimePolicy 共 12 组。和我们最相关的几项：
  - turns：`supportsInterrupt`、`supportsNativeResume`（中断后能否原地续接）、`supportsActiveSteering`。
  - approvals：`supportsCommandApproval`、`supportsFileChangeApproval`、`approvalCallbacksAreLiveOnly`（审批回调只在进程活着时有效）、`approvalsCanOriginateFromSubagents`。
  - checkpointing：`appCanCheckpointFilesystem`、`providerCanRollbackConversation`。
  - runtimePolicy.enforcement：`native`（provider 自己执行权限）或 `client-boundary`（只在客户端边界拦）。**旧事件解码时默认取较弱的 `client-boundary`**。
- 权限模式枚举：`approval-required` / `auto-accept-edits` / `auto` / `full-access`（`providerPolicy.ts` L25）。
- **管理员封顶已确认**：`managedPolicy.limits.maxRuntimeMode`。线程模式高于封顶时，Orchestrator 不拒绝，而是**让排队任务停着等**，用户把模式调低后队列自动恢复（`Orchestrator.ts` ~L2621）。导入外部会话时也按封顶校验（`AgentSessionImporter.ts` L207）。
- 同一段附近还有一条：worktree 创建失败时不在项目主检出里跑排队任务，等用户处理（~L2624）。

**对我们的含义**：
1. 我们的 `capabilities.json` 应补上 `supportsNativeResume`、`approvalCallbacksAreLiveOnly` 和 `enforcement` 三项。S-13「中断续接」入口就看 `supportsNativeResume`，比单靠 VR-208 实测一次更可维护。`approvalCallbacksAreLiveOnly = true` 的 provider，进程一死就要把它的审批单作废，正好对应 §5.5.1 的「绑定进程类」。
2. `enforcement` 未声明时按弱的算，这跟我们「默认 `on_request`、安全第一」一致，可直接写成规则。
3. 「worktree 创建失败绝不退回主检出执行」应写进 BE-304 验收。我们 P2 碰到过 Agent 改到 `main\.git\hooks`，同属一类风险。
4. 封顶「停队列而不是报错」是一种 UX 选择。我们 V1 没有管理员角色，先记下，不做。

### 5.5.7 未能在源码中确认的

- **「晚到的 settle 不延长 provider 计时」**（§2.3）：`ThreadSettlementService.ts` 讲的是线程在 PR 合并/关闭后的自动归档，不是计时；计时规则没找到对应实现。BE-306 那条建议仍可采纳，但依据只是文档，不是源码。
- 各家 provider 的具体适配实现（`Adapters/*AdapterV2.ts`，Claude 1.6 万行、Codex 9.7 千行）和 `CommandPolicy.ts` 没逐行读，只读了统一接口和能力声明（§5.5.6）。

## 6. 可信度与待补

- 已读：README、01_architecture、permission-modes 三份文档，均为主仓库 `main` 分支。
- **未读**：`03_providers`、`04_environment-auth`、`05_remote`、`09_connection-runtime`、`source-control`、`providers-acp` 等；源码未读。
- 已做源码级核对：Outbox 恢复分类、checkpoint ref 与临时 index、回滚前置校验与隔离规则、push hooks 探测（见 §5.5）。
- 合并/PR 流程（§5.5.5）、provider 统一接口与能力声明、管理员封顶（§5.5.6）也已核对。
- 仍待补：各 provider 适配器的具体实现、`CommandPolicy.ts`。
