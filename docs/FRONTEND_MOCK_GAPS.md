# 前端 Mock / 写死 / 占位数据盘点

> 版本：v1.0（2026-11-24）
>
> 目标：逐页列出前端仍在使用的 mock、写死、占位数据，并标注应对应的接口/字段。没有对应后端字段的，单独标 **无对应后端字段**。
>
> 原则：mock 不是真实数据；演示 toast 不是已接入；本地 state 不是持久化。
>
> 2026-12-11 M1-3 更新：本批已接线的行用删除线标出；FE-06b / FE-08b 的未完成项继续保留。
>
> 2026-12-12 RC-1-D 按 `rc-mainline@3f99517` 逐行复核：real 已从真实接口供数的行用删除线标出并附代码出处；删除线不代表 demo 分支已删除，demo 仍保留原演示数据。
>
> 2026-12-14 RF-3 更新：收件箱（`inboxStore`）改为 `apiBacked` 驱动，demo 也走 API 并订阅 SSE；本轮只改有代码证据的收件箱、运行页 steer、新建 Agent 三处，其余行不动。

---

## 一、全局与项目切换

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 项目列表 | ~~8 个演示项目~~ real 从 bootstrap 的项目快照供数；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `applyGoalsSnapshot`；`src/stores/platformStores.ts:60-76` | `GET /api/v1/bootstrap`、`GET /api/v1/projects` | real 已接入；列表仍无分页 |
| 项目状态/分支/Commit | ~~写死 `main @ a1b2c3d` 等~~ real 使用项目 DTO 的 Git 字段，并可显式刷新 | `server/services/projectService.ts:104-112`；`src/components/modals/ProjectPickerPopover.tsx:135` | `POST /api/v1/projects/:id/refresh`（`server/routes/projectRoutes.ts:22-29`） | real 已接入；不会后台自动刷新 |
| 打开本地目录 | 调 `GET /api/v1/fs/list`、`POST /api/v1/projects/open` | `LocalFolderModal`、`localFsService` | 已实现 | 仅这两个接口有完整令牌/回环/同源校验 |
| 最近项目 | `localStorage` | `RECENT_PROJECTS_STORAGE_KEY` | 无对应后端字段 | **无对应后端字段**；后端是否持久化待定 |
| 项目移除 | 项目选择器走真实软归档；旧 `GlobalModals` 的移除仍只改前端最近项目记录 | `projectsApi.archiveProject`；`removeProject` | `POST /api/v1/projects/:id/archive`（`server/routes/projectRoutes.ts:30-37`） | real 归档已接入；没有物理删除，旧入口仍为本地移除 |
| 顶栏预算标签 | ~~`dailyUsedRmb=18.4`、`dailyBudgetRmb=null`~~ real 从预算接口读取已用/上限 | `src/stores/platformStores.ts:60-76`；`src/stores/budgetStore.ts` | `GET/PUT /api/v1/budget` | real 已接入；null 表示未设置，不再用演示金额 |
| 系统状态演示 | `normal/empty/loading/error/...` 手动切换 | `ProjectTopBar` | 无对应后端字段 | **无对应后端字段**；仅 UI 规范演示 |

---

## 二、对话页

### 2.1 起始页与目标提交

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 起始页建议 chip | 按项目是否 Git 生成 3 条 + 客户回复模板 | `workbenchHelpers` | 无对应后端字段 | **无对应后端字段**；建议文案本地生成 |
| 分工方式 | 选择器仍是本地 state；real 与 demo 均经 `apiBacked` 提交时作为 `divisionMode` 发给目标接口（`src/stores/platformStores.ts:39-46`） | `goalDivisionMode`；`src/stores/goalsStore.ts:452-475` | `POST /api/v1/goals` | demo/real 目标创建已接入；选择本身不单独持久化 |
| 自动复杂度判定 | 关键词/长度/分句规则，`ruleSource: 'rule'`（BE-330 已移至后端 `server/orchestrator/splitPlanner.ts`；前端 `workbenchHelpers.ts` 同名函数仅 demo 模式使用） | `classifyGoal` | 目标契约：后端拆分引擎 | 后端规则判定已接入，非 AI；demo 分支仍保留本地副本 |
| 提交目标 | ~~本地创建 Conversation/Task，计费~~ real 调目标接口后刷新 bootstrap 快照；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/goalsStore.ts:458-488`；`src/stores/platformStores.ts:60-76` | `POST /api/v1/goals` | real 已接入 |
| 客户回复草稿 | 本地规则生成，敏感词本地匹配 | `generateCustomerReplyDraft` | 目标契约：`customerReplyDraft` | 无真实模型/知识库 |

### 2.2 会话与消息

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 会话列表 | ~~7 个演示会话~~ real 从 bootstrap 的目标/会话快照供数；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/platformStores.ts:60-76`；`src/stores/goalsStore.ts:1294-1308` | `GET /api/v1/bootstrap`、`GET /api/v1/conversations` | real 已接入 |
| 消息流 | ~~16 条演示消息~~ real 使用 `goal_messages` 投影的目标消息；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `server/services/conversationService.ts:697-707`；`src/stores/goalsStore.ts:1294-1308` | `GET /api/v1/conversations/:id/messages` | real 已接入；不生成助手回复 |
| 发送消息 | real 与 demo 均经 `apiBacked` 调 `POST /api/v1/conversations/:id/messages` 追加用户消息（`src/stores/platformStores.ts:39-46`、`src/stores/goalsStore.ts:339-346,376-392`）；`/api/gemini` 调用已移除（BE-510a），AI 会话后端仍未接入 | `sendMessage`；`conversationsApi.sendMessage` | `POST /api/v1/conversations/:id/messages` | demo/real 均不生成助手回复；未接模型会话后端 |
| 推理摘要 | 本地拼装 `reasoningSummary` | `sendMessage` | `item.text.delta(channel=reasoning_summary)` | 未实现 |
| 工具调用卡片 | 本地写死 `cat package.json`、`git status` 等 | `sendMessage` | 无对应后端字段 | **无对应后端字段**；真实工具事件未定义 |
| 内联 Diff | 演示 `FileDiffItem` | `INITIAL_CONVERSATIONS` / `buildGoalChanges` | `GoalChangeFileItem.diff` | 无真实 Git diff |
| 派发卡片 | 本地 `buildRouterDispatchPlan` | `soloCompanyHelpers` | `RouterDispatchPlan` | 估算值，不是真实派发 |
| 拆分建议卡 | real 使用目标接口返回的拆分建议，`usageMultiplier=null` 时显示「暂无法估算」；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/goalsStore.ts:707-763`；`src/components/modules/RouterDispatchCard.tsx:253-257` | 目标契约 `splitSuggestion` | 已去掉用步骤数冒充成本倍数；仍不是 AI 估算 |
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
| 变更标签 | FE-05 true-real 从 `GET /tasks/:id/changes` 拉文件列表与单文件 diff；demo 的 `currentGoalChanges` 已由 apiBacked 的 goals/tasks/evidence 快照派生，但右侧视图仍按 `isRealDataMode` 进入 demo 分支，不走 changes API | `src/components/modules/ChatModule.tsx:329-338`；`src/components/modules/RightPanelTabViews.tsx:622-733`；`changesApi` | 已实现 | true-real 使用后端 files / scope；demo 仅使用 API 快照派生数据，无真实 changes API |
| 撤销变更 | real 先走应用内确认，再调用 `POST /tasks/:id/changes/revert`；demo 仍是本地演示动作，只写入 `revertedChangeIds` 并提示「已撤销（演示数据）」 | `src/components/modules/RightPanelTabViews.tsx:765-791`；`src/components/modules/ChatModule.tsx:691-708` | 已实现 | real 走后端临时索引回滚；demo 仍不执行 Git 回滚 |
| 存证标签 | real 与 demo 均从 apiBacked 的存证列表与目标证据链接口读取（`src/stores/platformStores.ts:39-46`） | `src/stores/evidenceStore.ts:108-151,226-231`；`src/components/modules/EvidencePanelViews.tsx:1255-1268,1919-1959` | `GET /api/v1/evidence`、`GET /api/v1/goals/:id/evidence-chain` | demo/real 已接入；无正文/截屏时仍按后端空态展示 |
| 终端标签 | ~~只读演示回放~~ real 读取运行日志并按游标续拉；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:345-390`；`src/components/modules/RunsModule.tsx:1457-1493` | `GET /api/v1/runs/:id/logs` | real 只读日志已接入；仍不连接交互式 PTY |
| 新标签页搜索 | 本地合并 outputs/evidence/tasks/subagents | `searchNewTabItems` | `GET /goals/:id/search` | 后端接口已具备（M1-4 `b3efcc3`），不再被后端阻塞；前端待接真实 DTO |
| 编排模板 | `WorkflowsModule` 自有右侧面板 | `WorkflowsPanelViews` | `GET /workflows` | 待实现 |

---

## 三、任务页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 任务列表 | real 由 `GET /api/v1/bootstrap` 的 `tasks` 快照供数，动作后刷新快照；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `refreshRealSnapshot`；`applyGoalsSnapshot` | `GET /api/v1/bootstrap` | 由 FE-02（M1-6）接入；未走 `GET /api/v1/tasks` |
| 新建任务 | demo 与 real 均因 `goalsApiBacked` 禁用入口；`createTaskFromInput` 在 apiBacked 下只提示「新建任务未接入」，不再本地追加任务 | `src/components/modules/TasksModule.tsx:536-550,1245-1260`；`src/stores/goalsStore.ts:1155-1161` | `POST /api/v1/tasks`（前端未调用） | 入口仍不可用；没有后端创建接线 |
| 推进状态 | real 仅开放 `cancel` / `retry` / `accept` 三种 `PATCH /tasks/:id/state` 动作（带 `expectedVersion`）；旧 `/status` 已关闭；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `applyTaskAction`；`advanceTaskStatus` | `PATCH /api/v1/tasks/:id/state` | 由 FE-02（M1-6）接入；404/40400、409/40900、422/42230 message 原文提示 |
| 解除阻断 | real 任务页未接，不显示解除阻断按钮；Inbox / 目标视图已有 `POST /api/v1/tasks/:id/unblock` 调用（BE-507a）；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `resolveBlockerTask`；`inboxApi.unblockTask` | `POST /api/v1/tasks/:id/unblock` | 任务页待接；BE-507a 已提供接口 |
| 自动模拟 | 全部任务置 `已完成` | `autoSimulateAllTasks` | 无对应后端字段 | **无对应后端字段**；仅 demo / `?dev=1` |
| 交付物 | real 首屏 `GET /tasks/:id/deliverables?page=1&pageSize=20`，支持加载更多；demo 从存证/运行派生，缺失时回退 | `tasksApi.getTaskDeliverables`；`deriveTaskDeliverables` | `GET /api/v1/tasks/:id/deliverables` | 由 FE-02（M1-6）接入分页 |
| 提交记录 | real `GET /tasks/:id/commits?limit=50`，展示 `historyBounded` / `boundaryReason` 文案；demo 从任务/存证派生 | `tasksApi.getTaskCommits`；`deriveTaskCommits` | `GET /api/v1/tasks/:id/commits` | 由 FE-02（M1-6）接入 |
| 日志 | real 全量拉取任务运行 `GET /runs?taskId=`，再按运行读取步骤生成记录；demo 从运行/存证派生 | `loadAllTaskRuns`；`buildRealRunLogs`；`deriveTaskLogs` | `GET /api/v1/runs?taskId=`；`GET /api/v1/runs/:id/steps` | 由 FE-02（M1-6）接入；已去掉运行标题匹配回退 |
| 依赖图 | real 使用后端任务 `dependencies` / `parallelGroup` 展示基础分层视图；拓扑布局无对应后端字段，界面显示「拓扑布局未接入」；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `buildTaskDependencyLayers`；`TasksDependencyGraphTabView` | `TaskNode.dependencies` / `parallelGroup` | 由 FE-02（M1-6）接入基础视图 |
| 任务详情分段 | `detail/deliverables/commits/logs`；real 详情走 `GET /tasks/:id`，其余分段分别接交付物、提交、运行与步骤；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `TaskDetailTabView`；`tasksPanelHelpers` | `GET /api/v1/tasks/:id` 等 | 由 FE-02（M1-6）接入 |

---

## 四、存证页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 存证列表 | ~~9 个演示存证~~ real 与 demo 均经 apiBacked 从 bootstrap/证据列表接口读取（demo 的种子也写库） | `src/stores/platformStores.ts:39-46`；`src/stores/evidenceStore.ts:108-151` | `GET /api/v1/evidence` | demo/real 已接入 |
| 存证详情 | ~~`previewContent`、`chain`、`hash`~~ real 与 demo 均经 apiBacked 读取存证正文并按服务端哈希校验 | `src/stores/evidenceStore.ts:226-267` | `GET /api/v1/evidence/:id/content` | demo/real 已接入；正文缺失时显示后端错误 |
| 核验锁定 | ~~本地 `verifyEvidence` 改状态/链~~ real 与 demo 均因 `apiBacked` 调核验接口，服务端校验确认/备注/版本并落库 | `src/stores/platformStores.ts:39-46`；`src/stores/evidenceStore.ts:322-358`；`server/services/evidenceService.ts` | `PATCH /api/v1/evidence/:fileId/verify` | demo/real 已接入；二次确认由前端发起 |
| 补登存证 | 补登按钮把状态改为「待归档」；运行步骤另走真实 `save-evidence` 保存正文 | `FilesModule`；`runsStore.saveRunStepAsEvidence` | `PATCH /evidence/:fileId/verify`、`POST /runs/:id/save-evidence` | 部分实现；没有“为已有存证补正文”的专用接口 |
| 删除存证 | real 与 demo 均经 apiBacked 归档，不物理删除；本地删除分支仅在 `!apiBacked` 可达 | `src/stores/evidenceStore.ts:520-533`；`evidenceApi.archiveEvidence` | `POST /api/v1/evidence/:id/archive` | 按 PRD 保留不可物理删除；demo/real 均走归档 |
| 登记存证 | demo 的「登记存证」按钮经 `addEvidenceFile` 的 apiBacked 分支调用接口；real 隐藏该按钮，真实入口是运行步骤保存为存证。本地 `ev-${Date.now()}`/固定 hash 分支在 apiBacked 下不可达 | `FilesModule.tsx:416-420,531-535`；`src/stores/evidenceStore.ts:475-485`；`saveRunStepAsEvidence` | `POST /api/v1/evidence`、`POST /api/v1/runs/:id/save-evidence` | demo 登记已走 API；real 通过运行步骤保存 |
| SHA-256 | ~~演示 64 位十六进制~~ real 与 demo 均由服务端计算并校验 | `server/services/evidenceService.ts`；`server/test/m3Api.test.ts:226` | `EvidenceFile.hash` | demo/real 已接入 |
| 截屏预览 | `previewContent` 为路径或 `SCREENSHOT_PREVIEW` 占位 | `getEvidenceScreenshotUrl` | `EvidenceFile.previewContent` | 占位返回 null |
| 证据链总览 | ~~本地合并所有 chain~~ real 与 demo 均因 `apiBacked` 读取目标证据链 | `EvidencePanelViews.tsx:1919-1964`；`src/stores/evidenceStore.ts:270-294` | `GET /api/v1/goals/:id/evidence-chain` | demo/real 已接入 |
| 存证筛选 | 活动列表仍有前端过滤；归档列表已把 type/status 传给后端 | `EvidencePanelViews.tsx:1568-1595`；`src/stores/evidenceStore.ts:170-220` | `GET /api/v1/evidence?status=&type=` | 部分实现；活动列表尚未全部改为服务端筛选 |

---

## 五、运行页

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 运行列表 | ~~3 个演示运行~~ real 分页读取运行列表；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:161-208` | `GET /api/v1/runs` | real 已接入 |
| 运行详情 | ~~`steps` 演示日志~~ real 读取运行详情、步骤游标和单事件；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:209-344` | `GET /api/v1/runs/:id`、`/steps`、`/events/:seq` | real 已接入 |
| 暂停/继续 | demo 仍本地改状态；real 后端没有暂停/恢复接口，RC1-A 已交付 real 下隐藏暂停控件 | `togglePauseRun`；`src/components/modules/RunsPanelViews.tsx:186-205,807-823` | `PATCH /runs/:id/state` | **MVP 不做（暂停/恢复已暂缓）**；依据 PRD FR-RUN-08、S-06，real 模式隐藏控件，`e2e/real-mode-text.spec.ts:89` 断言 `runs-panel-pause-btn` 为 0 且同屏锚点可见，`:178` 为 demo 正向对照 |
| 终止 | ~~本地改 `已终止`、running 步骤转 failed~~ real 调终止接口并刷新运行；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:490-528`；`server/services/runService.ts:1374-1392,1131-1133`；`server/routes/m3Routes.ts:355` | `POST /api/v1/runs/:id/terminate` | real 已接入；运行中终止先落「已终止 / cancelled」终态，再对活动会话 `stop('user', 5000)`（先协议中断，超时后按 graceMs 强杀进程树）；`createSession` 窗口内只 stop 新会话，不写 `run.started`，不产生第二终态。`server/test/rc1c-terminate-active.test.ts:270,303,336,455` 覆盖 |
| 下发指令 | ~~运行页 real 仍禁用并提示未接入~~ RF-1（`eec2af1`）后 real 运行页调用 `POST /api/v1/runs/:id/steer`，按 `steerCapability.loaded` / `status === 'verified'` 门禁，未通过时只 toast 不请求后端；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:538-570`；`src/services/api/runsApi.ts:221-223`；`src/components/modules/RunsModule.tsx:209-220,1273-1320` | `POST /api/v1/runs/:id/steer` | real 已接入；能力门禁 + 预算门禁（`40904`）+ 不支持时 `42230` |
| 保存步骤为存证 | ~~本地新增存证~~ real 调 `save-evidence`，服务端计算哈希并幂等重放；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:583-620` | `POST /api/v1/runs/:id/save-evidence` | real 已接入 |
| 沙箱终端 | ~~只读演示文本~~ real 读取只读日志并按游标续拉；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/runsStore.ts:345-390`；`RunsModule.tsx:1457-1493` | `GET /api/v1/runs/:id/logs` | real 日志已接入；未连接交互式 PTY |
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
| 每日预算 | ~~本地输入，`dailyBudgetRmb`~~ real 与 demo 均经 `apiBacked` 读取/保存预算接口，并驱动顶栏与 100% 门禁 | `src/stores/platformStores.ts:39-46`；`src/stores/budgetStore.ts:40-68`；`src/components/modules/SettingsModule.tsx:687-696` | `GET/PUT /api/v1/budget` | demo/real 已接入 |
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
| 项目列表 | ~~同全局~~ real 同全局使用 bootstrap 快照；demo 也经 apiBacked 走同一接口（数据来自种子；`src/stores/platformStores.ts:39-46`） | `src/stores/platformStores.ts:60-76` | `GET /api/v1/bootstrap`、`GET /api/v1/projects` | real 已接入；无分页 |
| 打开目录 | 真实调用 fs/open | `LocalFolderModal` | 已实现 | 仅此链路真实 |
| 移除项目 | 项目选择器调用真实软归档；旧入口仍只移除本地记录 | `projectsApi.archiveProject`；`removeProject` | `POST /api/v1/projects/:id/archive` | real 归档已接入；无物理删除 |
| 存储路径/迁移 | 本地配置 | `SettingsExtendedPanels` | 无对应后端字段 | **无对应后端字段** |

### 7.5 模型来源（`model-sources`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| Provider 列表 | ~~10 个目录项~~ FE-08a（M1-3，`b20845d`）real 从 `GET /model-providers` 读取；demo 也因 `settingsStore` apiBacked 使用 `REAL_MODEL_PROVIDERS` 并经同一快照刷新 | `src/stores/platformStores.ts:39-46`；`src/stores/settingsStore.ts:197-205` | `GET /model-providers` | ~~待实现~~；demo/real 均已接入 |
| 登录态 | ~~“已登录（演示）”~~ real 不再伪造登录态，订阅来源显示「未验证」；Codex / Claude 可用 `GET /agents/detect` 的真实 CLI 探测结果 | `settingsStore.ts:425-536`；`SettingsModule.tsx:690-715` | `ModelProviderConfig.loggedIn`；`GET /api/v1/agents/detect` | 真实探测已接入 Codex / Claude；其他 Provider 无适配器时显示“没有可用的本机执行者检测适配器” |
| 检测登录态 | ~~演示 toast~~ real 调 `GET /agents/detect` 并展示三态、版本与超时；没有独立的 `POST /providers/:id/detect` | `settingsStore.ts:425-536`；`server/routes/agentRoutes.ts:81-96` | `GET /api/v1/agents/detect` | 已接入；没有 Provider 级检测端点 |
| 自定义厂商 | ~~本地增删改~~ FE-08a 已接真实 `POST/DELETE /model-providers`；demo 也因 `settingsStore` apiBacked 走同一接口 | `src/stores/platformStores.ts:39-46`；`src/stores/settingsStore.ts:280-333`；`src/components/modules/CustomModelSourcesPanel.tsx:53-59` | 已实现 | ~~未调用接口~~；demo/real 均使用 API |
| 连接测试 | ~~演示成功/失败~~ FE-08a 已接 `POST /model-providers/:id/test`；真实网关不可用时显示后端错误 | `CustomModelSourcesPanel`；`gatewayApi` | 已实现 | ~~未调用接口~~ |
| 网关状态 | ~~固定 `running + 64288`~~ FE-08a 已接 `GET /gateway`；RH-1a 后 real 注册真实 `GatewayManager`，资源不可用时返回 `unavailable:<code>`（当前 `MANIFEST_EMPTY`）；RI-1c 后状态卡展示原因码（如 `MANIFEST_EMPTY`），资源校验未通过时禁用启动入口，`lifecycle=failed` 且资源可用时允许重试 | `settingsStore`；`gatewayApi`；`server/routes/gatewayRoutes.ts:88-167` | 已实现 | 真实 Magpie 资源与真实启停待 402b-2 |
| 网关启动/停止 | ~~演示 toast~~ FE-08a 已接 `POST /gateway/start|stop`；RH-1a 后 real 路由调用真实管理器，失败返回 422 / `42201` 与 `reasonCode` | `CustomModelSourcesPanel`；`gatewayApi`；`server/routes/gatewayRoutes.ts:367-401` | 已实现 | 当前 `MANIFEST_EMPTY`，真实启停待 402b-2 |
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
| 工作树根目录 | demo 本地值 `.nexus/worktrees`；real 由后端数据目录/worktrees 配置决定，页面不展示可编辑假值 | `SettingsExtendedPanels.tsx:1536-1547`；`server/app.ts:222-226` | 无用户配置 API | 无设置读写接口；real 只读说明 |
| 分支前缀 | demo 本地值 `work/`；real 使用后端 worktree 命名规则 | `SettingsExtendedPanels.tsx:1549-1560`；`server/worktree/worktreeService.ts` | 无用户配置 API | 无设置读写接口；real 只读说明 |
| 自动清理 | demo 本地开关；real 由 worktree 保留天数与启动/删除调度策略决定 | `SettingsExtendedPanels.tsx:1577-1585`；`server/worktree/worktreeStartupCleanup.ts:48` | 无用户配置 API | 无设置读写接口；real 只读说明 |
| 最大并行 | demo 本地值；real 由后端 `settingsService.worktreeMaxParallel` 控制槽位 | `SettingsExtendedPanels.tsx:1562-1575`；`server/services/settingsService.ts:5-17` | 后端设置键已有，无通用设置读写 API | 无设置读写接口；real 不展示可编辑假值 |
| 工作树实例列表 | ~~**不存在**~~ FE-08a 已接 `GET /worktrees`、清理、`40920` 与孤儿目录展示 | `worktreesApi`；`settingsStore` | 已实现 | ~~**无对应后端字段/接口**~~ |

### 7.10 关于与更新（`about`）

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| 版本号 | `v0.9.4-preview` 写死 | `SettingsModule` | 无对应后端字段 | **无对应后端字段** |
| 更新检查 | 演示 toast | `SettingsModule` | 目标契约：更新服务 | **无对应后端字段/接口** |
| 首次启动引导 | real 完成/跳过状态写后端 `app_state:onboarding`；localStorage flag 仅作 demo 与首屏占位 | `FirstLaunchOnboarding.tsx:87-144`；`PlatformContext.tsx:53-75`；`server/routes/appStateRoutes.ts:22-37` | `GET/PUT /api/v1/app-state/onboarding` | 完成状态已接真实接口；FR-ONB-06 的逐步选择续接尚未持久化 |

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
| Agent 列表 | 7 个演示 Agent；real 仍使用 `INITIAL_AGENTS` | `INITIAL_AGENTS`；`settingsStore.ts:201-206` | 目标契约：`GET /agents` | 未定义/未实现 |
| Agent 详情 | 完整嵌套配置 | `INITIAL_AGENTS` | `AgentConfig` | 未定义/未实现 |
| 新建 Agent | 本地复制 `INITIAL_AGENTS[0]`，不调用后端 | `settingsStore.ts:549-580` | `POST /api/v1/agents` | 前端仍为本地；`POST /api/v1/agents` 未挂载（统一 404 包络），是否提供持久化属待决 |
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
| 通知列表 | ~~4 条演示通知~~ real 从通知接口拉取并刷新；RF-3（`7217dbb`）后 demo 也经 `apiBacked` 走同一接口，不再用 `INITIAL_NOTIFICATIONS` | `src/stores/inboxStore.ts:192-205`；`src/stores/platformStores.ts:185-205`；`src/components/layout/ProjectTopBar.tsx:184-187` | `GET /api/v1/notifications` | real/demo 均已接入（demo 数据来自种子） |
| 全部已读 | ~~调 `PATCH /api/v1/notifications/read-all`~~ real 已落库并支持分类批量已读；RF-3 后 demo 也走 API | `src/stores/inboxStore.ts:207-233`；`server/test/be507-inbox.test.ts:359` | `POST/PATCH /api/v1/notifications/read-all` | real/demo 均已接入 |
| 通知点击跳转 | 本地 `navigateToEntity` | `PlatformContext` | 无对应后端字段 | **无对应后端字段** |

---

## 十一、首次启动引导

| 区域 | 当前数据/行为 | 来源 | 应对应接口/字段 | 缺口 |
| :--- | :--- | :--- | :--- | :--- |
| Agent 登录态检测 | ~~demo 演示检测；real 按钮禁用「未接入」~~ RI-1c 后 real 引导页接线 `GET /agents/detect`，按 `loginState` 展示已登录/未登录/未知/失败，接口不可用如实提示；demo 保持演示提示 | `src/components/onboarding/FirstLaunchOnboarding.tsx`；`settingsStore.ts:426-536` | `GET /api/v1/agents/detect` | 已接入 Codex / Claude；其他 Provider 无检测适配器，显示「接入方式待验证」 |
| 模型来源列表 | real 从 `GET /model-providers` 供数；demo 用 `createInitialModelProviders` | `FirstLaunchOnboarding.tsx:34-76`；`settingsStore.ts:648` | `GET /api/v1/model-providers` | real 已接入；模型名仍标「未验证模型名」 |
| 引导完成 | real 写后端 `app_state:onboarding`，localStorage 仅作 demo 与首屏占位 | `FirstLaunchOnboarding.tsx:87-144`；`PlatformContext.tsx:53-75` | `GET/PUT /api/v1/app-state/onboarding` | 完成/跳过已接；逐步即时续接未实现 |

---

## 十二、无对应后端字段/接口的汇总

以下内容目前**完全没有**对应的后端字段或接口，不能在后端文档中写成已支持：

- 最近项目持久化、引导步骤的即时续接、侧边聊天记录，以及前端尚未接线的目标搜索索引。
- 系统状态演示、UI 规范演示、对话框规范演示。
- 运行 CPU/内存遥测、运行分段视图。
- 物理删除存证、项目物理删除；按设计只允许归档。
- 工作流 CRUD/共享/试运行/连接器真实探测。
- 智能体 CRUD、工具/知识/权限/评估/版本发布的真实接口。
- 预授权规则、低危自动放行。
- 好友、语音、桌宠、导入、多模态、联网、钩子、梦、浏览器、电脑操控、远程控制。
- 用户资料/认证/活动统计/设备指纹。
- 频道/私信接口。
- ~~顶栏预算金额与每日重置规则~~、~~任务交付物/提交/日志的派生视图~~、~~证据链总览聚合~~、~~通知列表接口~~ 已接真实接口。

---

## 十三、AC-27 口径

- AC-27 的责任范围是**默认 real 模式**（例如 `/?autostart=1`），不包括显式开发者模式 `?dev=1`。依据：`docs/PRD.md:271` 规定总管委派、多角色频道、私信、协同仿真只允许在 `?dev=1` 可达；`docs/PRD.md:525` 是当前检出中的 AC-27 行（FR-SYS-08 / NFR-09）。任务描述里提到的 `:546` 在当前文件中落在设置分区说明，`PRD.md:546-548` 同时确认 real 隐藏开发者分区与暂停/继续。
- 默认 real 模式下，全部页面可见文字和真实数据不得出现「演示 / 仿真 / 模拟」或示例数据；`?dev=1` 的开发者内容不计入 AC-27。
- 运行页暂停/继续依据 FR-RUN-08 与 S-06（`docs/PRD.md:323`、`:548`）属于 MVP 不做，默认 real 必须隐藏控件；demo 可保留用于视觉回归。
- 现有扫描入口为 `e2e/real-mode-text.spec.ts`；RC-1-A 已补运行页运行详情、步骤展开（含原始事件加载完成）和运行日志弹层（`:89`），并保留 demo 暂停控件正向对照（`:178`）。
- `src/components/modules/RunsModule.tsx:1207` 的「查看沙箱终端（演示/只读）」位于 `isRealDataMode ? ... : ...` 的 demo 分支（real 分支从 `:1088` 起、demo 分支从 `:1136` 起），real 下不可达；RC-0 把它判为 real 可见违规属于误判，不需要修改。

---

## RD-1 渲染分支复核（基于 e927527）

> 复核：RD-1-D，2026-12-13。只读 `src`，未改任何源码；行号均为 `e927527` 实际行号。

### 判定依据

- 数据模式：`src/services/api/http.ts:7-9` `readDataMode()` 读取服务端注入的 `<meta name="nexus-data-mode">`，**与 URL 参数无关**。
- 开发者规范开关：`src/stores/settingsStore.ts:183-185` `isDevSpecsVisible(search)` 只判断 `?dev=1`；`settingsStore.ts:211-212` 把 `devSpecsVisible` 与 `isRealDataMode` 作为两个独立字段写入 store。
- 结论：`?dev=1` **不是**数据模式开关。`dataMode=real` 且带 `?dev=1` 时仍属于 real，只是额外显示开发者规范区。因此本节的「real+?dev=1」= 默认 real 不可见、加 `?dev=1` 后在 real 下可见，按 `docs/PRD.md` 与本文「十三、AC-27 口径」不计入 AC-27 默认 real 范围。
- 任务描述中的 `src/lib/http.ts` 在当前检出不存在，实际路径为 `src/services/api/http.ts`。
- 扫描命令：`rg -n "演示|仿真|模拟" src`，共 **145** 处命中。

### 汇总

| 归类 | 数量 | 说明 |
| :--- | ---: | :--- |
| 测试 | 9 | `*.test.ts(x)` 内的断言或夹具 |
| 注释或类型 | 22 | 注释、类型字段说明，以及不作为文案渲染的代码字符串 |
| 未挂载死代码 | 3 | `AgentsModule.tsx` 未被任何文件 import/挂载 |
| **real 默认可见** | **0** | 默认 real 下会渲染到页面上的违规文案 |
| **仅 real+`?dev=1` 可见** | **26** | 默认 real 隐藏，开发者规范模式下可见 |
| 有 real/demo 分支保护的 demo 侧 | 25 | `isRealDataMode ? ... : ...` 等三元，real 走另一分支 |
| 仅 demo（含 demo+dev） | 60 | 组件级/入口级 demo 守卫内，real 不可达 |
| 合计 | 145 | |

### 逐条清单：测试（9）

| 文件:行号 | 命中内容 | 所在条件（行号） | 结论 |
| :--- | :--- | :--- | :--- |
| `src/utils/workflowsPanelHelpers.test.ts:84` | `doesNotMatch(REAL_MODE_PREVIEW_BANNER_TEXT, /演示\|仿真\|模拟/)` | 测试函数内 | 测试 |
| `src/utils/sidebarHelpers.test.ts:697` | `realOutput?.content?.includes('（演示内容）') === false` | 测试函数内 | 测试 |
| `src/utils/sidebarHelpers.test.ts:698` | `demoOutput?.content?.includes('该文档由当前目标执行过程生成（演示内容）。')` | 测试函数内 | 测试 |
| `src/stores/fe08-settings.test.ts:109` | 用例名「real 执行与合并策略可见文案不含演示/仿真/模拟」 | 测试函数名 | 测试 |
| `src/stores/fe08-settings.test.ts:113` | `doesNotMatch(realText, /演示\|仿真\|模拟/)` | 测试函数内 | 测试 |
| `src/stores/fe08-settings.test.ts:116` | `match(demoText, /演示配置/)` | 测试函数内 | 测试 |
| `src/stores/fe08-settings.test.ts:120` | 用例名「demo/real 初始状态…demo 保持演示状态」 | 测试函数名 | 测试 |
| `src/services/api/changesApi.test.ts:166` | 用例名「real 绑定任务，demo 保持演示源」 | 测试函数名 | 测试 |
| `src/components/modules/fe05-changes-merge.test.ts:20` | 用例名「FE-05 demo 行为：保持演示数据源…」 | 测试函数名 | 测试 |

### 逐条清单：注释或类型（22）

| 文件:行号 | 命中内容 | 所在条件（行号） | 结论 |
| :--- | :--- | :--- | :--- |
| `src/utils/customerDraftHelpers.ts:61` | `* 演示阶段规则生成客服回复草稿…` | 函数文档注释 | 注释 |
| `src/data/agentCatalog.ts:22` | `/** 演示占位模型名… */` | 类型字段注释 | 注释 |
| `src/data/agentCatalog.ts:389` | `* 预置执行者列表（…演示模型名…）` | 注释 | 注释 |
| `src/utils/sidebarHelpers.ts:1179` | `* …按范围区分的演示文件改动）` | 函数文档注释 | 注释 |
| `src/utils/sidebarHelpers.ts:1239` | `// 3. 补齐…文件级演示改动…` | 行内注释 | 注释 |
| `src/stores/goalsStore.ts:35` | `/** real 模式…（不是演示数据…）*/` | 常量文档注释 | 注释 |
| `src/shared/localFsService.ts:379` | `// 演示目录树（…演示数据…）` | 分区注释 | 注释 |
| `src/types/platform.ts:42` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:83` | `/** …仅用于演示展示 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:331` | `/** …（演示阶段映射到现有会话） */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:338` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:378` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:380` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:413` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:602` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/types/platform.ts:604` | `/** …演示数据无此字段 */` | 类型字段注释 | 注释 |
| `src/utils/evidencePanelHelpers.ts:183` | `* 针对有版本演进记录的演示存证…` | 函数文档注释 | 注释 |
| `src/components/modules/RightPanelTabViews.tsx:1710` | `// 5. 「侧边聊天」占位标签（…「演示」…）` | 分区注释 | 注释 |
| `src/components/modals/GlobalModals.tsx:463` | `{/* Top Switcher Bar (仅在 ?dev=1 …演示模式展示) */}` | JSX 注释 | 注释 |
| `src/components/modules/InboxModule.tsx:279` | `// runId 由…；演示数据与后端合并前…` | 行内注释 | 注释 |
| `src/components/modules/ChatModule.tsx:274` | `// real 模式…（不是演示数据…）` | 行内注释 | 注释 |
| `src/components/modules/RouterDispatchCard.tsx:223` | `.replace(/演示规则/g, '规则判定')` | 事件处理函数内 | 代码字符串，仅做归一化，不作为文案渲染 |

### 逐条清单：未挂载死代码（3）

`src/components/modules/AgentsModule.tsx` 在全仓没有任何 `import` 或 JSX 挂载点（`rg -n "AgentsModule" src` 只命中自身导出与 `src/shared/apiContracts.ts:660` 的描述字符串），因此其内部文案不会出现在 real 或 demo 页面。

| 文件:行号 | 命中内容 | 所在条件（行号） | 结论 |
| :--- | :--- | :--- | :--- |
| `src/components/modules/AgentsModule.tsx:115` | `addToast('沙箱正在模拟执行提示词', …)` | `handleRunAgentPromptTest`（`:111`） | 未挂载死代码 |
| `src/components/modules/AgentsModule.tsx:122` | `addToast('评测模拟完成', …)` | 同上（`:111`） | 未挂载死代码 |
| `src/components/modules/AgentsModule.tsx:713` | `测试沙箱即时模拟响应:` | `activeAgentTab === 'overview'`（`:430`）内的 JSX | 未挂载死代码 |

### 逐条清单：仅 real+`?dev=1` 可见（26）

公共判据：`ChatModule.tsx:177` 与 `RightPanelTabViews.tsx:1439` 的 `demoControlsVisible = !isRealDataMode || devSpecsVisible`；`SettingsModule.tsx:472-581` 的扩展功能/开发者规范分组只在 `devSpecsVisible` 时进入侧栏；`ProjectTopBar.tsx:494`、`GlobalModals.tsx:464` 直接以 `devSpecsVisible &&` 包裹。

| 文件:行号 | 命中内容 | 所在条件（行号） | 结论 |
| :--- | :--- | :--- | :--- |
| `src/components/modules/ChatModule.tsx:1080` | `addToast('启动多智能体协作仿真', …)` | `handleSimulateSwarm`（`:1077`），唯一入口按钮在 `demoControlsVisible` 内（`:2466`） | 仅 real+`?dev=1` |
| `src/components/modules/ChatModule.tsx:1089` | `addToast('协同仿真达成共识', …)` | 同上（`:1077` / `:2466`） | 仅 real+`?dev=1` |
| `src/components/modules/ChatModule.tsx:2474` | `模拟多角色协同讨论` / `总管一键协同派发` | `demoControlsVisible &&`（`:2466`），定义于 `:177` | 仅 real+`?dev=1` |
| `src/components/modules/RightPanelTabViews.tsx:1499` | `hint: '演示'`（侧边聊天卡片） | `demoControlsVisible`（`:1439`）展开的 `:1494-1504` | 仅 real+`?dev=1` |
| `src/components/modules/RightPanelTabViews.tsx:1718` | `…侧边追问窗口（演示占位）…` | `SideChatTabView`（`:1713`）；标签只能经 `:1494-1504` 的 sidechat 卡片创建 | 仅 real+`?dev=1` |
| `src/components/modules/RightPanelTabViews.tsx:1734` | `（演示回复）…` | 同上（`:1713` / `:1494`） | 仅 real+`?dev=1` |
| `src/components/modules/RightPanelTabViews.tsx:1750` | `演示` 徽标 | 同上（`:1713` / `:1494`） | 仅 real+`?dev=1` |
| `src/components/modules/RightPanelTabViews.tsx:1786` | `placeholder="就本目标继续追问（演示）…"` | 同上（`:1713` / `:1494`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:1360` | `管理跨工作区协作联系人与任务共享权限（演示数据）` | `tab === 'friends'`（`:1353`）；friends 仅在 `devSpecsVisible` 分组（`SettingsModule.tsx:472-482`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:1364` | `演示数据` 徽标 | 同上（`:1353` / `SettingsModule.tsx:472`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:1392` | `addToast('已发送好友邀请（演示）', …)` | 同上（`:1353` / `SettingsModule.tsx:472`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:1701` | `已触发「…」扫描（演示）` | `tab === 'import-data'`；该 tab 仅在 `devSpecsVisible` 分组（`SettingsModule.tsx:495-500`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:2036` | `addToast('已排队后台记忆整理（演示）', …)` | `tab === 'dream'`；该 tab 仅在 `devSpecsVisible` 分组（`SettingsModule.tsx:525-530`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:2210` | `演示配置` 徽标 | `tab === 'remote-control'`；该 tab 仅在 `devSpecsVisible` 分组（`SettingsModule.tsx:543-548`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:2242` | `desc="一次性演示配对码…"` | 同上（`SettingsModule.tsx:543-548`） | 仅 real+`?dev=1` |
| `src/components/modules/SettingsExtendedPanels.tsx:2252` | `addToast('已复制配对码（演示）')` | 同上（`SettingsModule.tsx:543-548`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:497` | `ariaLabel="系统状态规范演示"` | `devSpecsVisible &&`（`:494`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:503` | `演示: 服务受限` | 同上（`:494`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:504` | `演示: 空状态` | 同上（`:494`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:505` | `演示: 加载骨架` | 同上（`:494`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:506` | `演示: 错误重试` | 同上（`:494`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:507` | `演示: 离线模式` | 同上（`:494`） | 仅 real+`?dev=1` |
| `src/components/layout/ProjectTopBar.tsx:508` | `演示: 权限受限` | 同上（`:494`） | 仅 real+`?dev=1` |
| `src/components/modals/GlobalModals.tsx:466` | `高危对话框规范演示:` | `devSpecsVisible &&`（`:464`）；real 下 `publish_workflow` 有 `targetWorkflow` 时对话框仍渲染（`:442`） | 仅 real+`?dev=1` |
| `src/components/modules/WorkflowsModule.tsx:404` | `启动流水线仿真` | `previewOnly`（`:99`）= `isWorkflowPreviewOnly(isRealMode, devSpecsVisible)`（`src/utils/workflowsPanelHelpers.ts:10-12`），real 且无 dev 时为 `true` 走「试运行」 | 仅 real+`?dev=1` |
| `src/components/modules/ApiContractsPanel.tsx:379` | `模拟非法参数拦截` | `devSpecsVisible && effectiveTab === 'api-contracts'`（`SettingsModule.tsx:2629`） | 仅 real+`?dev=1` |

### RC-0「real+dev 26 处」逐条核对

| RC-0 行号 | e927527 实际行号 | RC-0 归类是否正确 | 依据 |
| :--- | :--- | :--- | :--- |
| `ChatModule.tsx:1080` | `:1080` | 正确 | `demoControlsVisible`（`:177`）控制唯一入口（`:2466`） |
| `ChatModule.tsx:1089` | `:1089` | 正确 | 同上 |
| `ChatModule.tsx:2474` | `:2474` | 正确 | 同上 |
| `RightPanelTabViews.tsx:1499` | `:1499` | 正确 | `demoControlsVisible`（`:1439`） |
| `RightPanelTabViews.tsx:1718` | `:1718` | 正确 | sidechat 卡片仅在 `:1494-1504`；`SideChatTabView` 定义 `:1713` |
| `RightPanelTabViews.tsx:1734` | `:1734` | 正确 | 同上 |
| `RightPanelTabViews.tsx:1750` | `:1750` | 正确 | 同上 |
| `RightPanelTabViews.tsx:1786` | `:1786` | 正确 | 同上 |
| `SettingsExtendedPanels.tsx:1360` | `:1360` | 正确 | friends 仅 `devSpecsVisible` 分组（`SettingsModule.tsx:472-482`） |
| `SettingsExtendedPanels.tsx:1364` | `:1364` | 正确 | 同上 |
| `SettingsExtendedPanels.tsx:1392` | `:1392` | 正确 | 同上 |
| `SettingsExtendedPanels.tsx:1701` | `:1701` | 正确 | import-data 仅 `devSpecsVisible` 分组（`SettingsModule.tsx:495-500`） |
| `SettingsExtendedPanels.tsx:2036` | `:2036` | 正确 | dream 仅 `devSpecsVisible` 分组（`SettingsModule.tsx:525-530`） |
| `SettingsExtendedPanels.tsx:2210` | `:2210` | 正确 | remote-control 仅 `devSpecsVisible` 分组（`SettingsModule.tsx:543-548`） |
| `SettingsExtendedPanels.tsx:2242` | `:2242` | 正确 | 同上 |
| `SettingsExtendedPanels.tsx:2252` | `:2252` | 正确 | 同上 |
| `ProjectTopBar.tsx:497` | `:497` | 正确 | `devSpecsVisible &&`（`:494`） |
| `ProjectTopBar.tsx:503-508` | `:503-508` | 正确 | 同上，6 行均在 options 数组内 |
| `GlobalModals.tsx:466` | `:466` | 正确 | `devSpecsVisible &&`（`:464`） |
| `WorkflowsModule.tsx:404` | `:404` | 正确 | `isWorkflowPreviewOnly`（`workflowsPanelHelpers.ts:10-12`） |
| `ApiContractsPanel.tsx:379` | `:379` | 正确 | `devSpecsVisible &&`（`SettingsModule.tsx:2629`） |

结论：RC-0 列出的 26 处在 `e927527` 上归类全部正确，行号无偏移；均为 real+`?dev=1`，无一处属于默认 real 可见。

### 逐条清单：有 real/demo 分支保护的 demo 侧（25）

这些文案位于 `isRealDataMode ? … : …` 的三元 else 分支；real 走另一分支，文案不可达。

| 文件:行号 | 命中内容 | 所在条件（行号） | 结论 |
| :--- | :--- | :--- | :--- |
| `src/utils/sidebarHelpers.ts:816` | `该文档由当前目标执行过程生成（演示内容）。` | `isRealMode ? … : …`（`:816`） | 三元保护，real 走「（暂无可预览内容）」 |
| `src/components/onboarding/FirstLaunchOnboarding.tsx:286` | `已登录（演示）` | 嵌套三元 `isRealDataMode ? '未检测' : …`（`:284-286`） | 三元保护 |
| `src/components/onboarding/FirstLaunchOnboarding.tsx:299` | `演示模型名` | `isRealDataMode ? … : …`（`:299`） | 三元保护 |
| `src/components/modals/UserProfileModal.tsx:583` | `本地演示工作站 · 仅前端会话…` | `isRealDataMode ? '未接入' : …`（`:581-583`） | 三元保护 |
| `src/components/modules/RightPanelTabViews.tsx:1920` | `…（目标：…，当前为演示数据）` | `isRealDataMode ? … : …`（`:1918-1920`） | 三元保护 |
| `src/components/modules/DirectThreadComponents.tsx:1041` | `演示模型名` | `isRealDataMode ? … : …`（`:1041`） | 三元保护 |
| `src/components/modules/DirectThreadComponents.tsx:1054` | `演示模型名` | `isRealDataMode ? … : …`（`:1054`） | 三元保护 |
| `src/components/modules/DirectThreadComponents.tsx:1435` | `默认 · 演示规则` | `isRealDataMode ? … : …`（`:1435`） | 三元保护 |
| `src/components/modules/DirectThreadComponents.tsx:1600` | `自动判定（演示规则）` | `isRealDataMode ? … : …`（`:1600`） | 三元保护 |
| `src/components/modules/CustomModelSourcesPanel.tsx:391` | `演示` 徽标 | `isRealDataMode ? '真实接口' : …`（`:391`） | 三元保护 |
| `src/components/modules/CustomModelSourcesPanel.tsx:396` | `…均为前端演示，尚未接入真实 Magpie 子进程。` | `isRealDataMode ? … : …`（`:394-396`） | 三元保护 |
| `src/components/modules/ChatModule.tsx:1613` | `已按独立完成处理（演示规则）` | 嵌套三元 `isRealDataMode ? … : …`（`:1610-1614`） | 三元保护 |
| `src/components/modules/FilesModule.tsx:1175` | `核验锁定（演示）` | `isRealDataMode ? … : …`（`:1175`） | 三元保护 |
| `src/components/modules/SettingsModule.tsx:1825` | `已登录（演示）` | 嵌套三元 `isRealDataMode ? … : …`（`:1822-1826`） | 三元保护 |
| `src/components/modules/SettingsModule.tsx:2012` | `演示模型名` | `isRealDataMode ? … : …`（`:2012`） | 三元保护 |
| `src/components/modules/SettingsModule.tsx:2086` | `演示模型名` | `isRealDataMode ? … : …`（`:2086`） | 三元保护 |
| `src/components/modules/RunsModule.tsx:1463` | `演示 / 只读` | `isRealDataMode ? '只读' : …`（`:1463`） | 三元保护 |
| `src/components/modules/SettingsExtendedPanels.tsx:687` | `演示` 徽标 | `isRealDataMode ? '真实接口' : …`（`:687`） | 三元保护 |
| `src/components/modules/SettingsExtendedPanels.tsx:881` | `演示配置：到点后先优雅停止…` | `isRealDataMode ? … : …`（`:879-881`） | 三元保护 |
| `src/components/modules/SettingsExtendedPanels.tsx:927` | `0 表示不限制；仅演示配置…` | `isRealDataMode ? … : …`（`:925-927`） | 三元保护 |
| `src/components/modules/SettingsExtendedPanels.tsx:951` | `演示配置：合并提交或 squash…` | `isRealDataMode ? … : …`（`:949-951`） | 三元保护 |
| `src/components/modules/SettingsExtendedPanels.tsx:975` | `演示配置：关闭应用时先优雅停止…` | `isRealDataMode ? … : …`（`:973-975`） | 三元保护 |
| `src/components/modules/RunsPanelViews.tsx:493` | `演示环境未采集宿主机 CPU/内存…` | `isRealDataMode ? … : …`（`:493`） | 三元保护 |
| `src/components/modules/RunsPanelViews.tsx:513` | `演示/只读` | `isRealDataMode ? '只读' : …`（`:513`） | 三元保护 |
| `src/components/modules/RouterDispatchCard.tsx:85` | `演示规则` | `isRealDataMode ? '规则判定' : …`（`:85`） | 三元保护 |

### 逐条清单：仅 demo（含 demo+dev）（60）

| 文件:行号 | 命中内容 | 所在条件（行号） | 结论 |
| :--- | :--- | :--- | :--- |
| `src/utils/customerDraftHelpers.ts:110` | `…（演示资料 §4.2）` | `generateCustomerReplyDraft`；唯一调用在 `goalsStore.ts:500-501`，real 已于 `:458-479` 提前 return | 仅 demo |
| `src/utils/customerDraftHelpers.ts:114` | `…（演示资料 §1.3）` | 同上 | 仅 demo |
| `src/utils/customerDraftHelpers.ts:121` | `…（演示资料 §3.1）` | 同上 | 仅 demo |
| `src/utils/customerDraftHelpers.ts:125` | `…（演示资料 #CS-104）` | 同上 | 仅 demo |
| `src/utils/customerDraftHelpers.ts:131` | `…（演示资料 §2.1）` | 同上 | 仅 demo |
| `src/utils/customerDraftHelpers.ts:135` | `…（演示资料 #CS-101）` | 同上 | 仅 demo |
| `src/data/agentCatalog.ts:225` | `alex@workspace.local（演示账号）` | `createInitialModelProviders`（`:210`）→ `INITIAL_MODEL_PROVIDERS`；`settingsStore.ts:200` real 用 `REAL_MODEL_PROVIDERS` | 仅 demo |
| `src/data/agentCatalog.ts:244` | `alex@anthropic-demo.local（演示账号）` | 同上（`:210` / `settingsStore.ts:200`） | 仅 demo |
| `src/stores/evidenceStore.ts:273` | `演示模式不读取目标证据链接口` | `if (!deps.isRealMode)`（`:272`） | 仅 demo |
| `src/stores/evidenceStore.ts:300` | `演示模式不读取存证缺失接口` | `if (!deps.isRealMode)`（`:299`） | 仅 demo |
| `src/stores/evidenceStore.ts:514` | `已删除存证（演示数据）` | `if (deps.isRealMode) return;`（`:507`） | 仅 demo |
| `src/stores/goalsStore.ts:560` | `已结合项目演示规范起草回复草稿…` | 客服草稿流程，real 于 `:458-479` 提前 return | 仅 demo |
| `src/stores/goalsStore.ts:944` | `按项目演示规范起草回复…` | 同上（`:458-479`） | 仅 demo |
| `src/stores/goalsStore.ts:1283` | `开始自动模拟全拓扑流转` | `autoSimulateAllTasks`；按钮 `devSpecsVisible && !isRealDataMode`（`TasksModule.tsx:683`） | 仅 demo+dev |
| `src/shared/localFsService.ts:788` | `…（当前为演示目录树…）` | `openDemoLocalProject`（`:745`） | 仅 demo |
| `src/components/onboarding/FirstLaunchOnboarding.tsx:83` | `演示检测完成：…` | `if (isRealDataMode) return;`（`:81`） | 仅 demo |
| `src/components/onboarding/FirstLaunchOnboarding.tsx:85` | `登录态检测完成（演示）` | 同上（`:81`） | 仅 demo |
| `src/components/modals/UserProfileModal.tsx:120` | `已复制脱敏演示标识` | `if (isRealDataMode) return;`（`:117`） | 仅 demo |
| `src/components/modules/EvidencePanelViews.tsx:999` | `演示` 徽标 | `!isRealDataMode &&`（`:997`） | 仅 demo |
| `src/components/modules/EvidencePanelViews.tsx:2077` | `…（演示数据，刷新页面后恢复）…` | 删除按钮 `!isRealDataMode &&`（`:1078`）；store 删除在 real 直接 return（`evidenceStore.ts:507`） | 仅 demo |
| `src/components/modules/RightPanelTabViews.tsx:409` | `演示状态` | `!isRealDataMode &&`（`:408`） | 仅 demo |
| `src/components/modules/RightPanelTabViews.tsx:791` | `已刷新变更列表（演示数据）` | `if (source.mode === 'real') {…return;}`（`:787-789`） | 仅 demo |
| `src/components/modals/GlobalModals.tsx:550` | `清理成功（演示）` | `isRealDataMode && type==='delete_files' → null`（`:440`） | 仅 demo |
| `src/components/modals/GlobalModals.tsx:595` | `演示基线就绪` | `:442` real 且无 `targetWorkflow` 返回 null；有值时走 true 分支 | 仅 demo |
| `src/components/modals/GlobalModals.tsx:679` | `…（演示操作）` | `isRealDataMode && type==='clear_memory' → null`（`:441`） | 仅 demo |
| `src/components/modals/GlobalModals.tsx:693` | `记忆已清空（演示）` | 同上（`:441`） | 仅 demo |
| `src/components/modules/CustomModelSourcesPanel.tsx:217` | `网关启动失败（演示）` | `if (isRealDataMode) return;`（`:210`） | 仅 demo |
| `src/components/modules/CustomModelSourcesPanel.tsx:272` | `连接成功 · …（演示）` | `if (isRealDataMode) {…}`（`:221`）走真实分支后 return | 仅 demo |
| `src/components/modules/CustomModelSourcesPanel.tsx:528` | `演示启动失败` | `!isRealDataMode &&`（`:521`） | 仅 demo |
| `src/components/modals/LocalFolderModal.tsx:126` | `演示数据` 徽标 | `isDemoData && !isRealDataMode`（`:121`） | 仅 demo |
| `src/components/modules/GoalOutputPanel.tsx:372` | `演示文件：…` | `if (isRealDataMode && !content) return;`（`:368`）；real 有内容时不走 fallback | 仅 demo |
| `src/components/modules/GoalOutputPanel.tsx:556` | `已锁定（演示数据）` | `if (!isRealDataMode)`（`:555`） | 仅 demo |
| `src/components/modules/GoalOutputPanel.tsx:562` | `已补登存证（演示数据）` | `if (!isRealDataMode)`（`:561`） | 仅 demo |
| `src/components/modules/GoalOutputPanel.tsx:568` | `已归档（演示数据）` | `if (!isRealDataMode)`（`:567`） | 仅 demo |
| `src/components/modules/ChatModule.tsx:675` | `已暂停子智能体（演示数据）` | 暂停/停止按钮 `!isRealDataMode`（`RightPanelTabViews.tsx:359`），回调仅由此触发 | 仅 demo |
| `src/components/modules/ChatModule.tsx:677` | `已恢复子智能体（演示数据）` | 同上（`RightPanelTabViews.tsx:359`） | 仅 demo |
| `src/components/modules/ChatModule.tsx:678` | `已停止子智能体（演示数据）` | 同上（`RightPanelTabViews.tsx:359`） | 仅 demo |
| `src/components/modules/ChatModule.tsx:701` | `已撤销（演示数据）` | revert 入口 real 不传（`:1592-1593`、`:1879-1880`） | 仅 demo |
| `src/components/modules/TasksModule.tsx:688` | `开发者模拟：自动将拓扑流水线…` | `devSpecsVisible && !isRealDataMode`（`:683`） | 仅 demo+dev |
| `src/components/modules/TasksModule.tsx:691` | `模拟全流转` | 同上（`:683`） | 仅 demo+dev |
| `src/components/modules/FilesModule.tsx:420` | `已锁定（演示数据）` | `if (!isRealDataMode)`（`:419`） | 仅 demo |
| `src/components/modules/FilesModule.tsx:430` | `已补登存证（演示数据）` | `if (!isRealDataMode)`（`:429`） | 仅 demo |
| `src/components/modules/FilesModule.tsx:440` | `已归档（演示数据）` | `if (!isRealDataMode)`（`:439`） | 仅 demo |
| `src/components/modules/SettingsModule.tsx:345` | `882.7万 Token（今日演示统计）` | 热力图在 `!currentUser.isLoggedIn \|\| isRealDataMode` 的 else 分支（`:905-917`）；real 走「暂无统计」 | 仅 demo |
| `src/components/modules/SettingsModule.tsx:698` | `演示检测完成：…` | `if (!isRealDataMode)`（`:692`） | 仅 demo |
| `src/components/modules/SettingsModule.tsx:1026` | `演示统计数据` | 同 `:905-917` 的 else 分支 | 仅 demo |
| `src/components/modules/SettingsModule.tsx:1072` | `近 12 个月累计消耗趋势（演示数据）` | 同上（`:905-917`） | 仅 demo |
| `src/components/modules/SettingsModule.tsx:1540` | `…（亦可通过 URL 参数 ?dev=1 开启）` | `!isRealDataMode &&`（`:1533-1560`） | 仅 demo |
| `src/components/modules/SettingsModule.tsx:1917` | `…本机订阅（演示）` | `isRealDataMode ? (…) : (`（`:1887`）的 demo 分支 | 仅 demo |
| `src/components/modules/SettingsModule.tsx:1919` | `已登录 …（演示）` | 同上（`:1887`） | 仅 demo |
| `src/components/modules/SettingsModule.tsx:2610` | `v0.9.4-preview（演示提示）` | `disabled={isRealDataMode}` + `if (isRealDataMode) return;`（`:2605-2609`） | 仅 demo |
| `src/components/modules/RunsModule.tsx:496` | `沙箱实时仿真已启动` | `toggleSimulation`（`:493`）；按钮 `devSpecsVisible && !isRealDataMode`（`:896`） | 仅 demo+dev |
| `src/components/modules/RunsModule.tsx:499` | `沙箱仿真已暂停` | 同上（`:493` / `:896`） | 仅 demo+dev |
| `src/components/modules/RunsModule.tsx:909` | `仿真中 (00:…)` | 同上（`:896`） | 仅 demo+dev |
| `src/components/modules/RunsModule.tsx:914` | `实时沙箱仿真` | 同上（`:896`） | 仅 demo+dev |
| `src/components/modules/RunsModule.tsx:1208` | `查看沙箱终端（演示/只读）` | `isRealDataMode ? … : …`（`:1088`；demo 分支起于 `:1136`） | 仅 demo |
| `src/components/modules/RunsModule.tsx:1508` | `# 演示环境只读回放…` | `isRealDataMode ? … : …`（`:1480`；demo 分支起于 `:1505`） | 仅 demo |
| `src/components/modules/SettingsExtendedPanels.tsx:648` | `价格已保存（演示）` | `if (!isRealDataMode)`（`:626`） | 仅 demo |
| `src/components/modules/SettingsExtendedPanels.tsx:1061` | `工作树列表与清理在 real 模式读取后端…` | `if (!isRealDataMode)`（`:1055`） | 仅 demo |
| `src/components/modules/RouterDispatchCard.tsx:418` | `依据（项目内规范 · 演示资料）` | 客服回复草稿卡；数据仅由 `goalsStore.ts:500-501` 的 demo 流程产生（real 于 `:458-479` 提前 return） | 仅 demo |

### 结论

| 类别 | 数量 | 处理建议 |
| :--- | ---: | :--- |
| **默认 real 可见的违规**（真正需要修） | **0** | 本轮无需改 `src`；RC-0 曾疑似的 `RunsModule.tsx:1207` 已确认为 demo 分支（本文「十三、AC-27 口径」）。 |
| **仅 real+`?dev=1` 可见**（待 AC-27 口径决定） | **26** | 与 RC-0 清单一一对应、归类全部正确；按现行 AC-27 口径不计入默认 real，是否在 `?dev=1` 下保留「演示/仿真/模拟」字样待产品确认。 |
| 其余（测试/注释/死代码/三元/demo） | 119 | 无默认 real 暴露；`AgentsModule.tsx` 建议后续单独确认是否删除。 |
