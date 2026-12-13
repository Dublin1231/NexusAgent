# PRD 验收条件与现有用例矩阵

> 基线：`rc-mainline@3f99517`（2026-12-12 RC-1-D 复核）。
>
> 口径：AC 编号与关联 FR 取自 `docs/PRD.md` 第 8 章（`:499-527`）。"已有用例"只表示仓库中存在可执行的自动化证据，不等于该 AC 已在真实资源上端到端验收；"缺口"写仍然缺少的可观察行为或运行条件。"建议归属"只使用 RC1-A / RC1-E / RC1-F、M4 或真实资源，供 RC-2 对齐。

| AC | 对应 FR | 旅程 | 已有用例（文件:行号） | 缺口 | 建议归属 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| AC-01 | FR-ONB-01/02 | A | `server/test/detect.test.ts:115`（三态探测）<br>`server/test/agentRoutes.test.ts:133`（真实检测路由）<br>`server/test/be509-projects-appstate.test.ts:136`（引导状态 API） | 首次启动引导页的检测按钮在 real 下仍禁用（`src/components/onboarding/FirstLaunchOnboarding.tsx:237-252`）；没有 onboarding e2e；未用真实 Codex CLI 验证版本号与登录态上屏 | M4；验收需真实资源 |
| AC-02 | FR-ONB-02 | A | `server/test/detect.test.ts:115`（`not_detected` 三态）<br>`server/test/agentRoutes.test.ts:133` | 没有 Claude Code 已安装未登录的引导页 e2e；引导页尚未接线真实检测 | M4；验收需真实资源 |
| AC-03 | FR-ONB-04, FR-SPLIT-05 | A/B | `server/test/projectsApi.test.ts:58`（打开非 Git 目录并落库）<br>`server/test/dispatcher.test.ts:630`（非 Git + 未登录派发拦截）<br>`server/test/dispatcher.test.ts:653`（42210 HTTP 信封） | 没有 onboarding 添加项目 → 显示「无 Git」→ 派发被拦截的端到端用例 | M4 |
| AC-04 | FR-CHAT-02, NFR-06 | B | `e2e/journey-b.spec.ts:115`（页面重开后目标、任务、状态仍在） | e2e 只重开页面，没有关闭并重启应用/服务进程；未断言消息正文全量持久化 | RC1-F（补进程级重启持久化） |
| AC-05 | FR-SPLIT-02 | B | `e2e/journey-b.spec.ts:150`（显示「暂无法估算」） | 无阻断缺口；缺少组件级回归时的固定夹具说明 | M4 |
| AC-06 | FR-SPLIT-05, NFR-04 | B | `e2e/journey-b.spec.ts:181`（真实派发与分支摘要）<br>`server/test/runService.test.ts:690`（绑定 worktree）<br>`server/test/worktree.test.ts:237`（创建 ready worktree） | e2e 未断言独立 worktree 目录与主工作区零改动；只断言派发卡/任务/运行 | M4 |
| AC-07 | FR-SPLIT-06 | B | `e2e/journey-b.spec.ts:255`（第 5 个运行排队位）<br>`server/test/dispatcher.test.ts:275`（排队、提升、取消）<br>`server/test/m3Api.test.ts:167`（上限 2 时第 3 个排队） | e2e 未点击取消排队；未断言槽位释放后自动开始的具体 UI 状态 | M4 |
| AC-08 | FR-RUN-02/03 | B | `server/test/be508-runQuery.test.ts:369`（步骤游标、搜索、过滤）<br>`server/test/runService.test.ts:830`（事件投影为 run_steps） | 没有运行页实时步骤 ≤ 1 秒的浏览器 e2e；无 1 万条事件滚动性能验证 | M4 |
| AC-09 | FR-RUN-04, FR-BGT-02 | B/D | `server/test/usageService.test.ts:205`（usage_records 与 runs 汇总）<br>`server/test/rb2a-usage-cost-parity.test.ts:115`（逐事件与汇总同额）<br>`src/stores/runsStore.test.ts:51`（real 运行 DTO） | 没有运行详情与顶栏金额同步增长的 e2e；价格未知/未获取文案未端到端覆盖 | M4 |
| AC-10 | FR-RUN-05, NFR-06 | B/E | `server/test/m3Api.test.ts:167`（终止状态与已结束再终止）<br>`server/test/process.test.ts:214`（强杀 0 残留）<br>`server/test/runService.test.ts:1258`（终止作废挂起审批）<br>`server/test/rc1c-terminate-active.test.ts:270`（运行中终止只 stop 一次且只落一个 cancelled 终态）<br>`server/test/rc1c-terminate-active.test.ts:303`（createSession 窗口内终止不写 run.started）<br>`server/test/rc1c-terminate-active.test.ts:455`（终止与自然结束并发只落一个终态） | 没有运行页确认终止 → ≤ 15 秒进程树清零 → worktree 改动保留的 e2e；需真实 procguard 环境 | M4；部分需真实资源 |
| AC-11 | FR-APV-01/02 | B/C | `server/test/runService.test.ts:870`（SENSITIVE 建审批并暂停运行）<br>`e2e/approvals.spec.ts:277`（AC-11 `test.fixme`） | 对话内审批卡未实现；`insertPendingApproval` 的 `impacts_json` 仍写 `[]`（`server/services/runService.ts:417-445`）；ApprovalDto 已暴露 `runId`/`actionKind`/`commandText`（`server/services/domainService.ts:92-101,285-293`），缺的是 UI 展示与影响范围数据；e2e 明确 fixme（`e2e/approvals.spec.ts:277`） | M4 |
| AC-12 | FR-APV-03/04 | B/C | `e2e/approvals.spec.ts:175`（驳回必须填意见、revision=2、历史保留） | 未验证意见真正回传 Agent 并在同一会话继续执行；当前只验证 UI/API 决策与重新提交 | M4 |
| AC-13 | FR-APV-07 | B/C | `e2e/approvals.spec.ts:208`（终态再决策 40003、状态不变） | 未断言前端「该审批已被处理」提示与自动刷新文案；只断言 API 与列表消失 | M4 |
| AC-14 | FR-APV-08 | B/C | `e2e/approvals.spec.ts:239`（顶栏批准 → 另一入口 ≤ 1 秒同步） | 「对话卡」入口仍不可用，测试用第二个页面代替；AC-14 的三入口同步尚未完整 | M4 |
| AC-15 | FR-CHG-01/03 | B | `server/test/be502-merge.test.ts:252`（`--no-ff` 合并并更新任务/worktree/changes）<br>`server/test/be502-merge.test.ts:368`（squash） | 无合并页 e2e；未把界面 diff 与本地 `git diff` 逐文件比对；目标分支合并提交未由 UI 断言 | M4 |
| AC-16 | FR-CHG-04 | E | `server/test/be502-merge.test.ts:306`（目标分支前进转冲突）<br>`server/test/be502-merge.test.ts:337`（merge-tree 冲突、40910、三选项） | 没有冲突三个处理选项的前端 e2e；后端已覆盖选项载荷 | M4 |
| AC-17 | FR-EVD-01/02 | B | `server/test/be503-evidence-autoregistrar.test.ts:186`（合并后登记代码 Diff/运行报告/审批记录）<br>`server/test/m3Api.test.ts:226`（服务端 SHA-256）<br>`e2e/evidence.spec.ts:24`（仅 mock API 的列表渲染） | 没有真实合并后打开存证页并比对本地 sha256 的 e2e；现有 evidence e2e 使用路由 mock，不是真实数据 | M4 |
| AC-18 | FR-EVD-04/05 | B/E | `server/test/m3Api.test.ts:247`（二次确认、核验字段、篡改被数据库拒绝）<br>`server/test/be503b-evidence-extra.test.ts:538`（正文重新哈希）<br>`server/test/be503b-evidence-extra.test.ts:566-569`（hashMatches=false） | 没有「手工修改文件 → 核验弹窗显示不一致 → 状态驳回」的 e2e；服务端验证函数在 hash 不一致时拒绝“已核验”，但未验证 UI 自动引导到驳回 | M4 |
| AC-19 | FR-EVD-06 | B | `server/test/be503b-evidence-extra.test.ts:298`（归档只写 archived_at）<br>`server/test/be503b-evidence-extra.test.ts:356`（物理删除被拒）<br>`server/test/be503b-evidence-extra.test.ts:487`（归档筛选找回）<br>`e2e/real-mode-interactions.spec.ts:197-230,326`（real 隐藏删除/批量清理） | 前端「归档后可在筛选中找回」尚缺独立 e2e；e2e 只覆盖删除入口隐藏与 demo 对照 | M4 |
| AC-20 | FR-BGT-03 | D | `server/test/budgetGate.test.ts:65`（80% 当天只推一次）<br>`server/test/m3Api.test.ts:441`（80% 预警不拦截） | 没有顶栏胶囊警告色与 toast 的前端 e2e；跨天后前端重弹未覆盖 | RC1-F（服务端）；UI 归 M4 |
| AC-21 | FR-BGT-04/05 | D | `server/test/m3Api.test.ts:441`（100% 拦截创建目标/任务/运行，审批不受影响）<br>`server/test/be506b-task-api.test.ts:313`（任务门禁保留 40904） | 发送消息的 40904 无专门测试；没有禁用按钮和就地说明的前端 e2e | RC1-F（服务端）；UI 归 M4 |
| AC-22 | FR-BGT-06 | D | `server/test/m3Api.test.ts:441`（调高预算后立即解除拦截）<br>`server/test/budgetGate.test.ts:233`（100% 新启动仍拦截） | 没有预算设置页保存 → 顶栏/按钮即时解除的前端 e2e | RC1-F（服务端）；UI 归 M4 |
| AC-23 | FR-SET-05, NFR-02 | B/D | `server/test/be403-catalogSync.test.ts:149`（响应/错误/日志/SSE/数据库/待同步快照无完整 Key）<br>`server/test/m3Api.test.ts:377`（幂等记录与原始数据库字节脱敏）<br>`server/test/qa504-security-matrix.test.ts:184`（写路由伪造 Origin 动态枚举抽样）<br>`server/test/qa504-security-matrix.test.ts:285`（非回环绑定拒绝）<br>`server/test/qa504-security-matrix.test.ts:354,382`（日志/响应/stateEvents/SSE Key 脱敏） | 未见真实日志文件落盘扫描的独立 e2e；实际 listener 枚举未做（只验证配置拒绝，未对运行中监听套接字逐个核对绑定地址） | RC1-E（已交付安全矩阵 a 段）；listener 枚举归 M4 |
| AC-24 | FR-SET-06 | B | `server/test/be404-gatewayRoutes.test.ts:428`（Provider 连接测试）<br>`server/test/be405a-env-injector.test.ts:207`（Codex 注入 env/config）<br>`server/test/real/qa502-journey-b.test.ts:187`（默认跳过，需 QA502 环境） | 生产仍以 `gateway: null` 注册；没有真实 Magpie 网关 + Codex CLI 的 gateway 模式旅程，也没有厂商维度用量归属实测 | 需要真实资源 |
| AC-25 | FR-SET-07 | B/E | `server/test/worktree.test.ts:406`（脏工作区/未合并提交 40920）<br>`server/test/worktree.test.ts:611`（自动清理跳过未满足条件项） | 没有清理已结束工作树 UI → 跳过脏 worktree 并显示原因的前端 e2e | M4 |
| AC-26 | FR-SYS-04 | E | `src/services/sseClient.test.ts:46`（1→2→5→10→30 秒退避）<br>`src/services/sseClient.test.ts:82`（携带 Last-Event-ID）<br>`src/services/sseClient.test.ts:124`（40903 刷新快照）<br>`server/test/streamApi.test.ts:53`（服务端续传）<br>`server/test/streamApi.test.ts:80`（超窗 40903）<br>`server/test/qa503-fault-drills.test.ts:300`（SSE 续传补齐断线事件且无缺失无重复）<br>`server/test/qa503-fault-drills.test.ts:371`（超窗 40903）<br>`server/test/qa503-fault-drills.test.ts:242`（重启中断标为已终止） | 无浏览器断线 10 秒后恢复且事件无缺失/重复的 e2e；浏览器侧断网/杀进程 e2e 未做，服务端故障演练已由 qa503 覆盖 | RC1-F（服务端故障演练 a 段已交付）；浏览器 e2e 归 M4 |
| AC-27 | FR-SYS-08, NFR-09 | 全部 | `e2e/real-mode-text.spec.ts:198`（real 一级页与设置分区扫描）<br>`e2e/real-mode-text.spec.ts:89`（real 运行详情、步骤展开含原始事件加载完成、运行日志弹层）<br>`e2e/real-mode-text.spec.ts:178`（demo 暂停控件正向对照）<br>`e2e/workflows-preview.spec.ts:11`（编排页 real 预览无仿真字样） | toast/菜单/交互弹窗、Agents 页仍未扫描；本矩阵只认默认 real，不含 `?dev=1` | RC1-A（运行页 a 段已交付） |
| AC-28 | FR-APP-01 | E | 未发现自动化用例 | 没有 Electron 关闭窗口三选一、托盘继续运行或终止全部任务的实现/测试；当前只有设置页 closeStrategy 本地枚举 | M4 |
| AC-29 | 全链路 | B | `server/test/real/qa502-journey-b.test.ts:187`（默认无环境变量即跳过）<br>`server/test/codexAdapter.real.test.ts:64,161`、`server/test/claudeAdapter.real.test.ts:172,208,337`（需 `NEXUS_REAL_AGENT_TESTS=1`，否则跳过） | 没有干净 Windows 安装包上的 Codex CLI + Claude Code 各跑一遍旅程 B；缺真实安装、登录、网关和长链路资源 | 需要真实资源 |

## AC-27 口径

- 只覆盖默认 real 模式，例如 `/?autostart=1`，不包括显式 `?dev=1`。
- 依据：`docs/PRD.md:271` 把总管委派、多角色频道、私信、协同仿真限定在 `?dev=1`；当前检出中的 AC-27 在 `docs/PRD.md:525`（FR-SYS-08 / NFR-09）。任务描述中的 `:546` 在当前文件落在改进建议 S-04，`:546-548` 可确认 real 隐藏开发者分区与暂停/继续，但它不是 AC-27 行。
- 运行页暂停/继续的隐藏同属 PRD FR-RUN-08 / S-06（`docs/PRD.md:323`、`:548`），由 RC1-A 补同屏锚点与 demo 正向对照。
- `src/components/modules/RunsModule.tsx:1207` 的「查看沙箱终端（演示/只读）」位于 `isRealDataMode ? ... : ...` 的 demo 分支（real 分支从 `:1088` 起、demo 分支从 `:1136` 起），real 下不可达；RC-0 把它判为 real 可见违规属于误判，不需要修改。

## 文档引用但实际不存在的 e2e 文件

`docs/TASKS.md:334-345` 的 AC 映射引用了以下不存在的路径（`e2e/` 下没有 `onboarding`、`runs`、`budget`、`merge`、`reconnect` 子目录；`real-agents` 在原文中没有 `e2e/` 前缀）：

| 文档引用 | 覆盖 AC | 实际可用证据 |
| :--- | :--- | :--- |
| `e2e/onboarding` | AC-01～03 | `server/test/detect.test.ts:115`、`server/test/agentRoutes.test.ts:133`、`server/test/projectsApi.test.ts:58`、`server/test/dispatcher.test.ts:630`；仅有 `e2e/real-mode-interactions.spec.ts:326` 的入口守卫 |
| `e2e/runs` | AC-08、AC-10 | `server/test/be508-runQuery.test.ts:369`、`server/test/runService.test.ts:830`、`server/test/m3Api.test.ts:167`、`server/test/process.test.ts:214` |
| `e2e/budget` | AC-09、AC-20～22 | `server/test/budgetGate.test.ts:65,202,233`、`server/test/m3Api.test.ts:441`、`server/test/usageService.test.ts:205` |
| `e2e/merge` | AC-15～16 | `server/test/be502-merge.test.ts:252,306,337,368` |
| `e2e/reconnect` | AC-26 | `src/services/sseClient.test.ts:46,82,124`、`server/test/streamApi.test.ts:53,80`、`server/test/qa503-fault-drills.test.ts:242,300,371` |
| `real-agents`（原文无 `e2e/` 前缀） | AC-10、AC-23～25 | `server/test/process.test.ts:214`、`server/test/be403-catalogSync.test.ts:149`、`server/test/worktree.test.ts:406,611`；真实链路见默认跳过的 `server/test/real/qa502-journey-b.test.ts:187` |

另：同一映射中的 `server/test/merge` 也不存在；合并测试实际位于 `server/test/be502-merge.test.ts`。
