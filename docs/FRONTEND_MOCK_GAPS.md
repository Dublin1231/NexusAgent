# 前端 Mock / 写死 / 占位数据盘点

> 版本：v1.0（2026-11-24）
>
> 目标：逐页列出前端仍在使用的 mock、写死、占位数据，并标注应对应的接口/字段。没有对应后端字段的，单独标 **无对应后端字段**。
>
> 原则：mock 不是真实数据；演示 toast 不是已接入；本地 state 不是持久化。
>
> 2026-12-11 M1-3 更新：本批已接线的行用删除线标出；FE-06b / FE-08b 的未完成项继续保留。

---

## 一、全局与项目切换

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 项目列表 | 8 个演示项目 | `INITIAL_PROJECTS` | `GET /api/v1/projects` | 当前 `server.ts` 读内存种子，无分页 |
| 项目状态/分支/Commit | 写死 `main @ a1b2c3d` 等 | `INITIAL_PROJECTS` | `ProjectItem.branch/commit/candidateBranch/candidateCommit` | 无真实 Git 刷新 |
| 打开本地目录 | 调 `GET /api/v1/fs/list`、`POST /api/v1/projects/open` | `LocalFolderModal`、`localFsService` | 已实现 | 仅这两个接口有完整令牌/回环/同源校验 |
| 最近项目 | `localStorage` | `RECENT_PROJECTS_STORAGE_KEY` | 无对应后端字段 | **无对应后端字段**；后端是否持久化待定 |
| 项目移除 | 只移除前端记录 | `removeProject` | 无对应接口 | 无 `DELETE /projects/:id` |
| 顶栏预算标签 | `dailyUsedRmb=18.4`、`dailyBudgetRmb=null` | `PlatformContext` | 无对应接口/字段 | **无对应后端字段**；已决：后端持久化，默认 ¥20（PRD Q-01、S-07），接口见 ARCHITECTURE §10 `/budget` |
| 系统状态演示 | `normal/empty/loading/error/...` 手动切换 | `ProjectTopBar` | 无对应后端字段 | **无对应后端字段**；仅 UI 规范演示 |

---

## 二、对话页

### 2.1 起始页与目标提交

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 起始页建议 chip | 按项目是否 Git 生成 3 条 + 客户回复模板 | `workbenchHelpers` | 无对应后端字段 | **无对应后端字段**；建议文案本地生成 |
| 分工方式 | `auto/single/collab` 本地 state | `goalDivisionMode` | `POST /api/v1/goals.divisionMode` | 目标接口待实现 |
| 自动复杂度判定 | 关键词/长度/分句规则，`ruleSource: 'rule'`（BE-330 已移至后端 `server/orchestrator/splitPlanner.ts`；前端 `workbenchHelpers.ts` 同名函数仅 demo 模式使用） | `classifyGoal` | 目标契约：后端拆分引擎 | 后端规则判定已接入，非 AI；demo 分支仍保留本地副本 |
| 提交目标 | 本地创建 Conversation/Task，计费 | `submitStartPagePrompt` | `POST /api/v1/goals` | 未调用目标接口 |
| 客户回复草稿 | 本地规则生成，敏感词本地匹配 | `generateCustomerReplyDraft` | 目标契约：`customerReplyDraft` | 无真实模型/知识库 |

### 2.2 会话与消息

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 会话列表 | 7 个演示会话 | `INITIAL_CONVERSATIONS` | `GET /api/v1/conversations` | 待实现 |
| 消息流 | 16 条演示消息 | `INITIAL_CONVERSATIONS[].messages` | `Conversation.messages` | 待实现 |
| 发送消息 | real 经 `POST /api/v1/conversations/:id/messages` 追加用户消息；`/api/gemini` 调用已移除（BE-510a），AI 会话后端仍未接入；demo 仅本地追加“对话后端未接入”系统提示 | `sendMessage`；`conversationsApi.sendMessage` | `POST /api/v1/conversations/:id/messages` | 不生成助手回复；未接模型会话后端 |
| 推理摘要 | 本地拼装 `reasoningSummary` | `sendMessage` | `item.text.delta(channel=reasoning_summary)` | 未实现 |
| 工具调用卡片 | 本地写死 `cat package.json`、`git status` 等 | `sendMessage` | 无对应后端字段 | **无对应后端字段**；真实工具事件未定义 |
| 内联 Diff | 演示 `FileDiffItem` | `INITIAL_CONVERSATIONS` / `buildGoalChanges` | `GoalChangeFileItem.diff` | 无真实 Git diff |
| 派发卡片 | 本地 `buildRouterDispatchPlan` | `soloCompanyHelpers` | `RouterDispatchPlan` | 估算值，不是真实派发 |
| 拆分建议卡 | 本地 `SplitSuggestionData`，`usageMultiplier=stepCount` | `PlatformContext` | 目标契约 `splitSuggestion` | 不是真实成本倍数 |
| 客户回复草稿卡片 | 本地生成，复制后写本地存证 | `recordCustomerReplyEvidence` | `CustomerReplyDraftData` + `POST /evidence` | 存证写本地；`taskId` 误写 `convId` |
| 侧边聊天 | 本地 mock 回复 | `RightPanelTabViews` | 无对应后端字段 | **无对应后端字段**；明确标注“演示” |

### 2.3 对话右侧面板

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 目标浮层 | `GoalContextData` 本地聚合 | `buildGoalContextData` | `GET /goals/:id/context` | 后端接口已具备（M1-4 `b3efcc3`），前端待接真实 DTO |
| 输出标签 | 由草稿/存证/附件/Diff 本地拼装 | `buildGoalContextData` | `GoalOutputItem` | 无统一 outputs 接口 |
| 任务标签 | 按 `goalTaskIds`/标题/前 4 条回退 | `getTasksForGoal` | `GET /tasks?goalId=` | 回退逻辑会把无关任务算进来 |
| 子智能体标签 | 固定 5 个演示子智能体 | `buildGoalSubAgents` | `GET /goals/:id/subagents` | 后端接口已具备（M1-4 `b3efcc3`），前端待接真实 DTO |
| 子智能体控制 | 本地 `statusOverrides` | `ChatModule` | `POST /goals/:id/subagents/:id/{pause|resume|stop}` | `GET /goals/:id/subagents` 后端已具备（M1-4 `b3efcc3`）；暂停/恢复/停止控制接口仍未实现，前端待接真实 DTO |
| 变更标签 | ~~消息 diff + 代码 Diff 存证 + 4 个硬编码文件~~ FE-05（M1-3，`b20845d`）real 改为从 `GET /tasks/:id/changes` 拉取文件列表与单文件 diff；demo 仍用本地数据 | `buildGoalChanges`；`changesApi` | 已实现 | ~~scopes 全部写死~~ real 使用后端 files / scope |
| 撤销变更 | ~~本地从列表移除~~ FE-05 real 先走应用内确认，再调用 `POST /tasks/:id/changes/revert`；demo 仍本地 | `ChatModule`；`changesApi` | 已实现 | ~~不执行 Git 回滚~~ real 走后端临时索引回滚 |
| 存证标签 | `INITIAL_EVIDENCE_FILES` + 本地新增 | `PlatformContext` | `GET /evidence` | 待实现 |
| 终端标签 | 只读演示回放 | `RunsModule`/`RightPanelTabViews` | `GET /runs/:id/logs` | 未连接 PTY |
| 新标签页搜索 | 本地合并 outputs/evidence/tasks/subagents | `searchNewTabItems` | `GET /goals/:id/search` | 后端接口已具备（M1-4 `b3efcc3`），不再被后端阻塞；前端待接真实 DTO |
| 编排模板 | `WorkflowsModule` 自有右侧面板 | `WorkflowsPanelViews` | `GET /workflows` | 待实现 |

---

## 三、任务页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 任务列表 | real 由 `GET /api/v1/bootstrap` 的 `tasks` 快照供数，动作后刷新快照；demo 仍用 `INITIAL_TASKS` 与本地更新 | `refreshRealSnapshot`；`applyGoalsSnapshot` | `GET /api/v1/bootstrap` | 由 FE-02（M1-6）接入；未走 `GET /api/v1/tasks` |
| 新建任务 | real 禁用并提示「新建任务未接入」；demo 本地追加 `task-${Date.now()}` | `createTaskFromInput` | `POST /api/v1/tasks`（前端未调用） | 由 FE-02（M1-6）标注 real 禁用；接口已存在但未接线 |
| 推进状态 | real 仅开放 `cancel` / `retry` / `accept` 三种 `PATCH /tasks/:id/state` 动作（带 `expectedVersion`）；旧 `/status` 已关闭；demo 仍本地改 status/progress | `applyTaskAction`；`advanceTaskStatus` | `PATCH /api/v1/tasks/:id/state` | 由 FE-02（M1-6）接入；404/40400、409/40900、422/42230 message 原文提示 |
| 解除阻断 | real 任务页未接，不显示解除阻断按钮；Inbox / 目标视图已有 `POST /api/v1/tasks/:id/unblock` 调用（BE-507a）；demo 仍本地改 `进行中`、progress 75 | `resolveBlockerTask`；`inboxApi.unblockTask` | `POST /api/v1/tasks/:id/unblock` | 任务页待接；BE-507a 已提供接口 |
| 自动模拟 | 全部任务置 `已完成` | `autoSimulateAllTasks` | 无对应后端字段 | **无对应后端字段**；仅 demo / `?dev=1` |
| 交付物 | real 首屏 `GET /tasks/:id/deliverables?page=1&pageSize=20`，支持加载更多；demo 从存证/运行派生，缺失时回退 | `tasksApi.getTaskDeliverables`；`deriveTaskDeliverables` | `GET /api/v1/tasks/:id/deliverables` | 由 FE-02（M1-6）接入分页 |
| 提交记录 | real `GET /tasks/:id/commits?limit=50`，展示 `historyBounded` / `boundaryReason` 文案；demo 从任务/存证派生 | `tasksApi.getTaskCommits`；`deriveTaskCommits` | `GET /api/v1/tasks/:id/commits` | 由 FE-02（M1-6）接入 |
| 日志 | real 全量拉取任务运行 `GET /runs?taskId=`，再按运行读取步骤生成记录；demo 从运行/存证派生 | `loadAllTaskRuns`；`buildRealRunLogs`；`deriveTaskLogs` | `GET /api/v1/runs?taskId=`；`GET /api/v1/runs/:id/steps` | 由 FE-02（M1-6）接入；已去掉运行标题匹配回退 |
| 依赖图 | real 使用后端任务 `dependencies` / `parallelGroup` 展示基础分层视图；拓扑布局无对应后端字段，界面显示「拓扑布局未接入」；demo 仍本地布局 | `buildTaskDependencyLayers`；`TasksDependencyGraphTabView` | `TaskNode.dependencies` / `parallelGroup` | 由 FE-02（M1-6）接入基础视图 |
| 任务详情分段 | `detail/deliverables/commits/logs`；real 详情走 `GET /tasks/:id`，其余分段分别接交付物、提交、运行与步骤；demo 仍用本地派生 | `TaskDetailTabView`；`tasksPanelHelpers` | `GET /api/v1/tasks/:id` 等 | 由 FE-02（M1-6）接入 |

---

## 四、存证页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 存证列表 | 9 个演示存证 | `INITIAL_EVIDENCE_FILES` | `GET /api/v1/evidence` | 待实现 |
| 存证详情 | `previewContent`、`chain`、`hash` | `INITIAL_EVIDENCE_FILES` | `EvidenceFile` | 待实现 |
| 核验锁定 | 本地 `verifyEvidence` 改状态/链 | `PlatformContext` | `PATCH /evidence/:fileId/verify` | server 只回显，不落库 |
| 补登存证 | 本地改 `待归档` | `FilesModule`/`GoalOutputPanel` | 目标契约：`PATCH /evidence/:fileId/verify` | 无真实补登 |
| 删除存证 | 本地删除 | `deleteEvidenceFile` | 目标契约：`DELETE /evidence/:id`（未定义） | **无对应后端字段/接口** |
| 新增存证 | 本地生成 `ev-${Date.now()}`、固定 hash | `addEvidenceFile` / `registerOutputEvidence` | `POST /api/v1/evidence` | 未调用接口 |
| SHA-256 | 演示 64 位十六进制 | mock | `EvidenceFile.hash` | 无真实计算 |
| 截屏预览 | `previewContent` 为路径或 `SCREENSHOT_PREVIEW` 占位 | `getEvidenceScreenshotUrl` | `EvidenceFile.previewContent` | 占位返回 null |
| 证据链总览 | 本地合并所有 chain | `buildAllEvidenceChainEvents` | 无对应后端字段 | **无对应后端字段**；聚合视图 |
| 存证筛选 | `待归档`/`存证缺失`/`已核验` 本地过滤 | `EvidencePanelViews` | `GET /evidence?status=` | 待实现 |

---

## 五、运行页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 运行列表 | 3 个演示运行 | `INITIAL_RUNS` | `GET /api/v1/runs` | 待实现 |
| 运行详情 | `steps` 演示日志 | `INITIAL_RUNS` | `AgentRun.steps` | 待实现 |
| 暂停/继续 | 本地改 `运行中 ↔ 等待中` | `togglePauseRun` | `PATCH /runs/:id/state` | 未调用接口 |
| 终止 | 本地改 `已终止`、running 步骤转 failed | `terminateRun` | `PATCH /runs/:id/state` | 不杀真实进程 |
| 下发指令 | 本地追加 completed 步骤 | `sendRunInstruction` | `POST /runs/:id/steer` | server 只回显 |
| 保存步骤为存证 | 本地新增存证 | `saveRunStepAsEvidence` | `POST /evidence` | 未调用接口 |
| 沙箱终端 | 只读演示文本 | `RunsModule` | `GET /runs/:id/logs` | 未连接真实 PTY |
| CPU/内存遥测 | 未采集，页面明确提示 | `RunsPanelViews` | 无对应后端字段 | **无对应后端字段** |
| 运行分段 | `overview/logs/tools/resources` | `runsPanelHelpers` | 无对应后端字段 | **无对应后端字段**；前端视图状态 |

---

## 六、编排页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 工作流列表 | 5 个演示工作流 | `INITIAL_WORKFLOWS` | `GET /api/v1/workflows` | 待实现 |
| 工作流详情 | 节点/连接器演示 | `INITIAL_WORKFLOWS` | `WorkflowItem` | 待实现 |
| 新建草稿 | 本地创建 5 节点草稿 | `createWorkflowDraft` | `POST /api/v1/workflows` | 未调用接口 |
| AI 生成流水线 | `/api/gemini/generate-workflow` 调用已移除（BE-510a）；AI 分支仅显示「未接入」并禁用创建，不生成节点 | `GlobalModals` | 目标契约：AI 生成节点拓扑 | 当前不生成节点 |
| 节点编辑 | 本地增删改 | `updateWorkflowNode`/`deleteWorkflowNode`/`addWorkflowNode` | 目标契约：`PATCH /workflows/:id` | 未定义/未实现 |
| 发布 | 本地改 `已发布`、版本 `v1.4` | `publishWorkflow` | 目标契约：`POST /workflows/:id/publish` | 未定义/未实现 |
| 试运行 | 定时器模拟节点执行 | `handleRunTest` | 目标契约：`POST /workflows/:id/run` | 未定义/未实现 |
| 连接器状态 | 写死 `connected: true/false` | `INITIAL_WORKFLOWS` | `requiredConnectors` | 无真实连接器探测 |
| 右侧模板面板 | 本地筛选/搜索 | `workflowsPanelHelpers` | `GET /workflows` | 待实现 |
| 共享模板 | 仅 toast | `WorkflowsModule` | 无对应后端字段 | **无对应后端字段** |

---

## 七、设置各分页

### 7.1 个人资料（`profile`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 用户名/邮箱/角色 | 本地 `currentUser` | `PlatformContext` | 目标契约：`GET /me` | **无对应后端字段/接口** |
| 头像 | DiceBear 生成 | `avatarGenerator` | 无对应后端字段 | **无对应后端字段** |
| Token 活动热力图 | 52×7 本地生成，单日 `882.7万 Token（今日演示统计）` | `SettingsModule` | 无对应后端字段 | **无对应后端字段** |
| 累计消耗趋势 | 本地演示数据 | `SettingsModule` | 无对应后端字段 | **无对应后端字段** |
| API Key 遮罩 | 演示占位 | `UserProfileModal` | 无对应后端字段 | **无对应后端字段** |
| 设备指纹 | “本地演示工作站” | `UserProfileModal` | 无对应后端字段 | **无对应后端字段** |

### 7.2 偏好设置（`preferences`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 主题/字体/密度 | 本地 state | `PlatformContext` | 目标契约：用户偏好 | 无持久化接口 |
| 每日预算 | 本地输入，`dailyBudgetRmb` | `SettingsModule` | 无对应后端字段 | **无对应后端字段**；规则已决：默认 ¥20，引导预填，不设上限需显式选择；80% 预警、100% 软停（PRD Q-01/Q-03、S-07） |
| 默认分工方式 | 本地 state | `goalDivisionMode` | 目标契约：用户偏好 | 无持久化接口 |
| 编辑器/会话/应用/通知 | `ExtendedSettingsState` + `localStorage` | `SettingsExtendedPanels` | 目标契约：用户偏好 | 无后端接口 |
| 默认审批模式 | `confirm/full` 本地 | `SettingsExtendedPanels` | 目标契约：审批策略 | 无后端接口 |

### 7.3 键盘快捷键（`shortcuts`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 快捷键列表 | 写死 | `SettingsModule` | 无对应后端字段 | **无对应后端字段** |

### 7.4 项目与本地目录（`project-storage`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 项目列表 | 同全局 | `INITIAL_PROJECTS` | `GET /projects` | 内存种子 |
| 打开目录 | 真实调用 fs/open | `LocalFolderModal` | 已实现 | 仅此链路真实 |
| 移除项目 | 本地移除 | `removeProject` | 无对应接口 | 无 `DELETE /projects/:id` |
| 存储路径/迁移 | 本地配置 | `SettingsExtendedPanels` | 无对应后端字段 | **无对应后端字段** |

### 7.5 模型来源（`model-sources`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| Provider 列表 | ~~10 个目录项~~ FE-08a（M1-3，`b20845d`）real 从 `GET /model-providers` 读取；demo 保留目录项 | `settingsStore` | `GET /model-providers` | ~~待实现~~ |
| 登录态 | ~~“已登录（演示）”~~ real 不再伪造登录态，订阅来源显示「未验证」；真实探测仍未接 | `settingsStore` | `ModelProviderConfig.loggedIn` | 仍缺真实检测 |
| 检测登录态 | 演示 toast | `SettingsModule` | 目标契约：`POST /providers/:id/detect` | 未定义/未实现 |
| 自定义厂商 | ~~本地增删改~~ FE-08a 已接真实 `POST/DELETE /model-providers`；demo 仍本地 | `CustomModelSourcesPanel`；`settingsStore` | 已实现 | ~~未调用接口~~ |
| 连接测试 | ~~演示成功/失败~~ FE-08a 已接 `POST /model-providers/:id/test`；真实网关不可用时显示后端错误 | `CustomModelSourcesPanel`；`gatewayApi` | 已实现 | ~~未调用接口~~ |
| 网关状态 | ~~固定 `running + 64288`~~ FE-08a 已接 `GET /gateway`；real 后端当前返回未配置 | `settingsStore`；`gatewayApi` | 已实现 | 真实网关数据待 FE-08b / BE-402b |
| 网关启动/停止 | ~~演示 toast~~ FE-08a 已接 `POST /gateway/start|stop`；real 后端当前返回未配置 | `CustomModelSourcesPanel`；`gatewayApi` | 已实现 | 真实启停待 FE-08b / BE-402b |
| API Key | 只显示末四位 | `CustomModelVendor.apiKeyLast4` | 后端 `hasKey/apiKeyLast4` | 前端无完整 Key（正确） |
| 模型编排 | 本地 state | `INITIAL_MODEL_ORCHESTRATION` | 目标契约：`GET/PUT /model-orchestration` | 未定义/未实现 |

### 7.6 执行者（`executors`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 执行者列表 | ~~3 个预置执行者~~ FE-08a 已接真实 `GET /executors` | `settingsStore` | 已实现 | ~~待实现~~ |
| 新增/编辑/删除 | ~~本地 state~~ FE-08a 已接 `POST/PATCH/DELETE /executors` | `PlatformContext`；`settingsApi` | 已实现 | ~~未调用接口~~ |
| 可用性 | ~~根据 Provider `enabled/configured/loggedIn` 本地判断~~ FE-08a 已接 `GET /agents/detect` + 能力门禁 | `settingsStore` | 已实现 | ~~无真实来源探测~~ |
| 自定义模型选项 | 仅 `supportsCustomGateway === 'verified'` 可选 | `AgentsModule`/`SettingsModule` | `supportsCustomGateway` | 前端 gating，正确 |

### 7.7 模型分工与编排（`model-orchestration`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 高/中/低档位 | 本地 state | `INITIAL_MODEL_ORCHESTRATION` | 无对应后端字段 | **无对应后端字段/接口** |
| 顾问模型 | 本地 state | 同上 | 无对应后端字段 | **无对应后端字段/接口** |
| 自动回退 | 本地 boolean | 同上 | 无对应后端字段 | **无对应后端字段**；与“不做 Failover”需澄清 |

### 7.8 预授权规则（`pre-auth`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 4 条规则 | 组件内联 state | `SettingsModule` | 目标契约：`GET/PUT /pre-auth-rules` | 未定义/未实现 |
| 修改规则 | 本地 state + toast | `SettingsModule` | 目标契约：`PATCH /pre-auth-rules/:id` | 未定义/未实现 |
| 审批列表 | ~~`INITIAL_APPROVALS`~~ FE-06a（M1-3，`b20845d`）real 从 `GET /inbox` / 审批接口读取；demo 保留 | `inboxStore` | 已实现 | ~~待实现~~ |
| 审批决策 | ~~本地改状态；`驳回` 只 toast~~ FE-06a 已接批准/拒绝/退回、拒绝二次确认与后端决策 | `inboxStore`；`approvalsApi` | 已实现 | ~~server 只回显~~ |

### 7.9 工作树（`worktree`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 工作树根目录 | `.nexus/worktrees` | `SettingsExtendedPanels` | 无对应后端字段 | **无对应后端字段** |
| 分支前缀 | `work/` | 同上 | 无对应后端字段 | **无对应后端字段** |
| 自动清理 | `true` | 同上 | 无对应后端字段 | **无对应后端字段** |
| 最大并行 | `4` | 同上 | 无对应后端字段 | **无对应后端字段** |
| 工作树实例列表 | ~~**不存在**~~ FE-08a 已接 `GET /worktrees`、清理、`40920` 与孤儿目录展示 | `worktreesApi`；`settingsStore` | 已实现 | ~~**无对应后端字段/接口**~~ |

### 7.10 关于与更新（`about`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 版本号 | `v0.9.4-preview` 写死 | `SettingsModule` | 无对应后端字段 | **无对应后端字段** |
| 更新检查 | 演示 toast | `SettingsModule` | 目标契约：更新服务 | **无对应后端字段/接口** |
| 首次启动引导 | 本地 flag | `ONBOARDING_STORAGE_KEY` | 无对应后端字段 | **无对应后端字段** |

### 7.11 扩展分页（`?dev=1`）

| 分页 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 好友 `friends` | 演示联系人 | `SettingsExtendedPanels` | 无对应后端字段 | **无对应后端字段/接口** |
| 语音 `voice` | 只保存偏好 | `ExtendedSettingsState` | 无对应后端字段 | **无对应后端字段** |
| 桌宠 `desktop-pet` | 只保存偏好 | 同上 | 无对应后端字段 | **无对应后端字段** |
| 导入 `import-data` | 演示 toast | `SettingsExtendedPanels` | 无对应后端字段 | **无对应后端字段** |
| 已归档会话 `archived-chats` | 本地演示 | `SettingsExtendedPanels` | 目标契约：`GET /conversations?archived=true` | 未定义/未实现 |
| 多模态 `multimodal` | 只保存模型名 | `ExtendedSettingsState` | 无对应后端字段 | **无对应后端字段** |
| 联网 `web-search` | 只保存配置 | 同上 | 无对应后端字段 | **无对应后端字段** |
| 钩子 `hooks` | 本地配置 | 同上 | 目标契约：`GET/POST /hooks` | 未定义/未实现 |
| 梦 `dream` | 演示 toast | `SettingsExtendedPanels` | 无对应后端字段 | **无对应后端字段** |
| 浏览器 `browser-ext` | 演示配置 | 同上 | 无对应后端字段 | **无对应后端字段** |
| 电脑操控 `computer-use` | 只保存配置 | 同上 | 无对应后端字段 | **无对应后端字段** |
| 远程控制 `remote-control` | 演示配对码 | 同上 | 无对应后端字段 | **无对应后端字段** |
| API 契约 `api-contracts` | 实时探测 `/api/v1/contracts` | `ApiContractsPanel` | 已实现 | 仅契约规格 |
| 系统状态/对话框/UI 规范 | 本地演示 | `?dev=1` | 无对应后端字段 | **无对应后端字段** |

---

## 八、个人资料弹窗

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 用户资料 | `currentUser` 本地 state | `PlatformContext` | 目标契约：`GET/PATCH /me` | **无对应后端字段/接口** |
| 头像 | DiceBear / 本地选择 | `avatarGenerator` | 无对应后端字段 | **无对应后端字段** |
| 登录/注册 | 本地 state，无真实鉴权 | `AuthModal`/`login`/`register` | 目标契约：认证服务 | **无对应后端字段/接口** |
| API Key | 脱敏演示标识 | `UserProfileModal` | 无对应后端字段 | **无对应后端字段** |
| 活动统计 | 本地演示 | `UserProfileModal` | 无对应后端字段 | **无对应后端字段** |

---

## 九、智能体模块与新建智能体

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| Agent 列表 | 7 个演示 Agent | `INITIAL_AGENTS` | 目标契约：`GET /agents` | 未定义/未实现 |
| Agent 详情 | 完整嵌套配置 | `INITIAL_AGENTS` | `AgentConfig` | 未定义/未实现 |
| 新建 Agent | 本地复制 `INITIAL_AGENTS[0]` | `createAgent` | `POST /api/v1/agents` | server 只回显，前端未用 |
| 发布版本 | 本地改 `currentVersion` | `publishAgentVersion` | 目标契约：`POST /agents/:id/publish` | 未定义/未实现 |
| 运行评估 | 本地 toast/状态 | `runAgentEvaluation` | 目标契约：`POST /agents/:id/evaluate` | 未定义/未实现 |
| 工具/知识/权限 | 本地 state | `AgentConfig` | 无对应后端字段 | **无对应后端字段/接口** |

---

## 十、空间、私信与通知

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 频道列表 | 演示频道 | `INITIAL_SPACE_CHANNELS` | 目标契约：`GET /channels` | 未定义/未实现 |
| 私信列表 | 3 个演示私信 | `INITIAL_DM_THREADS` | 目标契约：`GET /dm-threads` | 未定义/未实现 |
| 子智能体（私信） | `就绪/执行中/已完成` | `spaceHelpers` | 无对应后端字段 | **无对应后端字段**；与 `GoalSubAgentItem` 两套形状 |
| 通知列表 | 4 条演示通知 | `INITIAL_NOTIFICATIONS` | 目标契约：`GET /notifications` | 未定义/未实现 |
| 全部已读 | 调 `PATCH /api/v1/notifications/read-all` | `markAllNotificationsRead` | 已实现（内存） | 无持久化 |
| 通知点击跳转 | 本地 `navigateToEntity` | `PlatformContext` | 无对应后端字段 | **无对应后端字段** |

---

## 十一、首次启动引导

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| Agent 登录态检测 | 演示：识别 Codex/Claude Code，其余待接入 | `FirstLaunchOnboarding` | 目标契约：`AgentAdapter.detect()` | 未实现 |
| 模型来源列表 | `createInitialModelProviders` | 同上 | `GET /model-providers` | 待实现 |
| 引导完成 | `localStorage` flag | `ONBOARDING_STORAGE_KEY` | 无对应后端字段 | **无对应后端字段** |

---

## 十二、无对应后端字段/接口的汇总

以下内容目前**完全没有**对应的后端字段或接口，不能在后端文档中写成已支持：

- 最近项目列表、引导完成 flag、侧边聊天记录、新标签页搜索索引。
- 顶栏预算金额与每日重置规则。
- 系统状态演示、UI 规范演示、对话框规范演示。
- 任务交付物/提交/日志的派生视图、任务详情分段。
- 运行 CPU/内存遥测、运行分段视图。
- 存证删除接口、证据链总览聚合。
- 工作流共享、试运行、连接器真实探测。
- 好友、语音、桌宠、导入、多模态、联网、钩子、梦、浏览器、电脑操控、远程控制。
- 用户资料/认证/活动统计/设备指纹。
- Agent 工具/知识/权限/评估/版本发布的真实接口。
- 频道/私信接口；~~通知列表接口~~ 已由 BE-507a / FE-06a 接入。
