# NexusAgent Workbench 领域模型

> 版本：v1.0（2026-11-24）
>
> 事实来源：`src/types/platform.ts`、`src/data/initialData.ts`、`src/data/spaceSeedData.ts`、`src/data/agentCatalog.ts`、`src/context/PlatformContext.tsx`、`src/utils/*`、`src/components/modules/*`、`server.ts`。
>
> 本文只描述**当前前端 mock 与本地演示行为**，并把后端目标契约单独标注。凡前端没有的字段、没有实现的转换、没有验证过的能力，均写“待确认 / 未实现”，不把 mock 当作真实后端。

---

## 一、实体总览

| 实体 | 前端类型 | 当前是否存在独立实体 | 说明 |
| :--- | :--- | :--- | :--- |
| 项目 Project | `ProjectItem` | 是 | 本地文件夹工作区，含 Git 分支与候选分支 |
| 目标 Goal | `Conversation` 投影 | 否 | 由会话 + `goalKind/goalTaskIds/threadStatus` 表达 |
| 任务 Task | `TaskNode` | 是 | DAG 任务节点，含依赖与提交摘要 |
| 执行者 Executor | `ExecutorConfig` | 是 | Agent 来源 + 模型 + 职责标签 + 权限 |
| 子智能体 SubAgent | `GoalSubAgentItem` | 是（右侧面板） | 目标维度的子智能体/派发单元 |
| 派发 Dispatch | `RouterDispatchPlan` / `RouterDispatchStep` | 是 | 总管派发计划与步骤 |
| 运行 Run | `AgentRun` | 是 | 一次执行实例 |
| 运行步骤 RunStep | `RunStep` | 是 | 运行内的阶段日志 |
| 审批 Approval | `ApprovalItem` | 是 | 高危操作人工决策单 |
| 存证 Evidence | `EvidenceFile` / `EvidenceChainStep` | 是 | 文件级存证与证据链 |
| 变更 Change | `GoalChangeFileItem` | 是（目标维度） | 文件级增删与 diff |
| 对话 Conversation | `Conversation` | 是 | 会话/目标线程 |
| 消息 Message | `ChatMessage` | 是 | 用户/Agent 消息与内联卡片 |
| 模型来源 Provider | `ModelProviderConfig` | 是 | 订阅 Agent 或自定义 API 来源 |
| 自定义厂商 Vendor | `CustomModelVendor` | 是 | 自定义 API 厂商与模型列表 |
| 网关状态 GatewayStatus | `ModelGatewayStatusPayload` | 是（载荷） | 内置 Magpie 的运行状态 |
| 预授权规则 PreAuthRule | 组件内联 state | 否 | 仅 `SettingsModule.tsx` 内联 |
| 工作树 Worktree | 设置项 | 否 | 只有 4 个 worktree 设置字段，无实例实体 |
| 工作流 Workflow | `WorkflowItem` | 是 | 流水线与节点 |
| 用量 Usage | 派生字段 | 否 | 仅 `AgentRun` 展示字段与 `GoalContextData.used.usage` |

---

## 二、实体字段

### 2.1 项目 Project（`ProjectItem`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | ID 规则：`proj-*`，如 `proj-cs` |
| `name` | `string` | 是 | 项目名 |
| `projectType` | `'dev' \| 'business'` | 否 | **已标记 deprecated**，但 mock 仍在使用 |
| `businessGoal` | `string` | 否 | **已标记 deprecated**，仅业务型 mock 使用 |
| `status` | `'正常运行' \| '构建中' \| '需关注'` | 是 | 项目状态 |
| `branch` | `string` | 是 | 主干分支；非 Git 项目为 `无 Git` |
| `commit` | `string` | 是 | 主干短 SHA（7 位）或业务占位值 |
| `candidateBranch` | `string` | 是 | 候选集成分支 |
| `candidateCommit` | `string` | 是 | 候选分支短 SHA |
| `updatedAt` | `string` | 是 | mock 格式 `YYYY-MM-DD HH:mm` |
| `directory` | `string` | 是 | 本地目录展示路径 |
| `directory_path` | `string \| null` | 否 | 后端落库字段；打开本地项目时写入 |
| `isGit` | `boolean` | 否 | 是否 Git 仓库 |
| `localMode` | `'local' \| 'worktree' \| 'cloud'` | 否 | 本地执行模式 |

**关系**：Project 1:N Conversation（`Conversation.projectId`）；Project 1:N Task/Evidence/Run（通过当前项目上下文间接关联，Task/Evidence/Run 本身没有 `projectId` 字段）。

**时间格式**：mock 使用 `2026-10-10 14:28`；目标 API 建议统一 ISO 8601 UTC（待确认）。

---

### 2.2 目标 Goal（`Conversation` 投影）

当前没有 `Goal` 独立类型。目标视图由以下字段共同表达：

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | 复用会话 ID，规则 `conv-*` |
| `projectId` | `string` | 是 | 所属项目 |
| `title` | `string` | 是 | 目标标题 |
| `subtitle` | `string` | 否 | 目标副标题/拆分摘要 |
| `pinned` | `boolean` | 是 | 是否置顶 |
| `updatedAt` | `string` | 是 | mock 可能是 `14:28`、`10-10 11:42`、`刚刚` |
| `mode` | `'router' \| 'single' \| 'multi'` | 是 | 内部分工模式，**不随 `GoalDivisionMode` 改名** |
| `primaryAgentId` | `string` | 是 | 主执行者/主 Agent ID |
| `threadStatus` | `'idle' \| 'running' \| 'pending_approval'` | 否 | 目标线程状态 |
| `goalKind` | `'single' \| 'collab'` | 否 | 独立完成/团队协作 |
| `goalAutoClassified` | `boolean` | 否 | 是否由“自动”规则判定 |
| `goalTaskIds` | `string[]` | 否 | 目标关联任务 ID |
| `splitSuggestionDismissed` | `boolean` | 否 | 用户选择“继续独立完成”后置 true |
| `messages` | `ChatMessage[]` | 是 | 会话消息 |

**ID 规则**：`conv-*`（`conv-1`、`conv-${Date.now()}`）。

**关系**：Goal 1:N Message；Goal N:M Task（`goalTaskIds`）；Approval 通过 `goalId` 指向会话 ID；Evidence/Run/Change 没有 `goalId` 字段，只能经 `taskId` 或当前目标上下文间接归属。

**已决策（2026-11-24）**（OQ-13）：后端建 `goals` 表，与会话 1:1，主键直接使用会话 ID（`conv-*`），对外 `goalId = conversationId`。`tasks`、`runs`、`evidence`、`changes` 表从第一版迁移起即带 `goal_id` 列（引用 `goals.id`，可空以兼容历史数据）。`Approval.goalId` 存 `conv-*` 即为正确值，不改名、不映射。

---

### 2.3 任务 Task（`TaskNode`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `task-1`、`task-3a`、`task-${Date.now()}`、`task-goal-*`、`task-split-*`、`task-single-*` |
| `number` | `string` | 是 | 展示序号，如 `1.`、`3. 前端` |
| `title` | `string` | 是 | 任务标题 |
| `description` | `string` | 是 | 任务描述 |
| `status` | `'已完成' \| '进行中' \| '待审批' \| '已阻塞' \| '待开始'` | 是 | 任务状态 |
| `ownerId` | `string` | 是 | 执行者 ID，如 `exec-codex` |
| `ownerName` | `string` | 是 | 执行者展示名 |
| `upstreamName` | `string` | 否 | 上游任务展示名 |
| `goalTitle` | `string` | 否 | 目标标题（**没有 goalId**） |
| `branch` | `string` | 是 | 工作分支；非 Git 为 `无 Git` |
| `startedAt` | `string` | 是 | mock `10-10 09:00` |
| `duration` | `string` | 是 | `52m`、`1h05m`、`预计 30m`、`进行中` |
| `progress` | `number` | 是 | 0–100 |
| `fileCount` | `number` | 是 | 变更文件数 |
| `primaryFile` | `string` | 是 | 主交付文件 |
| `additions` | `number` | 是 | 新增行数 |
| `deletions` | `number` | 是 | 删除行数 |
| `latestCommitMsg` | `string` | 是 | 最新提交信息 |
| `latestCommitHash` | `string` | 是 | 7 位短 SHA 或 `HEAD` |
| `latestCommitTime` | `string` | 是 | mock `10-10 09:00` / `刚刚` |
| `nextStep` | `string` | 是 | 下一步 |
| `notes` | `string` | 是 | 备注/阻断原因 |
| `dependencies` | `string[]` | 是 | 前置任务 ID |
| `parallelGroup` | `string` | 否 | 并行分组，如 `step-3` |

**关系**：Task 1:N Evidence/Run（`taskId`）；Task 0:N Approval（`taskId`）；Task 0:N Change（`taskId`）。Task 没有 `goalId`、`projectId`、`runIds`、`subAgentIds` 字段。

**已决策（2026-11-24）**：后端 Task 增加 `goalId`（= 会话 ID，可空）与 `version`（乐观锁）；前端类型在接入 real 模式时同步补充，`goalTitle` 保留为展示字段。

---

### 2.4 执行者 Executor（`ExecutorConfig`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `exec-*`，如 `exec-codex`、`exec-claude`、`exec-codex-qa` |
| `name` | `string` | 是 | 展示名 |
| `providerId` | `ModelProviderId` | 是 | Agent 来源：`codex`、`claude-code`、`gemini-cli`、`cursor`、`antigravity`、`qoder`、`trae`、`kiro`、`opencode`、`custom-api` |
| `model` | `string` | 是 | 演示模型名 |
| `roleTag` | `string` | 是 | 职责标签 |
| `permission` | `'只读' \| '可写' \| '需审批'` | 是 | 权限 |

**关系**：Executor N:1 Provider（`providerId`）；Executor 与 `AgentConfig` 是两层：Executor 是派发实例，AgentConfig 是角色定义，二者通过名称/来源间接映射。

---

### 2.5 子智能体 SubAgent（`GoalSubAgentItem`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `sa-*`，如 `sa-ast-scanner` |
| `name` | `string` | 是 | 子智能体名 |
| `providerId` | `ModelProviderId` | 是 | 来源 |
| `executorName` | `string` | 是 | 所属执行者 |
| `status` | `'running' \| 'completed' \| 'failed' \| 'paused' \| 'stopped'` | 是 | 状态 |
| `relativeTime` | `string` | 是 | `刚刚`、`2小时前` |
| `taskId` | `string` | 否 | 关联任务 |
| `taskNumber` | `string` | 否 | 任务序号 |
| `taskTitle` | `string` | 否 | 任务标题 |
| `model` | `string` | 是 | 模型 |
| `duration` | `string` | 是 | `1m 24s` |
| `tokenUsage` | `string` | 是 | `14.2k tok` |
| `costRmb` | `string` | 是 | `¥0.09` |
| `resultSummary` | `string` | 是 | 结果摘要 |
| `changedFileIds` | `string[]` | 是 | 关联变更文件 ID |

**另一套形状**：`spaceHelpers.DirectMessageThread.subAgents` 是 `{ id, name, specialty, status: '就绪' \| '执行中' \| '已完成' }`，与 `GoalSubAgentItem` 不是同一类型，不能混用。

**当前实现说明**：`buildGoalSubAgents` 固定返回 5 个演示子智能体（AST Scanner、PRD Parser、Contract Verifier、Diff Auditor、Test Runner），不是从真实运行派生。

---

### 2.6 派发 Dispatch（`RouterDispatchPlan` / `RouterDispatchStep`）

**RouterDispatchPlan**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `plan-*`，如 `plan-init-1` |
| `intentSummary` | `string` | 是 | 意图摘要 |
| `totalEstimatedTokens` | `number` | 是 | 估算 Token |
| `totalEstimatedCostRmb` | `number` | 是 | 估算人民币 |
| `dispatched` | `boolean` | 是 | 是否已派发 |
| `steps` | `RouterDispatchStep[]` | 是 | 派发步骤 |

**RouterDispatchStep**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `rds-*` |
| `agentId` | `string` | 是 | 执行者 ID |
| `agentName` | `string` | 是 | 执行者名 |
| `agentRole` | `string` | 是 | 职责 |
| `taskSummary` | `string` | 是 | 子任务摘要 |
| `estimatedTokens` | `number` | 是 | 估算 Token |
| `estimatedCostRmb` | `number` | 是 | 估算成本 |
| `status` | `'pending' \| 'running' \| 'completed'` | 是 | 步骤状态（**没有 failed**） |

---

### 2.7 运行 Run（`AgentRun`）与运行步骤 RunStep

**AgentRun**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `run-*` |
| `title` | `string` | 是 | 运行标题 |
| `status` | `'运行中' \| '等待中' \| '待人工干预' \| '已完成' \| '已终止'` | 是 | 运行状态 |
| `taskId` | `string` | 是 | 关联任务 |
| `taskTitle` | `string` | 是 | 任务标题 |
| `agentId` | `string` | 是 | 执行者 ID |
| `agentName` | `string` | 是 | 执行者名 |
| `workdir` | `string` | 是 | 工作目录 |
| `branch` | `string` | 是 | 分支 |
| `model` | `string` | 是 | 模型 |
| `startedAt` | `string` | 是 | `10-10 11:20` |
| `duration` | `string` | 是 | `3m12s` |
| `cost` | `string` | 是 | 展示型成本 `¥ 0.42` |
| `contextUsage` | `string` | 是 | 展示型上下文占用 `38%` |
| `tokens` | `string` | 是 | 展示型 Token `18.4K` |
| `toolCallCount` | `number` | 是 | 工具调用次数 |
| `currentStepTitle` | `string` | 是 | 当前步骤标题 |
| `steps` | `RunStep[]` | 是 | 步骤列表 |

**RunStep**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `rs-*` |
| `timestamp` | `string` | 是 | `11:20:03` |
| `title` | `string` | 是 | 步骤标题 |
| `description` | `string` | 是 | 步骤描述 |
| `category` | `'初始化' \| '代码检索' \| '依赖解析' \| '单测执行' \| '环境构建' \| '发布准备'` | 是 | 分类 |
| `status` | `'completed' \| 'running' \| 'failed'` | 是 | 状态 |
| `duration` | `string` | 是 | `0.8s` / `执行中` / `终止` |
| `badge` | `string` | 否 | `12/12 通过` |
| `additions` / `deletions` | `number` | 否 | 代码增删 |
| `command` | `string` | 否 | 命令 |
| `commandOutput` | `string[]` | 否 | 命令输出 |
| `outputSummary` | `string` | 否 | 输出摘要 |
| `expanded` | `boolean` | 否 | 是否展开 |

**关系**：Run N:1 Task（`taskId`）；Run 1:N RunStep；Run 没有 `goalId`、`projectId`、`exitCode`、`pid` 字段。

---

### 2.8 审批 Approval（`ApprovalItem`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `app-*` |
| `goalId` | `string` | 否 | 目标/会话 ID（mock 用 `conv-1`） |
| `taskId` | `string` | 否 | 关联任务 |
| `title` | `string` | 是 | 审批标题 |
| `type` | `'敏感发布' \| '批量删除' \| '外部通知' \| '高危脚本'` | 是 | 类型 |
| `requester` | `string` | 是 | 申请人 |
| `project` | `string` | 是 | 项目名 |
| `timestamp` | `string` | 是 | `2026-10-10 14:15` |
| `status` | `'待审批' \| '已批准' \| '已拒绝' \| '已驳回'` | 是 | 状态（`已驳回` 为 2026-11-24 决策新增，见 OQ-14） |
| `actionSummary` | `string` | 是 | 动作摘要 |
| `impacts` | `{ category: string; detail: string }[]` | 是 | 影响面 |
| `evidenceSummary` | `{ label: string; passed: boolean }[]` | 是 | 证据摘要 |
| `reason` | `string` | 是 | 申请理由 |
| `validityNote` | `string` | 是 | 时效/Commit 说明 |
| `commitHash` | `string` | 是 | 绑定的短 SHA |

**关系**：Approval N:1 Goal（`goalId`）；Approval N:1 Task（`taskId`，可空）。

**注意**：接口允许 `decision: '驳回'`，但 `ApprovalItem.status` 没有“已驳回”；前端 `handleApprovalAction('驳回')` 只 toast，不改状态。

**已决策（2026-11-24）**（OQ-14）：`decision: '驳回'` 写入状态 `已驳回`（退回修改）。发起人修改后可重新提交，复用原审批单、递增 revision 并保留历史版本。`已拒绝` 为终态。审批只能由 USER actor 创建；Agent/System 不能批准自己的任务。`ApprovalDecisionReq` 与 `domain.ts` 需同步。

---

### 2.9 存证 Evidence（`EvidenceFile` / `EvidenceChainStep`）

**EvidenceFile**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `ev-*`、`ev-reply-*` |
| `name` | `string` | 是 | 文件名 |
| `size` | `string` | 是 | `12 KB`、`3.2 MB` |
| `dimensions` | `string` | 否 | 图片尺寸 `1920 × 1080` |
| `type` | `'设计稿' \| '代码Diff' \| '测试日志' \| '运行报告' \| '截屏存证' \| '客户回复'` | 是 | 存证类型 |
| `taskGroup` | `string` | 是 | 任务组 |
| `taskGroupCompleteness` | `string` | 是 | 完成度 `8/10` |
| `taskId` | `string` | 是 | 关联任务；**客户回复存证把会话 ID 写入此字段** |
| `taskTitle` | `string` | 是 | 任务标题 |
| `submitter` | `string` | 是 | 提交人 |
| `updatedAt` | `string` | 是 | `10-10 09:12` / `刚刚` |
| `status` | `'已核验' \| '待归档' \| '存证中' \| '存证缺失' \| '驳回'` | 是 | 存证状态 |
| `branch` | `string` | 是 | 分支 |
| `commit` | `string` | 是 | 短 SHA |
| `hash` | `string` | 是 | 64 位十六进制 SHA-256 |
| `additions` / `deletions` | `number` | 否 | 代码增删 |
| `fileCount` | `number` | 否 | 文件数 |
| `previewContent` | `string` | 否 | 预览正文/图片地址/占位 |
| `chain` | `EvidenceChainStep[]` | 是 | 证据链 |

**EvidenceChainStep**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `c1`、`c2`… |
| `title` | `string` | 是 | 步骤标题 |
| `description` | `string` | 是 | 描述 |
| `timestamp` | `string` | 是 | `10-10 09:00` |
| `status` | `'completed' \| 'pending' \| 'warning'` | 是 | 状态 |

**关系**：Evidence N:1 Task（`taskId`）；Evidence 没有 `goalId`、`runId`、`changeId`、`uploaderId` 字段。

**核验记录（现状缺口）**：`EvidenceFile` 没有 `verifiedAt`、`verifiedBy`、`verificationNote` 等独立字段；核验结果只通过 `status`、`chain` 最后一步和 `updatedAt` 表达。目标契约在 `PATCH /api/v1/evidence/:fileId/verify` 响应中补充 `verifiedAt` 与可选 `note`（见 `src/shared/domain.ts` 的 `EvidenceVerifyResult`），但“谁核验”的 `verifiedBy` 仍**待确认**。

---

### 2.10 变更 Change（`GoalChangeFileItem`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `chg-*` |
| `filePath` | `string` | 是 | 文件路径 |
| `branch` | `string` | 是 | 分支 |
| `additions` | `number` | 是 | 新增行 |
| `deletions` | `number` | 是 | 删除行 |
| `scopes` | `('last_turn' \| 'all_goal' \| 'uncommitted')[]` | 是 | 归属范围 |
| `subAgentId` | `string` | 否 | 关联子智能体 |
| `taskId` | `string` | 否 | 关联任务 |
| `diff` | `FileDiffItem` | 是 | 结构化 diff |

**FileDiffItem**：`id`、`branch`、`filePath`、`additions`、`deletions`、`lines: DiffLine[]`。

**DiffLine**：`oldLine?`、`newLine?`、`type: 'context' | 'add' | 'del'`、`content`。

**当前实现说明**：`buildGoalChanges` 会把消息内联 diff、代码 Diff 存证以及 4 个硬编码演示文件合并；所有条目的 `scopes` 都被标成 `last_turn/all_goal/uncommitted`，不是真实 Git 未提交检测。

**撤销记录（现状缺口）**：`GoalChangeFileItem` 没有 `revertedAt`、`revertedBy`、`revertCommit` 等撤销记录字段；前端 `handleRevertChange` 在确认弹窗后只从本地演示变更列表移除，不执行真实 Git 回滚。后端目标接口 `POST /api/v1/goals/:id/changes/revert` 见 `BACKEND_API_CONTRACT.md` 15.4，撤销审计字段**待确认**。

---

### 2.11 对话 Conversation 与消息 Message

**Conversation** 字段见 2.2（目标即会话投影）。

**ChatMessage**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `m-*`、`msg-*`、`msg-reply-*`、`mm-*`、`dma-*` |
| `senderType` | `'user' \| 'agent'` | 是 | 发送方 |
| `agentId` | `string` | 否 | Agent 消息必填 |
| `agentName` | `string` | 否 | Agent 名 |
| `agentRoleIcon` | `string` | 否 | 角色图标 |
| `timestamp` | `string` | 是 | `10-10 14:12`、`14:00`、`刚刚` |
| `reasoningSummary` | `string` | 否 | 推理摘要 |
| `content` | `string` | 是 | 正文（Markdown） |
| `attachments` | `ChatAttachment[]` | 否 | 附件 |
| `toolCalls` | `ToolCallStep[]` | 否 | 工具调用 |
| `toolCallTimestamp` | `string` | 否 | 工具调用时间 |
| `fileDiffs` | `FileDiffItem[]` | 否 | 内联 Diff |
| `routerDispatch` | `RouterDispatchPlan` | 否 | 派发卡片 |
| `splitSuggestion` | `SplitSuggestionData` | 否 | 拆分建议卡 |
| `customerReplyDraft` | `CustomerReplyDraftData` | 否 | 客户回复草稿 |
| `durationSec` | `number` | 否 | 耗时 |
| `statusText` | `string` | 否 | 状态文案 |
| `errorInfo` | `ChatErrorInfo` | 否 | 错误信息 |

**ChatAttachment**：`id`、`title`、`size`、`fileId?`。

**ToolCallStep**：`id`、`title`、`toolName`、`duration`、`status: 'completed' | 'running' | 'failed'`、`command?`、`output?`。

**SplitSuggestionData**：`id`、`taskCount`、`executorCount`、`usageMultiplier`、`reason`、`proposedPlan`、`status: 'pending' | 'accepted' | 'dismissed'`。

**CustomerReplyDraftData**：`id`、`customerMessage`、`draftText`、`references`、`sensitiveMatches`、`status: 'ready' | 'copied' | 'discarded'`、`evidenceId?`。

**ChatErrorInfo**：`title?`、`message`、`linkText?`、`linkUrl?`、`requestId?`。

---

### 2.12 模型来源 Provider（`ModelProviderConfig`）与自定义厂商 Vendor

**ModelProviderConfig**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `ModelProviderId` | 是 | 10 个来源之一 |
| `name` | `string` | 是 | 展示名 |
| `shortBadge` | `string` | 是 | 角标 |
| `icon` | `string` | 否 | 图标路径 |
| `kind` | `'subscription' \| 'custom-api'` | 是 | 订阅/自定义 API |
| `cliName` | `string` | 否 | CLI 名 |
| `integrationStatus` | `'verified' \| 'unverified'` | 否 | 登录态检测方式是否验证 |
| `supportsCustomGateway` | `'verified' \| 'unverified' \| 'no'` | 否 | 是否支持本机网关 |
| `supportsCustomGatewayDetail` | `string` | 否 | 验证说明 |
| `enabled` | `boolean` | 是 | 是否启用 |
| `configured` | `boolean` | 是 | 是否已配置 |
| `accountLabel` | `string \| null` | 否 | 订阅账号展示；未验证时为 `null` |
| `loggedIn` | `boolean \| null` | 否 | 是否登录；未验证时为 `null` |
| `loginCheckStatus` | `'idle' \| 'detected' \| 'not_detected' \| null` | 否 | 检测状态；未验证时为 `null` |
| `models` | `string[]` | 是 | 模型列表 |
| `gatewayStatus` | `'running' \| 'stopped' \| 'failed' \| null` | 否 | 网关状态；未验证时为 `null` |
| `gatewayPort` | `'dynamic' \| number \| null` | 否 | 期望端口 |
| `gatewayActualPort` | `number \| null` | 否 | 实际端口；demo 演示值为 `64288`，real 未验证时为 `null` |
| `gatewayError` | `string` | 否 | 网关错误 |
| `gatewayVendors` | `CustomModelVendor[]` | 否 | 自定义厂商 |

**real 模式（2026-11-25）**：`createRealModelProviders()` 不返回演示账号、`loggedIn: true`、固定 `gatewayActualPort: 64288` 或演示厂商。订阅来源的 `accountLabel` / `loggedIn` / `loginCheckStatus` 为 `null`（未验证）；`custom-api` 的 `gatewayStatus` / `gatewayPort` / `gatewayActualPort` 为 `null`，`gatewayVendors` 来自后端数据库，未配置时为空数组。订阅来源的 `models` 仍取自静态目录，前端明确标注“未验证模型名”；真实账号、登录态、模型实时读取与来源启停均未接入。

**CustomModelVendor**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `vendor-*` |
| `name` | `string` | 是 | 厂商名 |
| `protocol` | `'openai' \| 'anthropic'` | 是 | 协议 |
| `baseUrl` | `string` | 是 | Base URL |
| `models` | `string[]` | 是 | 模型列表 |
| `requiresKey` | `boolean` | 是 | 是否需要 Key |
| `hasKey` | `boolean` | 是 | 是否已配置 Key |
| `apiKeyLast4` | `string` | 否 | 仅末四位，绝不持久化明文 |
| `preset` | `boolean` | 否 | 是否内置预设 |

**ModelOrchestrationConfig**：`orchestrationSource: 'mid' | 'primary' | 'custom'`、`orchestrationCustomModel`、`autoFallbackToPrimary`、`tiers { high/mid/low: { providerId, model } }`、`advisor { enabled, providerId, model }`。

---

### 2.13 网关状态 GatewayStatus（`ModelGatewayStatusPayload`）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `status` | `'running' \| 'stopped' \| 'failed'` | 是 | 网关状态 |
| `port` | `'dynamic' \| number \| null` | 是 | 期望端口 |
| `actualPort` | `number \| null` | 否 | 实际端口 |
| `error` | `string` | 否 | 错误原因 |

**当前实现**：demo 模式的前端 `createInitialModelProviders` 给 `custom-api` 固定 `running + dynamic + 64288`；real 模式由 `createRealModelProviders()` 返回 `gatewayStatus: null`、`gatewayPort: null`、`gatewayActualPort: null`，前端显示“未验证”。`CustomModelSourcesPanel` 的启动/停止/模拟失败/连接测试在 real 模式均禁用或明确提示未接入，未接入真实 Magpie 子进程。

---

### 2.14 预授权规则 PreAuthRule

当前仅存在于 `SettingsModule.tsx` 内联 state：

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `rule-*` |
| `title` | `string` | 是 | 规则标题 |
| `desc` | `string` | 是 | 说明 |
| `mode` | `'每次确认' \| '自动放行' \| '禁止'` | 是 | 处置方式 |

**mock 规则**：`rule-main-merge`（合并/推送主分支，每次确认）、`rule-shell-network`（沙箱外网/高危命令，每次确认）、`rule-batch-delete`（单次删除 >5 文件，每次确认）、`rule-read-workspace`（读取项目文件与 Git 状态，自动放行）。

---

### 2.15 工作树 Worktree

当前没有 Worktree 实例实体，只有 `SettingsExtendedPanels.tsx` 的 4 个设置字段：

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `worktreeBaseDir` | `string` | `.nexus/worktrees` | 工作树根目录 |
| `worktreeBranchPrefix` | `string` | `work/` | 分支前缀 |
| `worktreeAutoCleanup` | `boolean` | `true` | 是否自动清理 |
| `worktreeMaxParallel` | `number` | `4` | 最大并行数 |

**缺失字段（后端待定义）**：`id`、`projectId`、`taskId`、`path`、`branch`、`status`、`createdAt`、`cleanedAt`。

**已决策（2026-11-24）**（OQ-02 / OQ-08）：粒度为**每个任务一个** worktree（`taskId` 唯一）。任务结束自动清理工作目录、保留分支与提交；有未提交改动时不得自动清理；设置页提供手动“清理已结束工作树”。`worktreeMaxParallel` 同时作为全局并发上限（默认 4）。后端骨架阶段只建表与接口位置，不实现创建与清理。

---

### 2.16 工作流 Workflow（`WorkflowItem` / `WorkflowNode`）

**WorkflowItem**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `wf-*` |
| `name` | `string` | 是 | 名称 |
| `category` | `string` | 是 | 分类 |
| `description` | `string` | 是 | 描述 |
| `status` | `'已发布' \| '草稿' \| '运行中' \| '已停用'` | 是 | 状态 |
| `isPreset` | `boolean` | 是 | 是否预置 |
| `isShared` | `boolean` | 是 | 是否共享 |
| `nodeCount` | `number` | 是 | 节点数（**可能与 `nodes.length` 不一致**） |
| `approvalCount` | `number` | 是 | 审批节点数 |
| `branchCount` | `number` | 是 | 分支数 |
| `usageCount` | `number` | 是 | 使用次数 |
| `updatedAt` | `string` | 是 | `2026-10-08` / `刚刚` |
| `version` | `string` | 是 | `v1.3` / `v0.1 草稿` |
| `creator` | `string` | 是 | 创建者 |
| `avgDuration` | `string` | 是 | 平均耗时 |
| `successRate` | `string` | 是 | 成功率 |
| `lastRunTime` | `string` | 否 | 最近运行时间 |
| `lastRunStatus` | `'成功' \| '运行中' \| '失败'` | 否 | 最近运行状态 |
| `nodes` | `WorkflowNode[]` | 是 | 节点 |
| `requiredConnectors` | `{ name: string; connected: boolean }[]` | 是 | 依赖连接器 |

**WorkflowNode**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 是 | `wn-*` |
| `type` | `'触发器' \| '分支判断' \| '脚本执行' \| '人工审批' \| '智能体协同'` | 是 | 节点类型 |
| `title` | `string` | 是 | 标题 |
| `summary` | `string` | 是 | 摘要 |
| `command` | `string` | 否 | 命令 |
| `workdir` | `string` | 否 | 工作目录 |
| `timeoutMinutes` | `number` | 否 | 超时 |
| `stopOnFailure` | `boolean` | 否 | 失败即停 |
| `retryPolicy` | `string` | 否 | 重试策略 |
| `agentName` | `string` | 否 | Agent 名 |
| `saveAsEvidence` | `boolean` | 否 | 是否存证 |
| `branchLabel` | `'满足' \| '异常'` | 否 | 分支标签 |

**关系**：Workflow 1:N WorkflowNode；Workflow 没有 `projectId`、`createdBy`、`publishedAt`、`runIds` 字段。

---

### 2.17 用量 Usage（派生）

当前没有独立持久化实体，只有两处：

1. `AgentRun`：`cost: string`、`tokens: string`、`contextUsage: string`、`toolCallCount: number`。
2. `GoalContextData.used.usage`：`costRmbText: string`、`tokenText: string`、`primaryRunId?: string`。

**缺失字段（后端待定义）**：`inputTokens`、`outputTokens`、`totalTokens`、`costRmb`（数值）、`currency`、`providerId`、`model`、`runId`、`projectId`、`recordedAt`。

---

### 2.18 辅助实体

**NotificationItem**：`id`（`notif-*`）、`category: '审批通知' | '告警异常' | '连接状态'`、`title`、`description`、`timestamp`、`unread`、`targetModule: ModuleId`、`targetSubId?`。

**UserProfile**：`id`、`name`、`email`、`role`、`department`、`avatar`、`isLoggedIn`、`status?: '在线' | '忙碌' | '勿扰' | '离开'`、`bio?`、`teamTemplateName?`。

**SpaceChannel**：`id`（`ch-*`）、`name`、`channelType: 'general' | 'meeting' | 'collab' | 'custom'`、`description`、`visibility: 'public' | 'private'`、`agentIds`、`goalAligned?`、`alignedSummary?`、`unreadCount?`、`messages`。

**DirectMessageThread**：`id`（`dm-*`）、`agentId`、`agentName`、`agentTitle`、`avatar`、`statusDot: 'online' | 'busy' | 'idle'`、`subAgents`、`subordinateAgentIds`、`messages`。

**AgentConfig**：`id`（`agent-*`）、`name`、`displayName?`、`roleType: '系统内置' | '自定义角色'`、`iconType`、`avatar?`、`status: '活跃' | '运行中' | '就绪' | '维护中'`、`runtime`、`responseMode`、`description`、`owner`、`currentVersion`、`draftVersion`、`unpublishedChanges`、`updatedAt`、`fastMode?`、`scope`、`workStyle`、`basicRules[]`、`instructions`、`modelConfig`、`tools[]`、`knowledge`、`permissions`、`collaboration`、`evaluations[]`、`passRate`、`versions[]`。

---

## 三、ID 与时间规则

### 3.1 ID 规则

| 实体 | 前缀/规则 | 示例 |
| :--- | :--- | :--- |
| Project | `proj-*` | `proj-cs` |
| Conversation / Goal | `conv-*` | `conv-1`、`conv-1760087300000` |
| Message | `m-*` / `msg-*` / `msg-reply-*` / `mm-*` / `dma-*` | `m-1`、`msg-1760087300000` |
| Task | `task-*` / `task-goal-*` / `task-split-*` / `task-single-*` / `task-upgrade-*` | `task-3a` |
| Evidence | `ev-*` / `ev-reply-*` | `ev-5` |
| Run | `run-*` | `run-1` |
| RunStep | `rs-*` | `rs-7` |
| Workflow | `wf-*` | `wf-1` |
| WorkflowNode | `wn-*` | `wn-3` |
| Agent | `agent-*` | `agent-arch` |
| Executor | `exec-*` | `exec-codex` |
| Approval | `app-*` | `app-1` |
| Notification | `notif-*` | `notif-1` |
| Vendor | `vendor-*` | `vendor-deepseek` |
| SubAgent | `sa-*`（右侧面板）/ `sub-*`（私信种子） | `sa-ast-scanner` |
| Change | `chg-*` | `chg-sup-settings` |
| Dispatch | `plan-*` / `rds-*` | `plan-init-1` |
| SpaceChannel | `ch-*` | `ch-general` |
| DirectMessageThread | `dm-*` | `dm-codex` |
| PreAuthRule | `rule-*` | `rule-main-merge` |
| ChatAttachment | `att-*` | `att-1` |
| ToolCallStep | `tc-*` | `tc-1` |
| SplitSuggestion | `split-*` | `split-1760087300000` |

### 3.2 时间格式（现状）

mock 中存在多种格式，**不能当作后端已实现格式**：

- `2026-10-10 14:28`：Project、Approval、Agent、Workflow 日期。
- `10-10 14:12`：Message、Task、Evidence、Run 开始时间。
- `14:28`：Conversation 更新时间的简写。
- `11:20:03`：RunStep 时间。
- `2026-10-08`：Workflow 纯日期。
- `刚刚`、`2小时前`、`15分钟前`：相对时间。
- `52m`、`1h05m`、`3m12s`：时长字符串。

**目标契约建议**：API 统一返回 ISO 8601 UTC（如 `2026-10-10T06:28:00.000Z`），前端负责本地化展示；时长返回毫秒数值 `durationMs`，由前端格式化。此建议待产品负责人确认。

### 3.3 哈希与提交

- 存证 `hash`：64 位十六进制 SHA-256（mock 中均为 64 字符）。
- `commit` / `latestCommitHash` / `commitHash`：7 位短 SHA。
- 非 Git 项目使用 `无 Git` / `local` / `biz-*` 等占位值。

---

## 四、状态机

> 以下状态转换以**前端现有行为**为准。标“未实现”的转换表示代码中没有对应路径，不要在后端文档中写成已支持。

### 4.1 目标 Goal（投影状态）

目标没有单一 `status` 字段，实际由 `threadStatus`、`goalKind`、`splitSuggestion.status`、关联任务状态共同表达。

| 当前状态 | 触发动作 | 目标状态 | 触发者 | 副作用 |
| :--- | :--- | :--- | :--- | :--- |
| 无目标（起始页） | 提交目标，`direct_single` | `threadStatus: idle`、`goalKind: single` | 用户 | 创建 1 个 `task-single-*`，追加用户消息，`recordCostUsage` |
| 无目标（起始页） | 提交目标，`single_with_split_suggestion` | `threadStatus: idle`、`goalKind: single` | 用户 | 创建 1 个任务，追加带 `splitSuggestion` 的 Agent 消息，`recordCostUsage(0.04)` |
| 无目标（起始页） | 提交目标，`direct_collab` | `threadStatus: running`、`goalKind: collab`、`mode: router` | 用户 | 按派发步骤创建多个任务，追加派发卡片，`recordCostUsage(totalEstimatedCostRmb)` |
| `splitSuggestion: pending` | 同意拆分 | `goalKind: collab`、`mode: router` | 用户 | 追加 `task-split-*`，扩展 `goalTaskIds`，追加派发消息，计费 |
| `splitSuggestion: pending` | 继续独立完成 | `goalKind: single`、`splitSuggestionDismissed: true` | 用户 | 建议卡 `dismissed`，改写消息为独立完成，不再提示 |
| `idle` | 发送消息 | `threadStatus` 不变（仍为 `idle`） | 用户 | 追加用户/Agent 消息，计费；**没有把 threadStatus 置为 running** |
| `running` | 发送消息 | `running` | 用户 | 追加消息，计费 |
| `running` | 执行完成 | **未实现** | — | 没有自动转 `idle` 的代码 |
| `running` | 产生待审批 | **未实现** | — | 只有 mock 初始数据存在 `pending_approval` |
| `pending_approval` | 审批通过/拒绝 | **未实现** | — | `handleApprovalAction` 不修改 `threadStatus` |

### 4.2 任务 Task

| 当前状态 | 触发动作 | 目标状态 | 触发者 | 副作用 |
| :--- | :--- | :--- | :--- | :--- |
| （新建） | `createTaskFromInput` / `POST /api/v1/tasks` | `进行中` | 用户/API | `progress: 0`（前端）或 `0`（server），追加任务 |
| `待开始` | `advanceTaskStatus`（无 target） | `进行中` | 用户 | `progress: 45`，toast |
| `进行中` | `advanceTaskStatus`（无 target） | `待审批` | 用户 | `progress: 90`，toast |
| `待审批` | `advanceTaskStatus`（无 target） | `已完成` | 用户 | `progress: 100`，toast |
| `已阻塞` | `advanceTaskStatus`（无 target） | `已完成` | 用户 | `progress: 100`（**跳过进行中**） |
| `已完成` | `advanceTaskStatus`（无 target） | `进行中` | 用户 | `progress: 50`（重新打开） |
| 任意 | `advanceTaskStatus(id, targetStatus)` | 指定状态 | 用户 | `已完成→100`、`待开始→0`、其他→60 |
| `已阻塞` | `resolveBlockerTask` | `进行中` | 用户 | `progress: 75`，notes 改为“已注入凭证” |
| 任意 | `autoSimulateAllTasks` | `已完成` | 用户 | 全部任务 `progress: 100` |
| 任意 | 执行失败 | **没有 failed 状态** | — | 任务状态枚举中没有失败 |

**后端实现（2026-11-24，M2，已确认）**：上表是前端现状，允许“任意 → 指定状态”。后端 `server/services/stateMachines.ts` 收紧为下表，非法转换返回 `40003`；同一目标状态重复提交视为幂等；版本不匹配返回 `40900`。前端 demo 行为未改。

| 当前状态 | 允许的目标状态 |
| :--- | :--- |
| `待开始` | `进行中`、`已阻塞` |
| `进行中` | `待审批`、`已阻塞`、`已完成` |
| `待审批` | `已完成`、`进行中` |
| `已阻塞` | `进行中` |
| `已完成` | `进行中`（重新打开） |

### 4.3 运行 Run

| 当前状态 | 触发动作 | 目标状态 | 触发者 | 副作用 |
| :--- | :--- | :--- | :--- | :--- |
| `运行中` | `togglePauseRun` | `等待中` | 用户 | toast；步骤不变 |
| `等待中` | `togglePauseRun` | `运行中` | 用户 | toast；步骤不变 |
| `待人工干预` | `togglePauseRun` | `运行中` | 用户 | 因实现是“非运行中即运行中”，会直接恢复 |
| `已完成` | `togglePauseRun` | `运行中` | 用户 | 同上；**当前实现允许重新打开已完成运行** |
| `运行中` / `等待中` / `待人工干预` | `terminateRun` | `已终止` | 用户 | 所有 `running` 步骤改为 `failed`，`duration: 终止`，`currentStepTitle` 改为终止原因 |
| `运行中` | `sendRunInstruction` | `运行中` | 用户 | 追加一个 `completed` 的 `rs-*` 步骤；预算暂停时拒绝 |
| `运行中` | 正常完成 | **未实现** | — | 没有自动转 `已完成` 的代码 |
| `运行中` | 需要人工 | **未实现** | — | 只有 mock 初始数据 |

### 4.4 审批 Approval

| 当前状态 | 触发动作 | 目标状态 | 触发者 | 副作用 |
| :--- | :--- | :--- | :--- | :--- |
| `待审批` | `handleApprovalAction('已批准')` | `已批准` | 用户 | `timestamp: 刚刚`，toast |
| `待审批` | `handleApprovalAction('已拒绝')` | `已拒绝` | 用户 | `timestamp: 刚刚`，toast |
| `待审批` | `handleApprovalAction('驳回')` | `待审批`（不变） | 用户 | 仅 toast“已退回补充材料”，**不写状态** |
| `已批准` / `已拒绝` | 再次决策 | 前端 UI 不提供 | — | 没有回滚/撤销路径 |
| `待审批` | `POST /api/v1/approvals/:id/decision` | 目标契约：`已批准/已拒绝` | API | 当前 server 只回显，不落库、不校验 `commitHash` |

**已决策（2026-11-24）**：后端目标状态机如下，非法转换返回 `40003 INVALID_STATE_TRANSITION`，版本不匹配返回 `40900 CONFLICT`。

| 当前状态 | 触发动作 | 目标状态 | 触发者 | 副作用 |
| :--- | :--- | :--- | :--- | :--- |
| （无） | 创建 | `待审批` | 仅 USER | 写 `approval_state_events`，`version = 1` |
| `待审批` | 决策 `已批准` | `已批准` | USER（不能是任务执行者本身） | 追加事件；终态 |
| `待审批` | 决策 `已拒绝` | `已拒绝` | USER | 追加事件；终态 |
| `待审批` | 决策 `驳回` | `已驳回` | USER | 追加事件；记录驳回意见 |
| `已驳回` | 重新提交 | `待审批` | 发起人（USER） | 复用原审批单，`revision + 1`，保留历史版本 |
| `已批准` / `已拒绝` | 任意决策或重新提交 | — | — | 返回 `40003` |

### 4.5 存证核验 Evidence

| 当前状态 | 触发动作 | 目标状态 | 触发者 | 副作用 |
| :--- | :--- | :--- | :--- | :--- |
| `待归档` / `存证中` / `驳回` | `verifyEvidence(id, '已核验')` | `已核验` | 用户 | 最后一条链步骤改为“人工双签核验通过”，`status: completed`，`updatedAt: 刚刚` |
| `待归档` / `存证中` / `驳回` | `verifyEvidence(id, '待归档')` | `待归档` | 用户 | 最后一条链步骤改为“转入待归档队列”，`status: warning` |
| `待归档` / `存证中` / `驳回` | `verifyEvidence(id, '驳回')` | `驳回` | 用户 | 最后一条链步骤改为“存证复核驳回”，`status: warning` |
| `存证缺失` | 点击“补登存证” | `待归档` | 用户 | 调用 `verifyEvidence(id, '待归档', '已补登执行日志凭据…')` |
| `已核验` | 再次核验 | 不变 | — | 按钮禁用；`verifyEvidence` 本身不拦截 |
| `存证缺失` | `verifyEvidence(id, '已核验')` | `已核验` | 代码可调用 | UI 不直接提供，但函数允许 |

**后端实现（2026-11-24，M3）**：上表是前端现状。后端 `server/services/stateMachines.ts` 收紧为下表，非法转换返回 `40003`，版本不匹配返回 `40900`。核验必须带 `note` 与 `confirm: true`（OQ-06 二次确认），每次核验追加一条 `evidence_verifications`（`verifiedBy/verifiedAt/note`/核验时哈希）。核验为 `已核验` 前服务端会用落库正文重新计算 SHA-256；没有正文的存证（如演示种子）不能核验为 `已核验`。存证内容、哈希与任务/运行/提交的绑定由数据库触发器禁止修改，存证禁止物理删除。

| 当前状态 | 允许的目标状态 |
| :--- | :--- |
| `存证中` | `已核验`、`待归档`、`驳回` |
| `待归档` | `已核验`、`驳回` |
| `驳回` | `已核验`、`待归档` |
| `存证缺失` | `待归档`（补登） |
| `已核验` | 无（终态） |

---

## 五、SSE 事件与断点续传

### 5.1 已出现的事件名

`src/data/initialData.ts` 的压测日志只展示以下事件：

| 事件名 | 已知 payload 字段 | 来源/状态 |
| :--- | :--- | :--- |
| `turn.status` | `status`（mock 值 `running`） | mock 日志；未实现 SSE 路由 |
| `item.text.delta` | `channel: 'reasoning_summary' \| 'answer'`；增量文本字段名未展示 | mock 日志；未实现 |
| `item.completed` | `latency`（如 `1.82s`）、`tokens`（如 `412`） | mock 日志；未实现 |

### 5.2 事件信封（目标契约）

建议统一为：

```json
{
  "id": "1026",
  "revision": 1026,
  "event": "turn.status",
  "data": { "status": "running" }
}
```

- `id`：SSE `id:` 字段，建议等于 `revision` 的十进制字符串。
- `revision`：EventStore 单调递增版本号，与 `ApiResponse.revision` 同一序列。
- `event`：事件名。
- `data`：事件载荷。

### 5.3 `Last-Event-ID` 续传规则

mock 中的说明（`initialData.ts` 会话 4）：

- EventStore 保留最近 **5 分钟**日志流。
- 环形缓冲上限 `MAX_BUFFER_EVENTS = 2048`。
- 客户端断线重连时携带 `Last-Event-ID`，服务端按递增 `revision` 重放缺失事件。

**未实现/待确认**：

- 当前 `server.ts` 没有 SSE 路由。
- 心跳间隔、心跳事件名、断线重连退避策略、最大重连次数均未实现。
- 超出 5 分钟或 2048 条后的补偿方式（快照/全量重拉/报错）待确认。
  - **已决策（2026-11-24）**（OQ-07）：内存窗口 5 分钟或 2048 条（先到为准）+ 磁盘 SSE 重放日志保留 7 天（独立表）；超出返回 `40903 REVISION_GAP`。领域状态事件与审计永久保留，不受 7 天限制。
- 多实例下 EventStore 是否共享、是否持久化待确认。

### 5.4 断线重连（建议，待确认）

1. 客户端记录最后收到的 `revision`，重连时发送 `Last-Event-ID`。
2. 服务端从 `revision + 1` 开始重放；若超出窗口，返回 `40903 REVISION_GAP` 并附 `latestRevision`，客户端重新拉取快照。（2026-11-24 更正：原文写 `40900 CONFLICT`，与契约和 OQ-07 决策冲突，已改为 `40903`。）
3. 心跳建议 15–30 秒一次；具体值待产品/后端确认。

---

### 5.5 后端实现（2026-11-24，M4）

- 路由：`GET /api/v1/stream`（全局）、`GET /api/v1/conversations/:id/stream`（只推 `goalId` 为该会话的事件）。两者都走本机鉴权中间件。
- 事件来源：每条 `*_state_events` 在同一事务内写一行 `sse_log`（`id` = 对外 `revision`，全局单调递增），事务提交后才推送；回滚的事件不推送、不入日志。
- 事件内容只有“哪个聚合发生了什么”（`aggregateType/aggregateId/goalId/eventType/sequence/actorType/createdAt`），不含业务数据；前端收到后重新拉取快照。
- 心跳：`event: heartbeat`，默认 15 秒，不带 `id`，不影响 `Last-Event-ID`。连接建立时先发 `event: ready`（含 `latestRevision`、重放条数与来源）。
- 续传：内存窗口 5 分钟或 2048 条（先到为准）→ 内存重放；内存外、磁盘 7 天内 → 从 `sse_log` 重放；更早 → HTTP 409 + `40903 REVISION_GAP` + `latestRevision`，前端重拉快照后不带 `Last-Event-ID` 重新订阅。
- `sse_log` 可按 7 天清理（`EventHub.pruneDisk()`）；领域状态事件与审计永久保留，不受影响。**2026-11-25 已接入：启动时清理一次，之后每小时清理一次，定时器 `unref()`；测试可注入定时器。**

## 六、模式与派发

### 6.1 三种分工方式

| 用户选择 | 枚举 | 行为 |
| :--- | :--- | :--- |
| 自动 | `GoalDivisionMode = 'auto'` | 先按演示规则判定简单/复杂；复杂且未 dismissed 时先独立完成并给出拆分建议 |
| 独立完成 | `'single'` | 直接单执行者 |
| 团队协作 | `'collab'` | 直接拆分并进入团队协作 |

内部 `Conversation.mode` 保持 `router | single | multi`，**不随用户选项改名**。

### 6.2 提交策略

`resolveGoalSubmitStrategy(divisionMode, classification, options)`：

| 条件 | 策略 |
| :--- | :--- |
| `forceSingle` 或 `divisionMode === 'single'` | `direct_single` |
| `divisionMode === 'collab'` | `direct_collab` |
| `divisionMode === 'auto'` 且 `classification.kind === 'complex'` 且未 dismissed | `single_with_split_suggestion` |
| 其他 | `direct_single` |

### 6.3 自动判定规则

`classifyGoal` 是**纯函数规则判定**（BE-330 起移至后端 `server/orchestrator/splitPlanner.ts`，`ruleSource: 'rule'`），不是 AI 判定。前端 `src/utils/workbenchHelpers.ts` 保留同名函数仅供 demo 模式使用，real 模式以后端实现为准：

- 关键词命中：`并且`、`然后`、`同时`、`多个`、`重构`、`迁移`、`上线`、`发布`、`拆分`、`并行`、`联调`、`架构`、`全量`、`以及`、`同步更新`、`并补`、`并更新`。
- 多阶段句式：`先…再…`、`1. … 2. …`。
- 长度 > 48 字符或分句数 >= 3。

### 6.4 拆分建议卡数据

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `id` | `string` | `split-*` |
| `taskCount` | `number` | 建议任务数 = 派发步骤数 |
| `executorCount` | `number` | 去重后的执行者数 |
| `usageMultiplier` | `number` | **当前直接等于 `stepCount`**，不是真实成本倍数 |
| `reason` | `string` | 判定理由（演示规则文案） |
| `proposedPlan` | `RouterDispatchPlan` | 建议派发计划 |
| `status` | `'pending' \| 'accepted' \| 'dismissed'` | 决策状态 |

**接受拆分**：`Conversation.mode = 'router'`、`goalKind = 'collab'`、追加 `task-split-*`、追加派发消息、计费。

**继续独立**：`splitSuggestionDismissed = true`、建议卡 `dismissed`、消息改写为独立完成、不计拆分费用。

### 6.5 用量倍数估算

`estimatePromptCost(prompt, modelName, mode)`：

- `router`：1.6 倍。
- `multi`：2.1 倍。
- `single`：1.0 倍。
- 基础 Token：空提示 1200；否则 `max(850, 长度 * 28 + 900)`。
- 价格表为演示值：`GPT-4o 0.045`、`DeepSeek-R1 0.016`、`Claude 3.5 Sonnet 0.052`、`GPT-4o-mini 0.008` 元/1K Token。
- 单次成本下限 `¥0.01`。

---

## 七、预算与审批阈值

### 7.1 当前规则

`getBudgetState(used, budget)`：

| 条件 | 行为 |
| :--- | :--- |
| `budget == null` / `<= 0` / 非有限数 | 不告警、不暂停，只显示“今日已用 ¥x” |
| `ratio < 0.8` | 不显示预算标签 |
| `0.8 <= ratio < 1` | 显示预警标签，不暂停 |
| `ratio >= 1` | 显示“预算已达上限 (pct%) · 已暂停” |

**real 模式（2026-11-25）**：顶栏预算读取 `GET /api/v1/budget`，`dailyBudgetRmb` 为 `null` 时显示“未设置预算”，不告警、不拦截；有预算时显示 `预算 ¥x · 已用 ¥y`。设置页保存/清除预算调用 `PUT /api/v1/budget`。demo 模式仍使用本地初始值 `dailyUsedRmb = 18.4`、`dailyBudgetRmb = null`，行为不变。

### 7.2 暂停后的拦截点

`isBudgetPaused` 为 true 时，以下动作被拒绝并 toast：

- `sendMessage`
- `submitStartPagePrompt`
- `createTaskFromInput`
- `sendRunInstruction`

**未拦截**：审批、存证核验、工作流编辑、运行终止/暂停、模型来源编辑等。

**real 模式后端拦截点（2026-11-25）**：创建目标、接受拆分并创建任务、创建任务、启动运行在 100% 时返回 `40904 BUDGET_PAUSED`；审批与存证核验不受预算影响。发送消息 / 下发运行指令的后端接口仍未实现，因此没有对应拦截点。

### 7.3 用量累计

- **demo 模式**：初始 `dailyUsedRmb = 18.4`、`dailyBudgetRmb = null`；`recordCostUsage(costRmb)` 每次至少加 `0.01`，计费点包括发送消息、派发确认、拆分接受、草稿生成、客户回复等。
- **real 模式**：顶栏与设置页的已用金额来自后端 `GET /api/v1/budget` 的 `usedRmb`，本地不再累加（`recordCostUsage` 在 real 模式为空操作）。后端目前只从 `usage_records` 读取已记录金额，**没有网关 token/价格表的实际用量累计**，因此真实运行不会自动增加已用金额。

### 7.4 已决策项（OQ-04，2026-11-24）

- 每日预算金额默认值：保持 `null`（未设置，不拦截）。
- 重置时区：本机时区每日 00:00。
- 预算范围：先做全局预算，预留项目字段。
- 成本来源：网关返回的实际 token + 价格表；本地估算仅作兜底（本阶段尚未接入）。
- 100% 后是否允许“强制继续”：不允许，只能通过修改预算解除。

---

## 八、右侧面板与工作区数据

### 8.1 标签类型

`RightPanelTabKind`：

| kind | 标题 | 单例 | 数据来源 |
| :--- | :--- | :--- | :--- |
| `output` | 输出 | 否（按 outputId 去重） | `GoalOutputItem` |
| `tasks` | 任务 | 是 | `TaskNode` / `GoalProgressItem` |
| `subagents` | 子智能体 | 是 | `GoalSubAgentItem` |
| `changes` | 变更 | 是 | `GoalChangeFileItem` |
| `evidence` | 存证 | 否（按 evidenceId） | `EvidenceFile` |
| `terminal` | 终端/运行日志 | 是 | `AgentRun` + `RunStep`（只读） |
| `newtab` | 新标签页 | 否（可多个） | `NewTabSearchResult` |
| `sidechat` | 侧边聊天 | 否（可多个） | 本地 mock 对话 |

**没有 `runs` 这个 kind**。运行详情在「运行」模块；对话右侧的“运行日志”由 `terminal` 承载。

**编排模板**不是对话右侧面板 kind，而是 `WorkflowsModule` 自己的右侧面板：

`WorkflowsPanelTabKind = 'workflow' | 'newtab' | 'filter_preset' | 'filter_mine' | 'filter_running' | 'filter_alert'`。

### 8.2 各标签所需数据结构

#### 输出（`output`）

`GoalOutputItem`：

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `id` | `string` | `draft:*` / `ev:*` / `att:*` / `diff:*` |
| `title` | `string` | 输出标题 |
| `tag` | `string` | `MD` / `DIFF` / `草稿` / `ZIP` / `日志` / `报告` / `图片` |
| `kind` | `'evidence' \| 'draft' \| 'diff' \| 'doc' \| 'archive'` | 输出类型 |
| `evidenceId` | `string` | 关联存证 |
| `evidenceType` | `EvidenceFile['type']` | 存证类型 |
| `draft` | `CustomerReplyDraftData` | 客户回复草稿 |
| `subtitle` | `string` | 副标题 |
| `content` | `string` | Markdown / Diff / 草稿正文 |
| `fileDiff` | `FileDiffItem` | 结构化 diff |
| `fileSize` | `string` | 文件大小 |
| `isMarkdown` | `boolean` | 是否 Markdown |
| `isNonPreviewable` | `boolean` | 是否不可文本预览 |

#### 任务（`tasks`）

`GoalProgressItem`：`id`、`number`、`title`、`status`、`ownerName`、`progress`。

完整任务详情使用 `TaskNode`。

#### 子智能体（`subagents`）

`GoalSubAgentItem`（见 2.5）。控制动作在前端只改本地 `statusOverrides`：暂停 `paused`、恢复 `running`、停止 `stopped`。

#### 变更（`changes`）

`GoalChangeFileItem`（见 2.10）；汇总 `{ fileCount, additions, deletions }`；筛选条件 `scope: last_turn | all_goal | uncommitted`、`subAgentId`；排序 `path | delta`。

#### 存证（`evidence`）

`EvidenceFile`（见 2.9）；详情分段 `content | metadata | chain`。

#### 运行/终端（`terminal`）

`AgentRun` + `RunStep`；当前为只读演示，未连接真实 PTY/容器终端。

#### 新标签页（`newtab`）

`NewTabSearchResult`：`id`、`kind: 'output' | 'file' | 'task' | 'subagent'`、`title`、`subtitle`、`tag?`、`outputId?`、`taskId?`、`subAgentId?`、`changeFileId?`。

#### 侧边聊天（`sidechat`）

仅本地 mock：输入后返回“演示回复”，不改主对话记录。

#### 目标上下文浮层

`GoalContextData`：

- `progress: { items: GoalProgressItem[]; completedCount; totalCount }`
- `outputs: GoalOutputItem[]`
- `used.executors: GoalUsedExecutor[]`（`id/name/providerId/model`）
- `used.modelSources: GoalUsedModelSource[]`（`id/name/sourceLabel/model`）
- `used.project: { name/directory/branch/fileCount }`
- `used.runs: { count/primaryRunId?/latestStatus? }`
- `used.usage: { costRmbText/tokenText/primaryRunId? }`
- `used.workflow?: { id/name/nodeCount }`

### 8.3 编排模板面板

`WorkflowsPanelTab`：`id`、`kind`、`title`、`workflowId?`。

筛选标签单例：`filter_preset`、`filter_mine`、`filter_running`、`filter_alert`；`workflow` 按 `workflowId` 去重；`newtab` 可多个。

---

## 九、差异与发现的问题

> 本节列出“前端有而文档没有 / 文档有而前端没有 / 类型冲突或冗余”。不擅自修改组件，只记录事实。

### 9.1 类型冲突/冗余

1. **Goal 没有独立类型**：目标由 `Conversation` 投影；`Approval.goalId` 实际指向 `conv-*`，不是独立 goal ID。
2. **Task 没有 `goalId`/`projectId`**：只有 `goalTitle` 字符串；按目标过滤任务依赖 `goalTaskIds` 或标题匹配。
3. **Evidence/Run/Change 没有 `goalId`**：只能经 `taskId` 或当前目标上下文归属。
4. **Worktree 没有实例实体**：只有 4 个设置字段。
5. **Usage 没有独立实体**：只有展示型字符串与派生字段。
6. **PreAuthRule 没有导出类型**：仅 `SettingsModule.tsx` 内联 state。
7. **审批 `驳回` 不一致**：`ApprovalDecisionReq.decision` 允许 `驳回`，但 `ApprovalItem.status` 没有“已驳回”；前端 `handleApprovalAction('驳回')` 只 toast。（已决策：新增 `已驳回`，见 2.8 与 4.4。）
8. **存证核验状态是子集**：`VerifyEvidenceReq.status` 只允许 `已核验 | 待归档 | 驳回`，而 `EvidenceFile.status` 还有 `存证中 | 存证缺失`。
9. **`gatewayPort` 与 `gatewayActualPort` 语义重叠**：前者是期望端口（`dynamic | number | null`），后者是实际端口；文档必须区分，不能混用。
10. **`AGENT_CATALOG.kind` 与 `ModelProviderConfig.kind` 不一致**：前者 `'subscription' | 'custom'`，后者 `'subscription' | 'custom-api'`。
11. **`AgentConfig` / `ExecutorConfig` / `ModelProviderConfig` 三层职责重叠**：角色定义、派发实例、模型来源没有强外键。
12. **`RouterDispatchStep.status` 没有 `failed`**：只有 `pending | running | completed`，但运行步骤有 `failed`。
13. **`Conversation.mode` 包含 `router`，`SendMessageReq.mode` 只有 `single | multi`**：发消息接口无法表达 `router`。
14. **`ApprovalDecisionReq` 没有 `commitHash`**：但 `API_CONTRACT_SPECIFICATIONS` 的 validationRules 要求 `commitHash`；server 也未校验。
15. **`GET /api/v1/model-providers` 文档写返回 `CustomModelVendor[]`，实际实体应为 `ModelProviderConfig`**：厂商是 Provider 的子结构。
16. **`ProjectItem.projectType` / `businessGoal` 已 deprecated 但 mock 仍使用**。
17. **`WorkflowItem.nodeCount` 与 `nodes.length` 可能不一致**：`wf-2` 写 4，实际 3 个节点。
18. **`GoalContextData.used.runs.count` 与 `primaryRunId` 可能矛盾**：`goalRuns` 为空时 `primaryRun` 回退到全局第一条 run，导致 `count: 0` 但有 `primaryRunId`。
19. **`buildGoalChanges` 的 scopes 不是真实 Git 状态**：所有条目都标 `last_turn/all_goal/uncommitted`。
20. **`buildGoalSubAgents` 是固定 5 个演示子智能体**，不是真实派生。
21. **客户回复存证把 `convId` 写入 `taskId`**：`recordCustomerReplyEvidence` 中 `taskId: convId`，破坏 Task 外键语义。
22. **时间格式不统一**：见 3.2。
23. **`GET /api/v1/fs/list` 实际上限是 500**（`MAX_FS_LIST_ENTRIES`），旧文档写“默认 200”。
24. **`ProjectItem.localMode` 与 `SettingsExtendedPanels` 的 worktree 设置没有联动**：UI 有设置，但没有创建/清理 worktree 的代码。
25. **`AgentRun.cost/tokens/contextUsage` 是字符串**：不能直接参与数值汇总，`buildGoalContextData` 需要正则解析。
26. **Evidence 没有独立核验记录**：只有 `status` 与 `chain`，没有 `verifiedAt/verifiedBy/note` 字段；目标响应只补了 `verifiedAt`，核验人仍未定义。（已决策 OQ-06：核验必须记录 `verifiedBy/verifiedAt/note` 并二次确认；存证永久保留。）
27. **Change 没有撤销记录**：前端撤销只改本地列表，没有 `revertedAt/revertedBy/revertCommit`，也没有真实 Git 回滚。

### 9.2 文档有而前端没有（不得写成已实现）

- 独立 Goal 实体、Goal 状态字段。
- Worktree 实例实体。
- 独立 Usage 实体。
- SSE 路由、心跳、重连退避、工具调用事件、审批事件。
- 真实 Magpie 子进程管理接口。
- 真实 Agent 进程适配器、登录态检测、无头驱动。
- 真实工作树创建/清理。
- 真实预算持久化与重置。
- 真实存证哈希计算与证据链持久化。

### 9.3 前端有而旧文档没有

- `RightPanelTabKind` 的 `sidechat`、`terminal`。
- `WorkflowsPanelTabKind` 的筛选标签。
- `DirectMessageThread` 与 `SpaceChannel`。
- `AgentConfig` 的完整嵌套配置。
- `ModelOrchestrationConfig`。
- `CustomerReplyDraftData`。
- `ChatErrorInfo`。
- `SplitSuggestionData` 的 `usageMultiplier` 实际等于步骤数。
- 预算暂停对 `sendMessage`、`createTaskFromInput`、`sendRunInstruction` 的拦截。
