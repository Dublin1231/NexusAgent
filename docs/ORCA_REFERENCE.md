# Orca 参考调研（只读）

> **调研对象**：<https://github.com/stablyai/orca>（MIT）
>
> **调研提交**：`5bd2827a4c393a50737e88273a425de03c2c1b53`（提交时间 `2026-11-24T02:02:30-08:00`，`package.json` 版本 `1.4.214`）
>
> **调研日期**：2026-11-24（Asia/Taipei）
>
> **方式与边界**：浅克隆 `--depth 1` 到仓库外的 `H:\ref\orca`；未安装依赖、未运行应用、未读取或输出任何密钥/登录文件内容；未修改 NexusAgent 仓库（仅新增本文件）。
>
> **许可证结论**：仓库根 `LICENSE` 为 MIT，`Copyright (c) 2026 Lovecast Inc.`；仓库根无 `NOTICE`；随包分发的第三方组件声明在 `resources/licenses/` 与 `docs/site/THIRD_PARTY_NOTICES.md`（ripgrep 及其静态依赖、SCOWL 词表、shadcn、Geist 字体）。直接复制 Orca 源码需保留 MIT 版权与许可声明；复制其内置第三方组件还需保留对应第三方许可。
>
> **引用约定**：下文 `路径:起-止行` 均为 Orca 仓库内相对路径；提交哈希统一写作 `5bd2827`。每条结论末尾的 `（5bd2827）` 表示该结论只由该提交的代码/文档支撑，未做运行时验证的推断会明确标注“未验证”。

---

## 0. 结论速览

- Orca 的产品形态是“Electron 桌面 + 独立终端 daemon + 无头服务 orcad + 同一套 RPC 契约的 CLI/手机端”，核心抽象是 **Run / Task / Dispatch / Worker**，与我们的“目标 / 任务 / 派发 / 执行者”高度同构。（5bd2827）
- Worktree 生命周期做得最完整：基线选择、命名与分支前缀、预制备 checkout、脏区删除防护、后台删除持久化与崩溃恢复、Windows 长路径与原生删除都有专门实现；**没有**内置“把 worktree 分支合并回主分支”的一等入口，合并走 PR/MR 或 Agent 自己执行 git。（5bd2827）
- Agent 启动有两条路径：**终端 PTY** 与 **结构化 Chat**。终端路径靠“每 Agent 安装 hook + 终端 OSC 7501/9999 兜底”识别状态；结构化路径靠 Codex app-server JSON-RPC / Claude Agent SDK 的事件与审批请求。（5bd2827）
- 终端模式下：**token/用量只能事后统计**（扫描 Codex rollout JSONL / Claude transcript），**审批拦截只对 Claude Code 的 POSIX PreToolUse hook 有效**，Codex 及其他 Agent 的 hook 回复被丢弃；因此终端模式无法做真正的预算闸门与统一审批门禁。Claude 终端 worker 的权限提示可被 Orca 转成一次性 `approve/deny` 记录，但仍受平台/通道限制，见 §2、§3。（5bd2827）
- 结构化模式下：Codex 的 `--ask-for-approval` / `--sandbox` / `--dangerously-bypass-approvals-and-sandbox` 等启动参数会被主动丢弃，权限改为在 thread/turn RPC 上设置，审批请求 `item/commandExecution/requestApproval` 等被建模成 Orca 的持久化 prompt，可被 UI/手机回答——这是 Orca 唯一能对受支持 Agent 统一“拦审批”的路径；终端模式只有 Claude POSIX 的权限提示能被转成一次性 approve/deny。（5bd2827）
- 协调者是 **Agent 自己**：Orca 不替它拆任务；`Coordinator.decompose()` 明确写着“decomposition 未实现，任务必须先用 `orchestration.taskCreate` 建好”。Orca 提供的是 Run/Task/DAG/邮件/派发/决策门这些“协调基础设施”。（5bd2827）
- 并发上限有两层：Coordinator 的 `maxConcurrent`（默认 4）与嵌套深度 `nestedWorkerMaxDepth`（默认 4）；此外 daemon 还有 PTY 数量准入。（5bd2827）
- Diff 批注不是结构化协议，而是 **`DiffComment` 记录（文件 + 行号/范围 + scope + diffIdentity）→ 格式化成确定性纯文本 → 注入到同 worktree 的某个运行中 Agent 会话**；`sentAt` 标记已交付，多端写入用 base/current/requested 三方合并。（5bd2827）
- 通知在“Agent 需要人”与“Agent 完成/失败”两种状态转移上触发；通道是桌面原生通知 + 托盘 attention + 手机 push（经 gateway 的 APNs/FCM），手机回复走与桌面相同的 RPC（结构化会话用 `agentSession.respondToApproval` / `respondToQuestion`，终端 worker 用 `orchestration.approvalAnswer`，CLI 为 `orca orchestration approve/deny`）。（5bd2827）
- 进程架构关键点：**终端 PTY 活在独立 daemon 进程里，正常退出应用会保留 daemon 以便热重连**；结构化 Chat 是 Electron main 的子进程，应用退出时被 `shutdown-cut`。所以“关掉应用 Agent 还跑不跑”取决于它是终端 Agent 还是 Chat Agent。（5bd2827）
- Orca **没有**预算阈值/暂停/拦截，**没有**业务审批（只有 Agent 权限审批记录与 decision gate），**没有**哈希链/不可篡改存证，**没有**部门/多租户模型。这三项（外加第二部门）确认是我们的增量能力，不是 Orca 已有能力。（5bd2827）

---

## 1. Worktree 生命周期

### 位置

- 创建主流程：`src/main/ipc/worktrees/worktree-remote.ts:1030`（`performLocalWorktreeCreate`；`addWorktree` 调用在 `1628-1638`，创建后启动终端在 `1878`）
- 基线解析：`src/main/workspaces/creation/worktree-create-base.ts:8-28`、`src/shared/git/refs/git-default-base-ref.ts:3-37`、`src/shared/worktree/base-refs/base-ref.ts:3-23`
- 命名与分支：`src/shared/worktree/naming/worktree-name-suggestion.ts:26-67`、`src/main/ipc/worktrees/paths/worktree-name-sanitization.ts:10-40`、`src/main/ipc/worktrees/creation/worktree-branch-name.ts:10-50`、`src/shared/git/branches/branch-prefix.ts:10-22`
- 路径布局：`src/main/ipc/worktrees/paths/worktree-logic.ts:21-31,48-60,274-288`
- Git 创建：`src/main/git/worktrees/creation/worktree-add.ts:98-154,238-260`
- 预制备 checkout：`src/main/git/worktrees/creation/worktree-create-preparation.ts:33-113,146-259`
- 删除与防护：`src/main/git/worktrees/removal/worktree-removal-preflight.ts:17-85`、`src/main/git/worktrees/removal/worktree-removal.ts:33-152,154-258`、`src/main/git/worktrees/removal/windows-worktree-removal.ts:25-130`、`src/main/workspaces/removal/worktree-removal-safety.ts:49-130`
- 后台删除与恢复：`src/main/workspaces/removal/worktree-background-removal.ts:53-190,191-285`、`src/main/workspaces/removal/local-worktree-removal-recovery.ts:107-191`
- 冲突与远程同步：`src/main/git/source-control/mutations/git-conflict-operation.ts:14-73`、`src/shared/source-control/recovery/source-control-conflict-prompts.ts:86-124,126-238`、`src/main/git/remotes/remote-rebase.ts:18-108`
- Windows 长路径：`src/shared/git/compatibility/windows-long-path-git-args.ts:1-15`

### 机制

**创建。** `performLocalWorktreeCreate` 先 sanitize 名称，再解析分支名与基线，然后在后台预制备（prepared checkout）与正式 `git worktree add` 之间复用已 checkout 的目录；创建成功后才注册元数据并启动 setup/agent 终端。（`src/main/ipc/worktrees/worktree-remote.ts:1030,1628-1638,1878`；`src/main/git/worktrees/creation/worktree-add.ts:238-260`）（5bd2827）

**基线分支选择。** 优先级是：显式请求分支 > 项目持久化配置的基线（若仍可用）> 自动探测的默认基线；失效的持久化基线回退默认。默认探测顺序为 `origin/HEAD` → `origin/main` → `origin/master` → `main` → `master`。裸分支名会被限定成 remote/local ref，避免 tag 同名遮蔽。（`src/main/workspaces/creation/worktree-create-base.ts:8-28`；`src/shared/git/refs/git-default-base-ref.ts:3-37`；`src/shared/worktree/base-refs/base-ref.ts:3-23`）（5bd2827）

**命名。** 默认名是“海洋生物”词表随机挑选，按磁盘 basename 去重，并把已删除工作区的历史名称也计入占用（避免复用 cwd 暴露旧会话历史）；名字用尽后进入后缀分层。名称 sanitize 保留 Unicode 字母/数字、`.`、`_`、`-`，非法字符折叠为 `-`，emoji 先转 shortcode。（`src/shared/worktree/naming/worktree-name-suggestion.ts:26-67`；`src/main/ipc/worktrees/paths/worktree-name-sanitization.ts:10-40`）（5bd2827）

**分支前缀。** 默认策略 `git-username`（用本机 git 用户名做前缀），也支持 `custom` 与 `none`；前缀会做 Git ref 合法性校验（控制字符、`..`、`@{`、`.lock` 等）。创建新分支时使用 `git worktree add --no-track -b <branch> <path> <base>`；检出已存在分支则走 checkout 路径。新分支会写 `branch.<branch>.base` 记录基线，并可选设置 `push.autoSetupRemote`。（`src/shared/settings/default-global-settings.ts:50-51`；`src/shared/git/branches/branch-prefix.ts:10-22`；`src/main/ipc/worktrees/creation/worktree-branch-name.ts:18-50`；`src/main/git/worktrees/creation/worktree-add.ts:98-154,251-256`）（5bd2827）

**路径布局。** `nestWorkspaces` 默认为 `true`，路径是 `<workspaceRoot>/<repo>/<name>`；关闭后是 `<workspaceRoot>/<name>`。WSL 场景会把 workspace root 映射到发行版内文件系统，避免跨文件系统 I/O；Windows 下路径运算用 `win32` 语义。（`src/shared/settings/default-global-settings.ts:44`；`src/main/ipc/worktrees/paths/worktree-logic.ts:48-60,146-160`）（5bd2827）

**Windows 长路径。** 每次 Git 调用在 `win32` 下注入 `-c core.longpaths=true`（真实 WSL UNC 路径除外），不改用户全局配置；删除失败时另有“path/filename too long”识别，用于走 Windows 原生删除兜底。（`src/shared/git/compatibility/windows-long-path-git-args.ts:1-15`；`src/main/ipc/worktrees/paths/worktree-logic.ts:274-288`）（5bd2827）

**预制备与回滚。** 创建前可在后台预先 checkout 一个 worktree，并用锁文件保护；正式创建时校验锁、`reset --hard` 到目标基线、失败则回滚删除。这样把耗时的 checkout 提前，同时用锁避免并发误用。（`src/main/git/worktrees/creation/worktree-create-preparation.ts:33-113,146-259`）（5bd2827）

**清理。** 删除前用 `git status --porcelain --untracked-files=all --ignore-submodules=none` 检查；有未提交/未跟踪内容即拒绝，除非显式 `force`。安全层还会拒绝主 worktree、危险路径、包含嵌套 worktree 的目录，并检查/停止未停止的 PTY、运行中的结构化会话（Agent）与 submodule。删除默认 `git branch -d`（保留未合并提交），仅创建失败回滚才用强制删分支；随后按 repo 串行 `worktree prune`。Windows 有专门的原生删除实现，校验 `.git` marker、锁状态、嵌套 worktree，避免误删。（`src/main/git/worktrees/removal/worktree-removal-preflight.ts:17-85`；`src/main/workspaces/removal/worktree-removal-safety.ts:49-130`；`src/main/ipc/worktrees/removal/worktree-removal-ownership.ts:23-55`；`src/main/git/worktrees/removal/worktree-removal.ts:33-152,154-258`；`src/main/git/worktrees/removal/windows-worktree-removal.ts:25-130`）（5bd2827）

**异常退出恢复。** 删除请求会先持久化，再后台执行；应用重启时 `resumeInterruptedWorktreeRemovals` 会继续未完成的删除，`local-worktree-removal-recovery.ts` 处理“Git 已删一半 / 注册残留 / 孤儿目录”的恢复，且在递归删除前拒绝 Git 锁。（`src/main/workspaces/removal/worktree-background-removal.ts:53-190,191-285`；`src/main/workspaces/removal/local-worktree-removal-recovery.ts:107-191`）（5bd2827）

**合并回主分支。** 没有发现 Orca 内置的“把当前 worktree 分支 merge 回 main”的 CLI 或 UI 入口：`worktree` 子命令只有 `list/show/activate/current/rm/ps/create/set`，没有 `merge`/`merge-back`；`merge_ready` 只是消息类型，Coordinator 收到后不做动作；本地只有 `pull --ff-only` 与远程 rebase 的 `merge --ff-only` 兜底。实际合并走 GitHub/GitLab 的 PR/MR（`gh pr merge` / `glab mr merge`）或 Agent 自己执行 `git merge`。（`src/cli/specs/core.ts:48-118`；`src/cli/specs/worktree-create.ts:5`；`src/cli/specs/worktree-set.ts:5`；`src/main/runtime/orchestration/coordinator/coordinator.ts:186-210`；`src/main/git/remotes/remote.ts:125-132`；`src/main/github/client/merge/merge-pr.ts:95`；`src/main/gitlab/merge-requests/merge-request-state-mutations.ts:95-112`）（5bd2827）

**冲突呈现与处理。** 通过 `.git/MERGE_HEAD`、`rebase-merge/`、`rebase-apply/`、`CHERRY_PICK_HEAD`、`REVERT_HEAD` 检测当前操作，支持 `merge --abort` / `rebase --abort` 等；merge 完成用 `commit --no-edit --cleanup=strip`。UI 会把冲突文件、操作类型、continue/skip 命令组织成一段 Agent 提示词（含“不要 reset --hard / checkout . / stash”等保护规则），让用户点一下交给 Agent 解决。远程同步优先 rebase，无 HEAD 时 `merge --ff-only`，并使用临时 `refs/orca/rebase/<uuid>`。（`src/main/git/source-control/mutations/git-conflict-operation.ts:14-73`；`src/main/git/source-control/mutations/commit-changes.ts:17-27`；`src/shared/source-control/recovery/source-control-conflict-prompts.ts:86-124`；`src/main/git/remotes/remote-rebase.ts:18-108`）（5bd2827）

### 可复用度

- **高**：删除前 preflight + 安全分类 + Windows 原生删除兜底 + 后台删除持久化/恢复。这套“宁可拒绝也不误删”的分层，可直接按我们自己的目录约定重写。
- **高**：`-c core.longpaths=true` 的按次注入、`nestWorkspaces` 路径布局、Unicode 名称 sanitize、`--no-track -b` 创建新分支。
- **中**：预制备 checkout（锁 + reset + 回滚）复杂度高，收益是创建延迟；我们可以先做“串行创建 + 失败回滚”，暂不做预制备池。
- **中**：冲突检测与“把冲突交给 Agent”的提示词模板；提示词里的保护规则值得直接借鉴。
- **低**：海洋生物命名、`branch.<name>.base` 元数据、`push.autoSetupRemote` 自动设置——属于产品口味/便利性，不是我们必须复刻的机制。

### 与我们的差异

- 我们当前的设计建议是“每个任务一个 worktree、清理时保留分支引用、并发上限 4”（`docs/OPEN_QUESTIONS.md:28-43,161-171`，尚未在代码中落地）；Orca 的“每 worker 一个 worktree（可选择 current / new-child / new-top-level）”比我们更灵活，但默认同样是一任务一隔离。
- Orca 把“合并回主分支”交给 PR/MR 与 Agent；我们需要在自己的编排层明确“合并由谁触发、冲突由谁处理”，不能假设有现成入口。
- Orca 的删除安全依赖大量 Git 内部状态探测；我们在 Windows 上必须保留同等强度的“脏区/嵌套 worktree/长路径”防护，否则 Electron 壳下的误删代价更高。

---

## 2. Agent 启动与状态识别

### 位置

- 启动模式决策：`src/main/agent-launch/agent-launch-mode.ts:88-173`（降级原因映射 `67-85`）
- 启动执行：`src/main/agent-launch/agent-launch-executor.ts:58-215`
- RPC 表面：`src/main/runtime/rpc/methods/agent-launch/agent-launch-surfaces.ts:39-121,122-198,199-225`
- 终端 Agent 配置：`src/shared/agent-launch/catalog/tui-agent-config.ts:16-72`
- 权限参数：`src/shared/agent-launch/permissions/tui-agent-permissions.ts:6-52`、`src/shared/agent-launch/permissions/codex-permission-policy.ts:21-62`
- 结构化 Codex：`src/main/codex/app-server/codex-app-server-session.ts:1-120`、`src/main/codex/structured/launch/codex-structured-launch-args.ts:1-95`、`src/main/codex/structured/turns/codex-structured-turn-permission.ts:45-80`、`src/main/codex/structured/prompts/codex-prompt-registry.ts:25-28`、`src/main/codex/structured/prompts/codex-server-request-disposition.ts:30-89`
- 状态契约：`src/shared/agent-status/contracts/agent-status-types.ts:1-40`、`src/shared/agent-status/lifecycle/agent-transitions.ts:1-70`、`src/shared/agent-status/lifecycle/agent-turn-outcome.ts:1-40`、`src/shared/agent-status/lifecycle/agent-main-agent-verdict.ts:28-57`
- Hook 通道：`src/main/agent-hooks/README.md:1-112`、`src/main/agent-hooks/installation/managed-agent-hook-registry.ts:36-60`、`src/shared/agent-hook-listener/transport/agent-hook-endpoint-file.ts:1-30`、`src/main/agent-hooks/server/server-lifecycle.ts:87-199`
- Codex hook 定义：`src/main/codex/hooks/definitions/codex-hook-definition.ts:29-41`
- OSC 通道：`src/shared/agent-status/transport/agent-status-osc.ts:7,67-120`
- 用量：`src/main/codex-usage/scanner.ts:31-80`、`src/main/codex-usage/codex-usage-record-parser.ts:60-90`、`src/main/codex-usage/codex-session-file-discovery.ts:68-96`、`src/main/claude-usage/transcript-usage-projection.ts:117-160`、`src/main/rate-limits/service/rate-limit-service.ts`
- Worker 权限审批：`src/shared/orchestration/approvals/worker-approval-payload.ts:11-84`、`src/main/runtime/orchestration/workers/approvals/worker-approval-report.ts:18-80`、`src/main/runtime/orchestration/workers/approvals/terminal-worker-approval-hold.ts:18-119`、`src/cli/specs/orchestration-worker-specs.ts:103-130`

### 机制

**两条启动路径。** `decideAgentLaunchMode` 依据“设置偏好 + surface + 是否复用终端 + 自定义 cwd + 远端/WSL + 客户端能力”决定 `structured` 或 `terminal`；不支持结构化时降级为终端（不会拒绝启动）。终端路径调用 `runtime.createTerminal`，可带 `startupAgent`、`startupPrompt`、`agentArgs`、`launchPreferences`、`accountEnv`；结构化路径创建 session。（`src/main/agent-launch/agent-launch-mode.ts:88-173`；`src/main/runtime/rpc/methods/agent-launch/agent-launch-surfaces.ts:122-198`）（5bd2827）

> 注：降级原因里存在 `chat_unavailable_on_windows`（`agent-launch-mode.ts:83`），但平台门 `structuredChatUnavailableOnPlatform` 在当前提交对所有 Agent/平台恒返回 `false`（`src/shared/agent-session/capabilities/structured-chat-platform-support.ts:1-6`）。因此**不能**据此断言“Windows 上没有结构化 Chat”；见“未验证”。

**终端启动细节。** Claude 的 prompt 注入是 `argv` 模式，草稿用 `--prefill`，就绪信号是 `claude-composer-prompt`；Codex 也是 `argv`，就绪信号 `codex-composer-prompt`、超时 20s、提交重试 1.2s；两者都靠“composer-ready”标记避免“粘贴到一半就回车”。（`src/shared/agent-launch/catalog/tui-agent-config.ts:16-72`）（5bd2827）

**权限参数（终端）。** Auto 模式给 Claude `--permission-mode auto`、Codex `--approve-for-me`；YOLO 模式给 Claude `--dangerously-skip-permissions`、Codex `--dangerously-bypass-approvals-and-sandbox`。这些是 Agent 自己的审批策略，Orca 在终端里并不居中拦截。（`src/shared/agent-launch/permissions/tui-agent-permissions.ts:6-52`）（5bd2827）

**结构化 Codex。** 启动参数解析会主动丢弃 `-a/--ask-for-approval`、`-s/--sandbox`、`--dangerously-bypass-approvals-and-sandbox`、`--approve-for-me` 等，改为在 thread/turn RPC 上设置 `approvalPolicy` / `approvalsReviewer` / `sandboxPolicy`；三种策略为 `full-access`（never + danger-full-access）、`auto`（on-request + workspace-write + auto_review）、`ask`（on-request + read-only + user）。审批请求（`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/tool/requestUserInput`、MCP elicitation）被注册成持久化 prompt，未建模的请求一律给安全拒绝/中止。（`src/main/codex/structured/launch/codex-structured-launch-args.ts:1-95`；`src/shared/agent-launch/permissions/codex-permission-policy.ts:21-62`；`src/main/codex/structured/turns/codex-structured-turn-permission.ts:45-80`；`src/main/codex/structured/prompts/codex-prompt-registry.ts:25-28`；`src/main/codex/structured/prompts/codex-server-request-disposition.ts:30-89`）（5bd2827）

**状态来源（两条通道，hook 优先）。** 一条是“每 Agent 的 managed hook/plugin/extension”POST 到本机回环 HTTP 服务（端点文件写 `ORCA_AGENT_HOOK_PORT/TOKEN/ENV/VERSION`，脚本 POST `/hook/<source>`）；另一条是 Agent 自己往 PTY 写 OSC 7501（Program Status）或 Orca 自定义的 OSC 9999 JSON。hook 说得清时 hook 赢；hook 关闭/未安装/静默 2 分钟时由 OSC 补位，下一个 hook 事件再抢回。（`src/main/agent-hooks/README.md:8-27`；`src/shared/agent-hook-listener/transport/agent-hook-endpoint-file.ts:1-30`；`src/main/agent-hooks/installation/scripts/hook-post-command.ts:60`；`src/shared/agent-status/transport/agent-status-osc.ts:7,67-120`）（5bd2827）

**状态机。** 行级状态只有 `working | blocked | waiting | done`；展示相位是 `needs-you | done | working | rest`。`blocked`/`waiting` 归为“需要你”，`done` 若被用户中断则归为 `rest`（不产生“完成”新闻）。结束回合另有 verdict：`success | failure | cancellation | superseded | interruption | unconfirmed`，`failure/interruption` 显示为失败，`unconfirmed` 表示“无法证明结束”，永不当作成功。（`src/shared/agent-status/contracts/agent-status-types.ts:31-32`；`src/shared/agent-status/lifecycle/agent-transitions.ts:9-70`；`src/shared/agent-status/lifecycle/agent-turn-outcome.ts:1-40`；`src/shared/agent-status/lifecycle/agent-main-agent-verdict.ts:28-57`）（5bd2827）

**Codex 具体事件映射。** Orca 往托管 `CODEX_HOME` 的 `hooks.json` 写 `SessionStart / UserPromptSubmit / PreToolUse / PermissionRequest / PostToolUse / SubagentStart / SubagentStop / Stop / Interrupt`；`PermissionRequest` 只标记“在等”，不代替 Agent 决策。注意 Orca 用的是 `<userData>/codex-runtime-home/home` 这个镜像 home，并把真实 `~/.codex` 的 skills/hooks/plugins/prompts/AGENTS.md/rules 同步进去。（`src/main/codex/hooks/definitions/codex-hook-definition.ts:29-41`；`src/main/codex/configuration/homes/codex-home-paths.ts:41-54`）（5bd2827）

**用量/token。** 没有实时 token 流：Codex 用量由扫描 `~/.codex/sessions`（含托管 home 的 sessions）下的 rollout `.jsonl` 得到，解析每条记录的 usage 增量并做聚合/成本估算；Claude 用量由扫描 transcript 的 usage 字段得到。速率限制则是用本机已有的登录凭据去请求 provider 的用量接口（Codex backend / Claude OAuth 等），用于展示窗口余量，并按 reset 时间安排“到点自动续跑”（`StructuredAgentSessionUsageLimitContinue`）；这是 provider 限流恢复，不是自设预算。（`src/main/codex-usage/scanner.ts:31-80`；`src/main/codex-usage/codex-session-file-discovery.ts:68-96`；`src/main/claude-usage/transcript-usage-projection.ts:117-160`；`src/main/rate-limits/providers/codex/codex-backend-auth.ts:66-89`；`src/main/rate-limits/providers/claude/claude-oauth-credentials.ts:118-146`；`src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue.ts:34-70`）（5bd2827）

**终端模式能否做预算统计与审批拦截？**

- 预算统计：**只能事后**。token 来自会话文件扫描，天然滞后；全仓库检索 `budget` 未发现阈值、暂停或拦截逻辑，只有成本估算与速率限制展示。
- 审批拦截：**部分、且只对 Claude Code POSIX 有效**。只有 Claude 的 POSIX 脚本会等待 Orca 的 `hookSpecificOutput`（可 `deny` 或 `updatedInput`，最多等 8s）；Claude 的 Windows `.cmd`、Codex、Droid、Devin、Kimi、Muse、ZCode、DSH、Command Code、Copilot、Grok、Antigravity 等脚本都丢弃回复，只做观测（走同一 Claude 脚本的 OpenClaude/Qoder/Qwen/CodeBuddy 是否遵从未验证）。因此“在终端里统一拦审批/卡预算”在 Orca 的架构下做不到；它把这件事让给了 Agent 自身参数或结构化 Chat。
  （`src/main/agent-hooks/README.md:93-110`；`src/shared/agent-launch/permissions/tui-agent-permissions.ts:6-52`）（5bd2827）
- 但 Orca 仍把 **Claude 终端 worker** 与 **结构化 chat** 的权限提示做成持久记录：`WorkerApprovalPayload` 带 `approvalId/state/allowedActions/outcome.by/reason`，随 escalation 上报；协调者可用 `orca orchestration approve/deny --dispatch ... --prompt ... --reason ...` 回答，用户设置可禁止协调者 allow，`personOnly` 提示只能由本人在 worker 终端回答。Windows/WSL/SSH 的 Claude 终端没有可回答的 hook 通道（`canAnswerPane=false`），所以这条链路在 Windows 上也不成立。它仍是一次性 allow/deny，不是通用拦截或预算闸门。
  （`src/shared/orchestration/approvals/worker-approval-payload.ts:11-84`；`src/main/runtime/orchestration/workers/approvals/terminal-worker-approval-hold.ts:18-119`；`src/cli/specs/orchestration-worker-specs.ts:103-130`）（5bd2827）

### 可复用度

- **高**：状态机与 verdict 语义（尤其是 `unconfirmed` 永不等于成功、`sessionBoundary` 不算完成、用户中断不算新闻）。这套判定能直接指导我们的运行状态与存证结论。
- **高**：`hooks.json` 事件集与“composer-ready 再提交”的终端注入策略（含 Codex 20s 超时、1.2s 重试、Windows Alt+Enter 换行）。
- **高**：结构化路径“启动参数丢弃 + thread/turn RPC 设置权限 + 审批请求建模成持久 prompt”的做法，是我们做审批门禁的正确方向。
- **中**：OSC 7501/9999 兜底。实现成本不低，且只有部分 Agent 支持；我们可以先只做 hook + 进程/标题启发，OSC 作为后续增强。
- **低**：多账号托管 home（复制/镜像 `~/.codex`、各账号独立 auth）与“读本机凭据查速率限制”。这与我们“不读 Agent 登录文件、只给子进程注入环境变量”的硬约束冲突。

### 与我们的差异

- 我们的 `AgentAdapter` 契约要求“无头单次执行 + 统一事件流 + 运行中 steer + 终止进程树 + 能力声明”，并且明确“只做只读探测，不读取登录凭据内容”（`docs/AGENT_ADAPTER_INTERFACE.md:14-100`）。Orca 的终端路径是“PTY + hook”，结构化路径是“每家 Agent 的私有协议”，两者都不是我们契约里的“无头 JSONL 事件流”。
- 我们的审批门禁必须在**我们自己的控制层**完成；Orca 的经验说明：终端模式下无法统一拦截，所以我们必须要求 Codex/Claude 以可拦截的模式启动（结构化或受控无头），否则审批只能是“事后审计”。
- 我们的预算必须在**派发前/运行中**生效；Orca 的“事后扫描”只能作为对账，不能作为闸门。

---

## 3. 协调者与工作者

### 位置

- 数据模型与 schema：`src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts:1-200`、`src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts:150-266`、`src/main/runtime/orchestration/db/orchestration-records.ts:1-140`
- Coordinator：`src/main/runtime/orchestration/coordinator/coordinator.ts:14-120,132-210,212-317`、`src/main/runtime/orchestration/coordinator/dispatch/coordinator-task-dispatch.ts:31-140`、`src/main/runtime/orchestration/coordinator/coordinator-dag-convergence.ts:1-30`
- 任务依赖提升：`src/main/runtime/orchestration/db/tasks/task-store.ts:38-90,209-235`
- Worker 启动：`src/cli/orchestration/workers/worker-launch-handler.ts:40-120`、`src/main/runtime/orchestration/workers/launch/worker-dispatch-preamble.ts:84-140`
- CLI 契约：`src/cli/specs/orchestration.ts:1-120`、`src/cli/specs/orchestration-worker-specs.ts:1-100`、`skill-guides/orchestration/references/coordinator-loop.md:1-21`
- 身份与 RPC：`src/cli/orchestration/identity/terminal-identity.ts:20-52`、`src/cli/runtime/client.ts:70-90`
- 并发与嵌套：`src/shared/orchestration/workers/nested-worker-depth.ts:1-40`、`src/main/daemon/admission/system-pty-limit.ts`

### 机制

**Run / Task / Dispatch。** `runs` 是命名空间与信箱；`tasks` 有 `spec/status/deps/parent_id/result`，`deps` 是 JSON 数组文本；`dispatch_contexts` 记录一次派发的 assignee、pane、process incarnation、depth、consumer_generation、failure_count、circuit_broken 等；`messages` 有 9 种类型（`status/dispatch/worker_done/merge_ready/escalation/handoff/decision_gate/question/heartbeat`）；`decision_gates` 存问题/选项/结论。（`src/main/runtime/orchestration/db/schema/create-core-tables-sql.ts:1-120`；`src/main/runtime/orchestration/db/schema/create-graph-tables-sql.ts:200-266`；`src/main/runtime/orchestration/db/orchestration-records.ts:6-40`）（5bd2827）

**谁拆任务？** 协调者 Agent 自己。`Coordinator.decompose()` 不调用 LLM，只在任务为空时抛错：“No tasks found. Create tasks with orchestration.taskCreate before running the coordinator.”；技能文档的循环也是“`run-create` → `task-create --deps` → `task-list --ready` → `worker-start`”。（`src/main/runtime/orchestration/coordinator/coordinator.ts:144-156`；`skill-guides/orchestration/references/coordinator-loop.md:1-20`）（5bd2827）

**DAG 语义。** 插入任务时若 `deps` 为空则状态 `ready`，否则 `pending`；某任务完成时，在同一事务里把依赖它的 `pending` 任务提升为 `ready`。Coordinator 每 tick 取 `status='ready'` 的任务派发；若没有 active 任务但有 blocked 任务，日志提示“卡住了，需要解 decision gate”。（`src/main/runtime/orchestration/db/tasks/task-store.ts:56-90,209-235`；`src/main/runtime/orchestration/coordinator/coordinator-dag-convergence.ts:1-30`）（5bd2827）

**启动工作者。** `orca orchestration worker-start` 支持 `--task`（已有任务）或 `--spec/--spec-file`（新建任务），`--deps`、`--parent`、`--worktree current|new-child|new-top-level`、`--agent claude|codex|...`、`--terminal <handle>`、`--model/--effort`、`--base-branch`、`--on <server>`。它会创建 worktree/终端、启动 Agent，并把一段 preamble 作为第一轮输入。（`src/cli/specs/orchestration-worker-specs.ts:4-60`；`src/cli/orchestration/workers/worker-launch-handler.ts:40-120`）（5bd2827）

**preamble（让 Agent 会用 Orca）。** 注入内容包括：你是被派发的工作者、coordinator 地址（或“无收件人即发给 coordinator”）、Task ID、Dispatch ID、`orca orchestration check/ask/send --type escalation/worker_done` 的具体命令、完成后必须发一次 `worker_done`（含 outcome 与三句话总结）、不要用本地 AskUserQuestion（coordinator 看不见）等。终端工作者还会被提示：用 `orca terminal create/split` 开的终端会随 worker 关闭。（`src/main/runtime/orchestration/workers/launch/worker-dispatch-preamble.ts:84-140`）（5bd2827）

**Agent 控制 Orca 的接口形态。** 就是 **CLI + 本机 RPC**：Agent 在终端里执行 `orca orchestration ...`，CLI 通过本机 socket 连到运行时，调用 `orchestration.taskCreate/taskList/workerStart/dispatch/workerShow/workerRead/workerStop/...`。调用者身份来自 `--from`、注入的 `ORCA_TERMINAL_HANDLE`、或结构化会话的 session 标记；没有身份时会拒绝，避免误用兄弟 pane 的身份。（`src/cli/orchestration/identity/terminal-identity.ts:20-52`；`src/cli/orchestration/workers/worker-launch-handler.ts:81-97`；`src/cli/specs/orchestration.ts:1-120`）（5bd2827）

**消息与升级。** 工作者可 `ask`（问题）、`send --type escalation`（阻塞需协调者行动）、`worker_done`（成功/失败）；Coordinator 处理 `worker_done` 结算任务、`escalation` 触发 circuit breaker、`decision_gate` 打开决策门并重新阻塞任务。`question` 的答复用 `orchestration reply --id`。跨机通过 paired server 转发，`--on-client` 还可发给另一台电脑上的 bot（需对方人工批准一次）。（`src/main/runtime/orchestration/coordinator/coordinator.ts:158-210`；`src/cli/specs/orchestration.ts:40-80`）（5bd2827）

**权限审批回传。** Claude 终端 worker 或结构化 chat 的权限提示会被持久化为 `WorkerApprovalPayload`（`approvalId/state/allowedActions/outcome`），随 escalation 上报并可按 `dispatchId + approvalId` 查询；协调者用 `orca orchestration approve/deny --dispatch ... --prompt ... --reason ...` 回答，用户设置可禁止协调者 `allow`，`personOnly` 提示只能由本人在 worker 终端回答。allow/deny 只选一次性的 `allow_once`/`reject_once`，不会形成常驻规则；Windows/WSL/SSH 的 Claude 终端没有可回答的 hook 通道。（`src/shared/orchestration/approvals/worker-approval-payload.ts:11-84`；`src/main/runtime/orchestration/workers/approvals/worker-approval-report.ts:18-80`；`src/cli/specs/orchestration-worker-specs.ts:103-130`）（5bd2827）

**并发上限。** Coordinator 的 `maxConcurrent` 默认 4，按 `dispatched` 数量算空槽；每 tick 最多新建一个终端，避免 spawn 爆发。嵌套深度默认 4（`ROOT_DISPATCH_DEPTH=0`，第一代 worker 为 1），超过即拒绝并提示“在当前终端完成”。daemon 另有系统 PTY 上限与准入等待。（`src/main/runtime/orchestration/coordinator/coordinator.ts:21-54,226-300`；`src/shared/orchestration/workers/nested-worker-depth.ts:1-40`；`src/main/daemon/admission/system-pty-limit.ts`）（5bd2827）

**Worker 生命周期。** 完成后默认自动释放（`WORKER_TERMINAL_AUTO_RELEASE_GRACE_MS = 2 * 60_000`），`--keep-open` 可保留；`workerRetain/workerRelease/workerStop/workerAbandon` 有独立 receipt 与恢复语义；新建 worktree 的 worker 在 receipt 说 `keepOpenByDefault` 时默认保留，避免误关用户还要用的会话。（`src/main/runtime/orchestration/db/worker-terminal/worker-terminal-auto-release.ts:10`；`src/cli/specs/orchestration-worker-specs.ts:50`；`src/shared/orchestration/workers/worker-auto-close.ts`）（5bd2827）

### 可复用度

- **高**：Run/Task/Dispatch 三层模型与 `deps` DAG + 完成时提升 ready 的事务语义；可直接映射到我们的 Goal/Task/Dispatch。
- **高**：`worker_done` 必须带 outcome、完成只认一次、重复/过期 dispatch 拒绝（`stale_dispatch`/`inactive_dispatch`）——这是防“假完成”的关键。
- **高**：preamble 把“身份、任务号、可用命令、完成协议、禁止本地提问”一次讲清，减少 Agent 乱猜；我们可以照此写自己的 worker 提示词。
- **中**：Coordinator 的轮询实现（2s tick、内存状态）适合单机小规模；我们若要多项目/多用户，应改成事件驱动 + 持久队列。
- **中**：decision gate / escalation / circuit breaker 的概念很好，但 Orca 的实现与它的消息系统耦合较深，建议我们按自己的审批模型重做，而不是照搬表结构。
- **低**：`--on-client` 跨电脑 bot 批准、paired server 联邦转发——超出我们当前范围。

### 与我们的差异

- 我们的“自动 / 独立完成 / 团队协作（router|single|multi）”是产品层模式；Orca 没有这三种模式的枚举，它是“一个 coordinator + 任意多 worker + 可选嵌套”的通用编排。我们需要在派发前把模式翻译成“是否创建 worker、并发多少、是否需要协调者”。
- 我们的审批门禁是业务概念（高危操作人工决策单）；Orca 的审批是“Agent 权限请求”（有 `approvalId/outcome` 记录与 approve/deny CLI）和“decision gate”，前者是运行时权限，后者是任务级提问，二者都不等同于我们的审批单与预授权规则。
- 我们的预算与存证必须进入派发/结算主路径；Orca 的 Coordinator 结算只看 `worker_done` 与任务状态，不看成本。

---

## 4. Diff 审查与批注回传

### 位置

- 数据结构：`src/shared/file-review/diff-comment-types.ts:1-40`、`src/shared/file-review/diff-comment-schema.ts:1-39`
- 文本格式化：`src/shared/file-review/diff-comments-format.ts:1-40`
- 多端合并：`src/shared/file-review/diff-comment-mutation.ts:1-42`
- 存储：`src/main/workspaces/catalog/folder-workspace-diff-comments.ts:1-35`、`src/main/ipc/worktrees/metadata/worktree-metadata-merge.ts`
- 发送入口：`src/renderer/src/components/editor/diff/review/DiffNotesSendMenu.tsx:1-114`、`src/renderer/src/components/editor/review-note-delivery/NotesSendMenu.tsx:1-160`、`src/renderer/src/components/editor/review-note-delivery/ReviewNotesSendMenuContent.tsx:1-120`
- 目标解析与投递：`src/renderer/src/lib/agent-session/messaging/notes-send-agent-targets.ts:1-90`、`src/renderer/src/lib/agent-session/messaging/agent-message-send.ts:1-80`

### 机制

**数据结构（锚点）。** `DiffComment` 字段：`id / worktreeId / filePath / source('diff'|'markdown') / selectedText? / startLine? / lineNumber / body / createdAt / updatedAt? / sentAt? / scope('unstaged'|'staged'|'branch')? / oldPath? / diffIdentity? / side:'modified'`。`lineNumber` 为 0 表示整文件备注；`startLine <= lineNumber` 表示范围；`side` 目前固定 `modified`，为未来“原侧批注”预留。锚点不是 Git diff 的 hunk 偏移，而是“文件路径 + 行号/范围 + scope + diffIdentity（diff 身份快照）”。（`src/shared/file-review/diff-comment-types.ts:1-40`；`src/shared/file-review/diff-comment-schema.ts:1-39`）（5bd2827）

**存储。** 批注挂在 worktree 元数据（`orca-data.json` 的 WorktreeMeta）上；folder workspace 则按 workspace id 存一个 `Record<string, DiffComment[]>`。写入用 `diffCommentsBase` 做三方合并：只应用本写入者相对 base 的增删改，避免另一台设备的编辑被覆盖。（`src/main/workspaces/catalog/folder-workspace-diff-comments.ts:1-35`；`src/shared/file-review/diff-comment-mutation.ts:1-42`）（5bd2827）

**格式化。** `formatDiffComment` 输出确定性文本：`File: <path>` / `Line: n` 或 `Lines: a-b` 或 `Scope: file` / `User comment: "<转义后的正文>"`；markdown 来源额外输出 `Source: markdown` 与 `Excerpt:` 引用块（因为文件被编辑后行号会漂移，选中文本才是稳定锚点）。正文会转义反斜杠、双引号、换行，保证跨客户端/Agent 可解析。（`src/shared/file-review/diff-comments-format.ts:1-40`）（5bd2827）

**回传给谁。** UI 的“Send notes to an agent”会列出**同一 worktree 内正在运行的 Agent**（终端或结构化会话），也可选择新启动一个 Agent；发送时把若干条批注合并成一个 prompt，投递方式为：终端 Agent 用“粘贴 + 提交”（或只留在输入框），结构化会话用其消息发送接口；发送成功后给批注打 `sentAt`，编辑会清空 `sentAt`。（`src/renderer/src/components/editor/diff/review/DiffNotesSendMenu.tsx:1-114`；`src/renderer/src/components/editor/review-note-delivery/NotesSendMenu.tsx:1-160`；`src/renderer/src/lib/agent-session/messaging/agent-message-send.ts:1-80`）（5bd2827）

**与当前会话的关系。** 不是“新建一个审查会话”，而是把文本注入到用户选中的那个**活着的会话**；如果结构化会话还在启动，会等它就绪；如果会话已失败，会尝试带消息重启。批注本身不进入 Agent 的协议层，Agent 只是收到一段人类可读的 prompt。（`src/renderer/src/lib/agent-session/messaging/agent-message-send.ts:20-80`；`src/renderer/src/lib/agent-session/messaging/notes-send-agent-targets.ts:1-90`）（5bd2827）

### 可复用度

- **高**：`DiffComment` 的字段设计与“行号会漂移 → 用 selectedText + diffIdentity 兜底”的经验，可直接用于我们的 diff 批注。
- **高**：`formatDiffComment` 的确定性文本格式（含转义规则）非常适合作为“人 → Agent”的桥；简单、可测试、跨模型稳定。
- **高**：`sentAt` + base/current/requested 三方合并，解决多端/多窗口同时编辑批注的冲突。
- **中**：“发给同 worktree 的运行中会话”这一交互模型；我们需要决定是否允许发给“新建审查会话”，以及是否要求会话处于空闲。
- **低**：把批注存进 `orca-data.json` 的 WorktreeMeta；我们有自己的持久化层，应存到自己的证据/审查表。

### 与我们的差异

- 我们的批注需要进入**存证链**（谁在哪个提交/哪个 diff 上提了什么、何时发给哪个 Agent、Agent 如何回应）；Orca 的批注只是工作区元数据 + 一次性 prompt，没有审计语义。
- 我们的审批门禁要求“批注回传后 Agent 的修改仍需审批”；Orca 把批注直接投进 Agent，后续修改仍走 Agent 自身权限（终端模式下不可拦）。
- 我们可以借鉴其“文本锚点 + 转义格式”，但不应把 `side` 永久固定为 `modified`；我们的审查可能需要原侧/新侧双向锚点。

---

## 5. 通知与“需要输入”

### 位置

- 触发与状态映射：`src/shared/agent-status/lifecycle/agent-transitions.ts:9-70`、`src/shared/notifications/mobile-push-alert.ts:24-40`、`src/shared/notifications/notification-source-gate.ts:7-24`
- 桌面投递：`src/main/notifications/notification-delivery-service.ts:1-180`、`src/main/notifications/desktop-notification.ts`、`src/main/notifications/desktop-away-state.ts`
- 结构化会话触发：`src/main/runtime/agent-session/lifecycle/structured-agent-session-mobile-attention.ts:143-210`
- 无窗口主机推送：`src/main/runtime/push/notifications/terminal-agent-phone-push.ts:1-200`
- 手机契约：`src/shared/notifications/mobile-push-contract.ts:1-90`、`src/shared/notifications/mobile-push-alert.ts:24-60`
- 手机回复 RPC：`src/main/runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-prompt-response.ts:16-46`、`src/shared/rpc-contract/rpc-params-catalog.generated.ts:1186-1188`
- 手机中继：`src/main/runtime/mobile-desktop-relay/mobile-desktop-relay.ts:1-90`、`src/main/runtime/push/notifications/runtime-mobile-notification-controller.ts:1-120`

### 机制

**触发条件。** 只有状态转移产生新闻：进入 `needs-you`（`blocked`/`waiting`）→ `needs-input`；进入 `done` → `turn-finished`；`turn-finished` 且 verdict 为失败 → `errored`。`sessionBoundary`（连接/恢复/clear 导致的 done）不产生完成通知；用户主动 Stop 归为 `rest`，也不算新闻。另有 `terminal-bell` 与插件通知源。（`src/shared/agent-status/lifecycle/agent-transitions.ts:9-70`；`src/shared/agent-status/contracts/agent-status-types.ts:200-215`）（5bd2827）

**手机状态映射。** `agentState` 为 `blocked/waiting/needs-input` → push 状态 `needs-input`；`done/finished/undefined` → `finished`；`working` 不发 push。手机过滤器支持 `onlyWhenDesktopAway`、`onlyWhenAgentNeedsInput`、`sound`、`badge`。（`src/shared/notifications/mobile-push-alert.ts:24-40`；`src/shared/notifications/mobile-push-contract.ts:1-60`）（5bd2827）

**通道。** 桌面：Electron 原生通知 + 托盘 attention（窗口不可见时置 attention，即使桌面通知被设置关掉）；手机：经 gateway 的 APNs/FCM push。桌面与手机共享同一套 source gate 设置，手机只有在桌面设置允许时才收到。（`src/main/notifications/notification-delivery-service.ts:96-140`；`src/shared/notifications/notification-source-gate.ts:7-24`）（5bd2827）

**去重与冷却。** 通知有 delivery id（含 execution host）、按 `attentionKey`/worktree 去重、burst cooldown、已读确认（acknowledgement）与 dismissal 持久化；窗口可见时桌面可跳过，但托盘 attention 仍会置位。（`src/main/notifications/notification-delivery-service.ts:60-140`；`src/main/runtime/push/notifications/runtime-mobile-notification-controller.ts:1-120`）（5bd2827）

**手机回复链路（架构）。** 手机通过 WebSocket 连到“桌面中继”或“运行时服务器”，使用与桌面客户端相同的 RPC 契约；结构化会话的审批/问题用 `agentSession.respondToApproval` / `agentSession.respondToQuestion`，已读用 `agentSession.acknowledgeAttention`；终端 worker 的权限提示则走 `orchestration.approvalAnswer`（CLI 为 `orca orchestration approve/deny`）。中继只转发 execution-host 方法并做 stream id 重编号；它会把请求里的上游 `desktop-token` 替换成 host token 后再转发，并剥掉 `deviceToken`/`executionHost` 字段，避免桌面令牌出现在中继下游。无窗口的执行主机（如 orcad）会直接按桌面规则给手机推送。（`src/main/runtime/mobile-desktop-relay/mobile-desktop-relay.ts:30-60`；`src/main/runtime/mobile-desktop-relay/relayed-phone-frames.ts:16-33`；`src/main/runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-prompt-response.ts:16-46`；`src/cli/specs/orchestration-worker-specs.ts:103-130`；`src/main/runtime/push/notifications/terminal-agent-phone-push.ts:1-60`）（5bd2827）

### 可复用度

- **高**：状态 → 新闻 → 通知的三层拆分（`AgentPhase`/`AgentTransition`），尤其是“sessionBoundary 不算完成、用户中断不算新闻”的规则。
- **高**：`attentionKey` 去重 + 冷却 + 已读 ack 的设计；避免 Agent 反复刷屏。
- **高**：手机回复复用同一 RPC 契约，而不是另建一套“回复 API”；这能让桌面/手机/CLI 行为一致。
- **中**：托盘 attention 与“桌面静音不影响手机”的分层；我们要做 Electron 壳，值得保留。
- **低**：APNs/FCM gateway 与跨机 relay 的具体实现；我们短期只需要桌面通知，最多加一个 IM webhook。

### 与我们的差异

- 我们的“需要输入”主要是**审批单**与**澄清问题**；Orca 的 needs-input 是 Agent 权限提示/提问。我们可以复用其“状态转移才通知”的规则，但通知内容必须指向我们的审批单 ID，而不是一段 Agent 文本。
- Orca 的通知不携带预算/审批上下文；我们需要在通知里带上“哪个任务、哪个审批、超时时间、预算余量”。
- Orca 手机端可直接批准 Agent 权限；我们的手机端若批准，必须落到我们的审批与存证链，而不是直接放行子进程。

---

## 6. 进程与持久化架构

### 位置

- Electron 入口：`src/main/index.ts:1-25`；渲染层 `src/renderer/`；预加载 `src/preload/`
- 终端 daemon：`src/main/daemon/daemon-entry.ts:1-60`、`src/main/daemon/AGENTS.md:1-50`、`src/main/daemon/launch/daemon-spawner.ts`
- 应用退出：`src/main/core-desktop/desktop-core-shutdown.ts:228-245`
- 无头服务：`src/main/orcad/main.ts:1-50`
- CLI：`src/cli/index.ts`、`src/cli/runtime/client.ts:70-90`
- 状态文件：`src/main/persistence/loading-store/user-data-path.ts:11-24`、`src/main/runtime/orchestration/db/orchestration-db-file.ts:4-6`
- 结构化会话生命周期：`src/main/native-chat/agent-session-journal/journal-domain-control-command.ts:52,104,261`、`src/main/native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime.ts`

### 机制

**进程划分。** Electron main（`src/main/index.ts`，Node + Electron API）负责窗口、IPC、运行时服务、Agent 启动、结构化会话；renderer（React）只做 UI；preload 暴露受控 API；`shared/` 是跨进程契约。另有独立的 `orcad` 无头服务（同一套运行时，供远端/手机/服务器模式）与 `orca` CLI（通过本机 socket 调 RPC）。（`src/main/index.ts:1-25`；`src/main/orcad/main.ts:1-50`；`src/cli/runtime/client.ts:70-90`）（5bd2827）

**终端 daemon。** PTY 不在 Electron main 里，而在一个独立的 Node daemon 进程中：daemon 负责 spawn PTY、headless 终端仿真、屏幕快照/恢复、PTY 准入与进程作用域；通过 socket + token 文件 + pid 文件与客户端通信。daemon 的 socket 所有权有严格的“只替换自己证明已死的端点”协议，避免两个 daemon 互删 socket。（`src/main/daemon/daemon-entry.ts:1-60`；`src/main/daemon/AGENTS.md:1-50`）（5bd2827）

**应用关闭后 Agent 是否继续。** 终端 Agent：**继续**。正常退出应用时只 `disconnectDaemon()`，保留 detached daemon 以便下次热重连；只有 dev parent 退出等特殊情况才 `shutdownDaemon()`。结构化 Chat：**不继续**，它是 main 进程的子进程，退出时走 `shutdown-cut`/host teardown，子进程被杀。（`src/main/core-desktop/desktop-core-shutdown.ts:228-245`；`src/main/native-chat/agent-session-journal/journal-domain-control-command.ts:52,104`）（5bd2827）

**数据存放。** 工作区/布局/设置/批注等存在 `<userData>/orca-data.json`；编排数据存在 `<userData>/orchestration.db`（SQLite，含 runs/tasks/dispatch_contexts/messages/decision_gates/worker_* 等表）；结构化会话有独立的 SQL journal store；Agent 自己的 transcript 仍由 Codex/Claude 写在它们各自的 home 下，Orca 只读扫描。（`src/main/persistence/loading-store/user-data-path.ts:11-24`；`src/main/runtime/orchestration/db/orchestration-db-file.ts:4-6`；`src/main/native-chat/agent-session-journal/journal-sql-store.ts:1-30`）（5bd2827）

**恢复。** 应用启动会加载删除记录、恢复被中断的后台删除、恢复终端布局与 PTY（daemon 保留的会话可直接重连）；结构化会话有 journal 可恢复对话，但进程本身不跨应用退出。（`src/main/workspaces/removal/worktree-background-removal.ts:53-90`；`src/main/persistence/restoring-sessions/`）（5bd2827）

### 可复用度

- **高**：daemon 化 PTY 的总体架构（Electron 壳可重启，Agent 不中断），以及 socket/token/pid 的所有权协议。
- **高**：`orca-data.json`（轻量 UI 状态）与 `orchestration.db`（强一致任务状态）分开；我们也应把“展示状态”和“审计/任务状态”分开。
- **高**：正常退出保留 daemon、只在异常时关闭的取舍；这直接决定用户体验。
- **中**：结构化会话 journal 的 SQL 存储与 `shutdown-cut` 语义；我们可以先做 JSONL 追加，再演进到 SQL。
- **低**：`orcad` 无头服务与多执行主机/联邦；超出我们当前单机范围。

### 与我们的差异

- 我们后续要包 Electron 壳；如果 Agent 进程挂在 renderer 或 main 里，应用一关就全断。建议直接采用“独立 daemon 托管 Agent 进程”的形态，或至少让 Agent 进程 detached 并由我们自己的 supervisor 管理。
- 我们的存证要求“应用关闭也不丢证据”；Orca 的 daemon 保留 PTY 输出，但结构化会话被 cut 后只靠 journal 恢复。我们需要在 cut 之前落盘证据。
- 我们的数据目录要与项目目录分离（`docs/OPEN_QUESTIONS.md:20`），Orca 的 `userData` + `workspaceRoot` 分离正好对应。

---

## 7. 许可证与第三方依赖

### 结论

- 根 `LICENSE` 为 MIT，`Copyright (c) 2026 Lovecast Inc.`；MIT 允许商用、修改、再分发，条件是保留版权声明与许可全文。（`LICENSE:1-21`）（5bd2827）
- 仓库根**没有** `NOTICE` 文件；`package.json` 没有 `license` 字段，许可证以根 `LICENSE` 为准。（5bd2827）
- 随包第三方声明：
  - `resources/licenses/ripgrep/README.md:1-25`：ripgrep 双许可 MIT/Unlicense；PCRE2 BSD；musl MIT；jemalloc BSD-2-Clause；LLVM libunwind Apache-2.0 WITH LLVM-exception；sljit BSD-2-Clause；Rust crates 见 `RUST-CRATE-NOTICES.txt`（含 BSL-1.0 的 `ryu`）。
  - `resources/licenses/scowl/Copyright:1-20`：SCOWL 词表版权（Kevin Atkinson 等），要求版权与许可声明出现在所有副本与支持文档中。
  - `resources/licenses/shadcn/LICENSE-MIT`：shadcn 组件 MIT。
  - `docs/site/THIRD_PARTY_NOTICES.md:1-104`：Geist 字体 SIL OFL 1.1（Vercel）。
  - `mobile/packages/expo-two-way-audio/LICENSE`、`resources/plugins/launch/*/LICENSE`：各自独立许可。

### 直接复制代码的版权要求

- 复制 Orca 源码（含我们改造后的衍生代码）必须保留 `Copyright (c) 2026 Lovecast Inc.` 与 MIT 许可全文；建议在文件头或 `NOTICE`/`THIRD_PARTY_NOTICES` 中注明来源仓库、提交哈希与修改说明。
- 复制 Orca 内置的第三方组件（如 ripgrep 二进制、SCOWL 词表、Geist 字体、shadcn 组件）时，必须同时保留对应第三方许可；SCOWL 与 OFL 对“支持文档中的声明”有额外要求。
- `node_modules` 依赖（`@anthropic-ai/claude-agent-sdk@0.3.319`、`node-pty@^1.1.0`、`electron@43.8.10`、`react@~19.2.9`、`zod@~4.6.7`、`@xterm/xterm@6.1.0-beta.336`）的许可证未在本仓库内 vendored，**未验证**；引入前需单独核对。（`package.json:231,244,259,315,324,360`）（5bd2827）

---

## 8. 与 NexusAgent 的对照

### 8.1 逐项对照

| 维度 | Orca 现状（5bd2827） | NexusAgent 设计 | 结论 |
| :--- | :--- | :--- | :--- |
| Worktree 隔离 | 每 worker 可选 current / new-child / new-top-level；默认一任务一 worktree；创建/删除/恢复完整 | 设计建议：每任务一 worktree，清理保留分支，并发 4（`docs/OPEN_QUESTIONS.md:28-43,161-171`） | 方向一致；借鉴其删除防护与 Windows 长路径 |
| 审批门禁 | 终端模式仅 Claude POSIX hook 可 deny；结构化模式可拦 Codex 审批；权限提示有 `approvalId/outcome` 记录与 approve/deny CLI；无业务审批 | 控制层统一审批门禁 + 预授权规则（`docs/DOMAIN_MODEL.md`、`docs/AGENT_ADAPTER_INTERFACE.md`） | 我们必须自己做，且必须要求 Agent 以可拦截模式启动 |
| 预算 | 无阈值/暂停/拦截；只有事后 token 统计、成本估算、速率限制展示与 usage-limit 到点续跑 | 设计规则：80% 警告 / 100% 暂停并拦截发送/派发（`docs/OPEN_QUESTIONS.md:72-94`） | Orca 没有；这是我们的核心增量 |
| 存证 | 有 journal、transcript、attempt_observation_facts、worker archive；无哈希链/不可篡改 | EvidenceFile / EvidenceChainStep（`docs/DOMAIN_MODEL.md:23-24`） | 借鉴其“事实表 + 归档”，存证链自己做 |
| Codex 无头适配 | 终端 PTY + hooks；结构化 app-server；会镜像/管理 CODEX_HOME 与账号 | `AgentAdapter` 无头 JSONL、只注入子进程 env、不读登录文件（`docs/AGENT_ADAPTER_INTERFACE.md:14-100`） | 不采用其“读凭据/托管 home”；采用其“结构化 RPC + 权限在 RPC 上设”的思路 |
| Claude Code 无头适配 | 终端 PTY + hooks + Agent SDK（结构化） | 同上 | 同上 |
| Windows | 长路径、ConPTY、原生删除、Alt+Enter 换行都有专门处理 | 本机 Windows 优先 | 大量可复用经验 |
| 并发/依赖 | deps DAG + ready 提升；maxConcurrent 4；嵌套深度 4 | 任务 DAG + 并发上限 | 可直接借鉴 DAG 语义 |
| 通知 | 状态转移触发；桌面 + 托盘 + 手机 push；手机走同一 RPC | 审批/澄清通知 + 可能的 IM | 借鉴触发规则与去重 |
| Diff 批注 | 文件+行号/范围+scope+diffIdentity；文本注入运行中会话 | 审查批注 + 回传 Agent + 存证 | 借鉴数据结构与格式化；存证自己做 |

### 8.2 建议借鉴 / 建议自己做 / 不建议碰

| 建议借鉴 | 理由 |
| :--- | :--- |
| Worktree 删除前 preflight + 安全分类 + Windows 原生删除兜底 | 误删代价最高，Orca 的分层已被大量边界情况打磨过。 |
| `-c core.longpaths=true` 按次注入、Unicode 名称 sanitize、`--no-track -b` | 成本低、收益直接，Windows 上尤其必要。 |
| 后台删除持久化 + 启动恢复 + 孤儿目录处理 | 应用崩溃/断电后不留半删状态，符合我们对可靠性的要求。 |
| 状态机 + verdict（`unconfirmed` 不等于成功、`sessionBoundary` 不算完成） | 直接决定“任务是否真的完成”和存证结论。 |
| `worker_done` 一次性 + 过期/重复 dispatch 拒绝 | 防止 Agent 假完成、重复结算。 |
| DAG `deps` + 完成时事务内提升 ready | 简单可靠，适合我们的任务图。 |
| `DiffComment` 字段 + 确定性文本格式 + `sentAt` + 三方合并 | 批注回传的核心难点（锚点漂移、多端冲突）已被覆盖。 |
| 通知“只在状态转移时发” + `attentionKey` 去重 + 已读 ack | 避免刷屏，且与审批单天然契合。 |
| 终端 daemon 化 + 正常退出保留 daemon | Electron 壳重启不杀 Agent，是体验底线。 |

| 建议自己做 | 理由 |
| :--- | :--- |
| 统一审批门禁与预授权规则 | Orca 只有 Agent 权限请求（含一次性 approve/deny 记录）与 decision gate，没有业务审批单与规则引擎。 |
| 预算计量、80/100 阈值、暂停与拦截 | Orca 完全空白；必须在派发前与运行中生效，不能只做事后统计。 |
| 存证链（哈希、不可篡改、导出） | Orca 只有 journal/transcript/事实表，没有审计级证据链。 |
| 无头适配层（Codex/Claude 的 JSONL 事件、env 注入、进程树终止） | Orca 的 PTY/hook 模型与我们的 `AgentAdapter` 契约不同；我们要的是可编程事件流。 |
| 业务侧/第二部门模型 | Orca 是单用户桌面工具，没有组织/部门/多租户概念。 |
| 任务与审批的持久队列/事件驱动调度 | Orca Coordinator 是 2s 轮询 + 内存状态；我们要支持多项目/重启恢复。 |
| 移动端/IM 的审批落库 | Orca 手机可直接批准 Agent 权限；我们的批准必须进审批单与存证。 |

| 不建议碰 | 理由 |
| :--- | :--- |
| 读本机 Agent 登录凭据（auth.json / Keychain）查速率限制 | 与“不读登录文件、只注入子进程 env”的硬约束冲突，且扩大凭据暴露面。 |
| 托管/镜像 `CODEX_HOME` 并复制账号 | 我们是管控层，不应接管 Agent 的账号与配置目录。 |
| 海洋生物命名、`branch.<name>.base`、`push.autoSetupRemote` | 产品口味/便利性，不是核心机制，照搬只会增加噪声。 |
| `--on-client` 跨电脑 bot 批准、paired server 联邦 | 超出当前单机范围，复杂度高。 |
| 把批注存进 `orca-data.json` | 我们需要独立、可审计的审查/存证表。 |
| 终端模式的“统一审批拦截” | 架构上做不到（除 Claude POSIX 的权限提示转发），不要在这条路上投入。 |

### 8.3 Orca 没有而我们需要的能力（确认）

- **预算**：确认没有。全仓库检索 `budget` 只命中无关的容量/内存/超时预算；没有每日/每任务预算、80% 警告、100% 暂停或发送拦截。Orca 只有 token 统计、成本估算、provider 速率限制展示，以及 provider usage limit 的“到点自动续跑”（不是自设预算）。（`src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue.ts:34-70`）（5bd2827）
- **业务审批**：确认没有。只有 Agent 权限审批（结构化 prompt / Claude POSIX hook）与任务级 `decision_gate`；权限提示本身有持久记录（`WorkerApprovalPayload` 的 `approvalId/state/outcome/reason`，以及 `orca orchestration approve/deny`），但没有业务审批单、预授权规则、审批人/角色模型，也没有独立的业务审批表。（`src/shared/orchestration/approvals/worker-approval-payload.ts:11-84`；`src/cli/specs/orchestration-worker-specs.ts:103-130`）（5bd2827）
- **存证**：部分没有。Orca 持久化 journal、transcript、`attempt_observation_facts`、worker archive，但没有哈希链、签名、不可篡改证明与对外导出契约；`attempt_observation_facts` 是否用于对外审计**未验证**。（5bd2827）
- **第二部门/多租户**：未发现。没有组织、部门、角色、租户隔离模型；它是“本机单用户 + 可选配对设备/服务器”的形态。（5bd2827）

---

## 9. 未验证清单

1. **Windows 上结构化 Chat 是否真的可用**：`chat_unavailable_on_windows` 原因存在，但平台门当前恒 `false`；未在 Windows 实机运行验证。
2. **Codex app-server 协议稳定性**：只读了当前提交的实现与 fixture，未验证不同 Codex 版本的字段/方法兼容性。
3. **是否存在隐藏的 merge-back 入口**：只检索了 `src/cli/specs`、`src/main`、`src/renderer` 的 merge 相关代码；未逐页检查 UI，也未运行应用。
4. **`@anthropic-ai/claude-agent-sdk`、`node-pty`、`electron` 等依赖的许可证文本**：未安装依赖，仓库内未 vendored。
5. **手机端具体回复 UI/审批交互**：只看了 RPC 契约、relay 与 push 契约，未细读 `mobile/` 的页面实现。
6. **daemon 在 Windows 上的实际存活/重连行为**：只读代码，未运行验证 ConPTY 与 detached 行为。
7. **`attempt_observation_facts` 是否被用于对外审计/导出**：只看到表、投影与写入路径，未找到对外审计契约。
8. **预算相关逻辑是否以其他命名存在**：基于 `rg -i "budget"` 的否定结论；不排除以 `quota/limit/spend` 等命名实现。
9. **Orca 的 `orchestration` Coordinator 是否仍是主路径**：代码中存在 CLI 驱动的 coordinator loop 与进程内 `Coordinator` 两套；当前产品默认走哪套未验证。

