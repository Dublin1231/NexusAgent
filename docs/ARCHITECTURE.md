# NexusAgent（枢联智元）后端架构设计 v1.0

| 项 | 内容 |
|---|---|
| 版本 | v1.0（2026-11-25） |
| 角色 | 高级架构师 |
| 状态 | 建议稿，待产品负责人确认 |
| 上位文档 | `docs/NexusAgent总纲（产品-架构-任务）v1.md`（总纲）、`docs/PRD.md`（PRD v1.0，2026-11-25 已确认；S-01～S-15 全部采纳） |
| 依据 | `docs/BACKEND_STATUS.md`（M1–M4 现状）、`docs/FRONTEND_MOCK_GAPS.md`、`docs/AGENT_ADAPTER_INTERFACE.md`、`docs/ORCA_REFERENCE.md`（Orca `5bd2827`）、`docs/OPEN_QUESTIONS.md`（OQ-01～14）、`docs/DOMAIN_MODEL.md`、现有 `server/` 与 `src/` 代码 |
| 配套 | `docs/TASKS.md`：任务拆分、依赖、验收 |

写法约定：**已有** = 仓库已实现且有测试；**新增** = 本设计要求实现；**待 P2** = 依赖 Windows 实测，这里给出首选和回退方案，实测之前不承诺。

---

## 0. 结论速览

1. **形态不变**：本机单用户控制层，Express 只监听 127.0.0.1，SQLite 单文件，React 前端已定稿。后端要补的是真实执行面（Agent 适配器、worktree、进程管理、用量计量、Magpie 网关），以及前端还在用 mock 的那些接口。
2. **走结构化执行，不走终端**：Orca 调研的结论是，终端 PTY 拿不到实时用量，也拦不住审批（`ORCA_REFERENCE.md` §0）。所以 Codex 首选 `codex app-server`（stdio JSON-RPC），回退到 `codex exec --json`；Claude Code 首选 `@anthropic-ai/claude-agent-sdk`（带 `canUseTool` 回调），回退到 `claude -p --output-format stream-json`（**已决（2026-12-15）：MVP 不引入 SDK，直接走原生 `claude.exe` stream-json，见 §5.4、R-11**）。**协议字段都要等 P2 核实**。适配器内部用协议解码器隔离，换协议不会影响上层。
3. **合并由平台执行，不交给 Agent**：策略引擎会拦截 Agent 发起的 `git merge/push/reset --hard`、删除和外网写入，转成审批或直接拒绝。审批通过后由 `MergeService` 执行合并。这一点和 Orca 不同（Orca 走 PR，或者让 Agent 自己合），审批和存证闭环靠的就是它。
4. **编排核心是单进程调度器**：`Dispatcher`（槽位 + 队列 + 预算闸门）→ `RunSupervisor`（每个运行一个，负责进程、超时、心跳和事件归一化）→ 领域服务（状态机 + 追加事件）→ `EventHub`（SSE）。全程事件驱动，不轮询。
5. **可恢复**：启动时先做 Reconcile：残留的“运行中”标为“已终止 · 应用关闭时中断”，清理孤儿进程，恢复中断的 worktree 删除，重建队列。
6. **前端接入**：`src/services/realDataApi.ts` 按域补齐，`PlatformContext` 按 OQ-12 的顺序（任务 → 运行 → 存证 → 编排）逐域切到真实数据。SSE 只用一条流，靠 `Last-Event-ID` 续传。
7. **“能直接跑起来”的定义**：`npm run dev:real` 一条命令启动；首次启动自动建库、迁移、检测 Agent；PRD 旅程 B（建目标 → 派发 → 审批 → 合并 → 存证 → 计入预算）全程走通。`NEXUS_ADAPTER=fake` 时，同一条链路在 CI 里自动回归。

---

## 1. 现状基线（2026-11-25）

### 1.1 已有（可直接复用）

| 层 | 已有能力 | 位置 |
|---|---|---|
| 启动与配置 | `NEXUS_DATA_MODE/FS_MODE/ADAPTER/SQLITE_DRIVER/DATA_DIR/LOCAL_TOKEN/ALLOWED_ROOTS` 及校验 | `server/config.ts`、`server.ts` |
| 安全 | 回环、token（header + HttpOnly cookie + meta 注入）、Host/Origin 校验 | `server/middleware/localSecurity.ts`、`server/app.ts` |
| 存储 | `better-sqlite3` 优先、回退 `node:sqlite`，迁移 001–004 | `server/db/*` |
| 领域 | 项目、目标（`conv-*`）、拆分建议、任务、审批（revision/history）、存证（服务端 SHA-256、核验、禁删）、执行者、模型厂商、预算、设置、幂等、乐观锁 | `server/services/*`、`server/routes/*` |
| 状态机 | Task / Run / Approval / Evidence 合法边，非法转换返回 `40003` | `server/services/stateMachines.ts` |
| 运行 | 槽位（默认 4）+ 队列 + 队列超时；`RunService.start/terminate`；`run_events` 序号校验 | `runService.ts`、`slotService.ts`、`agents/runEventValidator.ts` |
| 事件 | `*_state_events`；SSE（内存 5 分钟/2048 条 + 磁盘 7 天、`Last-Event-ID`、`40903`、心跳） | `server/events/*`、`routes/streamRoutes.ts` |
| 适配器 | 接口 + `FakeAgentAdapter` | `server/agents/*` |
| 测试 | 168 条单测（两种驱动下都跑）+ 1 条 e2e | `server/test/*`、`e2e/smoke.spec.ts` |

### 1.2 缺口（本设计要补）

对应 `BACKEND_STATUS.md` 第九节的 1–20 项：

| 块 | 缺口 | 章节 |
|---|---|---|
| A 执行面 | 真实 Codex / Claude 适配器、登录态检测、steer、审批回传 | §5 |
| B 隔离 | worktree 生命周期、Git 服务、`changes` 表、合并 | §6 |
| C 进程 | 超时分级、心跳、Windows 进程树终止、孤儿清理 | §7 |
| D 计量 | 用量入账、价格表、运行中预算闸门 | §8 |
| E 网关 | Magpie 子进程、动态端口、健康检查、env 注入 | §9 |
| F 会话 | 会话列表、消息与卡片、目标上下文、子智能体、搜索 | §4、§10 |
| G 决策 | 待我决策、通知、存证自动登记 | §4、§10 |
| H 外壳 | 引导状态、最近项目、项目刷新/归档、Electron | §11、§12 |

---

## 2. 总体架构

### 2.1 进程拓扑

```
┌──────────────────────────── Windows 用户会话 ────────────────────────────┐
│  Electron Main（P6）：窗口 / 托盘 / 原生通知 / 管理后端子进程                  │
│                ▼                                                         │
│  NexusAgent Local Service（Node 22+，Express，127.0.0.1:<port>）           │
│   ├─ HTTP /api/v1/*  ── SSE /api/v1/stream                                │
│   ├─ 领域服务 + 状态机 + 追加事件 ─── SQLite nexus.db                        │
│   ├─ Orchestrator：Dispatcher → RunSupervisor × N（≤4）                    │
│   ├─ WorktreeService / GitService / MergeService                          │
│   ├─ ProcessManager（进程树、超时、孤儿清理）                                 │
│   ├─ UsageService + Pricing + BudgetGate                                  │
│   └─ GatewayManager ──spawn──► Magpie v0.1.4651（127.0.0.1:<动态端口>）     │
│                │ spawn（cwd = worktree，env 只注入当前进程）                  │
│                ▼                                                         │
│   Codex CLI（app-server / exec --json）   Claude Code（Agent SDK / -p）      │
│        └── 工作目录 %LOCALAPPDATA%\NexusAgent\worktrees\<proj>\<task>\     │
└──────────────────────────────────────────────────────────────────────────┘
```

和 Orca 的对照：Orca 是 Electron main + 独立终端 daemon + 无头 orcad。我们不走 PTY，**本地服务本身就是常驻进程**，Electron 只是外壳。关窗口时选“托盘继续”，后端不退出，运行中的 Agent 不受影响（S-08）。

### 2.2 分层与依赖方向

```
routes（HTTP/SSE：入参校验、幂等、If-Match）
   ↓
application flows（GoalFlow / DispatchFlow / ApprovalFlow / MergeFlow）
   ↓
domain services（状态机 + 写聚合 + 追加 state_event；已有）
   ↓                         ↑ 回调 / 领域事件
infrastructure（db、eventHub、git、worktree、process、agents、gateway、pricing、secretStore）
```

规则：route 不直接访问 db；所有状态变化都经过 `stateMachines`，并在**同一个事务**里写 `*_state_events`，提交之后再发布（§3.3）；infrastructure 只通过回调把结果交给上层，不反向调用 domain。

### 2.3 目录结构（★ 为新增）

```
server/
├─ app.ts config.ts errors.ts http.ts ids.ts validation.ts ★logging.ts
├─ db/ migrations/001…004（已有）★005_worktrees_changes ★006_conversations_inbox ★007_usage_pricing ★008_app_state
├─ events/ eventHub.ts stateEvents.ts ★outbox.ts
├─ routes/ 已有路由（补接口）★conversationRoutes ★changeRoutes ★inboxRoutes ★agentRoutes
│          ★gatewayRoutes ★worktreeRoutes ★appStateRoutes（demoLegacyRoutes 已随 RF-2 删除）
├─ services/ 已有 ★conversationService ★inboxService ★notificationService ★changeService
│          ★mergeService ★usageService ★reconcileService ★goalProjector
├─ orchestrator/ ★dispatcher ★runSupervisor ★runEventSink ★policyEngine ★promptBuilder ★splitPlanner
├─ agents/ 已有 ★registry ★detect ★capabilities.json
│          ★codex/{codexAdapter, codexProtocol.ts, codexProtocolTypes.ts, appServerProtocol.ts, execJsonProtocol.ts, fixtures/}
│          ★claude/{claudeAdapter, claudeProtocol.ts, claudeProtocolTypes.ts, agentSdkProtocol.ts, streamJsonProtocol.ts, fixtures/}
├─ git/ ★gitCli ★diff ★refs
├─ worktree/ ★worktreeService ★removal ★naming
├─ process/ ★processManager ★winProcessTree ★timeouts
└─ gateway/ ★magpieManager ★magpieVerify ★envInjector
```

---

## 3. 横切设计

### 3.1 响应与错误码

沿用 `{ code, message, data }`。新增的错误码同时写进 `src/shared/apiContracts.ts` 的 `ApiStatusCode` 和 `BACKEND_API_CONTRACT.md`：

| code | HTTP | 含义 | 前端处理 |
|---|---|---|---|
| 40003 | 409 | 非法状态转换（已有） | 「该事项状态已变化，已为你刷新」 |
| 40901–40904 | 409 | 幂等冲突 / 版本冲突 / 超出重放窗口 / 已存在（已有） | 同现有 |
| ★42210 | 422 | 派发前校验失败，`data.reasons[]`：`not_git`/`no_goal`/`executor_disabled`/`not_logged_in`/`budget_exceeded`/`gateway_down`/`model_unavailable`/`agent_unavailable`/`no_tasks` | 列出原因 + 跳转按钮 |
| ★42220 | 422 | 预算已达 100% | 禁用并就地说明 |
| ★42230 | 422 | 能力未验证 / 命令派发门禁（`steer` / `approvalControl` / `processTreeKill` / `worktreeCompatible` 未验证；含 VR-212 Codex 通过前拦截所有 Codex 命令类任务） | 按钮禁用并展示明确提示文案（FE-03/04/06/08） |
| ★40910 | 409 | 合并冲突，`data.conflicts[]` | 三个处理选项 |
| ★40911 | 409 | 合并前检查未通过（目标分支有新提交 / 主工作区不干净） | 选项框 |
| ★40920 | 409 | worktree 删除预检失败 | 跳过并说明 |
| ★50310 | 503 | Agent 启动失败，`data.adapterError` 沿用 `AGENT_ADAPTER_INTERFACE.md` §六 | 「已终止 · 启动失败」+ 原因 |
| ★50320 | 503 | 网关不可用 | 设置页提示 |

### 3.2 并发与一致性

- 单写者：Node 单线程 + SQLite WAL + `busy_timeout=5000`。写操作都放在 `db.transaction()` 里，**事务内不做 I/O**（spawn、git、网络）。
- 乐观锁：`version` + `If-Match`/`expectedVersion`（已有）。
- 长操作分三段：①在事务里写意图事件 → ②在事务外执行 git 或进程操作 → ③开新事务写结果。②失败时写补偿事件，不回滚①。
- 幂等：所有 POST 都接受 `Idempotency-Key`（已有）；派发、合并、核验三类必须带。

### 3.3 事件 Outbox

现在的做法是写库之后直接 `hub.publish`，进程如果在这两步之间崩溃，事件就丢了。改为：业务事务里同时写 `*_state_events` 和 `sse_log`（`published=0`）→ 提交后 `outbox.flush()` 发布，并置 `published=1` → 启动时补发未发布的行。SSE 事件 ID 用 `sse_log.id`。

**副作用分类（参照 `T3CODE_REFERENCE.md` §5.5.1）**：除事件外，凡是提交后才执行的副作用（快照、清理、启动 Agent turn、回应审批等），入队时必须声明类别，未声明的不准入队：

| 类别 | 例子 | 进程丢失 / 重启后 |
|---|---|---|
| 可重放 | 快照提交、worktree/临时文件清理、停止子进程 | 重新排队再执行一次，实现必须幂等 |
| 绑定进程 | 启动 turn、向 Agent 回应审批、steer | 取消并写明原因，与终结 run 的状态事件在同一事务提交 |

命令回执（API 返回成功）只表示意图已提交，不表示副作用已完成；完成与否以后续状态事件为准。

> **实现对齐（BE-302 / BE-307，2026-11-27）**：新增 `010_outbox.sql`（仅含 `sse_log.published` 与副作用持久化表 `outbox_effects`）；由 `ReconcileService` 第 2 步调用 `outbox.recover({ cancelProcessBound })`（若库中存在未决 `process_bound` 副作用且未传入 `cancelProcessBound` 回调会 fail-fast 抛 `EffectRecoveryError`），第 5 步在监听后异步补发 SSE 与可重放副作用。

### 3.4 SSE 事件目录（统一流 `/api/v1/stream`，可按 `goalId` 过滤）

| event | 关键字段 | 消费方 |
|---|---|---|
| `goal.updated` | goalId, threadStatus, version | 会话列表、上下文浮层 |
| `message.created` / `message.updated` | goalId, message（kind + 卡片 payload） | 对话线程 |
| `task.updated` | taskId, goalId, status, version | 任务页、右栏 |
| `run.updated` | runId, status, outcome, queuePosition | 运行页 |
| `run.step` | runId, step（kind/title/status/seq） | 运行时间线 |
| `run.log` | runId, seq, stream, chunk（≤8KB，每 100ms 合并一次） | 只读终端 |
| `run.usage` | runId, tokens, costRmb, source | 运行卡、顶栏 |
| `approval.updated` | approvalId, status, revision | 审批卡、待我决策、顶栏 |
| `evidence.updated` / `change.updated` | id, status / summary | 存证页、变更标签 |
| `budget.updated` | usedRmb, limitRmb, level | 顶栏胶囊 |
| `inbox.updated` | count, topItems（300ms 防抖） | 顶栏计数 |
| `gateway.updated` / `executor.updated` / `notification.created` | 状态 | 设置、引导、Electron |
| `heartbeat` | 15 秒（已有） | 保活 |

`run.log` 量太大，**不写 `sse_log`**，只放在内存环形缓冲里（每个运行 2000 条）。断线后用 `GET /runs/:id/logs?afterSeq=` 补齐。其余事件都可以续传，满足 FR-RUN-03（≤1 秒）和 AC-26（不缺、不重）。

### 3.5 安全基线

| 项 | 设计 |
|---|---|
| 网络 | 只监听 127.0.0.1；Host/Origin 白名单；token（已有） |
| 密钥 | AES-256-GCM 加密；主密钥 `secret.key` 设 ACL 只允许当前用户（P6 评估 DPAPI）；对外只显示末四位；日志统一过 `redact()`，`sk-`、`Bearer ` 等模式一律打码 |
| 子进程 env | 白名单继承（PATH、SYSTEMROOT、USERPROFILE、APPDATA、LOCALAPPDATA、TEMP、HOME）+ 平台注入（`OPENAI_BASE_URL`、`ANTHROPIC_BASE_URL`、网关 key、`NEXUS_RUN_ID`）。**不改 Agent 的全局配置，不读登录文件** |
| 命令 | 一律 `spawn(file, args, {shell:false})`，不拼接 shell 字符串；git 参数走白名单 |
| 路径 | 项目路径必须在 `NEXUS_ALLOWED_ROOTS` 内；worktree 根目录固定；先 `realpath` 再校验，防止符号链接逃逸 |
| Agent 权限 | 策略引擎（§5.5）：Agent 不能合并、推送、删分支，也不能写 worktree 之外的路径 |

### 3.6 日志与诊断

服务日志写到 `logs\server-YYYYMMDD.log`（JSON 行，保留 14 天，经过 redact）。运行的原始输出写到 `runs\<runId>\stdout.jsonl`，作为运行报告存证的原始材料。`run_diagnostics`（已有）记录未知事件、解码失败、进程泄漏、用量偏差等。

---

## 4. 领域与数据模型

### 4.1 对象关系

```
projects 1─* goals(conv-*) 1─* tasks 1─1 worktrees
                     │              ├─* runs 1─* run_events / run_steps / usage_records
                     │              ├─* changes（文件级汇总）、merges
                     │              └─* approvals 1─* approval_revisions
                     ├─* goal_messages（线程 + 卡片）
                     └─* evidence 1─* evidence_verifications
settings / executors / model_vendors / provider_secrets / pricing / app_state / notifications
```

### 4.2 新增迁移（实施前先用 `PRAGMA table_info` 比对，已有的列跳过；只追加，不修改旧迁移）

**005_worktrees_changes.sql**

```sql
CREATE TABLE worktrees (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  goal_id TEXT REFERENCES goals(id), project_id TEXT NOT NULL REFERENCES projects(id),
  path TEXT NOT NULL UNIQUE, branch TEXT NOT NULL, base_ref TEXT NOT NULL,
  base_commit TEXT NOT NULL, head_commit TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','ready','in_use','merged','removing','removed','orphaned','failed')),
  dirty INTEGER NOT NULL DEFAULT 0, removal_attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
-- worktree_state_events：结构同其他 *_state_events
CREATE TABLE changes (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), goal_id TEXT REFERENCES goals(id),
  run_id TEXT REFERENCES runs(id), base_commit TEXT NOT NULL, head_commit TEXT NOT NULL,
  file_path TEXT NOT NULL, old_path TEXT,
  change_type TEXT NOT NULL CHECK (change_type IN ('added','modified','deleted','renamed','binary')),
  additions INTEGER NOT NULL DEFAULT 0, deletions INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER, is_large INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending','merged','reverted')), created_at TEXT NOT NULL
);
CREATE TABLE merges (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), approval_id TEXT REFERENCES approvals(id),
  target_branch TEXT NOT NULL, strategy TEXT NOT NULL CHECK (strategy IN ('merge','squash')),
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','conflict','failed')),
  merge_commit TEXT, conflicts_json TEXT, created_at TEXT NOT NULL, finished_at TEXT
);
```

单文件 diff 正文**不入库**，用到时用 `git diff` 现算；分支会保留（OQ-02），所以随时都能重算。

**006_conversations_inbox.sql**（复用 002 已有的 `goals.pinned`、`goals.archived_at` 与 `approvals.impacts_json`）

```sql
ALTER TABLE goal_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
  -- user|system|split_card|dispatch_card|step_summary|approval_card|completion|error|draft(V1.2)
ALTER TABLE goal_messages ADD COLUMN ref_type TEXT;
ALTER TABLE goal_messages ADD COLUMN ref_id TEXT;
ALTER TABLE goal_messages ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE goals ADD COLUMN last_activity_at TEXT;
ALTER TABLE goals ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'on_request'; -- on_request / full_access（Q-D）
ALTER TABLE runs ADD COLUMN approval_mode TEXT;                                -- 派发时从目标快照
CREATE TABLE notifications (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
  ref_type TEXT, ref_id TEXT, goal_id TEXT, read_at TEXT, created_at TEXT NOT NULL);
ALTER TABLE approvals ADD COLUMN run_id TEXT REFERENCES runs(id);
ALTER TABLE approvals ADD COLUMN pending_call_id TEXT;   -- 适配器侧请求 id，用于回传决定
ALTER TABLE approvals ADD COLUMN action_kind TEXT;       -- merge/publish/delete/network_write/command/credential
ALTER TABLE approvals ADD COLUMN command_text TEXT;
ALTER TABLE tasks ADD COLUMN block_kind TEXT;        -- S-02：dependency / credential / network / delete / other
ALTER TABLE tasks ADD COLUMN block_detail TEXT;
```

**待我决策不单独建表**，直接查询聚合：`approvals(待审批)` ∪ `runs(待人工干预)` ∪ `tasks(已阻塞)` ∪ `evidence(待归档)`，排序按 PRD 规则。数据只有一份，三个入口天然一致（FR-APV-08）。

**阻塞解除按原因分流（S-02）**：任务进入“已阻塞”时必须写 `block_kind`。
- `dependency`（依赖已完成等非高危原因）：待我决策里保留“一键解除”，直接把任务恢复为可派发。
- `credential` / `network` / `delete`：不提供一键解除。解除请求由 InboxService 生成一张审批单（`action_kind` 对应 `credential` / `network_write` / `delete`），走与其他审批相同的流程，批准后才解除；预授权和“完全访问”都不能跳过（与 Q-E 一致）。
- 未分类（`other` 或为空）按高危处理，走审批。这是保守默认值，避免漏判。

**007_usage_pricing.sql**（`usage_records` 007 重建表，CHECK 放宽为 `gateway` / `estimate` / `agent_event`，保留 `NOT NULL` 与 003 已有的 `run_id` / `provider_id` / `model` / `input_tokens` / `output_tokens` / `local_date` / `ix_usage_local_date`，直接合入新增列并保留 `vendor_id`）

```sql
-- 007 重建 usage_records（单事务 + -- nexus:foreign_keys=off + PRAGMA foreign_key_check）：
--   source CHECK 放宽为 ('gateway', 'estimate', 'agent_event')，保留 NOT NULL；
--   合入新增列：goal_id TEXT、executor_id TEXT、vendor_id TEXT（空=订阅，与 provider_id 语义不同）、
--               cached_input_tokens INTEGER、price_known INTEGER NOT NULL DEFAULT 1 CHECK (price_known IN (0,1))；
--   重建索引：ix_usage_local_date(local_date)、ix_usage_run(run_id)。
CREATE TABLE pricing (id TEXT PRIMARY KEY, vendor_id TEXT, model_pattern TEXT NOT NULL,
  input_per_mtok_rmb REAL NOT NULL, cached_input_per_mtok_rmb REAL, output_per_mtok_rmb REAL NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('builtin','user')), updated_at TEXT NOT NULL);
CREATE TABLE run_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
  seq INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}', started_at TEXT NOT NULL, ended_at TEXT, UNIQUE(run_id, seq));
ALTER TABLE runs ADD COLUMN session_ref TEXT;    ALTER TABLE runs ADD COLUMN timeout_class TEXT;
ALTER TABLE runs ADD COLUMN last_output_at TEXT; ALTER TABLE runs ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN worktree_id TEXT;    ALTER TABLE runs ADD COLUMN input_tokens INTEGER;
ALTER TABLE runs ADD COLUMN output_tokens INTEGER; ALTER TABLE runs ADD COLUMN cost_rmb REAL;
ALTER TABLE runs ADD COLUMN usage_source TEXT;
```

**008_app_state.sql**（复用 001 已有的 `projects.archived_at`、`projects.is_git`、`projects.branch`、`projects.commit_ref`）

```sql
CREATE TABLE app_state (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
ALTER TABLE projects ADD COLUMN last_opened_at TEXT;   -- 用它替代 localStorage 里的“最近项目”
ALTER TABLE projects ADD COLUMN dirty INTEGER;
ALTER TABLE evidence ADD COLUMN archived_at TEXT;      -- S-05：用归档替代删除
ALTER TABLE evidence ADD COLUMN file_path TEXT;
```

**009_evidence_type.sql（Q-B 已决）**：给 `evidence.type` 新增“审批记录”。SQLite 改 CHECK 约束只能重建表，步骤是建新表 → 复制数据 → 改名 → 重建索引，整个过程放在一个事务里。前端 `EvidenceType` 和存证页的筛选项同步加上这一类。

### 4.3 状态机补充

| 对象 | 补充 |
|---|---|
| Run | 新增转换 `运行中 ⇄ 待人工干预`（审批挂起 / 决定已回传）、`待人工干预 → 已终止`；`outcome` 增加 `interrupted`、`start_failed` |
| Task | 运行开始 → 进行中；运行成功且有变更 → 平台生成合并审批 → 待审批；合并成功 → 已完成；运行失败则保持进行中，由用户重试或取消（FR-TASK-09）。**实现对齐（2026-12-11）**：`PATCH /tasks/:id/state` 的 retry 起点只允许「已阻塞」「已完成」，cancel 只允许「待开始」「进行中」；无目标任务 retry 返回 HTTP 404 / `40400` fail-closed。原文「运行失败后处于进行中即可重试」与当前代码不一致，是否调整状态机为「进行中可重试」**待决**。run.started 时任务「待开始 → 进行中」已实现（`1a81e1a`）。**自动合并审批（2026-12-12）**：运行成功、目标项目为 Git 仓库、已有 worktree 且变更快照有 pending changes 时，平台以 SYSTEM（`merge-auto-requester`）自动生成一张合并审批并置任务「待审批」；同一任务同一时刻最多一张待审批合并审批，由 migration 019 的 partial unique index 兜底；审批被拒绝或驳回后任务回到「进行中」并可重新派发 |
| Goal.threadStatus | `GoalProjector` 自动推导：有运行中的 → running；有待审批 → pending_approval；全部完成 → done；其余 → idle |
| Worktree | creating → ready ⇄ in_use → merged → removing → removed；任何状态都可能进入 failed / orphaned |

### 4.4 拆分判定（FR-SPLIT）

- MVP：把前端的 `classifyGoal` 移到后端 `splitPlanner`，卡片上**如实写“规则判定”**（P-2）。
- 可选增强（受能力门禁控制）：让已启用的执行者跑一次只读的“规划运行”，输出 JSON 拆分方案，失败就回退到规则判定。拆分由 Agent 来做，平台不自己做，这和 Orca 的协调者模式一致。
- 预计用量：没有历史数据时显示“暂无法估算”；同类运行累计 5 次以后，用 P50/P90 给出区间。
- “同意拆分”= **顺序执行**（S-01/Q-02）：任务之间用 `depends_on` 串起来，前一个合并之后再派发下一个。数据结构和 V1.1 的依赖图共用。

---

## 5. Agent 适配层（核心）

### 5.1 接口：从有状态适配器改为 Adapter + Session

现在的接口是“适配器实例有状态”，无法同时跑多个运行。改为：

```ts
export interface AgentAdapter {
  readonly id: AgentAdapterId;
  readonly displayName: string;
  readonly capabilities: AgentCapabilities;
  capabilityStatus(): Record<keyof AgentCapabilities, { status: 'verified' | 'unverified'; evidence?: string }>;
  detect(opts?: { timeoutMs?: number }): Promise<AgentDetectResult>;
  createSession(opts: AgentStartOptions & { hooks: SessionHooks }): Promise<AgentSession>;
}
export interface AgentSession {
  readonly pid: number | null;
  readonly sessionRef: string | null;          // 线程/会话 id，用于续接
  events(): AsyncIterable<AgentEvent>;         // 流结束 = 运行结束
  steer(text: string): Promise<void>;          // 不支持时抛 AGENT_UNSUPPORTED
  interrupt(): Promise<void>;                  // 协议层软中断
  stop(reason: 'user' | 'timeout' | 'budget' | 'shutdown', graceMs: number): Promise<{ leaked: number[] }>; // 强杀
}
export interface SessionHooks {
  /** Agent 请求执行工具或命令时调用；返回的 Promise 在用户做出决定前一直挂起 */
  onPermissionRequest(req: PermissionRequest): Promise<PermissionDecision>;
}
export interface PermissionRequest {
  callId: string; tool: string; command?: string; paths?: string[]; urls?: string[]; raw: unknown;
}
export type PermissionDecision =
  | { behavior: 'allow' }
  | { behavior: 'deny'; message: string; interrupt?: boolean };
```

### 5.2 平台归一化事件（扩展 `KNOWN_AGENT_EVENT_TYPES`）

| type | payload | 来源映射（字段待 P2 核实） |
|---|---|---|
| `turn.status` | started/running/completed/failed, exitCode | Codex turn 开始/完成；Claude `system:init`/`result` |
| `item.text.delta` | channel（assistant / reasoning_summary）, text | Codex agentMessage delta；Claude assistant 文本 |
| ★`item.started` / `item.completed` | itemId, kind（command/file_change/tool/message）, title, detail | Codex item 事件；Claude `tool_use`/`tool_result` |
| ★`permission.requested` / `permission.resolved` | callId, tool, command, paths / decision | Codex `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`；Claude `canUseTool` |
| ★`usage.delta` | model, input/cached/output tokens, source | Codex `thread/tokenUsage/updated` 的 `last`（增量）；Claude `stream_event` 中 `message_delta.usage`（增量），结束时以 `result.modelUsage` 校正（见 §8.1） |

字段已由 P2 实测确认（`AGENT_ADAPTER_VERIFICATION_REPORT.md` VR-201～204）。
| `artifact.created` / `evidence.created` / `heartbeat` | 已有 | 每条输出都会刷新 `last_output_at` |

遇到未知类型就写 `run_diagnostics`，原文保留，运行不中断。

### 5.3 CodexCliAdapter

| 项 | 首选（结构化） | 回退 |
|---|---|---|
| 启动 | 定位原生 `codex.exe`（不能 spawn npm 的 `.cmd` shim）→ **经 `nexus-procguard.exe`（出生即入 Job，禁止 `adopt`，§7.1）拉起** `codex app-server`：启动前零消耗校验目标模型在网关 `/v1/models` 中 → initialize → `thread/start {cwd, model, approvalPolicy:'untrusted', sandbox:'workspace-write'}` → **校验响应 `sandbox.type === 'workspaceWrite'`，不符则 fail closed** → `turn/start` | `codex exec --json --cd <wt> --sandbox workspace-write -m <model> "<prompt>"` |
| 线协议 | 换行分隔 JSON，**没有** `"jsonrpc":"2.0"` 字段；请求 `id` 每个连接从 0 开始，挂起表以 `(connectionId, id)` 为键 | 每行一个事件 |
| 审批 | `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` → `hooks.onPermissionRequest`。文件审批不带路径和 diff，要按 `itemId` 关联之前收到的 `item/started`。**必须支持 `commandExecution` 白名单审批（不假设写入一定走 `fileChange`）**，因非 OpenAI 模型可能无 `apply_patch`。拒绝时：`availableDecisions` 里有 `decline` 就回 `decline`，否则回 `cancel` | 没有拦截点：`approvalControl` 标为“未验证”，**只能派发只读任务** |
| steer | `turn/steer {threadId, expectedTurnId, input}`（schema 存在，**未实测**，补测 VR-213）；未验证前按 FR-CHAT-06 排入下一轮运行 | 不支持 |
| 用量 | `thread/tokenUsage/updated`：入账用 `last`，`total` 只用来对账；本身不带模型名，用 `thread/start` 响应里的 `model` | 同 |
| 续接 | `thread/resume {threadId}`（VR-208 已验证），必须使用原 cwd（S-13） | `codex exec resume` |
| 网关与沙箱 | **只注入 `OPENAI_BASE_URL` 无效**：用户 `~/.codex/config.toml` 优先级更高（VR-207）。使用**固定放在 `%LOCALAPPDATA%` 的托管 `CODEX_HOME`**（禁止放 `%TEMP%`，否则 helper binary 被拒且可能降级为 `readOnly`），生成 `config.toml` 显式写 `[windows] sandbox = "unelevated"`（默认采用 `unelevated`，**`elevated` 不排期**：`path deny` 超时中断会造成宿主 ACL 半途写入；**严禁对 `%USERPROFILE%` 及其祖先配置 `deny` 路径**；`codex sandbox` 零调用已验证外部写入被拒）+ `[model_providers.magpie]` `base_url` 与 `env_key` 假 key；子进程清继承的 `OPENAI_API_KEY`/`OPENAI_BASE_URL` 并设 `NO_PROXY`/`no_proxy=127.0.0.1,localhost`。**网关模式下无需本地登录态（Q-G 已撤销）** | 同 |
| 登录检测 | `codex login status`，退出码 0 = 已登录、1 = 未登录（VR-206），不读 `auth.json`（仅订阅模式需要；网关模式免登录） | 只能判断是否安装 |

**exec 回退的额外限制（VR-202/209）**：Windows 下 `workspace-write` 沙箱给 `.git` 加了 DENY ACL，`git add` 会失败，但 `codex exec` 自身仍返回退出码 0。所以回退模式**只能派发只读任务**，并且退出码不能当作成功依据。

**启动前门禁与配置硬约束（P2b 已决，2026-11-25）**：
1. 托管 `CODEX_HOME` 必须位于 `%LOCALAPPDATA%` 下（如 `%LOCALAPPDATA%\NexusAgent\codex-home\`），严禁使用 `%TEMP%`。
2. 托管 `config.toml` 必须显式配置 `[windows] sandbox = "unelevated"` 与 **`[sandbox_workspace_write] exclude_tmpdir_env_var = true`**（排除 `%TEMP%` 为可写根），并在 `thread/start` 响应后校验 `sandbox.type === "workspaceWrite"` 与 `sandbox.excludeTmpdirEnvVar === true`，不符立即 fail closed 终止启动，禁止把降级后的 `readOnly` 当成可写会话。
3. 若走自定义网关/Magpie，启动回合前必须先零消耗请求 `GET /v1/models` 校验目标模型存在；不在列表时直接失败返回（`50320`/`42210`），不发起真实回合。
4. 参考 Orca：结构化模式不使用 `--ask-for-approval`、`--sandbox` 这类启动参数，权限改在 RPC 上设置。我们**永远不传** `--dangerously-bypass-*`。

### 5.4 ClaudeCodeAdapter

| 项 | 首选（Agent SDK） | 回退（CLI） |
|---|---|---|
| 启动 | 走网关时先零消耗校验模型在 `/v1/models` 中；`query({prompt: AsyncIterable, options: {cwd, model, permissionMode:'default', canUseTool, disallowedTools, settingSources: [], pathToClaudeCodeExecutable, spawnClaudeCodeProcess, env}})` | `claude -p --output-format stream-json --input-format stream-json --verbose --permission-prompt-tool <平台内置 stdio MCP>` |
| 审批 | `canUseTool` 返回 Promise，用户决定之前一直挂起，这是最干净的拦截点 | 权限提示 MCP 回调后端 |
| steer | 往 prompt 的 AsyncIterable 里推新的 user 消息 | 往 stdin 写 stream-json |
| 中断 | `interrupt()` 后 `for await` 会抛错、子进程退出码为 1。适配器先置 `stopRequested` 标记，再把这类异常归类为“用户终止”，不能记成运行失败 | 写 stdin 中断 + 进程树终止 |
| 用量 | 运行中按 `stream_event` 的 `message_delta.usage` 增量入账；正常结束时用 `result.modelUsage`（带模型名和 `costUSD`）校正；**不用** `assistant.message.usage`（实测全 0）。规则见 §8.1 | 同 |
| 进程 | 必须通过 `spawnClaudeCodeProcess` 钩子自己拉起原生 `claude.exe`：这是拿到 pid 的唯一办法（事件流里没有 pid），同时要排空 stderr；**必须由 `nexus-procguard.exe`（出生即入 Job，禁止 `adopt`，§7.1）包进 Job Object** | 同样由 `nexus-procguard.exe` 拉起 |
| 续接 | `options.resume = session_id`，必须同时传原 `cwd`（Claude 按编码后的 cwd 索引会话文件，VR-208） | `--resume` |
| 网关 | **只注入 `ANTHROPIC_BASE_URL` 无效**：用户 `~/.claude/settings.json` 优先级更高（VR-207）。SDK 必须传 `settingSources: []`（屏蔽用户/项目全局设置与 hook）+ `ANTHROPIC_BASE_URL` + 假 `ANTHROPIC_API_KEY` + `NO_PROXY`/`no_proxy=127.0.0.1,localhost`（清除 `ANTHROPIC_AUTH_TOKEN`）。**网关模式下无需本地登录态（Q-G 已撤销）** | 隔离 `CLAUDE_CONFIG_DIR` + `--setting-sources ""` |
| 登录检测 | `claude auth status`：解析 JSON 里的 `loggedIn`，退出码 0/1（VR-206），零消耗（仅订阅模式需要；网关模式免登录） | 同 |

**许可**：已决（2026-12-15）——SDK 是 Anthropic 专有许可（All rights reserved），自带 `claude.exe`。工程上的推荐是：SDK 只作控制层依赖，通过 `pathToClaudeCodeExecutable` 指向用户本机已安装的 `claude.exe`，安装包**不打包**这个二进制；本机没有装 `claude` 时，执行者显示“未安装”。**MVP 不引入 `@anthropic-ai/claude-agent-sdk`，SDK 路径冻结到 MVP 之后；QA 固定一个已验证的 `claude` 版本范围，范围外如实报「未验证」。**

**实现现状（2026-11-28）**：已决（2026-12-15）——当前默认驱动为原生 `claude.exe` 双向 stream-json 协议（非 Agent SDK `query()`），复用用户本机安装的版本、不打包；该路径即 MVP 的实现路径，SDK 接入点继续预留但不排期，MVP 之后再评估。

### 5.5 策略引擎 PolicyEngine：“高危必审”在这里落地

所有 `permission.requested` 和 `item.completed` 事件都要经过分类：

```
DENY      git push / merge / rebase / reset --hard / branch -D；写 worktree 以外的路径；
          访问 Agent 凭据目录；关闭 sandbox
APPROVAL  删除（rm -r、del /s、Remove-Item -Recurse、批量删除；单个文件删除 rm、del、erase、Remove-Item 同样需要审批，FR-APV-01）；外网写入（curl -X POST/PUT、gh pr create）；
          发布（npm publish、docker push、deploy）——以上为 FR-APV-01 的四类高危
SENSITIVE 安装依赖（npm i / pnpm add / pip install 等）；关键写入（package.json 与锁文件、.env*、
          CI 配置、git hooks、构建脚本）
ALLOW     在 worktree 内读写、构建、测试；git status/diff/log 等只读命令
          （git add/commit 不作为 Agent 的必经步骤：提交一律由平台完成，见 §5.6）
```

- 规则以数据形式存放（`settings.policy_rules`，带内置默认值）。DENY 和 FR-APV-01 规定的四类高危动作，**用户设置不能降级**（P-4）。
- **权限模式（Q-D 已决，对应输入框下的模式选择器）**：每个目标有 `approval_mode`，默认值取自设置，运行时继承。
  - `on_request` 按需确认（默认）：SENSITIVE 和 APPROVAL 两类都要生成审批单，`npm i` 也在其中。
  - `full_access` 完全访问：SENSITIVE 类自动放行，写一条 `permission.resolved(auto)` 留痕，不打扰用户；APPROVAL 类（四类高危）**仍然要审批**，DENY 仍然拒绝。合并本来就由平台发起，也一直走审批。
  - 回退模式（exec / -p）没有拦截点，审批底线无法保证，所以两种权限模式下都只能派发只读任务。
- APPROVAL 的流程：生成审批单（`run_id`、`pending_call_id`、命令原文、影响范围）→ 运行进入“待人工干预” → 用户决定后回传：批准 = allow；退回修改 = deny，并把意见作为消息发回给 Agent；拒绝 = deny + interrupt。
- DENY：直接回 deny，附上“平台规则禁止；合并由平台在审批后执行”，同时写一条诊断。
- 回退模式没有拦截点，只能事后从 `item.completed` 里发现高危命令，发现后立即终止运行并告警。所以回退模式只开放只读任务。

### 5.6 提示词模板 PromptBuilder

```
你在独立的 git worktree 中工作：{path}，分支 {branch}，基线 {baseRef}。
只修改本目录内的文件；不需要执行 git add / commit，平台会在运行结束时统一提交；
不要执行 git push / merge / rebase / 删除分支，合并由平台在人工审批后完成；
如果需要联网写入、删除或发布，直接发起命令，平台会请用户审批。
任务：{title}
说明：{spec}
{退回修改意见}  {前序子任务摘要}
```

**提交由平台负责（P2 后新增规则）**：Agent 只改文件，提交由平台的 GitService 在沙箱外完成。原因是 Windows 下 Codex 沙箱会让 `.git` 只读（VR-202/209），而 worktree 的 `.git` 只是指针文件，实际要写的 `objects` 和 `worktrees/<name>/` 都在主仓库里，Agent 在沙箱内很可能提交不了。运行结束时，平台把未提交的改动提交为“nexus: run <runId> 快照”，作为 diff 和合并的确定基线。Agent 如果自己提交成功了也不影响，平台只提交剩下的改动。

Q-C 原来是“自动快照默认开启，可关闭”。改成平台提交以后，快照就是唯一的提交路径，**这个开关取消，快照固定开启**（Q-F 已决，2026-11-25）。嫌快照提交弄乱分支历史时，用合并策略 squash 解决（Q-06）。

### 5.7 能力门禁

`capabilityStatus()` 读取 P2/P2b 产出的 `server/agents/capabilities.json`（每一项都带证据锚点），通过 `GET /api/v1/agents/:id/capabilities` 提供给前端。Dispatcher 在派发“可写/需审批”的任务前，要求 `approvalControl=verified`、`processTreeKill=verified`、`worktreeCompatible=verified` 三项同时成立，否则返回 `42230`。前端据此禁用相应的按钮（FR-RUN-06、FR-CHAT-06）。

- **Codex 命令执行门禁（2026-11-25 已决）**：在 VR-212 Codex（`CREATE_SUSPENDED` Job 包装 + 真实 `npm test` 终止无残留）复测通过前，**暂停向 Codex 派发所有会执行命令的任务（不只是可写任务；返回 `42230`）**，下一轮预算 1 次复测；**Claude 不受影响**。
- 降级到 Codex exec 回退时一律按只读处理，不派发编码类任务，避免“退出码 0、实际 git 失败”这种假成功（P-2）。
- 能力的当前状态以 `capabilities.json` 为准。截至 2026-11-25 P2b 完成后：
  - **Claude Code**：`customGateway=verified`、`worktreeCompatible=verified`、`processTreeKill=verified`（`CREATE_SUSPENDED` Job，含 caveat）、`steer=verified`。
  - **Codex CLI**：`customGateway=verified`（托管目录固定 `%LOCALAPPDATA%` + `unelevated` 写边界零调用成立）；`worktreeCompatible` 拆分为 `verified (elevated, ~/.codex)` 与托管目录 + `unelevated` 下 `unverified`；`processTreeKill=unverified`（VR-212 因网关断流未跑到 `npm test`，待下轮 1 次复测）；`steer=unverified`（VR-213 未执行）。

- **`capabilities.json` 新增字段**（参照 `T3CODE_REFERENCE.md` §5.5）：
  - `supportsNativeResume`：适配器能否原生续接会话；S-13 续接入口的前提之一（见 §7.3）。
  - `approvalCallbacksAreLiveOnly`：审批回调是否只在进程存活时有效；为 `true` 时进程一旦丢失，其待审批单作废（与 §7.3 第 2 步一致）。
  - `enforcement`：权限边界由谁执行，取值 `native`（Agent 自身强制）或 `client-boundary`（仅靠平台侧边界）。**未声明的一律按 `client-boundary` 处理**。

---

## 6. Worktree、Git、变更与合并

### 6.1 Worktree 生命周期（参考 Orca §1）

| 步骤 | 设计 |
|---|---|
| 路径 | `%LOCALAPPDATA%\NexusAgent\worktrees\<projectSlug>-<id短>\<taskShort>`，路径尽量短；所有 git 调用都带 `-c core.longpaths=true` |
| 分支 | `nexus/<taskShort>-<slug>`（只保留字母、数字和 `-_`，不超过 32 字符），重名时追加 `-2` |
| 基线 | 显式指定 > 项目设置 > 自动探测（`origin/HEAD` → `origin/main` → `origin/master` → `main` → `master`），写成完整 ref，避免和同名 tag 混淆 |
| 创建 | 事务内写 `creating` → `git worktree add -b <branch> <path> <baseCommit>` → 成功置 `ready`，失败置 `failed` 并清理半成品；**关联 run 转失败或待人工处理，绝不退回主检出执行**（参照 `T3CODE_REFERENCE.md` §5.5） |
| 复用 | 同一任务的重试、退回修改、冲突解决都用同一个 worktree |
| 删除预检 | 有未提交改动返回 `40920`；有未合并提交时拒绝，除非用户明确选择放弃；路径必须在 worktree 根目录内 |
| 删除 | `git worktree remove`；失败（Windows 文件被占用）就置 `removing`，后台按 1s/5s/30s 退避重试，最多 5 次；仍失败则原生删除目录并 `git worktree prune`。**分支保留**（OQ-02） |
| 崩溃恢复 | `removing` 的继续删；`creating` 的按目录是否存在补登记或置 `failed`；用 `git worktree list --porcelain` 和库对账，库里没有的标 `orphaned`，列到设置页等待清理（AC-25） |
| 自动清理 | 合并后 N 天（默认 7 天）删除目录，分支保留。**有可续接的中断运行（S-13）的 worktree 不清理**，手动清理时也跳过并写明原因（FR-SET-07） |
| 沙箱兼容 | Agent 只写 worktree 工作区，提交由平台完成（§5.6）；在真实 `git worktree add` 目录下的读写与平台提交，待补测 VR-210 确认 |

> **实现对齐（BE-304，2026-11-27）**：自动清理只认 `merges.finished_at`（且 `merges.status = 'succeeded'`），不用 `worktrees.updated_at` 兜底；库外孤儿目录只出现在盘点结果（`orphanedDiskWorktrees`）里，不写入 `worktrees` 表（`task_id` 为 `NOT NULL UNIQUE REFERENCES tasks(id)`）；`40920` 由 `WorktreePrecheckError` 携带并用 `reason` 区分 `'dirty'` 和 `'unmerged_commits'`；启动时在 `server.ts` 监听前调 `checkStartupGitVersion()` 检测 Git 版本，不足时只警告提示升级，不阻塞非 Git 页面启动（实际 Git/Worktree 操作仍 fail-closed）。删除首次失败立即返回 `removing`，后台由 `WorktreeRemovalScheduler` 按 `1s`/`5s`/`30s` 退避重试，原生删除遇 `EPERM` 时保持 `removing`。

### 6.2 GitService

统一用 `spawn('git', args, {cwd, env:{GIT_TERMINAL_PROMPT:'0', LC_ALL:'C'}})` 调用，解析 porcelain 输出。提供 `isRepo / branch / head / dirty / resolveBaseRef / diffSummary（--numstat -M + --name-status）/ diffFile / log / mergeTree`。合并冲突预检用 `git merge-tree --write-tree`，不会改动工作区。**要求 Git ≥ 2.38**，启动时检测，版本不够就提示升级。

### 6.3 变更（FR-CHG）

- 运行结束 → 快照提交（用临时 `GIT_INDEX_FILE` 生成，不碰用户暂存区）→ `changeService.snapshot` 写入 `changes`（替换旧的 pending 记录）→ 发出 `change.updated`。
- `GET /tasks/:id/changes` 返回文件列表；`/changes/file?path=` 实时计算单个文件的 diff，超过 1MB 或 5000 行时 `truncated:true`，二进制文件 `binary:true`。
- 撤销：先确认没有运行在进行中、worktree 为该任务独占，再 `git checkout <base> -- <paths>`（新增文件用 `git rm`）→ 提交 → 重新快照。已合并的变更不能撤销。`index.lock` 被占用时作为单独的错误返回，不笼统报失败。

### 6.4 合并（FR-CHG-03/04，S-15）

```
运行成功后自动发起，或用户点「申请合并」
 → prepare：worktree 有未提交改动就先快照提交；检查目标分支是否有新提交（targetAdvanced）；merge-tree 冲突预检；
     hooks 预检（见下）；记录此刻目标分支 HEAD 作为 expectedHead 写入审批单
 → 生成审批单 action_kind=merge（命令原文、文件数、+/-、预检结果）
 → 用户在一个确认框里看完整信息后批准（申请和批准合成一步，审批单照常留痕）
 → execute：在主工作区执行，要求它干净且在目标分支上，否则返回 40911 并给出选项（不替用户 stash）；
     目标分支 HEAD ≠ expectedHead 时拒绝执行，转回 prepare 重新预检
     git update-ref refs/nexus/pre-merge/<taskId> <原 HEAD>（留回退点）
     git merge --no-ff -m "nexus: merge <task> (<approvalId>)" <branch>（Q-06，可配置为 squash）
     ├ 成功 → 重读目标分支，确认 HEAD 已是合并提交 → 任务已完成、changes 标 merged、worktree 标 merged、自动登记存证
     └ 冲突 → git merge --abort，返回 40910 和冲突文件，提供三个选项：
          ① 让 Agent 解决（在同一个 worktree 新开运行：把目标分支合进当前分支并解决冲突）
          ② 我自己处理（打开目录）
          ③ 放弃合并
```

**hooks 预检（参照 `T3CODE_REFERENCE.md` §5.5.4）**：合并在沙箱外由平台执行，会触发主仓库的 git hooks，而 P2 红队已证明 Agent 能改到这些位置。预检覆盖三个来源：`.git/hooks/*`（含 `core.hooksPath` 指向的目录）；husky 这类转发脚本最终调用的脚本；`git config` 各级配置文件里的 `hook.*` 段。与基线不一致或存在可执行 hook 时，在审批单里列出路径和命令原文；**任何一处读取失败都按高危处理，必须走审批，不得静默跳过**。

---

## 7. 进程管理与超时

### 7.1 ProcessManager

- 统一 spawn：`windowsHide`、`shell:false`、env 白名单。pid 写入 `runs.pid`，完整记录（`pid`、`guardPid`、`startedAt`、`commandHash`）落盘到 `pids\<runId>.json`（`runs` 表当前仅有 `pid` 列，未额外增加启动时间/哈希列）。
- **可执行文件解析**：Windows 下 `codex` / `claude` 在 PATH 里通常是 npm 的 `.cmd` shim，`shell:false` 拉不起来。启动前要解析到底层原生的 `codex.exe` / `claude.exe`，解析结果可缓存（运行期 `resolveExecutable.ts` 内存缓存，后续执行者检测记录同步）；解析失败时返回“已安装但无法定位可执行文件”，**不回退到 `shell:true`**。
- Windows 进程树终止（P2/P2b 已决）：
  1. **必选且禁止 `adopt`（含 setup/ACL 保护约束）**：`nexus-procguard.exe` 必须保证 **Agent 进程出生即在 Job 内**（使用 `CreateProcess(CREATE_SUSPENDED)` + `CreateJobObject(KILL_ON_JOB_CLOSE)` + `AssignProcessToJobObject` + `ResumeThread`，或 `CreateProcess` + `PROC_THREAD_ATTRIBUTE_JOB_LIST`），**严禁先 `spawn` 再 `OpenProcess + AssignProcessToJobObject` 的 `adopt` 模式**。原因：先 spawn 后接管存在竞态窗口，窗口内派生的子进程会逃逸 Job（VR-205 已证实 Claude 运行 `npm test` 时中间包装进程退出导致 PPID 断链，`taskkill /T` 漏杀 2 个进程）。**两个适配器都必须走它**，问题在 Windows 的进程模型，跟用哪个 Agent 无关。**约束（BE-310）**：Codex 沙箱 setup / ACL 写入阶段**不得被 Job 强杀**，避免宿主或工作区 ACL 半途写入；且禁止对宿主目录使用 `SetAccessRuleProtection($true,$false)`，永不触碰 Magpie（`~\.config\magpie`、进程、`127.0.0.1:3425`）、当前在用代理程序（SakuraCat 及其服务）及 `~\.config` 下任何以系统服务身份运行的程序目录。
  2. **只用于开发期**：`taskkill /PID <pid> /T /F`，再用 `Get-CimInstance Win32_Process` 递归复核，残留写 `AGENT_PROCESS_TREE_LEAK` 诊断。procguard 不可用或未验证通过时，real 模式**不派发相关任务**（`processTreeKill=unverified` → `42230`；当前 Codex 暂停所有会执行命令的任务）。**实现对齐（BE-305，2026-11-27）**：产品代码未使用 `taskkill`，但 `spawnWithProcguard`/`stop`/`reconcilePidRecords` 使用只读 `Get-CimInstance Win32_Process` 读取命令行快照与复核残留（若后续要彻底移除运行期 CIM 调用，可改走 Job 查询接口）；当前 `nexus-procguard.exe` 尚无“优雅关 Job”控制通道，强杀 `guardPid` 触发 `KILL_ON_JOB_CLOSE` 会绕过 `--setup-grace-ms`（如需在强杀时保留 setup 宽限，后续在 `BE-310` 补充）；`42230` 目前由 `ProcessTreeUnverifiedError.code` 携带，`src/shared/apiContracts.ts` 路由映射随编排层补齐。
  3. **沙箱能力 SID ACL 清理（挂载到 worktree 回收与卸载流程）**：Codex 沙箱写入的临时能力 SID（`S-1-5-21-...`）在 LSA 中无账号映射，`icacls /remove:g *SID` 会固定返回 `exit=1332`（`ERROR_NONE_MAPPED`）且无法移除 ACE。产品卸载或 worktree/托管目录回收时须按以下流程清理：
     1. 先导出目标路径当前 SDDL 作为回滚备份；
     2. 仅针对**产品/本次运行记录的沙箱 SID**（禁止触碰基线已有 ACE），通过 Win32 ACL API（`SetNamedSecurityInfoW` / `.NET SecurityIdentifier`）按二进制 SID 移除 `AccessRule`；
     3. 清理后重新读取目标 DACL 校验该 SID ACE 已为 0；
     4. 卸载兜底清理默认只列出孤儿能力 SID，用户确认后才删除（`-ConfirmOrphanSids`）；`%TEMP%` 上已检出的历史残留 `S-1-5-21-3897464148-4067248002-2703028278-4130367285` 暂不删除，留作 APP-604 验收样本。
  4. 非 Windows 环境（开发、CI）：`detached` + `process.kill(-pid)`。
- procguard 的交付形态（**已决，2026-11-25**）：**交付形态为独立 Rust `nexus-procguard.exe`**，用法 `nexus-procguard.exe -- <agent.exe> <args...>`，stdio 直接继承，Node 照常 spawn 它。**`scripts/p2/p2b-job-host.ps1`（PowerShell + `Add-Type`）仅作机制验证，不得作为产品交付。**另外 procguard 要检测父进程（后端）是否还活着，后端崩溃时自己退出，Job 随之关闭。不选 C#，因为要带 .NET 运行时。签名和安装包一起处理（Q-07）。
- 优雅停止：先在协议层中断，等 5 秒，再强杀整棵进程树，15 秒内确认全部退出（FR-RUN-05）。

### 7.2 超时与心跳

| 类别 | 默认 | 规则 |
|---|---|---|
| chat / coding / long | 5 / 30 / 120 分钟 | 墙钟时间减去“待人工干预”的时长（`paused_ms`，Q-04） |
| 心跳 | 3 分钟无输出 | 只提示“已 n 分钟无输出”，不终止 |
| 排队 | 默认不限制（runQueueTimeoutMs = null），可在设置中配置，例如 30 分钟 | 已接线 |

超时后先优雅停止，再强杀，状态记为“已终止 · 超时”；worktree 和其中的改动保留。

**计时口径**：Agent 的 turn 结束即停止计时，之后的快照提交、清理等平台收尾工作不计入超时。依据仅为 T3 文档，T3 源码中未见对应实现，实现时以本节为准。

### 7.3 启动恢复 ReconcileService（在开始监听端口之前同步执行）

1. 根据 `pids\*.json` 找到残留进程，pid 和命令行哈希都匹配时结束整棵树；
2. 处于运行中或待人工干预的运行改为已终止（`interrupted`，原因“应用关闭时中断”），关联的待审批单标为已拒绝（运行已中断）；
3. 等待中的运行按原优先级重新入队；
4. 恢复 worktree 状态；5. 补发 outbox；6. 设置要求时拉起网关。

S-13（VR-208 已验证，进入 MVP）：同时满足以下条件时，待我决策里出现“被中断的运行 · 继续”：`session_ref` 存在；该适配器 `resume=verified` 且 `capabilities.json` 中 `supportsNativeResume=true`；原 worktree 还在（状态不是 removed）且为该运行独占（非独占不做文件级恢复）。续接时 cwd 取运行记录里的 `cwd`（见下），不从 worktree 表临时推导，免得 worktree 记录变化后链路断掉。

```sql
ALTER TABLE runs ADD COLUMN cwd TEXT;   -- 派发时写入 worktree 绝对路径；续接时原样传给 Agent
```

> **实现对齐（BE-307，2026-11-27）**：只有第 1、2 步失败时 fail-closed，不监听；第 4、5、6 步失败时降级告警（`status=degraded`），照常监听；第 4 步按项目或仓库逐个隔离错误；第 6 步网关在 P4 之前固定为 `skipped`；迁移 `011_reconcile_runs.sql` 给 `runs.outcome` 新增 `'interrupted'`、`'start_failed'`，给 `goal_messages.sender_type` 新增 `'system'`，并新增 `runs.cwd` 列。

---

## 8. 用量、价格与预算闸门

### 8.1 数据来源（按优先级）

1. **网关实测**：Magpie 按 `NEXUS_RUN_ID` 关联到运行（P4 确认是否支持；不支持就给每个运行发一个临时子 key）。
2. **Agent 事件**：`usage.delta`。使用订阅登录的运行只有这一个来源。入账口径（VR-204）：
   - Codex：累加 `thread/tokenUsage/updated.last`；运行结束时与 `total` 对账，不一致写诊断。
   - Claude：运行中累加 `message_delta.usage`。**正常结束**时以 `result.modelUsage` 为准，补记差额；**被中断**时 `result.usage` 会漏掉未完成的那一步，以 `message_delta` 的累加值为准，不用 result 覆盖。不使用 `assistant.message.usage`。
3. 两者都没有时显示“未获取”，**不估算**（P-2）。两个来源都有时以网关为准，偏差超过 10% 写诊断。

### 8.2 价格表

内置 `pricing`（按厂商公开价格换算成人民币，汇率可在设置里改），用户可以覆盖。匹配顺序：精确匹配 > 前缀匹配 > 未知。未知价格按 0 计并标“价格未知”（Q-05）。**订阅制不计入预算（Q-A 已决）**：通过订阅登录（不经过网关、不走 API Key）的运行，只记 token 作参考，金额记 0，标注“订阅额度”，不参与 80%/100% 判定，也不触发软停。只有走 API Key（自定义厂商或经 Magpie 网关）的用量才计入每日预算。**判断依据（2026-12-01 修正）**：按 `AGENT_CATALOG.kind === 'subscription'` 判定（`server/services/usageService.ts`，`SUBSCRIPTION_PROVIDERS` 常量），不是本节曾写的"`usage_records.vendor_id` 为空 = 订阅"——`executors.provider_id='custom-api'` 只是自定义厂商的哨兵值，不等同于 `model_vendors.id`，无法从 `vendor_id` 空值反推订阅状态；该映射缺口已由 BE-332 补齐（`executors.vendor_id` 外键，013 迁移）。`vendorId` 非空时覆盖按 API Key 计费。

### 8.3 BudgetGate

- **派发前**（已有）：已达 100% 返回 `42220`。拦截范围补齐到 messages、goals、tasks、runs、steer（FR-BGT-04）。
- **运行中**（新增）：每次入账后重新计算——
  - 达到 80%：发出 `budget.updated(warn)` 和通知，当天只提醒一次；
  - 达到 100%：**软停**（Q-03），所有会话执行 `stop('budget')`，在当前 turn 结束后停下；新运行一律拦截。如果改成立即终止，只需把 graceMs 设为 0。
- 不产生用量的操作（审批、合并、核验、查看）不拦截。
- 按 `local_date` 聚合，所以不需要定时清零；每分钟检查一次是否跨天，跨天就推送一次更新。

---

## 9. Magpie 网关（P4）

| 项 | 设计 |
|---|---|
| 分发 | `resources/magpie/0.1.4651/` 加 `SHA256SUMS`，启动前校验，不一致就拒绝启动（OQ-09） |
| 目录 | `%LOCALAPPDATA%\NexusAgent\magpie\`，ACL 只允许当前用户 |
| 端口 | 后端选一个空闲端口传给 Magpie；用 `/api/hello` 做健康检查，5 秒不通判定失败，并区分是端口被占还是超时 |
| 配置 | 自定义厂商由后端通过 Admin API 写入；Admin Key 只留在后端 |
| 生命周期 | 单例；状态为运行中 / 已停止 / 启动失败；崩溃后自动重启（每分钟最多 3 次）；随后端一起退出 |
| 注入 | `envInjector.forRun()` 配合隔离环境，只注入当前子进程：**网关模式下两边均无需本地登录态（Q-G 已撤销）**。Codex 使用固定 `%LOCALAPPDATA%` 下的托管 `CODEX_HOME` + 显式 `[windows] sandbox = "unelevated"` + `env_key` 假 key + 清 `OPENAI_API_KEY/BASE_URL`；Claude 传 `settingSources: []` + `ANTHROPIC_BASE_URL` + 假 `ANTHROPIC_API_KEY` + 清 `ANTHROPIC_AUTH_TOKEN`；两边均设 `NO_PROXY`/`no_proxy=127.0.0.1,localhost`。启动回合前零消耗校验目标模型在 `/v1/models` 中 |
| 不做 | 不用 `magpie claude|codex` 包装命令，不改 Agent 的全局配置 |

参数细节以 `docs/MAGPIE_EMBED_SPIKE.md` §16 为准。

---

## 10. API 设计

### 10.1 接口全表（✅ 已有 / ★ 新增 / ✏️ 需修改）

| 域 | 方法 路径 | 状态 | 说明 |
|---|---|---|---|
| 系统 | GET /api/health | ✏️ | 增加 version、gateway、adapters 摘要 |
| 系统 | GET /api/v1/bootstrap | ✏️ | 首屏聚合：projects、goals（前 50）、budget、inboxCount、onboarding、executors |
| 系统 | GET/PUT /api/v1/app-state/:key | ★ | 引导状态、关闭策略 |
| 系统 | GET /api/v1/stream | ✅✏️ | 统一 SSE，事件见 §3.4 |
| 系统 | POST /api/v1/system/shutdown | ★ | 供 Electron 优雅退出 |
| 项目 | GET /projects · POST /projects/open | ✏️ | 按最近打开排序；返回 isGit/branch/commit/dirty |
| 项目 | POST /projects/:id/refresh · /archive | ★ | 刷新 Git 状态 / 归档 |
| 会话 | GET /conversations | ★ | 支持 q / pinned / archived / 分页 |
| 会话 | POST /goals · GET /goals/:id · PATCH /goals/:id | ✅✏️ / ★ | 建目标时补预算校验；PATCH 改标题、置顶、归档 |
| 会话 | GET /conversations/:id/messages | ★ | `before` 游标分页，含卡片 |
| 会话 | POST /conversations/:id/messages | ✏️ | 能力已验证则 steer，否则排入下一轮运行（FR-CHAT-06）；受预算拦截 |
| 会话 | POST /goals/:id/split · /dispatch | ✅✏️ / ★ | 接受拆分；派发（预检 + 派发卡）。预检 `summary` 只含 project / executor / budget 等后端字段；S-10 派发卡的 branch、权限、超时档与预算文案有一部分直接来自前端 store 与当前项目/用量状态，其中 `approvalMode` 目前硬编码，后端 Goal DTO 与 PATCH 均未提供该字段 |
| 会话 | GET /goals/:id/context · /subagents · /search · /evidence-chain | ★ | FR-CHAT-07/12/17、FR-EVD-07 |
| 任务 | GET /tasks · /tasks/:id · POST /tasks · PATCH /:id/state | ✅✏️ | 加过滤、worktree、changeSummary、`progress{stepsDone, elapsedMs}`（取自 `run_steps` 已结束步数与运行累计时长，扣除 `paused_ms`；S-12 不返回百分比）；状态只开放取消 / 重试 / 确认验收 |
| 任务 | GET /tasks/:id/commits · /deliverables · /changes · /changes/file | ★ | FR-TASK-05、FR-CHG-01/02 |
| 任务 | POST /tasks/:id/changes/revert · /merge-request · /merge-conflict/resolve | ★ | 撤销、合并、冲突处理 |
| 任务 | POST /tasks/:id/unblock | ★ | 仅 block_kind = dependency 时直接解除；其他（含 other/空）返回 409 并由 InboxService 生成审批单（action_kind 按 §4.2 映射），预授权与完全访问均不得跳过（S-02、Q-E）；后端必须自行校验，不能只靠前端隐藏按钮 |
| 运行 | GET /runs · /runs/:id · POST /runs | ✅✏️ | 过滤、排队位置；创建运行改为经 Dispatcher |
| 运行 | GET /runs/:id/steps · /logs · /events/:seq | ★ | `afterSeq` 分页 |
| 运行 | POST /runs/:id/terminate · /steer | ✅✏️ | 进程树终止；能力门禁 + 预算 |
| 运行 | POST /runs/:id/cancel-queue · /promote · /save-evidence · /resume | ★ | FR-SPLIT-06、FR-RUN-07、S-13 |
| 审批 | GET /approvals · /:id · POST /:id/decision · /:id/resubmit | ✅✏️ | 决定回传给挂起的 Agent，或触发合并 |
| 决策 | GET /inbox · GET /notifications · PATCH /notifications/read-all | ★ / ✏️ | 聚合 + 排序；通知落库 |
| 存证 | GET/POST /evidence · GET /:id · PATCH /:id/verify | ✅✏️ | 加归档筛选、按任务分组 |
| 存证 | POST /evidence/:id/archive · /batch-archive · GET /:id/content | ★ | 归档代替删除；预览 |
| 执行者 | GET /agents/detect · /agents/:id/capabilities | ★ | 并发检测，每个 10 秒超时 |
| 执行者 | GET/POST/PATCH /executors · DELETE /executors/:id | ✅ / ★ | 有运行中任务时拒绝删除 |
| 模型 | GET/POST/DELETE /model-providers · POST /:id/test | ✅ / ★ | 测试会产生少量用量，需提示用户 |
| 网关 | GET /gateway · POST /gateway/start · /stop | ★ | |
| 预算 | GET/PUT /budget · GET /budget/today · GET/PUT /pricing | ✅ / ★ | 今日明细、价格表。新库默认 `limitRmb = 20`（Q-01、S-07）；`null` 只在用户显式选“不设上限”后写入，表示不拦截 |
| 设置 | GET/PUT /settings · GET /worktrees · POST /worktrees/cleanup | ✅✏️ / ★ | 超时、策略、合并策略；清理结果写明跳过原因 |

（路径省略的前缀均为 `/api/v1`。）

**下线**：`@google/genai` 与 `geminiRoutes` 已随 BE-510a（M1-6 `06577b5`）删除；`demoLegacyRoutes` 已随 RF-2（`a3efecd`）整份删除，demo 与 real 现在走同一条代码路径（bootstrap 也共用同一构造）。

### 10.2 关键时序：旅程 B

```
FE                 Flow                 Dispatcher       RunSupervisor     Agent              Git
│ POST /goals ───► 目标 + 用户消息 + 拆分卡（同一事务）
│ ◄─ SSE message.created(split_card)
│ POST /split accept ─► 建任务（顺序依赖）─► dispatch(task1)
│                       预检：git / 执行者 / 登录 / 预算 / 网关 / 能力 → 失败返回 42210
│                       无空槽 → 排队；有空槽 → worktree.ensure ─────────────────────► worktree add
│                       └► RunSupervisor.start ─► createSession(cwd=wt, env)
│ ◄─ run.updated / run.step / run.log / run.usage（≤1 秒）◄── item.* / usage.delta
│    dispatch_card 在派发成功后由 updateDispatchCard 在事务之外回写，当前不走 SSE 推送
│                                         permission.requested(rm -rf) → Policy → 审批单
│ ◄─ approval.updated、run.updated(待人工干预)、inbox.updated
│ POST /approvals/:id/decision ─► 回传 allow ─────────────────► Agent 继续
│                                         turn completed → 快照提交 → changes → 已完成 → 释放槽位
│ ◄─ change.updated、task.updated(待审批)、合并审批单
│ POST /approvals/:merge/decision ─► MergeFlow ─────────────────────────────────────► merge --no-ff
│                       成功 → 任务完成、存证（Diff + 运行报告 + 审批记录）→ 有下一个子任务就 dispatch(task2)
│ ◄─ evidence.updated、goal.updated(done)、completion 卡
```

### 10.3 存证自动登记（FR-EVD-01）

| 触发 | 类型 | 内容（`evidence\<goalId>\`） |
|---|---|---|
| 合并成功 | 代码Diff | `git diff base..<分支>` 生成的 `.patch` |
| 运行结束 | 运行报告 | 摘要 JSON，引用原始 stdout.jsonl |
| 审批决定 | 审批记录 | 审批单快照：谁、何时、意见、revision |
| 保存为存证 | 测试日志 / 运行报告 | 选中的输出片段 |

哈希由服务端计算，核验时重新计算（已有），不一致则判为驳回。

---

## 11. 前端接入设计

### 11.1 原则

- **UI 不改**，只换数据源。`PlatformContext` 按 `dataMode` 分流；P5 结束后 demo 也由 fake adapter 驱动。
- **FE-00 先拆 store**：`PlatformContext.tsx` 已有 3027 行，先按域拆出 `useGoalsStore / useRunsStore / useEvidenceStore / useInboxStore / useBudgetStore`。这是纯重构，目的是减少后面并行开发时的冲突。
- **统一 `sseClient`**：`sseClient` 用 `fetch` 流式读取 `text/event-stream`，不用原生 `EventSource`。原因：原生 `EventSource` 读不到 409 响应体，识别不出 `40903`；手动退避重连时也不会重新带上 `Last-Event-ID`。断线按 1→2→5→10→30s 退避重连，不限次数；收到 `40903` 时重新拉 bootstrap 快照，并提示“已同步最新状态”；按 `version` 去重。
- 只有纯 UI 状态做乐观更新，领域状态一律以服务端为准；遇到 `40003` 刷新对象并 toast。

### 11.2 Mock → 真实（按 OQ-12 顺序）

| 顺序 | 模块 | 现在的 mock | 接口 | 任务 |
|---|---|---|---|---|
| 0 | 全局：项目、预算、引导、最近项目 | `INITIAL_PROJECTS`、localStorage | projects、budget、app-state | FE-01 |
| 1 | 任务、右栏任务、依赖图 | `INITIAL_TASKS`、按标题匹配的回退 | tasks/* | FE-02 |
| 2 | 对话：会话、消息、卡片、起始页 | `INITIAL_CONVERSATIONS`、`sendMessage`、`classifyGoal` | conversations、goals、split、dispatch | FE-03 |
| 3 | 运行、只读终端、子智能体 | `INITIAL_RUNS`、仿真 | runs/* | FE-04 |
| 4 | 变更、合并、冲突 | `buildGoalChanges` | changes、merge-request | FE-05 |
| 5 | 审批、待我决策、通知 | 示例条目 | approvals、inbox、notifications | FE-06 |
| 6 | 存证、证据链、归档 | 演示存证、占位图 | evidence/* | FE-07 |
| 7 | 设置 | 演示检测 | agents/detect、gateway、pricing、worktrees | FE-08 |
| 8 | 编排 | 本地 | 无（S-03 预览横幅） | FE-09 |
| 9 | real 模式隐藏项 | — | — | FE-10 |

字段级映射以 `docs/FRONTEND_MOCK_GAPS.md` 为准，接入一项就勾掉一项。

---

## 12. 运行与部署

### 12.1 开发期一条命令启动

**P1 现状**（当前 `package.json` 实际脚本）：

```json
{
  "dev": "tsx server.ts",
  "dev:real": "cross-env NEXUS_DATA_MODE=real NEXUS_FS_MODE=real NEXUS_ADAPTER=none tsx server.ts",
  "dev:fake": "cross-env NEXUS_DATA_MODE=real NEXUS_FS_MODE=real NEXUS_ADAPTER=fake tsx server.ts",
  "doctor": "tsx scripts/doctor.ts",
  "test:real-agents": "node scripts/verify-agent-adapters.mjs",
  "build:procguard": "node tools/procguard/build.mjs",
  "test:procguard": "cargo test --manifest-path tools/procguard/Cargo.toml"
}
```

**P2 目标**（接入真实适配器与 Magpie 后）：

```json
{
  "dev": "tsx server.ts",
  "dev:real": "cross-env NEXUS_DATA_MODE=real NEXUS_FS_MODE=real NEXUS_ADAPTER=auto tsx watch server.ts",
  "dev:fake": "cross-env NEXUS_DATA_MODE=real NEXUS_FS_MODE=real NEXUS_ADAPTER=fake tsx server.ts",
  "doctor": "tsx scripts/doctor.ts",
  "test:real-agents": "node --import tsx --test server/test/real/*.test.ts",
  "build:procguard": "node tools/procguard/build.mjs",
  "test:procguard": "cargo test --manifest-path tools/procguard/Cargo.toml"
}
```

- `build:procguard` / `test:procguard`：用于构建和测试 Rust `nexus-procguard.exe`，**需要 Rust stable（MSVC 工具链）**。
- `NEXUS_ADAPTER`：**P1 现状**中 `dev:real` 使用 `NEXUS_ADAPTER=none`；**P2 目标**为扩展为 `fake | none | codex-cli | claude-code | auto`（`dev:real` 切为 `auto`），同时放开 `config.ts` 里“真实适配器尚未接入”的限制。
- `test:real-agents`：**P1 现状**为 `node scripts/verify-agent-adapters.mjs`（检测本机 CLI 入口与版本）；**P2 目标**为 `node --import tsx --test server/test/real/*.test.ts`。
- real 模式下 `NEXUS_ALLOWED_ROOTS` 默认取用户主目录。
- `.env.example` 改为 NexusAgent 自己的变量，删除 AI Studio 的 `GEMINI_API_KEY`、`APP_URL`。
- `doctor` 检查项：**P1 现状**输出 6 项就绪检查表（`Node.js`、`Git`、`Codex（codex）`、`Claude Code（claude）`、`数据目录可写`、`端口可用`，**不含 Magpie**）；**P2 目标**输出就绪检查表：Node、Git ≥2.38、codex、claude、Magpie、端口、数据目录。

### 12.2 数据目录（OQ-01）

```
%LOCALAPPDATA%\NexusAgent\
├─ nexus.db(+wal/shm)  secret.key（ACL 仅限当前用户）
├─ logs\  runs\<runId>\  evidence\<goalId>\  pids\
├─ worktrees\<project>\<task>\
└─ magpie\（ACL 仅限当前用户）
```

### 12.3 Electron（P6）

- 主进程：选空闲端口 → fork 后端（传入 token 和端口）→ 轮询 `/api/health` → 打开窗口。
- 关闭窗口：首次询问选“托盘继续 / 退出并终止 / 取消”，可以记住选择（S-08）。退出时调用 `/system/shutdown`。
- 后端崩溃时自动重启（每分钟最多 3 次），重启后由 Reconcile 恢复状态。
- 原生通知：由 `notification.created` 触发（S-09）。
- 打包：用 electron-builder 出 NSIS 安装包；`better-sqlite3` 按 Electron ABI 重新编译，失败则回退到 `node:sqlite`；签名按 Q-07 的结论处理。

---

## 13. 非功能指标

| 指标 | 目标 | 手段 |
|---|---|---|
| 事件上屏 | ≤1 秒 | 解码后同步写库并发布；日志每 100ms 合并一次 |
| 大运行 | 1 万步不卡顿 | `run_steps` 分页 + 前端虚拟列表 |
| 多处同步 | ≤1 秒 | 单一数据源 + SSE |
| 终止 | 15 秒内进程树清空 | §7.1 |
| 重启恢复 | 状态一致 | outbox + Reconcile |
| 失控事件 | 0 | 双层预算闸门 + 策略 DENY + 能力门禁 |
| 诚实 | real 模式不出现演示内容 | honesty 测试覆盖全部接口 + e2e 全页文字扫描 |
| 密钥 | 不出现完整 Key | `redact()` + 日志扫描测试 |

---

## 14. 测试策略

| 层 | 内容 | 工具 |
|---|---|---|
| 单元 | 状态机、策略规则正反例、价格匹配、预算阈值、worktree 命名与路径、协议解码器 | node:test |
| 契约 | 每个新接口：成功、校验失败、40003、幂等、鉴权 | 现有 helpers |
| 集成（fake） | 审批、用量、无输出、非 0 退出、需强杀；在临时 git 仓库里测 worktree / diff / 合并 / 冲突 | node:test |
| 协议回放 | P2 录制的 fixtures | node:test |
| 真实 Agent | `test:real-agents`，在本机手动执行 | node:test |
| e2e | 旅程 A–E 的 fake 版本 + 全页文字扫描 | Playwright |

CI 顺序：tsc → test（两种驱动）→ build → e2e（fake）。真实 Agent 测试不进 CI。

---

## 15. 风险与待确认

| 编号 | 风险 / 问题 | 应对 |
|---|---|---|
| R-1 | Codex app-server / Claude SDK 在 Windows 上的行为未验证 | **P2 ✅ / P2b 主体完成（2026-11-25）**：首选协议均可用，细节已写入 §5.2～§5.4、§7.1、§8.1；`unelevated` 写边界已由 `codex sandbox` 零调用证实；剩余 VR-212 Codex（下轮预算 1 次复测）与 VR-213 `turn/steer` |
| R-2 | SDK 自己拉起子进程，进程树可能有残留 | **已证实**（VR-205：Claude 漏杀 2 个）。Rust `nexus-procguard.exe`（出生即入 Job，禁止 `adopt`，§7.1）为必选；VR-212 Claude 已通过（`CREATE_SUSPENDED`，56ms），**VR-212 Codex 通过前暂停向 Codex 派发所有会执行命令的任务**（Claude 不受影响） |
| R-9 | Codex 沙箱让 `.git` 只读，worktree 下 Agent 可能无法提交，甚至影响主仓库的 `.git` | 提交改由平台完成（§5.6）；VR-210 已验证 `elevated`（`~/.codex`）下成立；托管目录 + `unelevated` 仍标 `unverified` |
| R-10 | 用户已有的全局 Agent 配置会覆盖子进程环境变量，网关注入失效 | Codex 托管 `CODEX_HOME` 固定 `%LOCALAPPDATA%` + 显式 `[windows] sandbox = "unelevated"` + `thread/start` 后校验 `sandbox.type`（fail closed）；Claude 用 `settingSources: []`。**网关模式下两边均无需本地登录态（Q-G 已撤销）** |
| R-11 | Claude Agent SDK 为专有许可 | **已决（2026-12-15）**：MVP 不引入 `@anthropic-ai/claude-agent-sdk`，继续用原生 `claude.exe` stream-json、复用本机安装、不打包；SDK 路径冻结，MVP 之后再评估（§5.4）。QA 固定一个已验证的 `claude` 版本范围，范围外如实报「未验证」 |
| R-12 | **平台级沙箱读与网络边界缺失**：<br>1) Codex `unelevated` 仅**写边界成立（含防 junction 逃逸）**，读+网络边界不成立；`elevated` 借用 `~/.codex` 实测中，**本机未发现针对 `CodexSandboxOffline` 的出站阻断规则，离线账户直连成功**（`1.1.1.1:80`、`example.com`、`127.0.0.1` 均 `exit=0`），子路径 `deny` 阻断了 `.ssh`/`.npmrc` 但 `.codex`/`.claude` 仍可读且会修改宿主目录 NTFS ACL（且 `path deny` 超时中断会造成宿主 ACL 半途写入），独立托管目录返回 `updateRequired`。<br>2) **Claude Code 适配器在 Windows 无 OS 级沙箱，文件读与网络全开**（仅靠 `canUseTool` 审批拦截）。<br>3) **`~/.codex`、`~/.claude` 本机凭据与托管 home 内网关配置文件/假 key 对 `unelevated` 沙箱（及无 OS 沙箱的 Claude）均可读**。 | **已决（2026-11-26）**：默认采用 `unelevated`，**`elevated` 不排期**（原因：`path deny` 超时中断会造成宿主 ACL 半途写入，且伴随宿主 ACL 副作用与上述离线账户直连表现）；产品不得对 `%USERPROFILE%` 及其祖先配置 `deny` 路径（BE-314/BE-405）；对外与前端统一为**“防误写 + 高危审批 + 进程可回收”**，不承诺读/网络隔离 |
| R-13 | 网络未在 OS 层拦截时，S-02「外网审批」只覆盖策略引擎可识别的外网命令（如 `curl` / `Invoke-WebRequest` / `gh pr create`），无法拦截脚本/运行时内部发起的直连网络请求 | **产品/UI 文案约束（PRD 不改，挂到 `FE-06`）**：前端所有提示、卡片与说明文案**不得表述为“隔离外网”或“沙箱已断网”**；另需在 `FE-08`/`FE-10` 清理 `AgentsModule` 等“彻底禁用外网/Docker沙箱”占位文案；FE-08/FE-10 的“彻底禁用外网 / Docker 沙箱”等占位文案已在 P2 收尾中修改（2026-11-26），剩余口径收敛留待 FE 走查 |
| R-14 | **同用户进程网关 Key 不可本地保护**：真实网关 key（含环境变量或本地配置文件形式）对同用户进程（尤其 Windows 下无 OS 沙箱的 Claude Code）**不可在 OS 层防读取** | 缓解靠服务端控制：**网关提供给 Agent 的真实 key 必须为带有额度上限、可随时撤销的子 key**（`BE-405` 验收要求）；文档明确注明“不可本地防读，依赖服务端额度上限与撤销兜底” |
| R-3 | 订阅登录不走网关，拿不到网关的用量数据 | 只用 Agent 事件统计；拿不到就显示“未获取” |
| R-4 | Windows 上文件被占用，worktree 删不掉 | 后台重试 + 启动恢复 + 手动清理入口 |
| R-5 | 主工作区不干净，无法合并 | 返回 40911 并给出选项；不替用户 stash |
| R-6 | Magpie 能否按运行区分用量未知 | P4 核实；不行就给每个运行发临时 key |
| R-7 | `better-sqlite3` 在 Electron 下重新编译失败 | 回退到 `node:sqlite` |
| R-8 | `PlatformContext` 太大，并行修改容易冲突 | FE-00 先拆 store |
| Q-A | 订阅用量是否计入预算金额 | **已决（2026-11-25）**：不计入，只统计 API 用量（§8.2） |
| Q-B | 是否新增“审批记录”存证类型 | **已决**：新增，迁移 009（§4.2） |
| Q-C | 运行结束时是否自动快照提交 | **已决**：固定开启（原为“默认开启，可关闭”，已被 Q-F 取代）（§5.6） |
| Q-D | 依赖安装是否需要审批 | **已决**：由权限模式决定，按需确认要审批，完全访问自动放行（§5.5） |
| Q-E | 完全访问是否也放行四类高危（合并、发布、删除、外网写入） | **已决（2026-11-25）**：不放行。完全访问只自动放行依赖安装和关键写入，四类高危仍须审批，与 PRD FR-APV-01 / P-4 一致 |
| PRD Q-01～Q-09 | **已确认（2026-11-25 15:36）**：都按推荐选项实现，并做成配置项，改决定不需要改代码 | — |
| Q-G | 网关模式下是否要求用户在托管配置目录内再登录一次 | **已撤销（2026-11-25）**：范围定为“网关模式下两边均无需本地登录态”（托管目录 + 假 key 即可，不复制用户真实凭据） |
| Q-F | 提交改由平台完成后，Q-C 的“自动快照可关闭”是否取消 | **已决（2026-11-25）**：取消开关，快照固定开启；分支历史整洁的需求由 Q-06 的 squash 选项满足 |
| PRD S-01～S-15 | **已全部采纳（2026-11-25 15:54）**：后端相关落点为 S-01（§4.4）、S-02（§4.2 阻塞分流）、S-05（迁移 008）、S-07（§10 预算默认值）、S-08/S-09（§12.3）、S-10/S-12（§10 接口字段）、S-13（§5.3、§7.3，VR-208 已验证，进入 MVP）、S-15（§6.4）；其余只涉及前端 | — |

---

## 16. 与 Orca 的取舍

| 方面 | Orca | NexusAgent | 理由 |
|---|---|---|---|
| 执行 | 终端 PTY + 结构化 Chat | 只走结构化 | 预算闸门和统一审批只能在结构化通道上做 |
| 常驻 | 终端 daemon | 本地服务常驻 + 托盘 | 效果相同，少一个进程 |
| 调度 | 2 秒轮询，状态在内存 | 事件驱动 + SQLite 持久队列 | 重启后可恢复 |
| 拆分 | Agent 拆，平台提供基础设施 | 同 Orca（MVP 先用规则判定） | 平台不做 Agent |
| Worktree | 生命周期完整 | 借鉴基线探测、删除预检、后台删除与恢复、长路径处理 | 经过验证的工程经验 |
| 合并 | 不提供 | 审批通过后由平台执行 | 审批与存证形成闭环 |
| 审批 / 预算 / 存证 | 只有 Agent 权限提示；没有预算和存证 | 业务审批单 + 策略引擎 + 预算 + 证据链 | 差异化 |
| 通知 | 桌面 + 手机 | MVP 只做 Windows 本机通知 | 控制范围 |
