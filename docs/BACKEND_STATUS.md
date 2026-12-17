# NexusAgent Workbench 后端状态汇报

> 日期：2026-11-25（第二轮：后端骨架清理与“诚实化”）
> 范围：在 M1–M4 骨架上消除 real 模式演示内容、接三处前端真实数据、补齐测试缺口、同步文档。本轮不新增功能与依赖，不修改 `docs/TASKS.md`，不修改已决策事项。
> 说明：M1–M4 是事后按领域归组，不表示四次独立提交。`docs/TASKS.md` 在本轮（2026-11-25）当时不存在；按 `rc-mainline@3f99517` 复核，该文件现已存在且包含 AC 映射。
>
> 2026-12-12 RC-1-D 复核：以下“未实现项清单”和各节状态已按 `rc-mainline@3f99517` 重新核对；历史小节保留当时结论，但与当前事实冲突处已在原处加注。

---

## 一、验证结论

| 项目 | 结果 |
| :--- | :--- |
| `npx tsc --noEmit` | 通过，0 错误 |
| `npm test`（auto，实际选中 `better-sqlite3`） | 168 tests / 168 pass / 0 fail |
| `NEXUS_SQLITE_DRIVER=node:sqlite npm test` | 168 tests / 168 pass / 0 fail |
| `npm run build` | 通过（Vite 仅提示 `vite.config.ts` 的 `__dirname` 未来兼容警告，不影响产物） |
| `npm run test:e2e` | 1 passed（real 模式冒烟，约 5.1s） |
| Windows 驱动 | `better-sqlite3 13.2.0` 安装成功；`node:sqlite`（Node v25.8.2 内置）可用 |

Windows 本机未出现 `better-sqlite3` 安装失败，因此没有需要抄录的编译错误。`auto` 优先 `better-sqlite3`、失败回退 `node:sqlite` 的逻辑在 `server/db/driver.ts:79-100`；显式 `node:sqlite` 全量测试通过，回退路径可用。

两次 `npm test` 都是 168 条，是因为 `server/test/migrate.test.ts` 在两种驱动下都注册迁移用例，不再出现上一轮“少 4 条按驱动注册测试”的差异。

### 启动日志与健康接口实测

两种驱动分别启动 `npx tsx server.ts --port <PORT>`，均打印：

```text
[NexusAgent] SQLite 驱动：node:sqlite
[NexusAgent] SQLite 驱动：better-sqlite3
```

`GET /api/health` 实测返回：

```json
{"ok":true,"mode":"real","dataMode":"real","sqliteDriver":"node:sqlite"}
{"ok":true,"mode":"real","dataMode":"real","sqliteDriver":"better-sqlite3"}
```

实现位置：`server.ts:56`、`server/app.ts:188-191`。现有健康接口是 `/api/health`，没有另建 `/api/v1/health`；用户要求允许“或现有健康接口”。

### 测试数量明细

| 文件 | 数量 | 归属 |
| :--- | ---: | :--- |
| `server/test/config.test.ts` | 7 | M1 |
| `server/test/migrate.test.ts` | 11 | M1 |
| `server/test/projectsApi.test.ts` | 4 | M1 |
| `server/test/domainApi.test.ts` | 14 | M2 |
| `server/test/stateMachinesApi.test.ts` | 4 | M2 |
| `server/test/m3Api.test.ts` | 20 | M3 |
| `server/test/units.test.ts` | 9 | M3 |
| `server/test/realModeHonesty.test.ts` | 4 | M3 |
| `server/test/streamApi.test.ts` | 7 | M4 |
| `src/services/realDataApi.test.ts` | 6 | M4 |
| 其余前端/工具回归测试 | 82 | 既有，不归入本轮 M1–M4 |
| **合计** | **168 + 1 e2e** | |

按里程碑：M1 22、M2 18、M3 33、M4 13，共 86 条后端/接入测试；其余 82 条为既有前端回归。`npm test` 的 168 条不含 e2e。

---

## 二、本轮变化（2026-11-25）

### A. real 模式诚实化

| 项 | 结果 | 证据 |
| :--- | :--- | :--- |
| real 不挂载 legacy Gemini 兜底 | **已移除（BE-510a `06577b5`）**：`geminiRoutes.ts` 在基线中已不存在，`server/app.ts` 不再导入或挂载 `/api/gemini/*`，也不再有旧的 42201 兜底 | `server/app.ts:19-53`（路由导入清单无 gemini）；`docs/ARCHITECTURE.md:654` |
| real `GET /api/v1/model-providers` 不返回演示内容 | 不返回“演示账号”、`loggedIn: true`、固定 `gatewayActualPort: 64288`、`vendor-deepseek`；订阅来源 `accountLabel/loggedIn/loginCheckStatus` 为 `null`，`custom-api` 网关字段为 `null`，`gatewayVendors` 来自数据库 | `src/data/agentCatalog.ts:292-330`；`server/routes/m3Routes.ts:131-133`；`server/test/realModeHonesty.test.ts` |
| 前端 `sendMessage` 不伪造助手回复 | real 与 demo 均经 apiBacked 调用 `POST /api/v1/conversations/:id/messages` 并在成功后刷新快照；失败只弹“消息追加未成功”，不追加本地助手回复 | `src/stores/platformStores.ts:39-46`；`src/stores/goalsStore.ts:339-346,376-392`；`src/services/api/conversationsApi.ts:120-124` |
| 类型放宽 | `ModelProviderConfig.accountLabel/loggedIn/loginCheckStatus/gatewayStatus` 允许 `null` | `src/types/platform.ts:74-82` |

### B. 前端接真实后端（三处）

| 项 | 结果 | 证据 |
| :--- | :--- | :--- |
| 顶栏预算 | real 读取 `GET /api/v1/budget`；`dailyBudgetRmb=null` 显示“未设置预算”，不告警不拦截；有预算显示 `今日 ¥x / ¥y`；设置页保存/清除调用 `PUT /api/v1/budget` | `src/stores/budgetStore.ts:50-78,91-97`；`src/stores/platformStores.ts:60-77`；`src/components/layout/ProjectTopBar.tsx:299-307`；`src/components/modules/SettingsModule.tsx:674-690,1489-1517` |
| 设置 → 模型来源 | real 读取 `GET /api/v1/model-providers`；自定义厂商新增/删除走真实 API；Key 只显示“已配置 / 末四位”；订阅登录态显示“未验证”；网关状态/启停已接真实 `GET/POST /gateway`，资源校验失败时显示 `unavailable:<code>`（当前 `MANIFEST_EMPTY`），启动返回 422 / `42201` | `src/components/modules/SettingsModule.tsx:1584-1848`；`src/components/modules/CustomModelSourcesPanel.tsx`；`server/routes/gatewayRoutes.ts:88-167,360-401` |
| 设置 → 执行者 | real 读取 `GET /api/v1/executors`；新建/编辑走 `POST/PATCH`，删除走软删除；状态显示“未验证” | `src/stores/settingsStore.ts:350-422`；`src/components/modules/SettingsModule.tsx:2038-2216` |
| 层测试 | 预算读取/设置/清除、模型来源读取/创建/删除、执行者读取/创建/更新各 1 条 | `src/services/realDataApi.test.ts`（6 条） |
| e2e | real 模式在设置页设置预算 → 顶栏包含 `100`；清空后 → 顶栏显示“未设置预算” | `e2e/smoke.spec.ts:43-70` |

### C. 测试缺口补齐

| 缺口 | 结果 | 测试 |
| :--- | :--- | :--- |
| Task 状态机 | 9 条合法边全部成功且版本递增；11 条非法边全部 HTTP 409 + `40003` | `server/test/stateMachinesApi.test.ts` |
| Approval | `待审批 → 已拒绝`；`已拒绝` 终态再决策/再提交返回 `40003`，历史仍只有 revision 1 | `server/test/stateMachinesApi.test.ts` |
| Evidence | 6 条未覆盖合法转换全部通过 | `server/test/m3Api.test.ts` |
| 审批 actor | AGENT / SYSTEM 直接调用 service 创建、决策、重新提交均返回 `40300` | `server/test/stateMachinesApi.test.ts` |
| 幂等 | tasks / approvals / evidence / executors 同键不同请求体返回 `40901` | `server/test/domainApi.test.ts`、`server/test/m3Api.test.ts` |
| 并发 | 未设置时默认上限 4，第 5 个排队；`runQueueTimeoutMs` 接入 `settingsService`，未设置不超时 | `server/test/m3Api.test.ts:189-223`；`server/app.ts:251`；`server/services/runService.ts:214,764` |
| SSE 清理 | 启动时执行一次 `pruneDisk()`，之后每小时执行；定时器 `unref()`；测试注入定时器 | `server/events/eventHub.ts:157-163`；`server/app.ts:298`；`server/test/streamApi.test.ts:138-184` |

### D. 文档同步

- `BACKEND_API_CONTRACT.md`：`40003/40901/40902/40903/40904/42201` 标为已实现；SSE 心跳标为已实现；`/api/health` 增加 `sqliteDriver`；修正目标/任务/审批/存证/执行者等已实现接口的状态标注。
- `docs/DOMAIN_MODEL.md`：§2.12/2.13 同步 real 模式可空字段与“未验证”语义；§7 区分 demo/real 预算来源，补 OQ-04 已决策项。
- `docs/OPEN_QUESTIONS.md`：OQ-10 追加“已接受折中（2026-11-25）”。
- 本文：更新为本轮结果，保留未实现清单。

### E. 上一轮未实现项中已完成（2026-11-25）

- ~~SSE 定时清理（启动一次 + 每小时，`unref()`）~~
- ~~AGENT / SYSTEM 审批 actor 测试~~
- ~~Task / Approval / Evidence 完整状态机测试矩阵~~
- ~~运行队列超时接线到 `settingsService`~~
- ~~real `model-providers` 的演示账号、`loggedIn: true`、固定 `64288`、演示厂商~~
- ~~real legacy Gemini 兜底文本~~
- ~~real 前端顶栏预算仍用本地 `18.4`~~
- ~~前端模型来源 / 执行者未接后端~~

---

## 三、M1：SQLite、迁移、项目与文件系统

### 改动文件

- `server/config.ts`
- `server/db/driver.ts`
- `server/db/migrate.ts`
- `server/db/migrations/001_projects.sql`
- `server/db/demoSeed.ts`
- `server/services/projectService.ts`
- `server/routes/projectRoutes.ts`
- `server/routes/fsRoutes.ts`
- `src/shared/localFsService.ts`
- `server/app.ts`（health、bootstrap、demo/real 分流、启动清理）
- `server.ts`（启动时打印驱动、关闭时停止清理定时器）
- `server/test/helpers.ts`（透传 `NEXUS_SQLITE_DRIVER`）
- `server/test/config.test.ts`、`server/test/migrate.test.ts`、`server/test/projectsApi.test.ts`

### 测试数量

22 条：config 7 + migrate 11 + projectsApi 4。

### 可复现 curl

先启动服务（示例使用 4393 端口、临时数据目录）：

```powershell
$env:NEXUS_DATA_MODE='real'
$env:NEXUS_FS_MODE='real'
$env:NEXUS_ADAPTER='fake'
$env:NEXUS_SQLITE_DRIVER='better-sqlite3'
$env:NEXUS_DATA_DIR="$env:TEMP\nexus-status-check"
$env:NEXUS_LOCAL_TOKEN='<TOKEN>'
$env:NEXUS_ALLOWED_ROOTS='C:/work'
npx tsx server.ts --port 4393
```

```powershell
$H = 'x-nexus-local-token: <TOKEN>'

# 健康接口（含 sqliteDriver）
curl.exe -s http://127.0.0.1:4393/api/health

# 项目列表
curl.exe -s -H $H http://127.0.0.1:4393/api/v1/projects

# 打开真实目录（目录必须存在；real 模式必须设置 NEXUS_FS_MODE=real）
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"path":"C:/work/demo"}' `
  http://127.0.0.1:4393/api/v1/projects/open

# 文件系统列表
curl.exe -s -H $H "http://127.0.0.1:4393/api/v1/fs/list?path=C:/work"

# real 首屏（未接领域返回空数组，不回落演示数据）
curl.exe -s -H $H http://127.0.0.1:4393/api/v1/bootstrap
```

### 实现状态

- 单文件 SQLite、应用数据目录、`NEXUS_DATA_DIR` 覆盖：已实现。
- 迁移按版本执行、每个迁移独立事务、重复执行跳过、已执行迁移校验和：已实现。
- `better-sqlite3` 优先、失败回退 `node:sqlite`：已实现；启动日志与 `/api/health.sqliteDriver` 可观测。
- real 模式项目落库、重复打开同一目录返回同一项目、项目状态事件追加：已实现。
- 启动时 SSE 过期日志清理：已实现（M4 接线）。
- ~~worktree 创建/清理：未实现（OQ-02 明确本阶段只留接口位置）~~。这是 M1 当时的状态；按 `rc-mainline@3f99517` 已实现创建、复用、清理与启动恢复，见第九节第 2 条。

---

## 四、M2：目标、任务、审批与状态机

### 改动文件

- `src/shared/domain.ts`
- `server/services/stateMachines.ts`
- `server/services/domainService.ts`
- `server/routes/domainRoutes.ts`
- `server/services/idempotency.ts`
- `server/errors.ts`
- `server/validation.ts`
- `server/events/stateEvents.ts`
- `server/db/migrations/002_goals_tasks_approvals.sql`
- `server/test/domainApi.test.ts`
- `server/test/stateMachinesApi.test.ts`

### 测试数量

18 条：domainApi 14 + stateMachinesApi 4。

### 可复现 curl

```powershell
$H = 'x-nexus-local-token: <TOKEN>'

# 建目标（需要先打开项目，把 <PROJECT_ID> 换成 /projects/open 返回值）
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"projectId":"<PROJECT_ID>","prompt":"重构 SSE 流式协议并补齐断网重连回归测试","divisionMode":"auto","providerId":"codex","model":"gpt-5.3-codex"}' `
  http://127.0.0.1:4393/api/v1/goals

# 接受拆分（<GOAL_ID> / <SUGGESTION_ID> 来自上一步）
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"decision":"accept","suggestionId":"<SUGGESTION_ID>"}' `
  http://127.0.0.1:4393/api/v1/goals/<GOAL_ID>/split

# 任务状态动作：cancel / retry / accept（If-Match 或 body.expectedVersion 二选一）
curl.exe -s -X PATCH -H "content-type: application/json" -H $H -H "if-match: 1" `
  -d '{"action":"cancel"}' `
  http://127.0.0.1:4393/api/v1/tasks/<TASK_ID>/state

# 创建审批单（审批只能由 USER 创建）
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"title":"发布审批","type":"敏感发布","actionSummary":"合并到 main","commitHash":"a1b2c3d","taskId":"<TASK_ID>"}' `
  http://127.0.0.1:4393/api/v1/approvals

# 批准
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"decision":"已批准","expectedVersion":1,"commitHash":"a1b2c3d"}' `
  http://127.0.0.1:4393/api/v1/approvals/<APPROVAL_ID>/decision

# 驳回 -> 重新提交（decision=驳回 且必须带 comment）
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"decision":"驳回","comment":"缺少回滚方案","expectedVersion":1}' `
  http://127.0.0.1:4393/api/v1/approvals/<APPROVAL_ID>/decision
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"expectedVersion":2,"actionSummary":"合并到 main，附回滚方案","commitHash":"b2c3d4e"}' `
  http://127.0.0.1:4393/api/v1/approvals/<APPROVAL_ID>/resubmit

# 历史版本
curl.exe -s -H $H http://127.0.0.1:4393/api/v1/approvals/<APPROVAL_ID>
```

### 实现状态

- Goal：创建、自动规则分类、拆分建议、接受/继续独立、拆分决策幂等与相反决策 `40003`：已实现。
- Task：集中状态机、乐观锁、状态事件、同目标状态幂等：已实现。
- Approval：批准/拒绝/驳回、驳回后重新提交、revision 递增、历史快照、终态保护、Commit SHA 校验：已实现。
- 非法状态转换：统一返回 `40003 INVALID_STATE_TRANSITION`（HTTP 409），不是 `40002`。
- `40002` 仅用于参数校验失败，例如缺 `expectedVersion`、缺驳回意见、非法枚举值。
- 审批 actor：仅 USER；AGENT/SYSTEM 在 service 层被拒绝，已有测试。
- ~~Goal 的 `threadStatus`（running / pending_approval / idle）自动转换：未实现~~。按 `rc-mainline@3f99517`，`server/services/goalProjector.ts:12-57` 已由运行/审批/任务状态自动投影，并有 `server/test/goalProjector.test.ts` 覆盖。

---

## 五、M3：运行、存证、预算、并发、密钥与适配器

### 改动文件

- `server/services/runService.ts`
- `server/services/slotService.ts`
- `server/services/budgetService.ts`
- `server/services/evidenceService.ts`
- `server/services/catalogService.ts`
- `server/services/secretStore.ts`
- `server/services/settingsService.ts`
- `server/agents/types.ts`
- `server/agents/fakeAgentAdapter.ts`
- `server/agents/runEventValidator.ts`
- `server/routes/m3Routes.ts`
- `server/db/migrations/003_evidence_runs_providers_budget.sql`
- `server/test/m3Api.test.ts`
- `server/test/units.test.ts`
- `server/test/realModeHonesty.test.ts`

### 测试数量

33 条：m3Api 20 + units 9 + realModeHonesty 4。

### 可复现 curl

> 运行接口只有在 `NEXUS_ADAPTER=fake` 时可用；real 默认 `NEXUS_ADAPTER=none`，`POST /api/v1/runs` 走任务级派发前置校验并返回 `42210`，首个 reason 为 `agent_unavailable`。

```powershell
$H = 'x-nexus-local-token: <TOKEN>'

# 预算：未设置 -> 10 元
curl.exe -s -H $H http://127.0.0.1:4393/api/v1/budget
curl.exe -s -X PUT -H "content-type: application/json" -H $H `
  -d '{"dailyBudgetRmb":10}' `
  http://127.0.0.1:4393/api/v1/budget

# 启动运行（Fake）
curl.exe -s -X POST -H "content-type: application/json" -H $H `
  -d '{"taskId":"<TASK_ID>","commit":"a1b2c3d"}' `
  http://127.0.0.1:4393/api/v1/runs

# 查询运行（含事件/诊断/产物）
curl.exe -s -H $H http://127.0.0.1:4393/api/v1/runs/<RUN_ID>

# 查询本次运行的存证
curl.exe -s -H $H "http://127.0.0.1:4393/api/v1/evidence?runId=<RUN_ID>"

# 核验（必须 note + confirm:true）
curl.exe -s -X PATCH -H "content-type: application/json" -H $H `
  -d '{"status":"已核验","note":"哈希一致","confirm":true,"expectedVersion":1}' `
  http://127.0.0.1:4393/api/v1/evidence/<EVIDENCE_ID>/verify

# 自定义模型来源（Key 只存后端，响应只返回 hasKey / apiKeyLast4）
curl.exe -s -X POST -H "content-type: application/json" -H $H -H "idempotency-key: vendor-001" `
  -d '{"name":"Kimi","protocol":"openai","baseUrl":"https://api.example.invalid/v1","apiKey":"<KEY>","models":["kimi-k2"]}' `
  http://127.0.0.1:4393/api/v1/model-providers
```

### 实现状态

- FakeAgentAdapter、事件序号校验、唯一结束事件、非 0 退出码不算成功：已实现。
- 并发槽位上限读取 `worktreeMaxParallel`（默认 4）、优先级、排队、取消、排队超时：已实现；`runQueueTimeoutMs` 已接入 `settingsService`，未设置不超时。
- 存证 SHA-256 服务端计算、核验二次确认、`verifiedBy/verifiedAt/note`、终态与不可物理删除：已实现。
- API Key AES-256-GCM 加密、只返回 `hasKey/apiKeyLast4`、SSE/状态事件/日志脱敏：已实现；有综合扫描测试。
- 预算 80% 预警 / 100% 硬停 / `null` 不拦截：已实现；拦截创建目标、创建任务、接受拆分、启动运行。
- real 模型来源不返回演示账号/登录态/固定端口/演示厂商：已实现；订阅来源 `models` 仍是静态目录，前端标注“未验证模型名”。
- ~~真实 Agent 适配器、worktree、Job Object、运行超时：未实现~~。按 `rc-mainline@3f99517` 复核：Codex / Claude 适配器、worktree 生命周期、procguard Job 树与运行超时跟踪器均已有实现；仍缺 `NEXUS_ADAPTER=auto` 自动选择、真实 CLI 的原生续接实测，以及按 chat/coding/long 选择超时档（当前固定 `coding`）。详见第九节。
- 预算实际用量累计（网关 token + 价格表）：运行事件侧已接入（BE-327，2026-12-01：`runService.emitUsage` 调 `usageService.recordUsage()`，并累加 `runs` 汇总列）；网关侧 token 采集与真实价格表仍未接入，内置 6 条价格为占位值。

---

## 六、M4：SSE 与前端 real 接入

### 改动文件

- `server/events/eventHub.ts`
- `server/routes/streamRoutes.ts`
- `server/db/migrations/004_sse_log.sql`
- `server/app.ts`（挂载 SSE、bootstrap、启动清理）
- `server.ts`（shutdown 停止清理定时器）
- `src/services/realDataApi.ts`
- `src/services/realDataApi.test.ts`
- `src/context/PlatformContext.tsx`
- `src/components/layout/ProjectTopBar.tsx`
- `src/components/modules/SettingsModule.tsx`
- `src/components/modules/CustomModelSourcesPanel.tsx`
- `e2e/smoke.spec.ts`
- `playwright.config.ts`
- `server/test/streamApi.test.ts`

### 测试数量

13 条：streamApi 7 + realDataApi 6；另有 1 条 e2e。

### 可复现 curl

```powershell
$H = 'x-nexus-local-token: <TOKEN>'

# 实时事件流（--max-time 防止一直挂住；-N 关闭缓冲）
curl.exe -s -N --max-time 3 -H $H http://127.0.0.1:4393/api/v1/stream

# 断点续传：只补发 id > 1 的事件
curl.exe -s -N --max-time 3 -H $H -H "last-event-id: 1" `
  http://127.0.0.1:4393/api/v1/stream

# 目标过滤流
curl.exe -s -N --max-time 3 -H $H `
  http://127.0.0.1:4393/api/v1/conversations/<GOAL_ID>/stream
```

`40903 REVISION_GAP` 的可复现方式在测试中：`server/test/streamApi.test.ts` 把 `sse_log` 最早 3 条时间改成 2000 年、调用 `pruneDisk()`，再用 `last-event-id: 1` 请求，断言 HTTP 409 + `code: 40903` + `latestRevision`。

### 实现状态

- SSE ready、心跳（`event: heartbeat`，不带 id，默认 15 秒）、实时事件 revision 单调递增：已实现。
- `Last-Event-ID` 内存续传、磁盘重放、超出窗口 40903：已实现。
- 目标过滤流、缺 token 401、非法 Last-Event-ID 400、事务回滚事件不推送：已实现。
- 磁盘 `sse_log` 7 天读取窗口、`pruneDisk()`、启动时清理一次 + 每小时定时清理（`unref()`）：已实现。
- 前端 real 接入：项目、目标、任务、审批、存证、预算、模型来源、执行者；其余见第八节。
- SSE 客户端重连退避与最大重试次数：已实现。`src/services/sseClient.ts` 采用 1→2→5→10→30 秒退避且不限次数；`src/services/sseClient.test.ts:46` 覆盖退避，`:82` 覆盖 `Last-Event-ID`，`:124` 覆盖 `40903` 后刷新快照。

---

## 七、自检结果（2026-11-25 复核）

### 1. 状态机

**结论：Task / Approval / Evidence 的合法与非法转换已补齐测试；Run 有创建、排队、运行、完成、终止与中断续接路径；Goal threadStatus 已由投影器自动推进。**

- Task 9 条合法边全部成功且版本递增；11 条非法边全部 `409 + 40003`：`server/test/stateMachinesApi.test.ts`。
- Approval `待审批 → 已拒绝`、`已拒绝` 终态再决策/再提交 `40003`：同文件。
- Approval 驳回 → 重新提交保留历史版本：`server/test/domainApi.test.ts` 的“approvals：驳回 → 已驳回 → 发起人重新提交（复用原单、revision+1、保留历史）”。
- Evidence 6 条未覆盖合法转换：`server/test/m3Api.test.ts` 的“evidence：补齐 6 条合法转换”。
- Run：`server/services/runService.ts` 负责排队、运行、完成、终止与中断续接；测试覆盖 Fake 完整跑通、乱序/重复结束/未知事件、非 0 退出码、缺结束事件、排队取消、已结束再终止 `40003`。待人工干预与运行中 steer 已由审批/会话链路覆盖；暂停/继续按 PRD FR-RUN-08 与 S-06 明确不属于 MVP，real 模式应隐藏该控件。
- Goal：创建、拆分、拆分决策状态机已实现；`threadStatus` 由 `server/services/goalProjector.ts:12-57` 自动转换，`server/test/goalProjector.test.ts` 覆盖 running / pending_approval / idle。
- 非法转换统一 `40003`（HTTP 409），`40002` 仅参数校验；与 OQ C-01 一致。

### 2. 乐观锁与幂等

**检查 `expectedVersion` 的接口：**

- Task 状态 PATCH、Approval decision/resubmit、Evidence verify、Executor PATCH；均支持 `If-Match` 或 body `expectedVersion`。
- 未检查版本：Goal 创建/拆分、Task 创建、Approval 创建、Evidence 创建、Run 创建/终止、Budget PUT、Settings。

**支持幂等键的接口：**

- `POST /goals`、`POST /tasks`、`POST /approvals`、`POST /evidence`、`POST /executors`、`POST /model-providers`。
- 同 Key 同请求体返回首次结果；同 Key 不同请求体返回 `40901`。goals/tasks/approvals/evidence/executors 均有专门测试。
- `POST /model-providers` 的幂等摘要刻意去掉 `apiKey`，避免把 Key 写入幂等记录；只改 Key 会被视为同一请求并重放首次响应。

### 3. 审批权限

**结论：Agent / System 不能批准，已有测试。**

- 审批创建/决策/重新提交仅 USER：`server/services/domainService.ts`。
- AGENT / SYSTEM 直接调用 service 创建、决策、重新提交均返回 `40300`：`server/test/stateMachinesApi.test.ts`。
- 任务执行者不能审批自己的任务：`server/test/domainApi.test.ts`。
- HTTP 路由一律传 `LOCAL_USER`，请求体不能声明 AGENT/SYSTEM。

### 4. 预算

**结论：80% / 100% / null 与 DOMAIN_MODEL §7 一致；实际用量累计已接入运行事件侧（BE-327），网关侧采集仍未接入。**

- 阈值：`server/services/budgetService.ts`；`null / <=0 / 非有限数` 返回 `unset`，不告警不暂停。
- 100% 拦截创建目标、接受拆分并创建任务、创建任务、启动运行，返回 `40904`。
- 测试：`server/test/units.test.ts` 覆盖 null / 80% / 100% / 本机时区切日；`server/test/m3Api.test.ts` 覆盖未设置不拦截、80% 预警不拦截、100% 拦截、修改预算解除。
- real 与 demo 前端顶栏/设置页均经 apiBacked 读取 `GET /api/v1/budget`，`null` 显示“未设置预算”；demo 不再使用本地 `18.4/null`。
- 已实现（BE-327，2026-12-01）：运行事件（`run.usage`）经 `emitUsage` 写入 `usage_records` 并累加 `runs` 的 `input_tokens/output_tokens/cost_rmb/usage_source`；仍未接入：网关 token 采集、真实价格表（内置价为占位值）。`POST /api/v1/conversations/:id/messages` 已调用 `budget.assertNotPaused('发送消息')`，`RunService.steer()` 内亦检查预算；独立 `POST /api/v1/runs/:id/steer` 已由 RF-1（`eec2af1`）落地，路由先检查预算、落库用户消息，再调用 `RunService.steer()`（`server/routes/m3Routes.ts:415-428`、`server/services/runService.ts:1422-1423`）。

### 5. 密钥

**结论：`apiKey` 不出现在响应、日志、SSE、幂等记录或数据库明文里。**

- 响应只返回 `hasKey` / `apiKeyLast4`；AES-256-GCM 密文写入 `provider_secrets`。
- 综合测试扫描创建/重放/校验失败响应、`/model-providers`、`/bootstrap`、SSE 事件、捕获的 `console.log/warn/error`、`idempotency_keys`、`provider_secrets` 与数据库文件原始字节：`server/test/m3Api.test.ts` 的“model-providers：API Key 只存后端，任何响应、日志、SSE、幂等记录、数据库明文里都不出现”。
- 安全边界：`secret.key` 与数据库同目录，只防数据库文件单独泄露，不是 Windows DPAPI。

### 6. real 模式演示数据

**结论：主领域没有回落到演示数据；legacy Gemini SDK/路由与模型来源演示字段已移除，demo 与 real 共用同一套接口。**

- 两种模式共用同一个 bootstrap 构造，全部从 DB 与服务层读取：demo 是内存 SQLite + 种子，real 是磁盘库；`workflows` / `agents` 固定空数组（`server/app.ts:260-297`，`:278-279`）。
- RF-2（`a3efecd`）：demo 挂载真实会话与收件箱路由并补齐种子，与 real 走同一代码路径（`server/app.ts:332-341`、`server/db/demoSeed.ts`）；旧 `server/routes/demoLegacyRoutes.ts` 已整份删除。
- legacy Gemini SDK 与 `/api/gemini/*` 路由已随 BE-510a（M1-6 `06577b5`）移除，不再挂载 `42201` 兜底：`server/app.ts`；`package.json`。
- real `GET /api/v1/model-providers` 不返回演示账号、`loggedIn:true`、`64288`、演示厂商：`server/test/realModeHonesty.test.ts`。
- real 前端 `sendMessage` 只追加用户消息，不生成伪造助手回复；demo 追加“对话后端未接入”系统提示。
- 仍非真实：订阅来源的 `models` 来自静态目录，前端标注“未验证模型名”；真实模型网关/登录态未接入。
- 前端仍使用 demo 数据的页面见第八节。

### 7. SSE

**结论：心跳、Last-Event-ID 续传、40903、7 天保留与定时清理都有测试。**

- 心跳：`server/routes/streamRoutes.ts`；测试 `server/test/streamApi.test.ts`。
- 内存续传、磁盘重放、超出 7 天 40903：同文件。
- 目标过滤、401、非法 Last-Event-ID 400、事务回滚不推送：同文件。
- `pruneDisk()` 启动清理一次 + 每小时定时清理 + `unref()`：`server/events/eventHub.ts:157-163`；测试 `server/test/streamApi.test.ts:138-184`。
- 已实现：客户端重连退避为 1→2→5→10→30 秒且不限次数，自动携带 `Last-Event-ID`，收到 `40903` 后刷新快照（`src/services/sseClient.ts`；`src/services/sseClient.test.ts:46,82,124`）。

### 8. 并发槽位

**结论：上限 4、排队、取消、优先级、超时均有测试；运行队列超时已接线。**

- 默认上限 4、第 5 个排队：`server/test/m3Api.test.ts:189-204`。
- 优先级/排队/同优先级先到先得、取消、槽位超时、上限实时调整：`server/test/units.test.ts`。
- 运行集成：上限 2 时第 3 个排队、排队中终止、已结束再终止 `40003`：`server/test/m3Api.test.ts:167-187`。
- `runQueueTimeoutMs` 读取 `settingsService`，未设置不超时：`server/app.ts:251`、`server/services/runService.ts:214,764`、`server/test/m3Api.test.ts:206-223`。
- 已实现全局运行槽位（`SlotService` 上限来自 `settingsService.worktreeMaxParallel`，真实与 Fake 运行共用）；未实现的是按 worktree/进程单独计量的资源配额，不是“槽位只包住 Fake 运行”。

### 9. FakeAgentAdapter

**结论：real 模式默认禁用；事件序号、唯一结束事件、非 0 退出码不算成功均有测试。**

- real 默认 `NEXUS_ADAPTER=none`；只有 `fake` 注入适配器：`server/config.ts:108`、`server/app.ts:300-303`。
- real 默认启动运行返回 `42210` / `agent_unavailable`：`server/test/m3Api.test.ts`。
- 事件校验：`server/agents/runEventValidator.ts`；单元与集成测试覆盖乱序、重复结束、未知事件、非 0 退出码、缺结束事件。
- Fake 确定性、只能启动一次、不支持 steer：`server/test/units.test.ts`。

### 10. 迁移

**结论：重复执行与中途失败安全，两种驱动都有测试。**

- 每个迁移独立事务、失败整体回滚、已执行跳过、校验和被改动/未知迁移报错：`server/db/migrate.ts`。
- 测试：`server/test/migrate.test.ts` 在 `better-sqlite3` 与 `node:sqlite` 下验证重复执行、失败回滚、校验和/未知迁移；另验证状态事件只追加、序号唯一、项目不能物理删除、payload 脱敏。

---

## 八、仍使用 demo 数据的前端页面

real 模式已接入：项目、目标、任务、审批、存证、预算、模型来源（含自定义厂商）、执行者、运行页、收件箱通知、变更与合并、设置页执行者检测/价格/worktree/网关状态与启停。以下仍为本地/演示数据：

| 页面/区域 | 现状 | 证据 |
| :--- | :--- | :--- |
| 运行页 `RunsModule` | demo 仍用 `INITIAL_RUNS`；real 已接列表/详情/步骤/原始事件/只读日志/终止/排队/步骤保存为存证（FE-04a、BE-503b）；运行页 steer 已由 RF-1 接 `POST /runs/:id/steer` 并按 `steerCapability` 门禁，发起新运行仍禁用；暂停/继续属于 MVP 范围外，RC1-A 已交付 real 下隐藏暂停控件（`e2e/real-mode-text.spec.ts:89,178`） | `src/stores/runsStore.ts:538-570`；`src/services/api/runsApi.ts:221-223`；`src/components/modules/RunsModule.tsx:209-220`；`docs/FRONTEND_MOCK_GAPS.md` §5 |
| 编排页 `WorkflowsModule` | `INITIAL_WORKFLOWS`；新建/发布/试运行本地模拟 | `src/data/initialData.ts:1183-1191`；`src/stores/runsStore.ts:154-156`；`docs/FRONTEND_MOCK_GAPS.md` §6 |
| 智能体模块 | `INITIAL_AGENTS`；能力/模型配置为演示目录 | `src/stores/settingsStore.ts:206`；`src/data/initialData.ts:1363` |
| 收件箱通知 | ~~审批已 real；通知后端已落库（BE-507a），但前端 `notifications` 仍是 `INITIAL_NOTIFICATIONS`~~ FE-06a（M1-3，`b20845d`）已接通知列表/read-all 与收件箱 real 数据；RF-3（`7217dbb`）把收件箱改为 `apiBacked` 驱动，demo 也经 `apiBackedStores.inboxStore` 走 API 并订阅 SSE | `src/stores/inboxStore.ts:139-225`；`src/stores/platformStores.ts:40-55,185-205`；`src/context/PlatformContext.tsx:80-120`；`server/services/notificationService.ts` |
| 设置-预授权/工作树/好友/归档/钩子 | 预授权/好友/归档/钩子仍为组件内 `useState`；~~工作树为本地状态~~ FE-08a 已接 worktree 列表/清理/`40920` | `src/components/modules/SettingsExtendedPanels.tsx`；`src/services/api/worktreesApi.ts` |
| 设置-模型编排/顾问 | 本地 `modelOrchestration` 状态，未落后端 | `src/stores/settingsStore.ts:205,537-542` |
| 空间/私信 | `INITIAL_SPACE_CHANNELS` / `INITIAL_DM_THREADS` | `src/components/modules/ChatModule.tsx:151-152` |
| 对话消息发送/工具卡片/推理摘要/侧边聊天 | real 与 demo 均经 `apiBacked` 的 `POST /api/v1/conversations/:id/messages` 追加用户消息，不生成助手回复；`/api/gemini` 调用已移除（BE-510a），AI 会话后端仍未接入；工具卡片/推理摘要仍为本地演示 | `src/stores/platformStores.ts:39-46`；`src/stores/goalsStore.ts:339-346,376-392`；`src/services/api/conversationsApi.ts:120`；`docs/FRONTEND_MOCK_GAPS.md` §2.2 |
| 任务交付物/提交/日志 | real 任务列表来自 bootstrap 快照；详情、提交、交付物分页、运行日志与状态动作已由 FE-02（M1-6 `da3f044`）接入；依赖图仅基础分层，拓扑布局与 real 新建任务仍待接 | `src/components/modules/TasksPanelViews.tsx`；`src/services/api/tasksApi.ts`；`docs/FRONTEND_MOCK_GAPS.md` §3 |
| 存证截屏/补登/删除 | 列表与核验已 real；截屏占位、补登/删除仍有本地路径 | `docs/FRONTEND_MOCK_GAPS.md` §4 |
| 项目最近列表/分支刷新 | 项目列表/打开已 real；最近项目在 `localStorage`，分支/Commit 不自动刷新 | `src/utils/workbenchHelpers.ts:425-449`；`src/stores/goalsStore.ts:151-158`；`docs/FRONTEND_MOCK_GAPS.md` §1 |
| 右侧面板子智能体/变更/终端/新标签搜索 | 子智能体在 demo/real 均因 `goalsApiBacked` 为空，仅源码守卫；终端日志走 API；变更 true-real 走 changes/merge API，demo 仍按 `isRealDataMode` 使用演示筛选/撤销；新标签搜索仍本地派生 | `src/components/modules/ChatModule.tsx:360-369`；`src/utils/sidebarHelpers.ts:1352-1361`；`src/components/modules/RightPanelTabViews.tsx:622-733`；`src/services/api/changesApi.ts` |

---

## 九、未实现项清单

> 2026-12-12 按 `rc-mainline@3f99517` 逐条复核。状态只使用四类：**已实现**、**部分实现**、**真实未实现**、**MVP 不做**。本节只描述该基线，其他分支的后续改动不在本单范围内。

本轮指定项的直接证据：

- `server/app.ts:331-350` 已在 real 段注册真实 `GatewayManager` 与 `createGatewayRouter({ gateway, catalog })`；启动时校验资源，失败日志为 `gateway=unavailable:<code>`（当前 `MANIFEST_EMPTY`），`GET /gateway` 返回 `reasonCode`，启停失败返回 422 / `42201`。demo 段不挂载网关路由。
- `server/app.ts:274-275` 的 real bootstrap 中 `workflows` 与 `agents` 均为空数组；`server/app.ts:323` 的 `createAgentRouter` 只注册 `GET /api/v1/agents/detect` 与 `GET /api/v1/agents/:id/capabilities`（`server/routes/agentRoutes.ts:75-132`），不存在 `GET /api/v1/agents`、`POST /api/v1/agents` 等智能体 CRUD。
- `server/services/runService.ts:37` 的 `TIMEOUT_CLASS` 固定为 `coding`；`RunTimeoutTracker` 已实际执行，但 goals/tasks 尚无 `timeout_class` 字段，不能按 chat/coding/long 动态选档。该能力**待决：需产品定义**，5 个子问题见第 4 项与 OQ-03。
- `server/services/runService.ts:1374-1392` 的 `terminate()` 先把运行落为「已终止 / cancelled」终态并作废挂起审批，再对 `activeSessions` 中的活动会话执行 `stop('user', 5000)`：先协议中断，超时后按 `graceMs` 强杀进程树。`createSession` 窗口内终止只 stop 新会话，不写 `run.started`，也不产生第二终态。终止的 HTTP 入口是 `POST /api/v1/runs/:id/terminate`（`server/routes/m3Routes.ts:355`）；`PATCH /api/v1/runs/:id/state` 属于 **MVP 不做（暂停/恢复已暂缓，`docs/PRD.md:108`、`:323`、`:533`、`:548`）**，不是遗漏接口。

| # | 项目 | 2026-12-12 结论 | 证据 / 仍缺什么 |
| :---: | :--- | :--- | :--- |
| 1 | 真实 Agent 适配器 | 部分实现 | Codex / Claude 适配器、协议解析、能力门禁与显式 `codex-cli` / `claude-code` 工厂已存在（`server/agents/adapterFactory.ts:30-61`）；real 默认 `none`，`auto` 仍是占位（`server/config.ts:108-112`）。仍缺真实 CLI 的完整产品旅程与原生续接实测，见 AC-29。 |
| 2 | Worktree 生命周期 | 已实现 | `server/worktree/worktreeService.ts`、`server/routes/worktreeRoutes.ts`；创建/复用/脏工作区与未合并提交 `40920`/清理/启动恢复均有测试（`server/test/worktree.test.ts:237` 起）。 |
| 3 | Windows 进程树终止 / Job Object | 已实现 | `server/process/processManager.ts` 经 `tools/procguard` 建立 Job；Codex / Claude 的 `stop()` 走协议中断与 procguard 强杀兜底（`server/agents/codex/codexAdapter.ts:1481`、`server/agents/claude/claudeAdapter.ts:745`）；`server/test/process.test.ts:214` 起覆盖强杀与 0 残留。 |
| 4 | 运行超时执行 | 待决：需产品定义 | 执行侧已实现：`server/process/timeouts.ts` 提供 chat/coding/long 阈值与暂停扣除，`runService.ts:1116-1123` 已接 `RunTimeoutTracker`。动态选档未实现，`runService.ts:37` 固定 coding；待产品定义 5 个子问题：①来源字段放 Task / Goal / 派发参数；②列名/类型、NOT NULL DEFAULT 与历史回填；③缺省是否 coding、非法值拒绝还是回落；④修改来源值是否不影响已启动运行（runs.timeout_class 快照冻结）；⑤设置页 `runTimeoutsMs` 是否本批接到 tracker。侦察结论见 `_logs/rh-1b-report.log:18-42`。 |
| 5 | 预算用量的网关侧采集 | 部分实现 | 运行事件侧入账与 `runs` 汇总已实现（`server/services/usageService.ts`、`server/test/rb2a-usage-cost-parity.test.ts:115`）；网关 token 采集与真实价格表仍未接。 |
| 6 | 发送消息 / 运行指令拦截 | 已实现 | `POST /api/v1/conversations/:id/messages` 已实现发送消息、运行中 steer 与无能力时下一轮降级（`server/services/conversationService.ts:864-938`），并调用预算门禁 `assertNotPaused('发送消息')`；独立 `POST /api/v1/runs/:id/steer` 已由 RF-1（`eec2af1`）落地，复用 `RunService.steer()`（`server/routes/m3Routes.ts:415-428`）。 |
| 7 | Goal threadStatus 自动转换 | 已实现 | `server/services/goalProjector.ts:12-57` 根据运行/审批/任务状态投影 running / pending_approval / idle，并写状态事件。 |
| 8 | Run 暂停 / 恢复 / 待人工干预 / steer | 部分实现 | 暂停/继续属 **MVP 不做（暂停/恢复已暂缓）**：PRD `:108`、`:323`（FR-RUN-08）、`:533`、`:548`（S-06）明确其不在 MVP，real 模式应隐藏，`PATCH /runs/:id/state` 不实现。运行中 steer 见第 6 条，独立路由为 `POST /api/v1/runs/:id/steer`；中断运行续接已由 `POST /runs/:id/resume` 与 S-13 门禁实现（`server/test/be508b-resume.test.ts:973`）。用户终止使用 `POST /runs/:id/terminate`。 |
| 9 | 真实 AI 拆分 / 派发 | 真实未实现 | `server/orchestrator/splitPlanner.ts` 仍是规则判定，`ruleSource: 'rule'`，`usageMultiplier: null`（`server/test/splitPlanner.test.ts:40`）；没有 AI 拆分器。 |
| 10 | 独立 Change 表 / `change.goal_id` | 已实现 | `changes` 表、快照与 `change.updated` 已落库；合并成功后任务、worktree、changes 状态已更新（`server/services/changeService.ts`、`server/test/be501b-snapshot.test.ts`、`server/test/be502-merge.test.ts`）。 |
| 11 | 真实模型网关 / 登录态 | 部分实现 | RH-1a 已把 real 段接到真实 `GatewayManager`：资源校验、`:0` 动态端口、`gateway.json`、每次拉起生成且只在内存的 Admin Key、运行期 Admin 端点、就绪后待同步重试、`GET /gateway` 的 `reasonCode` 与启停 422/`42201` 均已接线，替身网关测试覆盖（`server/app.ts:331-350`、`server/gateway/magpieManager.ts:556-610,689-719,791-810`、`server/test/rh1a-gatewayWiring.test.ts:181-430`）。仍缺 402b-2 的真实 Magpie 二进制来源/SHA256 登记/生产 ACL 实跑/真实 Magpie 实测，以及登录态探测；当前 `SHA256SUMS` 为空，状态 `MANIFEST_EMPTY`。 |
| 12 | 执行者删除接口 | 已实现 | 软删除与真实前端入口已接线；`server/test/be509-executor-delete.test.ts:57`。 |
| 13 | 模型来源连接测试 | 已实现 | `POST /model-providers/:id/test` 与前端调用已接线；`server/test/be404-gatewayRoutes.test.ts:428` 起覆盖。 |
| 14 | 会话后端 | 部分实现 | 列表/搜索/置顶/归档、消息分页、发送与目标元数据更新已实现（`server/services/conversationService.ts`、`server/routes/conversationRoutes.ts`）；仍不生成助手回复，token 级流式事件尚未接。 |
| 15 | 工作流 / 智能体 / 通知后端 | 部分实现 | 通知已落库并支持查询/read-all（`server/services/notificationService.ts`、`server/test/be507-inbox.test.ts:359`）；工作流没有 CRUD/查询路由，智能体只有 detect/capabilities，real bootstrap 仍返回空数组（`server/app.ts:274-275,323`）。 |
| 16 | 目标上下文 / 子智能体 / 变更 / 回滚 | 部分实现 | `GET /goals/:id/context`、`/subagents`、`/search` 与 changes/revert 已实现；约定是只在 `succeeded` 运行结束自动快照，仍是与「所有运行结束都快照」有待产品确认的差异。 |
| 17 | 运行日志 / 暂停恢复接口 | 部分实现 | `GET /runs`、`/:id/steps`、`/:id/logs`、`/:id/events/:seq`、`POST /:id/resume` 已实现；暂停/状态控制属 MVP 不做。终止端点为 `POST /runs/:id/terminate`。 |
| 18 | 预授权规则与低危自动放行 | 真实未实现 | 只有审批单与类型枚举；规则仍是前端本地设置。 |
| 19 | SSE 客户端重连策略 | 已实现 | `src/services/sseClient.ts` 采用 1→2→5→10→30 秒退避、自动携带 Last-Event-ID，40903 时刷新快照；`src/services/sseClient.test.ts:46` 起覆盖。 |
| 20 | 模型来源 / 执行者分页过滤 | 已实现 | RE-2 C（`e509f85`，合并 `4718787`）：`GET /model-providers` 支持 `kind/enabled/page/pageSize` 并按 `id` 升序；`GET /executors` 支持 `providerId/permission/page/pageSize`，两个接口统一返回 `{items,total,page,pageSize,hasMore}`（`server/routes/m3Routes.ts:47-65,180-242`）。 |
| 21 | 前端 SSE 类型 | 已实现 | RE-2 D（`6e5d6bc`，合并 `4b007f9`）：`STREAM_EVENT_TYPES` 已含 `change.updated`（`src/services/sseClient.ts:14`），前端收到后刷新变更列表。遗留 21-b：`changesStore` 是单例，组件卸载时把 activeTask 置空，同屏有多个变更视图时会互相干扰。 |

---

## 十、与 OQ-01～OQ-14 的不一致/偏离

| 决策 | 状态 | 说明 |
| :--- | :--- | :--- |
| OQ-01 存储与数据目录 | 符合 | 单文件 SQLite、`%LOCALAPPDATA%\NexusAgent`、`NEXUS_DATA_DIR` 覆盖；启动日志与 health 可观测驱动。 |
| OQ-02 Worktree | 符合 | 每任务 worktree、创建/复用、脏改动与未合并提交保护、保留天数、自动/手动清理和启动恢复均已实现；真实产品旅程仍待 AC-06/AC-25 的 UI 级验收。 |
| OQ-03 超时/进程树 | 部分符合 | procguard Job 树、优雅停止后强杀和运行超时跟踪器已实现；`timeout_class` 动态选档**待决：需产品定义**，当前固定 coding，5 个子问题见第九节第 4 项与 OQ-03。 |
| OQ-04 预算 | 部分符合 | 80%/100%/null/本机时区、后端拦截、real 前端读取/保存、运行中发送消息的 `assertNotPaused('发送消息')` 已实现；网关侧 token 采集、真实价格表、项目级预算未实现。 |
| OQ-05 审批策略 | 部分符合 | 高危审批类型、USER-only、自审批禁止已实现；预授权规则、低危自动放行未实现。 |
| OQ-06 存证 | 符合 | 永久保留、服务端 SHA-256、`verifiedBy/verifiedAt/note`、二次确认、禁止物理删除；删除项目只归档（当前没有删除项目接口）。 |
| OQ-07 事件日志 | 符合 | 5 分钟/2048 条内存 + 磁盘 7 天 + 40903 + 启动/每小时清理已实现；客户端 1→2→5→10→30 秒退避、Last-Event-ID 续传和 40903 快照刷新已实现。 |
| OQ-08 多项目并发 | 部分符合 | 全局上限 4 + 排队 + 优先级 + 取消 + 槽位/队列超时已实现，真实运行共用同一槽位；尚未按 worktree/进程单独计量资源配额。 |
| OQ-09 Magpie | 部分符合 | 资源路径与 SHA256 校验已固定（BE-401），RH-1a 已把校验接入 real 启动流程并接真实 `GatewayManager`（替身网关测试）；当前 `SHA256SUMS` 仍为空（`MANIFEST_EMPTY`），真实二进制、生产 ACL 与真实 Magpie 实测待 402b-2 执行，仍无版本矩阵与升级流程。<br>**402b-2 已决（2026-12-15）**：版本固定 v0.1.4651，用官方 release 的 `magpie-cli-windows-amd64.exe`。<br>- exe 不进 git，计划在 `.gitignore` 加 `resources/magpie/*/*.exe`。<br>- 由用户本机下载，用 `Get-FileHash` 核对期望值 `d100a3a5bec1ab5d5978da66193f84d04ee1396f1f2f598df7d2903129445b28`；并用 `docs/MAGPIE_EMBED_SPIKE.md` §16.2 的固定公钥对官方 `SHA256SUMS` 做 ed25519 验签，验签记录写进文档。执行方不下载、不登记哈希。<br>- 仓库内 `SHA256SUMS` 只保留 Windows exe 那一行，从官方清单原样摘出；`server/gateway/magpieVerify.ts:215-223` 要求清单里每个文件都存在，否则报 `FILE_MISSING`，严格校验不改。<br>- `resources/magpie/0.1.4651/README.md` 用 `git mv` 挪到 `resources/magpie/README.md`，并改写其中「用官方 SHA256SUMS 原始字节覆盖」「删除本 README」两句。<br>- 加 `.gitignore` 规则后，干净 checkout 下 `GET /gateway` 会从 `MANIFEST_EMPTY` 变成 `FILE_MISSING`；实现时先 grep 测试和 e2e 里有没有写死 `MANIFEST_EMPTY`。<br>- 允许实跑生产 ACL（`icacls`），范围只限 NexusAgent 测试数据目录，不得涉及 `%USERPROFILE%` 及其祖先目录；不得碰承载对话通道的那个 Magpie，实测一律用新的数据目录和 `:0` 动态端口。<br>- 分两段：**402b-2a 零消耗**（`MAGPIE_ADMIN_KEY`、`:0`、`gateway.json`、`/api/hello`、启停 10 次无残留、ACL 实际生效、NOTICE 第三方许可清单）；**402b-2b** 经网关真实调用模型，预算未批，不安排。「启动时是否自动拉起网关」仍待定，2a 实测后再报给用户。<br>- 402b-2a 降级为「MVP-0 闭环后再做」：只有 CHAT 调研证明闭环必须走网关时才提前。 |
| OQ-10 本地鉴权 | 已接受折中 | 回环 + token + 同源校验；token 同时写入 HTML meta 供前端 header 使用（`server/app.ts:376-377`、`src/services/realDataApi.ts:24-27`），HttpOnly cookie 仍保留；未绑定 OS 用户。2026-11-25 已在 OQ-10 记录“已接受折中”。 |
| OQ-11 Agent 范围 | 部分符合 | 首批 Codex CLI / Claude Code 适配器、协议、能力门禁和 procguard 已实现；real 默认仍为 `none`，`auto` 未实现，真实 CLI 的原生续接与完整旅程仍待资源验收。 |
| OQ-12 Mock 替换节奏 | 部分符合 | real 已接项目/目标/任务/审批/存证/预算/模型来源/执行者/运行页/通知/会话消息/引导完成状态；工作流、智能体 CRUD、引导页登录态检测与部分右侧面板仍为本地数据或未接线。 |
| OQ-13 Goal 建模 | 部分符合 | `goals` 主键为 `conv-*`，tasks/runs/evidence/artifacts/changes 均有 `goal_id`；合并状态更新已由 BE-502 补齐。 |
| OQ-14 驳回语义 | 符合 | `已驳回`、重新提交、revision+1、历史快照、`已拒绝` 终态均已实现并有测试。 |

---

## 十一、本轮发现的问题及处理

| 问题 | 处理 |
| :--- | :--- |
| real `sendMessage` 在非 42201 失败时仍可能生成本地伪造助手回复 | 已修：real 只调用会话消息接口，失败仅提示“消息追加未成功”，不再生成本地伪造助手回复；demo 保持原“对话后端未接入”提示。`src/stores/goalsStore.ts:333-348,370-445` |
| e2e 预算步骤原先通过 API 设置，未验证设置页 UI | 已改：e2e 点击顶栏预算 → 设置页输入/保存 → 返回应用断言顶栏；再清空并断言“未设置预算”。`e2e/smoke.spec.ts:43-70` |
| real 模型来源订阅 `models` 仍来自静态目录 | 未改行为：前端明确标注“未验证模型名”；是否在 API 层置空需产品确认。已列入第九节第 11 项。 |
| 执行者删除无后端接口 | 已实现：`DELETE /api/v1/executors/:id` 软删除与前端入口已接线（第九节第 12 项）；本节保留为历史问题记录。 |
| `GET /model-providers` / `GET /executors` 忽略分页过滤 | 已修：两个接口均支持过滤与分页并返回分页对象（第九节第 20 项；RE-2 C `e509f85`）。 |
| `BACKEND_API_CONTRACT.md` 多处仍把已实现接口标为“待实现/只回显” | 已修：同步目标域、任务、审批、存证、执行者、SSE、健康接口与 §17 状态。 |
| `docs/DOMAIN_MODEL.md` §2.12/2.13/§7 仍写 demo 固定值与“待定” | 已修：补 real 可空字段、未验证语义、预算来源与 OQ-04 决策。 |
| `node:sqlite` 返回无原型行对象，严格 deepEqual 失败 | 上一轮已修：比较前展开普通对象；两种驱动均通过。 |
| e2e 首次失败：Playwright Chromium 未安装 | 上一轮已安装 `npx playwright install chromium`；本轮直接通过，不是代码缺陷。 |

---

## 十二、e2e 结果

`npm run test:e2e` 最终结果：

```text
Running 1 test using 1 worker
ok 1 e2e\smoke.spec.ts:23:1 › real 模式冒烟：建目标（界面）→ 审批退回修改 / 重新提交 / 批准（界面）→ 存证核验（界面）
1 passed (5.1s)
```

e2e 使用 production build、`NEXUS_DATA_MODE=real`、`NEXUS_FS_MODE=real`、`NEXUS_ADAPTER=fake`、临时数据目录；覆盖界面建目标、设置/清除预算并观察顶栏、审批驳回/重新提交/批准、存证核验，以及审批 revision/history 断言。

---

## 十三、2026-12-09 批次：BE-401 / BE-501 / BE-504

| 项 | 结果 |
| :--- | :--- |
| 合入方式 | `merge/be-401-504-501` 以 `--ff-only` 合入 main，HEAD `fdbce1c` |
| BE-401 | 401a 已完成（`feat/be-401-magpie-verify` @ `94644ed`）：资源固定 + SHA256 校验，篡改/缺失/缺登记/多余文件均判定失败（4 文件）；401b 已由 RH-1a（`2854576`，合并 `83f1e7a`）接入 real 启动流程 |
| BE-501 | 501a 已完成（`feat/be-501-change-service` @ `3586c71`）：读接口、文件级 diff、折叠/二进制、index.lock 独立报错、临时索引撤销（3 文件）；501b 未开始：运行结束快照、changes 表写入、change.updated 事件、路由注册（2026-12-10 更新：501b 已在 M1-1 合入，见第十五节） |
| BE-504 | 504a 已完成（`feat/be-504-conversation-service` @ `92c60d6`）：列表搜索/置顶/归档、seq 游标分页、白名单元数据更新（3 文件）；504b 当时未开始：卡片消息写入、POST messages real、PATCH /goals/:id、路由注册（2026-12-11 已由 M1-3 完成，见第十七节） |
| 验证 | `npm ci`、`npm run lint`、`npm test` 通过（496 tests / 489 pass / 0 fail / 7 skipped）；build、e2e、procguard、doctor、dev:fake 均已独立复验 |

**未接线与遗留（非阻断）**

- `changeRoutes` / `conversationRoutes` 未在 `server/app.ts` 注册，生产端点仍 404；本批只交付 service 与 router。（2026-12-10 更新：`changeRoutes` 已在 M1-1 注册）
- ~~`verifyMagpieResources()` 无生产调用方~~ RH-1a 已由 `GatewayManager.inspectInstallation()` 在 real 段调用；当前资源为空，启动日志为 `gateway=unavailable:MANIFEST_EMPTY`。
- BE-501：~~运行结束快照、`changes` 表写入、`change.updated` 事件未接~~（2026-12-10 更新：501b 已在 M1-1 合入，见第十五节）；BE-502 合并状态更新未做；`revert-incomplete` 在 `update-ref` 之后抛出前未同步 worktree 状态；`assertSafeRelativePath` 不做 Windows 反斜杠归一化。
- BE-504：`listGoals` 每行调用一次 `goalTaskIds`（N+1），后续改为一次 `IN` 查询。（2026-12-11 已由 504b 改为一次 IN，见第十七节）
- AC-06/07 核查结论（2026-12-09）：fixme 理由已过时；后端已齐、前端未接（结论 C）；BE-325 不分段；分支名出口和排位实时性两项待定。
- `vite.config.ts:24` 使用 `__dirname`，Vite 提示未来 native config loader 不支持，应改为 `import.meta.dirname`。
- `.git\` 下 5 个 `index.lock.stale-*` 与 `objects\maintenance.lock`（11-30）已于 2026-12-09 清理。
- `npm ci` 报告 3 个依赖漏洞（1 moderate / 1 high / 1 critical），属既有依赖，待单独评估。

---

## 十四、2026-12-09 第二批：BE-333a / FE-09 / FE-10

| 项 | 结果 |
| :--- | :--- |
| 合入方式 | `merge/be-333-fe-09-fe-10` 以 `--ff-only` 合入 main，HEAD `2891264`；三个源分支 `feat/be-dispatch-branch-queue-sse` @ `7cead70`、`feat/fe-09-workflow-preview` @ `5a1b4ce`、`feat/fe-10-real-hide` @ `8d598de`；BE-333b 随后以 `merge/be-333b` 快进合入 main `1cdbef1`；BE-310c（分支 `feat/be-310b-job-members`，历史上误称 310b）随后以 `merge/be-310b` 合入 main `4ab766c`；VR-212 脚本随后以 `merge/vr212-product-procguard` 合入 main `7d725b7`；S1 随后以 `merge/s1-codex-gate` 合入 main `1d95fc1`；S1-tail 随后以 `merge/s1-tail` 合入 main `37e2ccb`（源 `feat/s1-tail` @ `9efcfce`） |
| BE-333a | ✅ 已完成（`7cead70`）：`DispatchResult` / `DispatchRunItem.branch`（string \| null）；`run.queued` / `run.updated` payload 带 `queuePosition`；`run.started` payload 带 `branch`；SlotService 五种队列变化（入队、放行、cancel、promote、超时移除）都有回调。333b ✅ 已完成（`1cdbef1`）：按 OQ-07 维持「事件只通知、不带业务数据」，`RunDto` 增加 queuePosition/branch 计算字段，bootstrap 返回活跃 runs，requeue 补发 `run.queued`，前端 `STREAM_EVENT_TYPES` 加 `run.updated` |
| FE-09 | ✅ 已完成（`a6facf1`、`5a1b4ce`）：real 模式预览横幅、禁用单步调试与试运行入口、去除“仿真”文案、编排页 AC-27；`?dev=1` 例外：real + `?dev=1` 下运行入口仍可用 |
| FE-10 | 10a 已完成（`8d598de`）：real 模式隐藏 Gemini 兜底、侧边聊天、仿真入口、暂停/继续、设置里无关分区，资料页演示统计、存证「演示」角标、开发者开关不再显示，短文案替换完成；走查 H4：基线 5 处（AuthModal:904、SpaceAndCodexModals:515、AgentsModule:1623/1714、SettingsModule:2299），4 处已改成短说法，SettingsModule:2303 保留；派发卡（RouterDispatchCard）当前没有这句完整口径，随 FE-03 S-10 摘要行处理。10b 已交付并合入（2026-12-10，子单 a1、a2a–a2e、a3、a4、b；集成合并提交 `5273016`）：real 下删除 / 批量清理入口隐藏，不物理删除（AC-19）；撤销 / 停止隐藏；检查更新、检测登录态、2FA、API key 复制改为禁用或「未接入」，由 e2e 矩阵 `e2e/real-mode-interactions.spec.ts` 覆盖。无 content 时下载按钮禁用：real 不可达，仅源码守卫（`POST /api/v1/evidence` 的 content 必填）。e2e 现有 3 个 webServer（4317 real / 4318 demo / 4319 real-interactions；端口可用 `E2E_INTERACT_PORT` 覆盖），CI 需要放行这 3 个端口。后续项：需后端接口的撤销、停止、刷新、清空记忆、2FA、检查更新、登录态检测、API key。按 `rc-mainline@3f99517` 复核：real 模式仍渲染禁用的「暂停 · 未接入 / 继续 · 未接入」按钮（`src/components/modules/RunsPanelViews.tsx:186-205,807-823`），10a 的“real 已隐藏暂停/继续”结论与基线不符；该缺口由 RC1-A 处理，本单不记其交付结果。 |
| S1 | 部分解除（`1d95fc1`）：Codex `processTreeKill = verified`，只读 + 命令任务放开；可写 / 需审批仍返回 `42230`（缺 `worktreeCompatible`，待 VR-210 托管 unelevated 验证）；预算文件改到 `%LOCALAPPDATA%` 且缺失时 fail-closed；脚本输出改为独立证据文件 |
| S1-tail | ✅ 已完成（`37e2ccb`，源 `9efcfce`）：预算文件只认 `%LOCALAPPDATA%`，未设置或为相对路径时直接 fail-closed（不再回退 `%TEMP%`），vr211/vr212 托管目录同步；损坏文件与带 BOM 文件处理，`server/test/p2bBudget.test.ts` T1–T7；`capabilities.json` 的 `generatedAt` 对齐 `f69ccec`（`2026-12-09T20:25:31+08:00`）；`errors.ts` 注释按现场更正；P2 `assertAllDead` 改为有界轮询并输出 `[CIM-DIAG]` 诊断 |
| 验证 | `npm ci`、`npm run lint`、`npm test` 通过（507 tests / 500 pass / 0 fail / 7 skipped，默认驱动与 node:sqlite 两种驱动结果相同）；build、e2e（16 tests / 13 passed / 3 skipped）、procguard（17 tests / 0 failed）、doctor、dev:fake（首页、`/api/health`、`/api/v1/bootstrap` 均 200，`runs` 为数组）均已复验 |
| S1-tail 验证 | `npm run lint` 通过；`npm test` 默认驱动与 node:sqlite 均为 514 tests / 507 pass / 0 fail / 7 skipped（比 S1 多出的 7 个就是 T1–T7）；`p2bBudget.test.ts` 7/7；`process.test.ts` 连跑 3 轮均为 12 pass / 0 fail / 1 skipped，未出现 `[CIM-DIAG]` |
| BE-P2ID | 已交付，已合入 `3c69e89`（merge/s2）（`e6555d1`）：`windowsProcess.ts` 新增 `matchProcessIdentities`；`process.test.ts` 的 `assertAllDead` 与 P2 根树断言改为按 pid + createdAt 判断身份，区分 PID 复用和真实残留，P3b、P4、P8 同步改造；去掉超时后重复打印诊断的问题；新增 `processIdentity.test.ts`。验证：单测 525 / 518 / 0 / 7（两种驱动相同），`process.test.ts` 连跑 5 轮通过，e2e 16 passed / 3 skipped |
| FIX-S2 | 已交付，已合入 `3c69e89`（merge/s2）（`fcf4a33`、`032f478`、`2ef4f3a`）：`fcf4a33` 的 `vite.config` 改用 `import.meta.dirname`，configLoader 告警消失；`032f478` 侧栏新增 `sidebar-project-groups` / `sidebar-project-group` 两个 testid，e2e 去掉 xpath 层级定位；`2ef4f3a` 新增 `isParentChainBroken`，P2 断链夹具改为按父子 createdAt 判定。验证：单测 529 / 522 / 0 / 7（两种驱动相同），`process.test.ts` 连跑 3 轮通过，`processIdentity.test.ts` 8 / 8，e2e 16 passed / 3 skipped |

**遗留（非阻断）**

- BE-333b（已按读模型完成，`1cdbef1`）：不再给 `sse_log` 加 payload 列；SSE 只发通知，`RunDto` 提供 queuePosition/branch，前端收到 `run.updated` 后重拉。遗留：前端 store 还没消费 `snap.runs`（留给 FE-03/FE-04）；`RealRunSnapshot` 是手写的 RunDto 镜像；requeue 幂等测试只覆盖「已结束」路径，「已在队列或正在执行」时不补发事件这条没有测到。
- BE-310c（合入 `4ab766c`，源分支 `feat/be-310b-job-members` @ `6401113`）：procguard job-info 运行期刷新 Job 成员 PID（`--job-info-interval-ms`，默认 0 时不变），processManager 保留 job-info 并提供 `readJobMembers`；BE-310 第二段：Codex 一半已满足（2026-12-09 产品宿主复测通过）；Claude 一半仍缺产品宿主复测，暂时不关闭。遗留：轮询（1000ms）会漏掉短命进程；`process-jobs/` 在自然退出和崩溃后都会残留，清理责任未定；`refreshFailures` 已在 VR-212 脚本单补上（`7d725b7`）；`updatedAt` 是毫秒级 epoch 数字；`thread::spawn` 失败时会泄漏句柄；~~P2 的断链断言对时序敏感，建议改成有界轮询~~；FIX-S2（`2ef4f3a`）改为按父子 `createdAt` 判定断链，未采用有界轮询。另外 `processManager.ts:61` 的注释仍写 BE-310b、`p2b-vr212-procguard.mjs` 头部用法注释仍是旧 `CREATE_SUSPENDED` 说法，留给下一张代码单。
- FE-10 10b：~~real 模式交互 toast / 菜单 / 弹窗仍含「演示」文案（位置见上表）~~（AUDIT-BS627：不带 `?dev=1` 的 real 下可触达命中为 0；上表第 617 行 H4 是长文案，不是「演示」位置）；~~同类还有 `evidenceStore:157` 的删除 toast~~（`evidenceStore:152` 有 real 守卫）。仍需补「demo 与 `?dev=1` 下仍可见」的自动化回归（不带 `?dev=1` 的 real 下已无可触达的「演示」文案，无需再改文案）。（2026-12-10 状态更新：10b 已合入 `5273016`，交付口径见上表 FE-10 行；AUDIT-BS627 已完成逐处复核，上述 real 文案两项据此划掉。）
- AC-27 的页面文字扫描（`e2e/real-mode-text.spec.ts:198`）覆盖一级页面、10 个设置分区、个人资料弹窗 3 个 tab；`e2e/real-mode-text.spec.ts:89` 覆盖运行页运行详情、步骤展开（含原始事件加载完成）和运行日志弹层，`:178` 为 demo 暂停控件正向对照；~~不覆盖点击后才出现的 toast / 菜单 / 弹窗~~。toast、菜单、其他交互弹窗、Agents 页仍未扫描；`e2e/real-mode-interactions.spec.ts` 只验证入口，不做禁词扫描；示例数据没有语义校验。（2026-12-13 状态更新：RC-1-A 已补运行页；上述禁词扫描缺口仍在。）
- `npm ci` 仍报告 3 个依赖漏洞（1 moderate / 1 high / 1 critical），既有依赖未处理。
- ~~VR-212 预算状态文件在 `%TEMP%\nexus-p2b\call-budget.json`：删掉等于重置，文件缺失时 `readCallBudget()` 默认返回 `{used:0, limit:8}`（闸门形同虚设）。~~ 已在 S1（`1d95fc1`）改到 `%LOCALAPPDATA%\nexus-p2b\call-budget.json`，缺失时 fail-closed。
- `post_kill_15s` 实际是 15 秒窗口内的轮询，残留清零就提前返回（本次 `elapsedMs=614`），字段名容易误读成「等满 15 秒」。
- ~~`scripts/p2/p2b-vr212-procguard.mjs:921` 仍把输出写到 `server/agents/codex/fixtures/p2b-vr212-codex.jsonl`；再跑一次会覆盖 `codexProtocol.test.ts` 依赖的非协议样本，要改成新证据文件名。~~ 已在 S1（`1d95fc1`）改为 `p2b-vr212-codex.product-procguard.jsonl`。
- ~~`server/agents/capabilities.json` 里 codex 的 `processTreeKill` 仍是 `unverified`，note 里「下一轮预算 1 次复测」已过时；S1 门禁放行要等产品决策后再改。~~ 已在 S1（`1d95fc1`）改为 `verified`；`generatedAt` 已在 S1-tail（`37e2ccb`）更新。
- ~~`processManager.ts:61` 的注释仍写 BE-310b，脚本头部用法注释仍是旧 `CREATE_SUSPENDED` 说法。~~ 已在 S1（`1d95fc1`）修正。
- Claude 没有用产品宿主（`nexus-procguard.exe`）复测，`processTreeKill` 的 caveat 仍在。
- ~~`LOCALAPPDATA` 未设置时预算文件会退回 `%TEMP%`，以后改为直接 fail-closed。~~ 已在 S1-tail（`37e2ccb`）改为直接 fail-closed，未设置和相对路径都按耗尽处理（T2/T3）。
- 重新批预算的办法：产品负责人在 `%LOCALAPPDATA%\nexus-p2b\call-budget.json` 手工写入新的 limit，必须使用无 BOM 的 UTF-8；带 BOM 会让 `JSON.parse` 失败。S1-tail 合入后 `%LOCALAPPDATA%\nexus-p2b\call-budget.json` 不存在，预算视为耗尽（预期行为）；代码不再读取 `%TEMP%\nexus-p2b\call-budget.json`，该文件暂时保留，由用户自行处理。
- vr210、vr211 脚本也读新的预算路径，同样按 8/8 被拦（预期行为）。
- ~~`server/process/errors.ts` 的 `processTreeKill=unverified` 字面量命名容易误导；预算 fail-closed 没有单测；`capabilities.json` 的 `generatedAt` 没更新。~~ 已在 S1-tail（`37e2ccb`）处理：`errors.ts` 注释按现场更正（能力门禁走 `CodexCapabilityGateError` / `42230`，不走 `ProcessTreeUnverifiedError`）；fail-closed 单测见 T1–T7；`generatedAt` 已更新。
- `GET /api/v1/agents` 在 real 模式仍不存在，会落到统一 `40400`；现有路由只有 `GET /api/v1/agents/detect` 与 `GET /api/v1/agents/:id/capabilities`（`server/routes/agentRoutes.ts:75-132`），没有智能体 CRUD。
- ~~P2 在 `merge-s1` 默认驱动第一轮失败，失败点在强杀之后的 `assertAllDead`（PID 31720 被 CIM 查到，`isPidAlive` 判为已退出），和前两次强杀前的夹具抖动不是同一种失败；整轮重跑通过；建议补充残留进程的身份诊断信息，以便区分 PID 复用和真实残留。~~ 已在 S1-tail（`37e2ccb`）改为有界轮询（3s、每 200ms）并输出 `[CIM-DIAG]` 身份诊断，最终断言仍为 0 残留；合并验证 3 轮未复现。BE-P2ID（`e6555d1`）已经按 pid + createdAt 做身份判定，不再只打印诊断。
- `ProcessTreeUnverifiedError` 类名不准确：21 处 `throw` 全部来自 procguard、Job 与启动失败，没有一处是能力门禁；以后单独改名。
- `p2b-vr211-gateway.mjs` 第 330、909 行 `path.resolve(process.env.LOCALAPPDATA || '')`：`LOCALAPPDATA` 未设置时会解析成 cwd，ACL 快照会对错目录；连同 `p2b-lib.mjs:570` 的 Magpie 路径、`scripts/p2/gateway-verify.mjs:24`，合成一张单子统一处理。
- ~~`assertAllDead` 超时后最后一轮诊断会重复打印一遍（外观问题）。~~ BE-P2ID（`e6555d1`）已处理。
- `LOCALAPPDATA` 为相对路径时，报错文案也写「未设置」（文案不准确，行为正确）。
- 生产侧 15 处只用 PID 号判断进程身份，待后端单处理。
- AC-27 只认默认 real（不带 `?dev=1`）；`?dev=1` 是开发者模式，依据 `docs/PRD.md:271`、`:525`。
- ~~`settingsStore.ts:110` 用子串匹配 `dev=1`~~ 已确认基线用 `URLSearchParams` 精确匹配 `dev === '1'`（`settingsStore.ts:183-186`），该遗留项失效。
- `e2e/` 下 16 处 `.first()` 待清理。
- `%TEMP%` 下 `nexus-e2e-*` 目录和 `H:/NexusAgent-wt` 根目录 17 个 11 月旧日志的清理策略待定。
- BE-P2ID 的 reused 分支在真实运行中还没有触发过，只由纯函数单测覆盖。

---

## 十五、2026-12-10 M1-1：BE-402 / BE-501 / BE-508 / BE-509

| 项 | 结果 |
| :--- | :--- |
| 合入方式 | `merge/m1-1` 以 `--ff-only` 合入 main，代码 HEAD `408c1a3`（源分支 `feat/be-402` @ `06e5971`、`feat/be-501b` @ `159623d`、`feat/be-508` @ `5a33405`、`feat/be-509` @ `d56c1e6`）；文档提交随 M1-1 收口单追加 |
| BE-402 | 402a 已合入；402b-1 由 RH-1a 交付：生产接线、`:0` 加 `gateway.json`、Admin Key 内存注册、待同步重试与替身网关测试；402b-2 已决（2026-12-15），待执行：真实 Magpie 二进制来源、SHA256 登记、生产 ACL 实跑和真实 Magpie 实测（`SHA256SUMS` 仍为空，状态 `MANIFEST_EMPTY`） |
| BE-501 | 501b 已合入：临时 `GIT_INDEX_FILE` 快照、文件级摘要、预暂存文件保护、`changes` 表写入、`change.updated`、`index.lock` 失败事件、`changeRoutes` 注册；待决：目前只在 `succeeded` 时自动快照，和 ARCHITECTURE「运行结束快照」的写法有差异；501a 两个旧遗留（反斜杠归一化、`revert-incomplete` 未 `syncWorktreeState`）保持不变 |
| BE-508 | 508a 已合入：运行列表（分页对象）、`steps`、`logs`、单事件、排队位；508b（M1-4，`b3efcc3`）已完成：`POST /runs/:id/resume`、S-13 门禁、`42230` 正反测试、先排队取得槽位再建会话、`run_steps` 承载审批请求和结果以及错误步骤；508c 待办：真实 Codex thread / Claude session 原生续接实测（需要真实 CLI 调用；P2b 预算已用完，需产品负责人重新批预算）；`GET /runs` 分页对象已由 FE-04a 适配 |
| BE-509 | 509a 已合入：refresh/archive、按 `last_opened_at` 排序、app-state、执行者软删除、`/worktrees` 和 cleanup、`40920`、`worktreeRetentionDays`；509b 当时待办：bootstrap 扩充、启动自动清理、demo wrapper 转发、`orphanedDiskWorktrees` 前端展示（归 FE-01/FE-08）（2026-12-11 已由 M1-3 完成，见第十七节） |
| 验证 | 代码树与已全量验证的 `408c1a3` 相同，本单只追加文档；只检查 `git diff --check`、UTF-8 无 BOM 与 LF 换行，不重复跑 npm / 测试 |

**遗留（非阻断）**

- ~~前端 SSE 类型还没有 `change.updated`，BE-501b 的后端事件前端暂不消费。~~ RE-2 D（`6e5d6bc`）已把 `change.updated` 加入 `STREAM_EVENT_TYPES` 并刷新变更列表。
- ~~`GET /runs` 已从数组改为分页对象，FE-04 未适配前不能直接切换。~~ FE-04a（M1-2，`eb99710`）已完成分页对象适配。
- 402b、509b 的待办见上表；508b 已由 M1-4 完成，508c 待真实 CLI 原生续接实测；501b 快照触发时机待决。
- 501a 旧遗留不变：`assertSafeRelativePath` 不做 Windows 反斜杠归一化；`revert-incomplete` 在 `update-ref` 之后抛出前未调用 `syncWorktreeState`。
- ~~BE-502 合并状态更新仍未做。~~ 502（M1-2，`eb99710`）已补上任务完成与 worktree/changes 状态更新。

---

## 十六、2026-12-11 M1-2：BE-502 / BE-507 / BE-403 / BE-404 / FE-04 / FE-01

| 项 | 结果 |
| :--- | :--- |
| 合入方式 | `merge/m1-2` 以 `--ff-only` 合入 main，代码接线 HEAD `eb99710`，集成分支 HEAD `2e045f3`；源分支 `feat/be-403` @ `62c3e9c`、`feat/be-507` @ `6c8e642` / `eb1288c`、`feat/be-404` @ `566cc70`、`feat/fe-04` @ `7320324`、`feat/fe-01` @ `34516c4` / `c5786ce`、`feat/be-502` @ `74e31bc` / `92457c0` / `64c37c1`；文档提交号为本次收口提交（本提交） |
| BE-502 | ✅ 已完成：脏目标、目标前进、merge-tree 冲突预检；三来源 hooks；合并审批；`--no-ff`/squash；冲突三选项与解除后重试；合并前后 HEAD 记录与重读；任务完成及 worktree/changes 状态更新 |
| BE-507 | 507a 已合入：Inbox 聚合/排序/等待时长、`inbox.updated` 防抖、通知落库/查询/read-all、S-02 分类解除、S-13 条件筛选与 `42230` 门禁、`POST /tasks/:id/unblock`；507b 待办：S-13 的真实续接执行归 BE-508b（M1-4 `b3efcc3` 已完成 508b；508c 待真实 CLI 原生续接实测） |
| BE-403 | 403a 已合入：厂商新建/修改/删除事务提交后同步 Magpie，密钥随 `provider_secrets` 更新，网关失败记录待同步并可重试，AC-23 脱敏覆盖接口/日志/SSE/数据库/待同步快照；403b 已由 RH-1a 交付（`2854576`）：动态网关地址与内存 Admin Key 注册、就绪后待同步重试，真实 Magpie Admin 契约待 402b-2 实测 |
| BE-404 | 404a 已合入；404b 已由 RH-1a 交付（`2854576`）：real 段注册真实 `GatewayManager`，`GET /gateway` 返回 `reasonCode`，启停失败 422 / `42201`，demo 不挂载网关路由 |
| FE-04 | 04a 已合入：real 运行列表/详情/分页、步骤时间线与原始事件、只读日志、用量来源、终止、排队位/取消/提到队首、steer 能力查询与门禁展示；04b 待办：real 下 steer、发起新运行仍禁用或提示未接入；暂停/继续按 PRD 属 MVP 不做，RC1-A 已交付 real 下隐藏暂停控件（`e2e/real-mode-text.spec.ts:89,178`）。按 `rc-mainline@3f99517` 复核：步骤保存为存证已在 real 接线（`src/stores/runsStore.ts:583-620`、`POST /runs/:id/save-evidence`）。 |
| FE-01 | 01a 已合入：项目列表/打开/刷新/归档、最近项目按 `last_opened_at`、app-state 引导、预算胶囊三态与明细、S-07 预算预填、断线提示；01b 当时待办：real 下登录态检测仍禁用并标注「未接入」。后续 FE-08a 已把设置页检测接到 `GET /agents/detect`；首次启动引导页按钮仍禁用，见第九节第 15 条与 QA 矩阵 AC-01/02。 |
| 验证 | `NEXUS_SQLITE_DRIVER=node:sqlite npm test`：612 tests / 605 pass / 0 fail / 7 skipped；`npm run build:procguard` EXIT 0；文档改动只检查 `git diff --check`、UTF-8 无 BOM 与原换行 |

**遗留（非阻断）**

- ~~`inbox.updated` 防抖定时器在数据库关闭后仍会触发，报 `The database connection is not open`；当前 `createInboxRouter()` 返回的 `stop()` 未接入应用关闭流程。~~ W（M1-3，`5e884f3`）已把 `inboxRouter` / `evidenceAutoRegistrar` / `conversationCards` 的 `stop()` 接入统一关闭顺序；单测日志中的同句仍是事件发布层夹具告警，尚未消除。
- ~~real 下网关路由以 `gateway: null` 运行。~~ RH-1a（`2854576`）已改为 real 段注册真实 `GatewayManager`；当前 `MANIFEST_EMPTY`，`GET /gateway` 返回该 `reasonCode`，启停返回 422 / `42201`，真实资源待 402b-2。
- ~~`change.updated` 尚未进入前端 `STREAM_EVENT_TYPES`，见第九节第 21 条，M1-1 已记录，本节不重复。~~ RE-2 D（`6e5d6bc`，合并 `4b007f9`）已解决。

---

## 十七、2026-12-11 M1-3：BE-503 / BE-504b / BE-405a / BE-509b / FE-05 / FE-06a / FE-08a

| 项 | 结果 |
| :--- | :--- |
| 合入方式 | `merge/m1-3` 以 `--ff-only` 合入 main，代码 HEAD `b20845d`，W 接线 `5e884f3`；源分支 `feat/be-503` @ `457f642`、`feat/be-504b` @ `1840214`、`feat/be-405a` @ `5830028`、`feat/be-509b` @ `ca0f3fd`、`feat/fe-05` @ `cf4707a`、`feat/fe-06` @ `dc12cf2`、`feat/fe-08` @ `020ceac` / 文案修正 `fb28602`；文档提交号为本次收口提交（本提交） |
| BE-503 | 503a ✅ 已完成：运行终态自动登记运行报告，合并成功后登记代码 Diff、运行报告与审批记录；迁移 017 提供来源幂等账本；服务端计算 SHA-256，重复事件、重启与 stop 均有测试。503b ✅ 已完成（M1-4，`b3efcc3`；源分支 `feat/be-503b`，提交 `6455f78`）：`POST /runs/:id/save-evidence`（服务端计算哈希，幂等）、单个和批量归档（只写 `archived_at`，不物理删除）、`GET /evidence/archived/list`、`/evidence/:id/content`、`/goals/:id/evidence-chain`、`/goals/:id/evidence-missing`；测试 `server/test/be503b-evidence-extra.test.ts`；路由 `server/routes/evidenceExtraRoutes.ts` 由 W 在 `server/app.ts` real 段注册；前端 FE-07 默认从普通列表过滤 `archivedAt`；服务端 `GET /evidence` 未传 `archived` 时目前返回全部，默认是否排除已归档存证待决 |
| BE-504 | 504b ✅ 已完成：六类卡片幂等投影；`POST /conversations/:id/messages` 实现运行中 steer / 下一轮降级；`PATCH /goals/:id`；`conversationRoutes` 注册；504a 的 `listGoals` N+1 改为批量查询 |
| BE-405 | 405a ✅ 已完成：envInjector 纯数据生成，Codex/Claude 适配器显式注入、托管 `CODEX_HOME`、配置清理与 fail closed 测试；405b 仍待 envInjector 接入 RunSupervisor/生产运行链路。网关动态地址/Admin Key 已由 RH-1a 提供，真实 Magpie 资源待 402b-2 |
| BE-509 | 509b ✅ 已完成：bootstrap 的 `orphanedDiskWorktrees`/`worktreeRetentionDays`、启动自动清理、demo wrapper 转发；严格 `40920` 且保留 S-13 可续接项 |
| FE-05 | ✅ 已完成：真实变更列表/单文件 diff/二进制/截断、撤销确认、合并确认、`40910/40911` 错误保留与冲突三选项均有源码和测试 |
| FE-06 | 06a ✅ 已完成：审批/退回/拒绝二次确认、Inbox 聚合排序、顶栏高风险只读、通知、S-11 命令原文门禁、S-02 分类审批、credential 文案与 `42230` 提示；06b 待办：S-13 real 续接（BE-508c：真实 Codex thread / Claude session 原生续接实测）与 `AgentsModule` 权限选项和真实策略枚举对齐 |
| FE-08 | 08a ✅ 已完成：执行者检测/能力门禁、价格表、超时/合并/关闭策略、worktree 列表/清理/孤儿目录、执行者删除、模型来源与连接测试、网关状态/启停接口接线；08b 未完成：RH-1a 已接真实 GatewayManager，但 402b-2 已决（2026-12-15）待执行，真实 Magpie 资源尚未落地，当前显示 `MANIFEST_EMPTY`，不能执行真实启停 |
| 验证 | 两种 SQLite 驱动 `npm test` 均为 673 tests / 666 pass / 0 fail / 7 skipped；e2e 16 passed；本单只追加文档，不重跑 npm / 测试 |

**遗留（非阻断）**

- BE-405a 验证中的 P4 `kill ESRCH` 只做了串行复跑，未修根因。
- `be509-worktrees.test.ts:180` 偶发 `skipped`≠`removed`，失败方向安全，复跑通过。
- 单测中的 `database connection is not open` 是事件发布层夹具告警，尚未消除。
- 上述两条偶发与 P4 一起，留到下一次进程类测试专项处理。

---

## 十八、2026-12-11 M1-4：BE-503b / BE-505 / BE-506a / BE-508b

| 项 | 结果 |
| :--- | :--- |
| 合入方式 | `merge/m1-4` 以 `--ff-only` 合入 main，代码 HEAD `b3efcc3`，W 接线 `b3efcc3`；源分支 `feat/be-503b` @ `6455f78`、`feat/be-505` @ `f9483d9` / `2b945f5`、`feat/be-506` @ `aabcff5`、`feat/be-508b` @ `0a8187a`；文档提交号为本次收口提交（本提交） |
| BE-503 | 503b ✅ 已完成：`POST /runs/:id/save-evidence`（服务端计算哈希，幂等）、单个和批量归档（只写 `archived_at`，不物理删除）、`GET /evidence/archived/list`、`/evidence/:id/content`、`/goals/:id/evidence-chain`、`/goals/:id/evidence-missing`；路由 `server/routes/evidenceExtraRoutes.ts` 由 W 在 `server/app.ts` real 段注册；测试 `server/test/be503b-evidence-extra.test.ts`；前端 FE-07 默认过滤 `archivedAt`，服务端 `GET /evidence` 未传 `archived` 时目前返回全部，默认是否排除待决 |
| BE-505 | ✅ 已完成：`GET /goals/:id/context`、`GET /goals/:id/subagents`（含用量回退）、`GET /goals/:id/search`（SQL 严格限定 `goal_id`，不读文件系统、凭据和 `file_path`）；前端接入另列 FE-03 / FE-02 |
| BE-506 | 506a ✅ 已完成：任务列表过滤（`q`、`executorId`/`ownerId`、`goalId`）、`GET /tasks/:id/commits`、`/deliverables`、worktree 字段、受限 `PATCH /tasks/:id/state`；506b 待办：关闭旧的 `PATCH /tasks/:id/status` 用户面、retry 重新派发、工作运行取消要真正终止、commits 按 `base_commit` 截断、deliverables 分页和归档口径 |
| BE-508 | 508b ✅ 已完成：`POST /runs/:id/resume`、S-13 门禁（real 注入 `assertRunResumeAllowed`，demo 和未注入时 fail-closed）、`42230` 正反测试、先排队取得槽位再建会话、`run_steps` 承载审批请求和结果以及错误步骤；508c 待办：真实 Codex thread / Claude session 原生续接实测（需要真实 CLI 调用；P2b 预算已用完，需产品负责人重新批预算） |
| 验证 | M1-4 全量验证已通过：`m1-4-merge-verify.log`、`m1-4-merge-verify-nodesqlite.log`、`m1-4-merge-e2e.log`；本单只改文档，只检查 `git diff --check`、UTF-8 无 BOM 与 LF 换行，不重跑 npm / 测试 |

---

## 十九、2026-12-12 RA-4c / RA-4d 后端同步

| 项 | 结果 |
| :--- | :--- |
| runService 任务推进 | `1a81e1a` 在 run.started 时把任务从「待开始」推进为「进行中」，设置 `started_at`、`version + 1` 并写 `task.status_changed`；任务已在进行中时不重复推进，start_failed 时保持「待开始」。tests 覆盖 run、resume 与启动失败三类路径。 |
| Claude PowerShell 提取 | `8c3a6af` 将 `PowerShell` / `powershell` / `pwsh` 与 `Bash` 同归为命令工具，从 `input.command` 生成策略输入与审批 actionKind；缺失或非字符串 command 继续 fail-closed。`ra4d-claude-powershell.test.ts` 覆盖真实请求映射、删除审批、Bash/PowerShell 同语义对照与拒绝路径。 |
| 验证 | `ra-4c-test-default.log`、`ra-4c-test-nodesqlite.log`、`ra-4d-test-default.log`、`ra-4d-test-nodesqlite.log` 均 `EXIT=0`；Claude 旅程 B 重跑 4/4 通过。 |

---

## 二十、2026-12-13～14 RF 批：RF-1 / RF-2 / RF-3 / RF-FIX1

| 项 | 结果 |
| :--- | :--- |
| RF-1（`eec2af1`） | steer 真实路由 `POST /api/v1/runs/:id/steer` 落地（预算门禁 → 用户消息落库 → `RunService.steer`），前端运行页 real steer 接线；legacy 死路由删除 6 条，`demoLegacy` 只剩 `POST /conversations/:id/messages` 与 `PATCH /notifications/read-all` 2 条 |
| RF-2（`a3efecd`） | demo 挂载真实会话/收件箱路由、bootstrap 两种模式统一、种子补齐；`server/routes/demoLegacyRoutes.ts` 整份删除，demo 与 real 走同一代码路径 |
| RF-3（`7217dbb`） | 前端拆分 `dataMode` / `apiBacked`；收件箱经 `apiBackedStores` / `readApiBacked()` 走 API，`PlatformContext` 在 demo 下也订阅 SSE 并刷新已迁移 store |
| RF-FIX1（`caa38e8`） | 网关 `/v1/models` 预检加 `Connection: close`，不复用 keep-alive 池化连接；claude/codex 错误文案追加 `err.cause`；回归测试 `server/test/rf-fix1-gateway-keepalive.test.ts`（6 条） |

---

## 二十一、2026-12-15 RG 批：RG-1a～RG-1g 前端 store apiBacked 收口

| 项 | 结果 |
| :--- | :--- |
| store 迁移（RG-1a～1g） | 合并提交：`44b77c8`（1a 基座）、`16dcd4b`（5a DemoStore 死字段清理）、`b53f5e6`（1b budget/settings）、`7858e36`（1c evidence）、`1108bef`（1d runs）、`2542657`（1e goals 读）、`8e9c258`（1f-1 goals 创建/消息）、`fe6246e`（1f-2H 派发/拆分/任务动作）、`e2254e3`（1f-2J 种子 block_kind）、`6f87c0e`（合并 `304db27`，1f-2I1 任务组件门禁）、`ccc29e0`（合并 `f86f412`，1f-2I2 会话与运行组件门禁）。功能提交：`f0dcdcc`（BE-510b-4b demo 翻转 budget/settings/evidence 为 apiBacked；该提交直接落在合并分支上，是 `1108bef` 的第一父提交，不是「由 `1108bef` 合并」）、`304db27`（任务组件取数与数据形态门禁跟随 goals/runs 标志）、`f86f412`（会话与运行组件门禁跟随 goals/runs 标志）。demo 下预算、设置、存证、收件箱、目标、运行六个 store 全部持有 apiBacked 分支 |
| RG-1g demo 翻转 | 合并 `52a537b` + 修复 `65d5436`、`950c507`（HEAD `950c507`）：`DEMO_API_BACKED_DEFAULTS` 的 `goalsStore` / `runsStore` 改为 `true`（`src/stores/platformStores.ts:39-46`），demo 与 real 统一走 API；`REAL_API_BACKED_ALL` 与 `apiBackedOverrides` 机制保持不变 |
| refreshEvidenceList 接线 | `src/stores/platformStores.ts:219` 在 runsStore 惰性 deps 中加入 `refreshEvidenceList: () => evidenceStore.getState().refreshEvidenceList()`；`saveRunStepAsEvidence` 成功保存后（`src/stores/runsStore.ts:629`）会重新拉取 `GET /api/v1/evidence`，单测 `platformStores.rg1g.test.ts` 断言该请求在保存之后发出 |
| 组件门禁 | `src/components/modules/RunsModule.tsx:1078` 步骤标签由 `isRealDataMode ? step.kind : step.category` 改为 `runsApiBacked ? step.kind : step.category`，避免 demo 数据来自 API 后读取不存在的 `category` |
| AC-27 正向对照 | `e2e/real-mode-text.spec.ts` 的 demo 对照改用种子运行 `run-3`（`src/data/initialData.ts:1150-1152`，状态「已完成」；`server/db/demoSeed.ts:151-165` 只写终态运行），先断言 `[data-run-id="run-3"]` 为 1，再断言 `runs-panel-detail` 可见与 `runs-panel-pause-btn` 文本为「继续」；渲染分支为 `RunsPanelViews.tsx:187`（demo `!isRealDataMode`）、`:155`（isRunning）、`:194-203`（暂停/继续文案） |
| 验证 | `rg-4m-test-default-run3.log`、`rg-4m-test-node-sqlite-run3.log` 均 tests 958 / pass 950 / fail 0 / skipped 8、`EXIT=0`；`rg-4m-e2e-run3.log` Running 23 tests、22 passed / 1 skipped、`EXIT=0`；lint 与 build `EXIT=0` |

---

## 二十二、2026-12-15 RH 批：RH-1a 网关生产接线 / RH-1c demoStore 收敛 / RH-1b 待决

| 项 | 结果 |
| :--- | :--- |
| RH-1a（`2854576`，合并 `83f1e7a`） | BE-401b / 402b-1 / 403b / 404b 交付。real 段注册真实 `GatewayManager`（`server/app.ts:331-350`）；资源校验失败时日志为 `gateway=unavailable:<code>`，当前 `MANIFEST_EMPTY`；`GET /gateway` 返回 `availability`、`reasonCode` 与 `reason`（`server/routes/gatewayRoutes.ts:88-167`）；start 失败返回 422 / `42201`（`:367-383`）。启动参数为 `MAGPIE_ADDR=127.0.0.1:0`，每次拉起生成 Admin Key，只在内存（`server/gateway/magpieManager.ts:556-569,689-699,791-800`），并读取/校验 `gateway.json`（`:272-332,714-720`）；就绪后调用 `retryPending()`（`server/app.ts:335-337`）。demo 不挂载网关路由。以上由替身网关覆盖，不能替代 402b-2 的真实 Magpie 实测。 |
| 402b-2 已决（2026-12-15） | 版本固定 v0.1.4651，用官方 release 的 `magpie-cli-windows-amd64.exe`。<br>- exe 不进 git，计划在 `.gitignore` 加 `resources/magpie/*/*.exe`。<br>- 由用户本机下载，用 `Get-FileHash` 核对期望值 `d100a3a5bec1ab5d5978da66193f84d04ee1396f1f2f598df7d2903129445b28`；并用 `docs/MAGPIE_EMBED_SPIKE.md` §16.2 的固定公钥对官方 `SHA256SUMS` 做 ed25519 验签，验签记录写进文档。执行方不下载、不登记哈希。<br>- 仓库内 `SHA256SUMS` 只保留 Windows exe 那一行，从官方清单原样摘出；`server/gateway/magpieVerify.ts:215-223` 要求清单里每个文件都存在，否则报 `FILE_MISSING`，严格校验不改。<br>- `resources/magpie/0.1.4651/README.md` 用 `git mv` 挪到 `resources/magpie/README.md`，并改写其中「用官方 SHA256SUMS 原始字节覆盖」「删除本 README」两句。<br>- 加 `.gitignore` 规则后，干净 checkout 下 `GET /gateway` 会从 `MANIFEST_EMPTY` 变成 `FILE_MISSING`；实现时先 grep 测试和 e2e 里有没有写死 `MANIFEST_EMPTY`。<br>- 允许实跑生产 ACL（`icacls`），范围只限 NexusAgent 测试数据目录，不得涉及 `%USERPROFILE%` 及其祖先目录；不得碰承载对话通道的那个 Magpie，实测一律用新的数据目录和 `:0` 动态端口。<br>- 分两段：**402b-2a 零消耗**（`MAGPIE_ADMIN_KEY`、`:0`、`gateway.json`、`/api/hello`、启停 10 次无残留、ACL 实际生效、NOTICE 第三方许可清单）；**402b-2b** 经网关真实调用模型，预算未批，不安排。「启动时是否自动拉起网关」仍待定，2a 实测后再报给用户。<br>- 402b-2a 降级为「MVP-0 闭环后再做」：只有 CHAT 调研证明闭环必须走网关时才提前。<br>`resources/magpie/0.1.4651/SHA256SUMS` 当前仍为空，`GET /gateway` 为 `MANIFEST_EMPTY`，不得把替身网关结果当成真实 Magpie 已验证。 |
| RH-1c（`d38682e`，合并 `05e5b22`） | BE-510b-5 完成：`demoStore` 收敛为纯种子构造，不保存模块级可变状态、不提供变更方法（`server/services/demoStore.ts:11-24`）；5a 死字段清理为 `16dcd4b`。bootstrap 两模式统一从 DB/服务层读取（`server/app.ts:271-290`），不再返回 demo store。 |
| `timeout_class` 动态选档 | **待决：需产品定义**。`runService.ts:37` 固定 `coding`，Task/Goal/Dispatch 与 migrations 均无承载字段；5 个子问题见第九节第 4 项与 OQ-03，侦察结论 `_logs/rh-1b-report.log:18-42`。 |
| 验证 | RH-1m：node:sqlite 全量 tests 966 / pass 958 / fail 0 / cancelled 0 / skipped 8、`EXIT=0`；build `EXIT=0`；e2e 22 passed / 1 skipped、`EXIT=0`；默认驱动、lint、procguard 复用 `rh-1-merge-*` 日志。 |

---

## 二十三、2026-12-15 RI 批遗留记录

- `server/services/runService.ts` 对所有适配器（包括 cli 认证模式）都写入 `NEXUS_GATEWAY_URL`；当前不影响 cli 启动（适配器不再消费网关注入），但与「cli 模式完全无网关变量」的表述不一致，待后续收口。
- `runService.recordGatewayUsage` 没有生产触发器：真实 Magpie 用量何时拉取（运行结束 / 定时窗口）需在 402b-2 端点确认后接线。
- `server/test/helpers.ts` 的 `keepAliveTimeout` / `headersTimeout` 调整（RI-1a 为解决测试服连接池复用导致 ECONNRESET）属于白名单外的偏差，已在 `ri-1a-report.log` 与 `ri-1-fix-report.log` 记录，评估是否收编为正式测试基础设施。

---

## 二十四、2026-12-17 MVP-0a 对话链路（CHAT 批）

### 数据模型与运行归属

- `chat_sessions`（`server/db/migrations/020_chat_sessions.sql:3-14`）绑定 goal / task / adapter / agent / `session_ref` / `latest_run_id` / status，`goal_id` 唯一。
- `chat_turns`（`server/db/migrations/021_chat_turns.sql:3-11`，旧会话回填 `:13-17`）以 `run_id` 为主键，`(chat_session_id, turn_no)` 唯一；`chat_turns` 取代 `chat_sessions.latest_run_id` 成为「是否 chat run」的唯一判据（`server/services/runService.ts:888`）。
- 每 turn 一个 run，同 task / worktree / 分支：首 turn 在事务内建 `chat_sessions`、`runs.start`、写 turn 1（`server/services/chatService.ts:209-239`）；后续 turn 计算 `MAX(turn_no)+1`、以 `chatResumeSessionRef` 新建 run、写 `chat_turns`（`server/services/chatService.ts:391-415`）。run 结束后把 `session_ref` 与状态回写到最新 turn 的 chat_session（`server/services/chatService.ts:270-285`）。

### thread / resume 与 fail-closed

- 后续 turn 必须有可续接的 `session_ref`，缺失时返回 409 并拒绝新建 thread（`server/services/chatService.ts:371-377`）。
- 启动前检查适配器 `capabilities.resume`，不支持则 `CAPABILITY_GATE_FAILED`，不建 run（`server/services/runService.ts:1425-1429`）。
- resume 引用传入适配器：`resumeSessionRef: resume?.sessionRef ?? chatResumeSessionRef`（`server/services/runService.ts:1023`）。
- 续接失败 fail-closed：会话未建立时以 `resume_failed` 结束 run（`server/services/runService.ts:1326-1327`），不静默回退为新会话。
- 覆盖：`server/test/rl1c-chat-multiturn.test.ts`（turn 计数、`session_ref` 回写、缺失拒绝）。

### 空 model 契约（RL-1f）

- `POST /goals` 的 `model` 空串 / 缺省 / 空白统一落库为空串，不回落适配器 `defaultModel`（`server/routes/domainRoutes.ts:83-85`）。
- cli 认证模式下空 model 合法，不写 `model` / provider 配置，交给 CLI 登录态默认（`server/agents/codex/codexAdapter.ts:1836-1841`、`:460`）。
- 覆盖：`server/test/rl1f-empty-model.test.ts:46`（空串 / 缺省 / 空白落库为空串，超长 40002，幂等重放一致）。

### fake 脚本 chat-mvp0a

- 脚本名注册于 `server/agents/fakeAgentAdapter.ts:164`；说明与实现 `:421-425`；分发 `:659-660`。turn 1 只流式输出文字；turn 2 先请求审批，批准后继续输出文字并产生 usage。
- e2e：`e2e/chat-mvp0a.spec.ts:194` 单用例覆盖 L1（`:233`）、L2（`:252`）、L3（`:259`）、L5（`:310`）。

### 已知缺口

- 首启 run 的 `runs.cwd` 为空：`server/services/runService.ts:1441-1453` 的 INSERT 不含 `cwd`；只有 resume 分支 `:1183-1190` 写入 `cwd`。前端 e2e 暂改读 `/worktrees`；后端补字段或维持读 `/worktrees` 待定（见 TASKS「RM 遗留与待决」）。
