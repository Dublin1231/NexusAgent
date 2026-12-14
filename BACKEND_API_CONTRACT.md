# NexusAgent Workbench 后端对接与前端 API 契约规范文档 (v3.0)

本文档定义 **NexusAgent Workbench**（浏览器 + 本机后端架构）的 RESTful 接口契约、本地文件系统安全边界与实现状态。

> **架构定位说明**：NexusAgent Workbench 是面向**本机已有编码 Agent 与内置模型网关**的任务调度、审批与存证工作台。平台随应用分发 Magpie 作为本机模型网关，仅监听 `127.0.0.1`，负责 OpenAI Chat / OpenAI Responses / Anthropic Messages / Gemini 协议转换；自定义 API 的 Key 只存后端，前端只显示「已配置 / 末四位」。平台不直接向 Agent 写入全局配置，也不读取 Agent 登录凭据；模型调用时仅向对应 Agent 子进程注入环境变量。不做自动模型 Failover。

---

## 〇、版本与范围

### 0.1 v3.0 变更

- 每个接口补齐请求参数、请求/响应 JSON 示例、分页与排序、幂等规则、错误码与鉴权边界。
- 接口按领域分组，保留 `[已实现] / [演示/内存实现] / [待实现]` 标注。
- 新增领域错误码表（`40003` / `40901` 等），与现有 `ApiStatusCode` 分开列。
- 明确“当前实现”与“目标契约”的差异，避免把 mock 或内存回显当成真实持久化。
- 保留并扩展“内置模型网关”定位与“右侧面板所需数据”章节。

### 0.2 事实来源

| 内容 | 来源 |
| :--- | :--- |
| 实体字段 | `src/types/platform.ts`、`src/utils/sidebarHelpers.ts`、`src/utils/spaceHelpers.ts` |
| mock 数据 | `src/data/initialData.ts`、`src/data/spaceSeedData.ts`、`src/data/agentCatalog.ts` |
| 现有路由 | `server.ts` |
| 响应信封/校验器 | `src/shared/apiContracts.ts` |
| 本地目录安全 | `src/shared/localFsService.ts` |
| 网关验证 | `docs/MAGPIE_EMBED_SPIKE.md` §16 |
| Agent 适配器 | `docs/AGENT_ADAPTER_INTERFACE.md`、`AGENT_ADAPTER_VERIFICATION_REPORT.md` |

---

## 一、统一响应信封与状态码

### 1.1 响应信封

```ts
export interface ApiResponse<T = unknown> {
  code: number;                      // 0 表示成功，非 0 为受控业务状态码
  message: string;                   // 状态描述文案
  data: T;                           // 强类型业务载荷
  traceId: string;                   // 全链路追踪 ID（如 nx-m9x8a1-7f2c11）
  timestamp: number;                 // 服务端 UTC 毫秒时间戳
  revision: number;                  // EventStore 单调递增版本号
  errors?: ValidationFieldError[];   // 字段级校验失败明细（code === 40002）
}

export interface ValidationFieldError {
  field: string;
  rule: string;
  message: string;
}
```

### 1.2 现有错误码（`src/shared/apiContracts.ts`）

| 状态码 (`code`) | 枚举名 | HTTP 状态码 | 语义与前端处理 |
| :--- | :--- | :--- | :--- |
| `0` | `OK` | `200` | 成功，解包 `data`，更新本地 `revision` |
| `40001` | `BAD_REQUEST` | `400` | 协议格式或 JSON 解析错误 |
| `40002` | `VALIDATION_FAILED` | `400` / `422` | 参数校验失败，返回 `errors[]` |
| `40100` | `UNAUTHORIZED` | `401` | 缺少有效本机会话令牌或登录态失效 |
| `40300` | `FORBIDDEN` | `403` | Host/Origin 校验失败、令牌不匹配、符号链接越界、无目录权限 |
| `40400` | `NOT_FOUND` | `404` | 目录、项目、目标、任务、存证不存在 |
| `40900` | `CONFLICT` | `409` | Commit SHA 或 Revision 冲突，触发增量重放 |
| `42900` | `RATE_LIMITED` | `429` | 请求过于频繁（预留） |
| `50000` | `INTERNAL_ERROR` | `500` | 服务端内部异常，记录 `traceId` |
| `50400` | `UPSTREAM_TIMEOUT` | `504` | 本地 Agent 进程或上游模型超时 |

### 1.3 新增领域错误码（部分已实现）

> `40003`、`40901`、`40902`、`40903`、`40904`、`42201` 已实现并有测试；其余仍为目标契约。

| 状态码 (`code`) | 建议枚举名 | HTTP | 语义 |
| :--- | :--- | :--- | :--- |
| `40003` | `INVALID_STATE_TRANSITION` | `409` | 任务/运行/审批/存证状态不允许该转换（已实现） |
| `40901` | `IDEMPOTENCY_CONFLICT` | `409` | 同一幂等键对应不同请求体（已实现） |
| `40902` | `COMMIT_SHA_MISMATCH` | `409` | 审批绑定的 Commit SHA 已过期（已实现） |
| `40903` | `REVISION_GAP` | `409` | `Last-Event-ID` 超出 EventStore 重放窗口（已实现） |
| `40904` | `BUDGET_PAUSED` | `409` | 今日预算已达上限，拒绝新建执行（已实现） |
| `42201` | `AGENT_UNAVAILABLE` | `422` | Agent 未安装/未登录/不可派发（已实现） |
| `50201` | `AGENT_PROCESS_FAILED` | `502` | Agent 子进程启动失败或异常退出 |
| `50301` | `GATEWAY_UNAVAILABLE` | `503` | 内置网关未运行或健康检查失败 |
| `50401` | `AGENT_TIMEOUT` | `504` | Agent 子进程超时 |

### 1.4 错误响应示例

```json
{
  "code": 40002,
  "message": "任务参数校验未通过",
  "data": null,
  "traceId": "nx-m9x8c3-1a2b3c",
  "timestamp": 1760087320000,
  "revision": 1027,
  "errors": [
    {
      "field": "title",
      "rule": "required|length:2..120",
      "message": "任务标题长度需在 2 到 120 字符之间"
    }
  ]
}
```

---

## 二、鉴权与本地安全边界

### 2.1 绑定地址

- 默认 `HOST=127.0.0.1`，禁止暴露到公网网卡。
- 仅当显式设置 `NEXUS_BIND_HOST` 或云端预览环境变量时才允许 `0.0.0.0`。
- `real` 模式下即使云预览也不放宽 Host 白名单。

### 2.2 令牌下发

- 服务启动时在进程内存生成 256-bit 随机令牌 `LOCAL_SESSION_TOKEN`，重启轮换。
- **没有** `/api/v1/local-session` 公开换令牌接口。
- 仅当浏览器主文档 `GET /` 携带合法回环 `Host`（`127.0.0.1`、`localhost`、`[::1]`）时：
  1. 向 HTML `<head>` 注入 `<meta name="nexus-local-token" content="...">`；
  2. 设置 `Set-Cookie: nexus_local_token=...; HttpOnly; SameSite=Strict; Path=/api/v1`。
- 伪造 `Host`（DNS 重绑定）不会获得 `<meta>` 或 Cookie。

### 2.3 请求校验（`real` 模式强制）

所有受保护的本地接口必须同时满足：

1. **Host 白名单**：`Host` 的 hostname 属于 `{127.0.0.1, localhost, [::1]}`，否则 `40300`。
2. **Origin 同源**：若携带 `Origin`，其 host 必须与 `Host` 完全一致且属于回环白名单，否则 `40300`。
3. **恒定时间令牌校验**：优先 `X-Nexus-Local-Token`，其次 Cookie `nexus_local_token`：
   - 缺失 → `40100`；
   - 不匹配（`crypto.timingSafeEqual`）→ `40300`。
4. **越界与符号链接防护**：`real` 模式使用 `fs.realpath`，拒绝越出 `NEXUS_ALLOWED_ROOTS` 的路径，返回 `40300`。

### 2.4 当前覆盖范围

| 接口 | 令牌 + 回环 + 同源 | 说明 |
| :--- | :--- | :--- |
| `GET /api/v1/fs/list`、`POST /api/v1/projects/open` | **已接入** | 文件系统越界校验 + 本机鉴权中间件 |
| 其他 `/api/v1/*`、`/api/gemini/*` | **已接入** | `app.use('/api/v1', guard)`、`app.use('/api/gemini', guard)` |

> 本机鉴权已统一覆盖全部 `/api/v1/*` 与 `/api/gemini/*`，没有旁路；文件系统接口另做 `NEXUS_ALLOWED_ROOTS` 越界与符号链接校验。

### 2.5 演示模式

- `NEXUS_FS_MODE=demo`（默认）：使用演示目录树，不读真实磁盘。
- `NEXUS_FS_MODE=real`：读真实磁盘，强制 Host/Origin/令牌/越界校验。
- `NEXUS_CLOUD_PREVIEW=1` 仅在 demo 模式放宽同源预览；real 模式恒定禁用。

---

## 三、通用约定

### 3.1 ID

遵循 `docs/DOMAIN_MODEL.md` 第三节。创建类接口由后端生成 ID，客户端不得自造主键。

### 3.2 时间

- 当前 mock 混用 `2026-10-10 14:28`、`10-10 14:12`、`14:28`、`刚刚`、`2026-10-08`、`11:20:03`。
- 目标契约统一返回 ISO 8601 UTC 字符串（如 `2026-10-10T06:28:00.000Z`），前端本地化展示。
- 时长统一返回毫秒数值 `durationMs`；当前 mock 的 `52m`、`3m12s` 只用于展示。

### 3.3 分页与排序

列表接口统一支持：

| 参数 | 类型 | 默认 | 约束 |
| :--- | :--- | :--- | :--- |
| `page` | `number` | `1` | >= 1 |
| `pageSize` | `number` | `20` | 1..100 |
| `sort` | `string` | 各接口指定 | 字段名 |
| `order` | `'asc' \| 'desc'` | `desc` | — |

响应：

```json
{
  "items": [],
  "total": 0,
  "page": 1,
  "pageSize": 20,
  "hasMore": false
}
```

**当前实现**：`GET /api/v1/projects`、`GET /api/v1/bootstrap` 返回数组/对象，不分页；分页是目标契约。

### 3.4 幂等

- 创建类接口支持 `Idempotency-Key` 请求头（建议 UUID）。
- 同一 Key + 同一请求体：返回首次结果，`message` 可标注 `replayed`。
- 同一 Key + 不同请求体：`40901 IDEMPOTENCY_CONFLICT`。
- 已实现：`POST /goals`、`POST /tasks`、`POST /approvals`、`POST /evidence`、`POST /executors`、`POST /model-providers`。
- 例外：`POST /api/v1/projects/open` 以归一化路径天然幂等；`POST /api/v1/model-gateway/start|stop` 以目标状态幂等。

### 3.5 Revision 与并发

- 每个成功响应带单调递增 `revision`。
- 更新类接口建议支持 `If-Match: <revision>`；不匹配返回 `40900`，客户端重新拉取。
- 已实现：Task 状态 PATCH、Approval decision/resubmit、Evidence verify、Executor PATCH；也接受 body `expectedVersion`。

### 3.6 预算门禁

- 80% 预警、100% 暂停。
- 暂停时拒绝：发消息、创建任务、下发 steer、创建目标。
- 后端已实现：创建目标 / 接受拆分并创建任务 / 创建任务 / 启动运行在 100% 时返回 `40904 BUDGET_PAUSED`；`POST /conversations/:id/messages` 与 `POST /runs/:id/steer` 在 100% 时同样返回 `40904`。

### 3.7 SSE

- 事件名与 payload 见 `docs/DOMAIN_MODEL.md` 第五节。
- `Last-Event-ID` 按 `revision` 重放；窗口 5 分钟 / 2048 条。
- SSE 路由已实现：`GET /api/v1/stream`、`GET /api/v1/conversations/:id/stream`。
- 心跳已实现：默认 15 秒一次，`event: heartbeat`，不带 `id`；客户端重连退避策略仍待确认。

---

## 四、接口清单与实现状态

> 状态说明：
> - `[已实现]`：`server.ts` 有真实逻辑与校验（文件系统接口含完整安全边界）。
> - `[演示/内存实现]`：有路由，但只回显或操作进程内存，无持久化/无真实 Agent。
> - `[待实现]`：`server.ts` 没有路由，仅有目标契约。

| 序号 | 领域 | 接口 | 状态 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| 01 | 本地目录浏览 | `GET /api/v1/fs/list` | `[已实现]` | demo/real 双模式，令牌 + 回环 + 同源 |
| 02 | 打开本地项目 | `POST /api/v1/projects/open` | `[已实现]` | 目录校验、Git 探测、按路径幂等 |
| 03 | 健康与首屏 | `GET /api/health`、`GET /api/v1/bootstrap`、`GET /api/v1/projects`、`GET /api/v1/contracts` | `[已实现]` | health 含 `sqliteDriver`；bootstrap demo 读内存种子、real 读 SQLite |
| 04 | 目标 Goals | `GET/POST /api/v1/goals`、`POST /api/v1/goals/:id/split`、`GET /api/v1/goals/:id/context` | `[部分实现]` | 创建/列表/拆分已实现；`GET /goals/:id/context` 未实现 |
| 05 | 对话与 SSE | `GET /api/v1/conversations`、`POST /api/v1/conversations/:id/messages`、`GET /api/v1/conversations/:id/stream` | `[部分实现]` | 会话列表/消息分页/发送均已实现（`server/routes/conversationRoutes.ts`）；运行中 steer 或无能力时下一轮降级；不生成助手回复 |
| 06 | 任务 Tasks | `GET /api/v1/tasks`、`POST /api/v1/tasks`、`PATCH /api/v1/tasks/:id/status` | `[已实现]` | SQLite 落库、集中状态机、乐观锁与幂等 |
| 07 | 模型来源 Providers | `GET/POST /api/v1/model-providers`、`DELETE /api/v1/model-providers/:id`、`POST /api/v1/model-providers/:id/test` | `[已实现]` | 列表（支持 `kind/enabled/page/pageSize`，按 `id` 升序）/创建/删除/连接测试已实现；Key 仅后端，响应只回 `hasKey/apiKeyLast4` |
| 08 | 内置模型网关 | `GET /api/v1/model-gateway/status`、`POST /api/v1/model-gateway/start`、`POST /api/v1/model-gateway/stop` | `[待实现]` | 管理 Magpie 子进程，动态端口 + 健康检查 |
| 09 | 执行者 Executors | `GET/POST /api/v1/executors`、`PATCH/DELETE /api/v1/executors/:id` | `[已实现]` | 列表（支持 `providerId/permission/page/pageSize`）/创建/更新/软删除已实现 |
| 10 | 审批 Approvals | `GET /api/v1/approvals`、`POST /api/v1/approvals/:id/decision`、`POST /api/v1/approvals/:id/resubmit` | `[已实现]` | 状态机、驳回重提、终态保护、Commit SHA 校验 |
| 11 | 运行 Runs | `GET /api/v1/runs`、`POST /api/v1/runs/:id/steer`、`PATCH /api/v1/runs/:id/state`、`GET /api/v1/runs/:id/logs` | `[部分实现]` | 列表/详情/创建/终止/日志/steer 已实现（创建仅 Fake）；暂停/恢复属 MVP 不做 |
| 12 | 存证 Evidence | `GET/POST /api/v1/evidence`、`PATCH /api/v1/evidence/:fileId/verify` | `[已实现]` | 服务端 SHA-256、二次确认、核验记录、终态保护 |
| 13 | 工作流 Workflows | `GET/POST /api/v1/workflows` | `[待实现]` | 流水线编排与试运行 |

---

## 五、本地文件系统域 `[已实现]`

### 5.1 `GET /api/v1/fs/list`

列出目录下的子目录（不返回普通文件，不执行 shell）。

**鉴权**：`X-Nexus-Local-Token` 或 Cookie `nexus_local_token`；Host 必须回环；Origin 若存在必须同源。

**Query**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `path` | `string` | 否 | 目录路径；支持 `H:\项目`、`D:\`、`DRIVES://`、POSIX 路径 |
| `platform` | `'win32' \| 'posix'` | 否 | demo 模式默认根目录 |

**请求示例**

```http
GET /api/v1/fs/list?path=H%3A%5C%E9%A1%B9%E7%9B%AE&platform=win32
X-Nexus-Local-Token: <LOCAL_TOKEN>
```

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8a1-7f2c11",
  "timestamp": 1760087280000,
  "revision": 1025,
  "data": {
    "path": "H:\\项目",
    "parent": "H:\\",
    "currentPath": "H:\\项目",
    "parentPath": "H:\\",
    "entries": [
      {
        "name": "NexusAgent",
        "path": "H:\\项目\\NexusAgent",
        "type": "dir",
        "isGit": true,
        "branch": "main",
        "hasChildren": true
      }
    ],
    "truncated": false,
    "isDemoData": false
  }
}
```

**分页与排序**：不适用；单次最多 `500` 项（`MAX_FS_LIST_ENTRIES`），超出置 `truncated: true`，按名称升序。

**幂等**：只读，天然幂等。

**错误码**

| code | HTTP | 场景 |
| :--- | :--- | :--- |
| `40002` | 400 | 路径指向普通文件、路径格式不合法 |
| `40100` | 401 | 缺少令牌 |
| `40300` | 403 | Host/Origin 不合法、令牌不匹配、符号链接越界、无权限 |
| `40400` | 404 | 目录不存在 |

---

### 5.2 `POST /api/v1/projects/open`

打开本地目录为项目；目录存在且为目录时返回 Git 分支信息或非 Git 警告。

**鉴权**：同 `fs/list`。

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `path` | `string` | 是 | 绝对路径；必须为目录 |

```json
{
  "path": "H:\\项目\\NexusAgent"
}
```

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8b2-9c3d44",
  "timestamp": 1760087300000,
  "revision": 1026,
  "data": {
    "id": "proj-1760087300000-a1b2",
    "name": "NexusAgent",
    "path": "H:\\项目\\NexusAgent",
    "branch": "main",
    "isGit": true,
    "directory_path": "H:\\项目\\NexusAgent",
    "project": {
      "id": "proj-1760087300000-a1b2",
      "name": "NexusAgent",
      "status": "正常运行",
      "branch": "main",
      "commit": "HEAD",
      "candidateBranch": "main",
      "candidateCommit": "HEAD",
      "updatedAt": "刚刚",
      "directory": "H:\\项目\\NexusAgent",
      "directory_path": "H:\\项目\\NexusAgent",
      "isGit": true
    },
    "warning": null,
    "isDemoData": false
  }
}
```

非 Git 目录时 `isGit: false`、`branch: "无 Git"`，并返回：

```json
{
  "warning": "非 Git 目录：将无法使用工作树隔离与分支对比功能"
}
```

**分页与排序**：不适用。

**幂等**：按归一化路径幂等；已存在项目返回原 `id`，不重复创建。

**错误码**：`40002`（非绝对路径/目标为文件）、`40100`、`40300`、`40400`。

---

## 六、健康、首屏与项目域

### 6.1 `GET /api/health` `[已实现]`

```json
{
  "ok": true,
  "mode": "demo",
  "dataMode": "demo",
  "sqliteDriver": "better-sqlite3"
}
```

不带统一信封；用于存活探测。`mode` 表示文件系统模式，`dataMode` 表示数据模式，`sqliteDriver` 为当前实际使用的 SQLite 驱动（`better-sqlite3` 或 `node:sqlite`）。

### 6.2 `GET /api/v1/bootstrap` `[已实现]`

返回首屏内存快照（`store`）：

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8a1-7f2c11",
  "timestamp": 1760087280000,
  "revision": 1025,
  "data": {
    "projects": [],
    "conversations": [],
    "tasks": [],
    "evidenceFiles": [],
    "runs": [],
    "workflows": [],
    "agents": [],
    "approvals": [],
    "notifications": []
  }
}
```

**当前实现**：demo 模式返回 `INITIAL_*` 内存种子；real 模式返回 SQLite 中已落库的项目、目标/会话、任务、审批与存证，未接入的 `runs/workflows/agents/notifications` 为空数组，绝不回落演示数据。两种模式都没有 `modelProviders`、`executors`、`currentUser`。

**目标契约**：建议增加 `modelProviders`、`executors`、`currentUser`，并支持 `?projectId=` 过滤；待确认。

**分页**：不适用（首屏快照）。

### 6.3 `GET /api/v1/projects` `[已实现]`

**Query**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `status` | `'正常运行' \| '构建中' \| '需关注'` | 否 | 精确过滤 |
| `keyword` | `string` | 否 | 目标契约：匹配名称/目录，长度 <= 64 |
| `page` / `pageSize` / `sort` / `order` | — | 否 | 目标契约分页 |

**响应示例（目标分页）**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8a1-7f2c11",
  "timestamp": 1760087280000,
  "revision": 1025,
  "data": {
    "items": [
      {
        "id": "proj-cs",
        "name": "客服智能平台",
        "status": "正常运行",
        "branch": "main",
        "commit": "a1b2c3d",
        "candidateBranch": "work/integration",
        "candidateCommit": "f6e7d8c",
        "updatedAt": "2026-10-10 14:28",
        "directory": "/workspace/ai-company"
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

**当前实现差异**：返回 `ApiResponse<ProjectItem[]>`，无分页、无 `keyword`。

**排序**：目标默认 `updatedAt desc`；当前保持种子顺序。

**幂等**：只读。

**错误码**：`40002`（status 非法）、`50000`。

### 6.4 `GET /api/v1/contracts` `[已实现]`

返回 `API_CONTRACT_SPECIFICATIONS` 数组（9 条前端契约规格）。

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8a1-7f2c11",
  "timestamp": 1760087280000,
  "revision": 1025,
  "data": [
    {
      "id": "contract-projects",
      "mockSourceConstant": "INITIAL_PROJECTS (ProjectItem[])",
      "entityName": "ProjectItem (工程工作空间)",
      "moduleName": "全局顶栏 / 项目切换器",
      "method": "GET",
      "path": "/api/v1/projects",
      "summary": "获取当前租户下已挂载的研发工程列表、主干分支 SHA 与候选集成状态",
      "slaTargetMs": 45,
      "cacheStrategy": "SWR (Stale-While-Revalidate) 30s + WebSocket git.push 增量失效",
      "validationRules": [],
      "requestExample": "GET /api/v1/projects?status=正常运行",
      "responseExample": "{\"code\":0,...}"
    }
  ]
}
```

**分页**：不适用。

---

## 七、目标域 `[部分实现]`

> 7.1 列表、7.2 创建、7.3 拆分决策已实现并落库；7.4 目标上下文聚合未实现。

### 7.1 `GET /api/v1/goals`

**Query**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `projectId` | `string` | 否 | 按项目过滤 |
| `threadStatus` | `'idle' \| 'running' \| 'pending_approval'` | 否 | 按线程状态过滤 |
| `page` / `pageSize` / `sort` / `order` | — | 否 | 默认 `updatedAt desc` |

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8g1-2b3c4d",
  "timestamp": 1760087420000,
  "revision": 1031,
  "data": {
    "items": [
      {
        "id": "conv-1",
        "projectId": "proj-cs",
        "title": "系统架构设计与落地规划",
        "pinned": true,
        "updatedAt": "14:28",
        "mode": "router",
        "primaryAgentId": "agent-arch",
        "threadStatus": "running",
        "goalKind": "collab",
        "goalTaskIds": ["task-1", "task-2", "task-3a", "task-3b"],
        "messages": []
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

**说明**：`Goal` 当前就是 `Conversation` 投影；列表可省略 `messages`，详情必须返回完整消息。

### 7.2 `POST /api/v1/goals`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `projectId` | `string` | 是 | 项目 |
| `prompt` | `string` | 是 | 目标文本，1..8000 |
| `divisionMode` | `'auto' \| 'single' \| 'collab'` | 是 | 分工方式 |
| `providerId` | `ModelProviderId` | 是 | 模型来源 |
| `model` | `string` | 是 | 模型名 |
| `autoDispatch` | `boolean` | 否 | 是否自动派发，默认 true |

```json
{
  "projectId": "proj-cs",
  "prompt": "重构 SSE 流式协议并补齐断网重连回归测试",
  "divisionMode": "auto",
  "providerId": "codex",
  "model": "gpt-5.3-codex",
  "autoDispatch": true
}
```

**响应示例（自动 + 复杂目标，返回拆分建议）**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8g2-3c4d5e",
  "timestamp": 1760087430000,
  "revision": 1032,
  "data": {
    "goal": {
      "id": "conv-1760087430000",
      "projectId": "proj-cs",
      "title": "重构 SSE 流式协议并补齐断网重连回归测试",
      "pinned": false,
      "updatedAt": "刚刚",
      "mode": "single",
      "primaryAgentId": "exec-codex",
      "threadStatus": "idle",
      "goalKind": "single",
      "goalAutoClassified": true,
      "goalTaskIds": ["task-single-1760087430000"],
      "messages": []
    },
    "splitSuggestion": {
      "id": "split-1760087430000",
      "taskCount": 3,
      "executorCount": 3,
      "usageMultiplier": 3,
      "reason": "包含多步/大范围关键词「重构」（演示规则）",
      "status": "pending",
      "proposedPlan": {
        "id": "plan-1760087430000",
        "intentSummary": "重构 SSE 流式协议并补齐断网重连回归测试",
        "totalEstimatedTokens": 2680,
        "totalEstimatedCostRmb": 0.12,
        "dispatched": false,
        "steps": [
          {
            "id": "rds-1-1760087430000",
            "agentId": "exec-claude",
            "agentName": "Claude Code",
            "agentRole": "做评审与方案梳理",
            "taskSummary": "输出 SSE 增量协议与 revision 对账方案",
            "estimatedTokens": 980,
            "estimatedCostRmb": 0.04,
            "status": "pending"
          }
        ]
      }
    }
  }
}
```

**幂等**：支持 `Idempotency-Key`；同一 Key 重复提交返回同一 `goal.id` 与 `splitSuggestion.id`。

**分页**：不适用。

**错误码**：`40002`、`40904`（预算暂停）、`42201`（Agent 不可用）、`50000`。

### 7.3 `POST /api/v1/goals/:id/split`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `decision` | `'accept' \| 'continue'` | 是 | 同意拆分 / 继续独立 |
| `suggestionId` | `string` | 是 | 拆分建议 ID |
| `planId` | `string` | 否 | 建议派发计划 ID |

```json
{
  "decision": "accept",
  "suggestionId": "split-1760087430000",
  "planId": "plan-1760087430000"
}
```

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8g3-4d5e6f",
  "timestamp": 1760087440000,
  "revision": 1033,
  "data": {
    "goalId": "conv-1760087430000",
    "mode": "router",
    "goalKind": "collab",
    "splitSuggestionDismissed": false,
    "createdTaskIds": [
      "task-split-1760087440000-1",
      "task-split-1760087440000-2",
      "task-split-1760087440000-3"
    ],
    "dispatched": true
  }
}
```

**幂等**：同一 `suggestionId` 已 `accepted` 时返回首次结果，不重复创建任务。

**错误码**：`40002`、`40400`（目标/建议不存在）、`40003`（建议已 dismissed）、`40904`。

### 7.4 `GET /api/v1/goals/:id/context` `[待实现]`

返回目标上下文聚合（右侧面板与浮层共用）：

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8g4-5e6f7a",
  "timestamp": 1760087450000,
  "revision": 1034,
  "data": {
    "progress": {
      "items": [
        {
          "id": "task-3a",
          "number": "3. 前端",
          "title": "前端流式组件开发与打字机动效",
          "status": "进行中",
          "ownerName": "Codex",
          "progress": 60
        }
      ],
      "completedCount": 0,
      "totalCount": 1
    },
    "outputs": [],
    "used": {
      "executors": [
        {
          "id": "exec-codex",
          "name": "Codex",
          "providerId": "codex",
          "model": "gpt-5.3-codex"
        }
      ],
      "modelSources": [
        {
          "id": "codex",
          "name": "Codex CLI",
          "sourceLabel": "本机订阅",
          "model": "gpt-5.3-codex"
        }
      ],
      "project": {
        "name": "客服智能平台",
        "directory": "/workspace/ai-company",
        "branch": "main",
        "fileCount": 5
      },
      "runs": {
        "count": 1,
        "primaryRunId": "run-1",
        "latestStatus": "运行中"
      },
      "usage": {
        "costRmbText": "¥0.42",
        "tokenText": "18.4K",
        "primaryRunId": "run-1"
      }
    }
  }
}
```

**分页**：不适用。

**错误码**：`40400`。

---

## 八、对话与 SSE 域

### 8.1 `GET /api/v1/conversations`

**Query**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `projectId` | `string` | 否 | 按项目过滤 |
| `mode` | `'router' \| 'single' \| 'multi'` | 否 | 会话模式 |
| `goalKind` | `'single' \| 'collab'` | 否 | 目标类型 |
| `page` / `pageSize` / `sort` / `order` | — | 否 | 默认 `updatedAt desc` |

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8h1-6f7a8b",
  "timestamp": 1760087460000,
  "revision": 1035,
  "data": {
    "items": [
      {
        "id": "conv-2",
        "projectId": "proj-cs",
        "title": "多执行者联调：流式响应与任务分发",
        "subtitle": "Claude Code、Codex、Codex · 测试 3 个执行者团队协作会话",
        "pinned": true,
        "updatedAt": "10-10 11:42",
        "mode": "multi",
        "primaryAgentId": "exec-codex",
        "messages": []
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

**分页**：默认 `updatedAt desc`；`pinned` 可优先排序（待确认）。

**幂等**：只读。

### 8.2 `POST /api/v1/conversations/:id/messages` `[演示/内存实现]`

**当前实现**：调用 Gemini（若配置 `GEMINI_API_KEY`）或返回固定 fallback 文本；**不是 SSE**，不写入 `store.conversations`。

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `content` | `string` | 是 | 1..8000 字符 |
| `modelName` | `string` | 否 | 默认 `GPT-4o` |
| `mode` | `'single' \| 'multi'` | 否 | 默认 `single`；**无法表达 `router`** |
| `projectName` | `string` | 否 | 默认 `客服智能平台` |

```json
{
  "content": "@系统架构师 请评审 SSE 断网重连方案",
  "modelName": "GPT-4o",
  "mode": "multi",
  "projectName": "客服智能平台"
}
```

**当前响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8h2-7a8b9c",
  "timestamp": 1760087470000,
  "revision": 1036,
  "data": {
    "conversationId": "conv-1",
    "mode": "multi",
    "modelName": "GPT-4o",
    "reply": "已收到指令并完成工程快照分析：\n\n1. **分支基线**：当前聚焦在 `main @ a1b2c3d`..."
  }
}
```

**目标契约**：应返回 `userMessageId` + `replyMessage`，并通过 `GET /conversations/:id/stream` 推送增量；见 8.3。

**分页**：不适用。

**幂等**：目标支持 `Idempotency-Key`；当前无。

**错误码**：`40002`（content 空/超长）、`40400`（会话不存在，目标契约）、`40904`、`50400`。

### 8.3 `GET /api/v1/conversations/:id/stream` `[已实现]`

**请求头**

| 头 | 必填 | 说明 |
| :--- | :--- | :--- |
| `Accept` | 是 | `text/event-stream` |
| `Last-Event-ID` | 否 | 上次收到的 `revision` |

**事件示例**

```text
id: 1026
event: turn.status
data: {"status":"running"}

id: 1027
event: item.text.delta
data: {"channel":"reasoning_summary","delta":"正在核对 SSE 重放窗口..."}

id: 1028
event: item.text.delta
data: {"channel":"answer","delta":"建议将 EventStore 保留窗口..."}

id: 1029
event: item.completed
data: {"latencySec":1.82,"tokens":412}
```

**续传规则**：见 `docs/DOMAIN_MODEL.md` 5.3；窗口 5 分钟 / 2048 条；超出返回 `40903 REVISION_GAP`（已实现）。

**心跳/重连**：心跳已实现（`event: heartbeat`，默认 15 秒，不带 `id`）；客户端重连退避与最大重试次数仍待确认。

**当前实现差异**：当前只推送领域状态事件（`aggregateType/aggregateId/goalId/eventType/sequence/actorType/createdAt`），不推送上方示例中的 `item.text.delta` 增量；前端收到事件后重新拉取快照。示例中的 token 级流式事件仍是目标契约。

**错误码**：`40400`、`40903`、`50400`。

---

## 九、任务域

### 9.1 `GET /api/v1/tasks` `[已实现]`

**Query**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `status` | `TaskStatus` | 否 | 任务状态 |
| `ownerId` | `string` | 否 | 执行者 ID |
| `goalId` | `string` | 否 | 目标 ID（后端需建立 goal-task 关联；当前只有 `goalTitle`） |
| `page` / `pageSize` / `sort` / `order` | — | 否 | 默认 `startedAt desc` |

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8i1-8b9c0d",
  "timestamp": 1760087480000,
  "revision": 1037,
  "data": {
    "items": [
      {
        "id": "task-3a",
        "number": "3. 前端",
        "title": "前端流式组件开发与打字机动效",
        "description": "实现 ChatPanel、MessageList 与 unified diff 渲染器",
        "status": "进行中",
        "ownerId": "exec-codex",
        "ownerName": "Codex",
        "upstreamName": "系统架构设计 (2.)",
        "goalTitle": "系统架构设计与落地规划",
        "branch": "work/fe-chat",
        "startedAt": "10-10 11:20",
        "duration": "3h12m",
        "progress": 60,
        "fileCount": 5,
        "primaryFile": "ChatPanel.tsx",
        "additions": 18,
        "deletions": 4,
        "latestCommitMsg": "支持行内 unified diff 展开收起",
        "latestCommitHash": "a1b2c3d",
        "latestCommitTime": "10-10 11:42",
        "nextStep": "编写 Playwright E2E 页面截屏测试",
        "notes": "目前 12 个前端单元测试均已通过。",
        "dependencies": ["task-2"],
        "parallelGroup": "step-3"
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

**排序**：默认 `startedAt desc`；支持 `progress`、`latestCommitTime`。

**错误码**：`40002`。

### 9.2 `POST /api/v1/tasks` `[已实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `title` | `string` | 是 | 2..120 字符 |
| `ownerId` | `string` | 否 | 默认 `agent-arch` |
| `branch` | `string` | 否 | 默认 `work/integration`；必须匹配 `/^[a-zA-Z0-9._/-]+$/` |
| `dependencies` | `string[]` | 否 | 默认 `["task-4"]` |

```json
{
  "title": "补充断网重连自动化回归测试",
  "ownerId": "agent-qa",
  "branch": "work/integration",
  "dependencies": ["task-4"]
}
```

**当前响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8c3-1a2b3c",
  "timestamp": 1760087320000,
  "revision": 1027,
  "data": {
    "id": "task-1760087320000",
    "number": "8.",
    "title": "补充断网重连自动化回归测试",
    "description": "由工作台指派生成: 补充断网重连自动化回归测试",
    "status": "进行中",
    "ownerId": "agent-qa",
    "ownerName": "Codex",
    "upstreamName": "代码合并 (4.)",
    "branch": "work/integration",
    "startedAt": "刚刚",
    "duration": "预计 30m",
    "progress": 0,
    "fileCount": 1,
    "primaryFile": "执行计划.md",
    "additions": 12,
    "deletions": 0,
    "latestCommitMsg": "自动创建子研发任务节点",
    "latestCommitHash": "99c1d2e",
    "latestCommitTime": "刚刚",
    "nextStep": "分发代码实现",
    "notes": "补充断网重连自动化回归测试",
    "dependencies": ["task-4"]
  }
}
```

**当前实现差异**：任务落库到 SQLite；`ownerName/upstreamName/startedAt/duration/fileCount/primaryFile/additions/deletions/latestCommit*` 等未采集字段为 `null`（前端只做占位展示），不再返回固定演示值。状态默认 `待开始`，版本从 `1` 开始。

**幂等**：支持 `Idempotency-Key`；同一 Key 同请求体返回首次结果，不同请求体返回 `40901`。

**错误码**：`40002`、`40904`、`50000`。

### 9.3 `PATCH /api/v1/tasks/:id/status` `[已实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `status` | `TaskStatus` | 是 | 目标状态 |
| `note` | `string` | 否 | 备注 |
| `commitHash` | `string` | 否 | 变更绑定的短 SHA；与任务当前提交不一致返回 `40902` |

```json
{
  "status": "待审批",
  "note": "前端单测与 E2E 已通过，提交人工审批",
  "commitHash": "a1b2c3d"
}
```

**响应示例**：返回更新后的完整 `TaskNode`。

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8c4-2b3c4d",
  "timestamp": 1760087330000,
  "revision": 1028,
  "data": {
    "id": "task-3a",
    "number": "3. 前端",
    "title": "前端流式组件开发与打字机动效",
    "description": "实现 ChatPanel、MessageList 与 unified diff 渲染器",
    "status": "待审批",
    "ownerId": "exec-codex",
    "ownerName": "Codex",
    "upstreamName": "系统架构设计 (2.)",
    "goalTitle": "系统架构设计与落地规划",
    "branch": "work/fe-chat",
    "startedAt": "10-10 11:20",
    "duration": "3h12m",
    "progress": 100,
    "fileCount": 5,
    "primaryFile": "ChatPanel.tsx",
    "additions": 18,
    "deletions": 4,
    "latestCommitMsg": "前端单测与 E2E 全部通过",
    "latestCommitHash": "a1b2c3d",
    "latestCommitTime": "刚刚",
    "nextStep": "等待人工审批",
    "notes": "前端单测与 E2E 已通过，提交人工审批",
    "dependencies": ["task-2"],
    "parallelGroup": "step-3"
  }
}
```

**状态转换**：见 `docs/DOMAIN_MODEL.md` 4.2；非法转换返回 `40003`（已实现）。

**幂等**：同一目标状态的重复 PATCH 视为幂等；`commitHash` 不一致返回 `40902`（已实现）。

**错误码**：`40002`、`40003`、`40400`、`40902`。

---

## 十、模型来源、网关与执行者

### 10.1 `GET /api/v1/model-providers` `[已实现]`

**Query**：`kind: 'subscription' | 'custom-api'`、`enabled: boolean`、`page/pageSize`；默认按 `id` 升序。

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8j1-9c0d1e",
  "timestamp": 1760087490000,
  "revision": 1038,
  "data": {
    "items": [
      {
        "id": "custom-api",
        "name": "自定义模型",
        "shortBadge": "M",
        "kind": "custom-api",
        "supportsCustomGateway": "verified",
        "supportsCustomGatewayDetail": "内置网关层：OpenAI Chat / Anthropic / Responses 协议转换已实测",
        "enabled": true,
        "configured": true,
        "models": ["DeepSeek/deepseek-chat", "DeepSeek/deepseek-reasoner"],
        "gatewayStatus": "running",
        "gatewayPort": "dynamic",
        "gatewayActualPort": 64288,
        "gatewayVendors": [
          {
            "id": "vendor-deepseek",
            "name": "DeepSeek",
            "protocol": "openai",
            "baseUrl": "https://api.deepseek.com/v1",
            "models": ["deepseek-chat", "deepseek-reasoner"],
            "requiresKey": true,
            "hasKey": true,
            "apiKeyLast4": "DEMO",
            "preset": true
          }
        ]
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

**注意**：返回的是 `ModelProviderConfig`，不是 `CustomModelVendor[]`；厂商在 `gatewayVendors` 内。

**模式差异（2026-11-25）**：上方是 demo 示例（`gatewayActualPort: 64288`、演示厂商）。real 模式不返回演示账号、`loggedIn: true`、固定网关端口或演示厂商；订阅来源的 `accountLabel/loggedIn/loginCheckStatus` 为 `null`，`custom-api` 的 `gatewayStatus/gatewayPort/gatewayActualPort` 为 `null`，`gatewayVendors` 来自数据库（未配置为空数组）。订阅来源的 `models` 仍取自静态目录，前端标注“未验证模型名”。`GET` 已支持 `kind/enabled/page/pageSize`，默认按 `id` 升序返回分页对象（RE-2 C `e509f85`，合并 `4718787`）。

**幂等**：只读。

### 10.2 `POST /api/v1/model-providers` `[已实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `name` | `string` | 是 | 1..40 字符 |
| `protocol` | `'openai' \| 'anthropic'` | 是 | 默认 `openai` |
| `baseUrl` | `string` | 是 | 必须 `http(s)://` |
| `apiKey` | `string` | 条件 | `requiresKey=true` 时必填；只传后端 |
| `models` | `string[]` | 是 | 1..32 个，去重 |
| `requiresKey` | `boolean` | 否 | 默认 true |

```json
{
  "name": "Kimi",
  "protocol": "openai",
  "baseUrl": "https://api.moonshot.cn/v1",
  "apiKey": "<API_KEY_PLACEHOLDER>",
  "models": ["kimi-k2", "moonshot-v1-8k"],
  "requiresKey": true
}
```

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8j2-0d1e2f",
  "timestamp": 1760087500000,
  "revision": 1039,
  "data": {
    "id": "vendor-1760087500000",
    "name": "Kimi",
    "protocol": "openai",
    "baseUrl": "https://api.moonshot.cn/v1",
    "models": ["kimi-k2", "moonshot-v1-8k"],
    "requiresKey": true,
    "hasKey": true,
    "apiKeyLast4": "9x2f",
    "preset": false
  }
}
```

**幂等**：`Idempotency-Key`；同一 Key 返回同一 `vendor.id`。

**错误码**：`40002`（名称超长/URL 非法/模型为空/Key 缺失）、`40901`。

### 10.3 `DELETE /api/v1/model-providers/:id` `[已实现]`

**响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8j3-1e2f3a",
  "timestamp": 1760087510000,
  "revision": 1040,
  "data": { "id": "vendor-deepseek", "deleted": true }
}
```

**幂等**：删除不存在的厂商返回 `40400`；重复删除同一 ID 返回 `{ id, deleted: true }`（已实现，软删除）。

### 10.4 `POST /api/v1/model-providers/:id/test` `[已实现]`

**响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8j4-2f3a4b",
  "timestamp": 1760087520000,
  "revision": 1041,
  "data": {
    "ok": true,
    "protocol": "openai",
    "status": 200,
    "message": "连接成功",
    "latencyMs": 142
  }
}
```

**错误码**：`40400`、`50301`、`50400`。

### 10.5 内置网关接口 `[待实现]`

#### `GET /api/v1/model-gateway/status`

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8k1-3a4b5c",
  "timestamp": 1760087530000,
  "revision": 1042,
  "data": {
    "status": "running",
    "port": "dynamic",
    "actualPort": 64288
  }
}
```

失败时：

```json
{
  "status": "failed",
  "port": "dynamic",
  "actualPort": null,
  "error": "健康检查超时：/api/hello 在 10000ms 内未返回"
}
```

#### `POST /api/v1/model-gateway/start`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `port` | `'dynamic' \| number` | 否 | 默认 `dynamic` |

```json
{ "port": "dynamic" }
```

**行为**：以 `MAGPIE_NO_ACCOUNTS=1` 启动 Magpie 子进程，仅绑定 `127.0.0.1`，等待 `/api/hello` 健康检查通过；失败区分“端口被占用”与“健康检查超时”。

**幂等**：已在运行且端口一致时返回当前状态，不重复启动。

**错误码**：`50301`、`40900`（端口冲突）、`50400`。

#### `POST /api/v1/model-gateway/stop`

停止子进程并释放动态端口；已停止时返回 `stopped`，天然幂等。

**错误码**：`50301`、`50400`。

### 10.6 执行者接口 `[已实现]`

#### `GET /api/v1/executors`

**Query**：`providerId`、`permission`、`page/pageSize`。

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8l1-4b5c6d",
  "timestamp": 1760087540000,
  "revision": 1043,
  "data": {
    "items": [
      {
        "id": "exec-codex",
        "name": "Codex",
        "providerId": "codex",
        "model": "gpt-5.3-codex",
        "roleTag": "写代码与工程实现",
        "permission": "需审批"
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

#### `POST /api/v1/executors`

```json
{
  "name": "Codex · 测试",
  "providerId": "codex",
  "model": "o3-mini",
  "roleTag": "跑测试与回归验证",
  "permission": "只读"
}
```

响应返回完整 `ExecutorConfig`（含 `id: exec-*`）。

#### `PATCH /api/v1/executors/:id`

允许更新 `name/model/roleTag/permission`；`providerId` 变更需重新校验来源可用性。

**幂等**：PATCH 同一内容幂等；`Idempotency-Key` 可选。

**错误码**：`40002`、`40400`、`42201`（来源未登录/不可用）。

**当前实现差异**：`GET` / `POST` / `PATCH` / `DELETE` 已实现并落库（`DELETE` 为软删除）。`GET` 已支持 `providerId/permission/page/pageSize`，返回 `{items,total,page,pageSize,hasMore}`（RE-2 C `e509f85`，合并 `4718787`）。

---

## 十一、审批域

### 11.1 `GET /api/v1/approvals` `[已实现]`

**Query**

| 参数 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `goalId` | `string` | 否 | 仅返回该目标或其子任务关联的审批 |
| `taskId` | `string` | 否 | 按任务过滤 |
| `status` | `'待审批' \| '已批准' \| '已拒绝'` | 否 | 状态 |
| `page` / `pageSize` / `sort` / `order` | — | 否 | 默认 `timestamp desc` |

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8m1-5c6d7e",
  "timestamp": 1760087550000,
  "revision": 1044,
  "data": {
    "items": [
      {
        "id": "app-1",
        "goalId": "conv-1",
        "taskId": "task-3a",
        "title": "生产环境发布审批: 智能客服系统 v1.4",
        "type": "敏感发布",
        "requester": "Codex",
        "project": "客服智能平台",
        "timestamp": "2026-10-10 14:15",
        "status": "待审批",
        "actionSummary": "将 work/integration 分支合并至 main 并部署到生产集群，版本标签 v1.4",
        "impacts": [
          { "category": "Git", "detail": "合并 38 个提交至生产 main 分支" }
        ],
        "evidenceSummary": [
          { "label": "单元测试 12 / 12 全部通过", "passed": true }
        ],
        "reason": "智能客服 V1.4 新增 SSE 流式打字机支持，经测试符合生产准入规范。",
        "validityNote": "目标 Commit SHA: a1b2c3d，存证指纹验证一致。",
        "commitHash": "a1b2c3d"
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

**排序**：默认 `timestamp desc`；支持 `status`。

### 11.2 `POST /api/v1/approvals/:approvalId/decision` `[已实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `decision` | `'已批准' \| '已拒绝' \| '驳回'` | 是 | 审批结论 |
| `comment` | `string` | 否 | 备注 |
| `commitHash` | `string` | 条件 | 已实现：必须与审批单绑定的 Commit 一致，否则 `40902` |

```json
{
  "decision": "已批准",
  "comment": "测试与存证均通过，同意发布",
  "commitHash": "a1b2c3d"
}
```

**当前响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8h8-6f7a8b",
  "timestamp": 1760087450000,
  "revision": 1032,
  "data": {
    "approvalId": "app-1",
    "decision": "已批准",
    "comment": "测试与存证均通过，同意发布"
  }
}
```

**当前实现差异**：已落库并执行状态机；`驳回` 写入 `已驳回`（需 `comment`），`已批准`/`已拒绝` 为终态；`commitHash` 与审批单不一致返回 `40902`；版本不匹配返回 `40900`。

**幂等**：同一审批已终态时重复决策返回 `40003`（已实现）。

**错误码**：`40002`、`40400`、`40902`（Commit 过期）、`40003`。

---

## 十二、运行域

### 12.1 `GET /api/v1/runs` `[已实现]`

**Query**：`status`、`taskId`、`agentId`、`page/pageSize`；默认 `startedAt desc`。

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8n1-6d7e8f",
  "timestamp": 1760087560000,
  "revision": 1045,
  "data": {
    "items": [
      {
        "id": "run-1",
        "title": "前端流式组件单元测试与构建",
        "status": "运行中",
        "taskId": "task-3a",
        "taskTitle": "3. 前端流式组件开发与打字机动效",
        "agentId": "exec-codex",
        "agentName": "Codex",
        "workdir": "/workspace",
        "branch": "work/fe-chat",
        "model": "gpt-5.3-codex",
        "startedAt": "10-10 11:20",
        "duration": "3m12s",
        "cost": "¥ 0.42",
        "contextUsage": "38%",
        "tokens": "18.4K",
        "toolCallCount": 8,
        "currentStepTitle": "执行 Vitest 单元测试套件",
        "steps": [
          {
            "id": "rs-1",
            "timestamp": "11:20:03",
            "title": "任务初始化与环境校验",
            "description": "读取 3. 前端流式组件开发任务规范",
            "category": "初始化",
            "status": "completed",
            "duration": "0.8s"
          }
        ]
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

### 12.2 `POST /api/v1/runs/:runId/steer` `[已实现]`

向运行中的会话追加指令（RF-1 `eec2af1`）；与 `POST /conversations/:id/messages` 的运行中 steer 共用 `RunService.steer()`。

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `instruction` | `string` | 是 | 1..8000 字符（`server/routes/m3Routes.ts:417`） |

**处理顺序**：预算门禁 `assertNotPaused('运行中追加指令')` → 运行有 `goal_id` 时把指令落库为目标用户消息（`appendGoalUserMessage`）→ `RunService.steer()` 下发到活动会话（`server/routes/m3Routes.ts:415-428`）。

**当前响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8e5-7b8c9d",
  "timestamp": 1760087380000,
  "revision": 1029,
  "data": { "runId": "run-1", "delivery": "steer" }
}
```

**错误码**：`40002`（参数不合法）、`40400`（运行不存在）、`40003`（运行不在「运行中」）、`40904`（预算已暂停）、`42201`（活动会话不可用）、`42230`（适配器不支持 steer），见 `server/services/runService.ts:1422-1444`。

**幂等**：无；同一指令重复提交会重复下发。

### 12.3 `PATCH /api/v1/runs/:runId/state` `[待实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `action` | `'pause' \| 'resume' \| 'terminate'` | 是 | 动作 |
| `reason` | `string` | 否 | 终止原因 |

```json
{ "action": "terminate", "reason": "人工终止：环境凭证错误" }
```

**响应示例**：更新后的 `AgentRun`。

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8e6-8c9d0e",
  "timestamp": 1760087390000,
  "revision": 1030,
  "data": {
    "id": "run-1",
    "title": "前端流式组件单元测试与构建",
    "status": "已终止",
    "taskId": "task-3a",
    "taskTitle": "3. 前端流式组件开发与打字机动效",
    "agentId": "exec-codex",
    "agentName": "Codex",
    "workdir": "/workspace",
    "branch": "work/fe-chat",
    "model": "gpt-5.3-codex",
    "startedAt": "10-10 11:20",
    "duration": "3m12s",
    "cost": "¥ 0.42",
    "contextUsage": "38%",
    "tokens": "18.4K",
    "toolCallCount": 8,
    "currentStepTitle": "人工终止：环境凭证错误",
    "steps": []
  }
}
```

**状态转换**：见 `docs/DOMAIN_MODEL.md` 4.3；非法转换返回 `40003`。

**幂等**：同一 `action` 重复提交幂等；`terminate` 后再次 `resume` 返回 `40003`。

### 12.4 `GET /api/v1/runs/:id/logs` `[待实现]`

返回只读运行日志流（建议 `text/event-stream` 或 NDJSON）：

```text
{"ts":"2026-10-10T03:20:03.000Z","level":"info","stepId":"rs-1","message":"任务初始化与环境校验"}
{"ts":"2026-10-10T03:20:08.000Z","level":"info","stepId":"rs-2","message":"扫描 src 源码目录树"}
```

**约束**：只读，不提供交互式 Shell 或任意命令执行。

---

## 十三、存证域

### 13.1 `GET /api/v1/evidence` `[已实现]`

**Query**：`status`、`type`、`taskId`、`page/pageSize`；默认 `updatedAt desc`。

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8o1-7e8f9a",
  "timestamp": 1760087570000,
  "revision": 1046,
  "data": {
    "items": [
      {
        "id": "ev-5",
        "name": "前端自动化回归截屏.png",
        "size": "1.4 MB",
        "dimensions": "1920 × 1080",
        "type": "截屏存证",
        "taskGroup": "前端流式组件开发",
        "taskGroupCompleteness": "8/10",
        "taskId": "task-3a",
        "taskTitle": "3. 前端流式组件开发与打字机动效",
        "submitter": "Codex · 测试",
        "updatedAt": "10-10 11:48",
        "status": "已核验",
        "branch": "work/fe-chat",
        "commit": "a1b2c3d",
        "hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "chain": [
          {
            "id": "c1",
            "title": "截屏生成",
            "description": "Playwright 生成回归截屏",
            "timestamp": "10-10 11:48",
            "status": "completed"
          }
        ]
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

### 13.2 `POST /api/v1/evidence` `[已实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `name` | `string` | 是 | 文件名 |
| `type` | `EvidenceFile['type']` | 是 | 类型 |
| `taskId` | `string` | 是 | 关联任务 |
| `taskTitle` | `string` | 是 | 任务标题 |
| `branch` | `string` | 是 | 分支 |
| `commit` | `string` | 是 | 短 SHA |
| `content` | `string` | 否 | 正文/预览 |
| `hash` | `string` | 否 | 后端计算；客户端不得伪造 |

```json
{
  "name": "客户回复草稿-退款咨询.md",
  "type": "客户回复",
  "taskId": "task-3a",
  "taskTitle": "起草客户回复：退款咨询",
  "branch": "main",
  "commit": "a1b2c3d",
  "content": "# 客户回复草稿\n\n仅草稿，未自动发送。"
}
```

**响应示例**：完整 `EvidenceFile`，`hash` 由后端计算。

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8o2-9a0b1c",
  "timestamp": 1760087580000,
  "revision": 1047,
  "data": {
    "id": "ev-1760087580000",
    "name": "客户回复草稿-退款咨询.md",
    "size": "3.2 KB",
    "type": "客户回复",
    "taskGroup": "客户回复草稿",
    "taskGroupCompleteness": "1/1",
    "taskId": "task-3a",
    "taskTitle": "起草客户回复：退款咨询",
    "submitter": "Codex",
    "updatedAt": "刚刚",
    "status": "存证中",
    "branch": "main",
    "commit": "a1b2c3d",
    "hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "previewContent": "# 客户回复草稿\n\n仅草稿，未自动发送。",
    "chain": [
      {
        "id": "c1",
        "title": "草稿生成",
        "description": "由工作台生成客户回复草稿",
        "timestamp": "刚刚",
        "status": "completed"
      }
    ]
  }
}
```

**幂等**：按 `evidenceId` 或 `name + type` 去重；重复登记返回已存在记录，不重复写入。

**错误码**：`40002`、`40901`、`40400`。

### 13.3 `PATCH /api/v1/evidence/:fileId/verify` `[已实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `status` | `'已核验' \| '待归档' \| '驳回'` | 是 | 目标状态 |
| `note` | `string` | 否 | 驳回原因，<= 500 |

```json
{
  "status": "已核验",
  "note": "技术负责人校验 SHA-256 签名一致"
}
```

**当前响应**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8d4-4e5f6a",
  "timestamp": 1760087350000,
  "revision": 1028,
  "data": {
    "fileId": "ev-5",
    "status": "已核验",
    "note": "技术负责人校验 SHA-256 签名一致",
    "verifiedAt": "刚刚"
  }
}
```

**当前实现差异**：已落库并执行状态机；必须带 `note` 与 `confirm: true`，核验为 `已核验` 前服务端重新计算 SHA-256；记录 `verifiedBy/verifiedAt/note`；`已核验` 为终态。

**幂等**：同一 `fileId + status` 重复提交幂等；`已核验` 后再次核验返回 `40003`（已实现）。

**错误码**：`40002`、`40400`、`40003`。

---

## 十四、工作流域

### 14.1 `GET /api/v1/workflows` `[待实现]`

**Query**：`status`、`category`、`page/pageSize`；默认 `updatedAt desc`。

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8p1-8f9a0b",
  "timestamp": 1760087580000,
  "revision": 1047,
  "data": {
    "items": [
      {
        "id": "wf-3",
        "name": "存证文件完整性自动对账",
        "category": "合规审计",
        "description": "遍历所有项目交付物的 SHA-256 哈希值，比对存证记录并标记任何篡改异常。",
        "status": "已发布",
        "isPreset": true,
        "isShared": false,
        "nodeCount": 3,
        "approvalCount": 0,
        "branchCount": 1,
        "usageCount": 52,
        "updatedAt": "2026-10-05",
        "version": "v1.0",
        "creator": "系统内置",
        "avgDuration": "2m05s",
        "successRate": "94%",
        "requiredConnectors": [
          { "name": "存证加密引擎", "connected": true },
          { "name": "数据库连接器", "connected": true }
        ],
        "nodes": [
          {
            "id": "wn-3-1",
            "type": "触发器",
            "title": "定时触发",
            "summary": "每天 00:00 触发对账"
          },
          {
            "id": "wn-3-2",
            "type": "脚本执行",
            "title": "读取文件哈希并比对",
            "summary": "核验 SHA-256 签名"
          },
          {
            "id": "wn-3-3",
            "type": "智能体协同",
            "title": "生成对账审计报告",
            "summary": "输出篡改告警通知"
          }
        ]
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "hasMore": false
  }
}
```

### 14.2 `POST /api/v1/workflows` `[待实现]`

**Request Body**

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `name` | `string` | 是 | 2..80 字符 |
| `description` | `string` | 否 | 描述 |
| `fromPresetId` | `string` | 否 | 从预置工作流复制 |
| `nodes` | `WorkflowNode[]` | 条件 | 自定义时至少 1 个触发器 + 1 个执行节点 |

```json
{
  "name": "PR 自动化校验与安全发布流水线",
  "description": "拉取分支代码并执行静态检测与回归测试",
  "fromPresetId": "wf-1"
}
```

**响应示例**

```json
{
  "code": 0,
  "message": "OK",
  "traceId": "nx-m9x8f6-0a1b2c",
  "timestamp": 1760087400000,
  "revision": 1030,
  "data": {
    "id": "wf-1760087400000",
    "version": "v0.1 草稿",
    "status": "草稿",
    "nodeCount": 5
  }
}
```

**幂等**：支持 `Idempotency-Key`；同一 Key 返回同一 `wf.id`。

**错误码**：`40002`、`40400`（preset 不存在）、`40901`。

---

## 十五、右侧面板所需数据

以下字段供「本次目标」浮层与右侧标签页文档面板消费。当前前端均由本地演示状态提供，待接入真实后端时按需补充。

### 15.1 目标上下文聚合

可选聚合接口 `GET /api/v1/goals/:id/context`，或由前端组合现有端点：

- `progress`：当前目标关联的任务列表（`id`、`number`、`title`、`status`、`ownerName`、`progress`）。
- `outputs[]`：当前目标的全部输出项，需包含 `id`、`title`、`tag`（`MD / DIFF / 草稿 / ZIP / 日志` 等）、`kind`、`evidenceId?`、`fileSize?`、`content`（Markdown 源码 / Diff 原文 / 客户回复草稿正文，供预览、源码视图、复制、下载 `.md` 与打印使用）、`fileDiff?`（结构化变更行）。
- `used`：本次目标实际使用的 `executors[]`、`modelSources[]`、`project`、`runs`、`usage` 及关联 `workflow?`。

### 15.2 「添加到项目」存证登记

- 复用 `POST /api/v1/evidence`。
- 幂等去重：已登记的同 `evidenceId` 或同 `name + type` 返回已存在提示，不重复写入。

### 15.3 子智能体列表

`GET /api/v1/goals/:id/subagents` 返回：

```json
{
  "id": "sa-ast-scanner",
  "name": "SubAgent-AST-Scanner",
  "providerId": "codex",
  "executorName": "Codex",
  "status": "running",
  "relativeTime": "刚刚",
  "taskId": "task-3a",
  "taskNumber": "3. 前端",
  "taskTitle": "前端流式组件开发与打字机动效",
  "model": "gpt-5.3-codex",
  "duration": "1m 24s",
  "tokenUsage": "14.2k tok",
  "costRmb": "¥0.09",
  "resultSummary": "由 Codex 派发扫描当前目标组件树与增量 Diff。",
  "changedFileIds": ["chg-sup-settings"]
}
```

`status` 取值：`running | completed | failed | paused | stopped`。

控制动作：`POST /api/v1/goals/:id/subagents/:subAgentId/{pause|resume|stop}`（当前前端为演示状态切换）。

### 15.4 目标文件变更

`GET /api/v1/goals/:id/changes?scope=last_turn|all_goal|uncommitted&subAgentId=...` 返回：

```json
{
  "summary": { "fileCount": 1, "additions": 95, "deletions": 32 },
  "files": [
    {
      "id": "chg-sup-settings",
      "filePath": "src/components/modules/SettingsModule.tsx",
      "branch": "work/fe-chat",
      "additions": 95,
      "deletions": 32,
      "scopes": ["last_turn", "all_goal", "uncommitted"],
      "subAgentId": "sa-diff-auditor",
      "taskId": "task-3a",
      "diff": {
        "id": "diff-sup-settings",
        "branch": "work/fe-chat",
        "filePath": "src/components/modules/SettingsModule.tsx",
        "additions": 95,
        "deletions": 32,
        "lines": [
          { "oldLine": 118, "newLine": 118, "type": "context", "content": "export const SettingsModule: React.FC = () => {" }
        ]
      }
    }
  ]
}
```

撤销变更：`POST /api/v1/goals/:id/changes/revert`，请求体 `{ "fileIds": ["chg-sup-settings"] }`，执行工作树文件回滚并返回最新变更摘要（当前前端在确认弹窗后仅从本地演示变更列表移除）。

### 15.5 存证

`EvidenceFile` 完整字段见 `docs/DOMAIN_MODEL.md` 2.9。右侧存证标签需要：

- 列表：`id`、`name`、`type`、`status`、`taskGroup`、`taskGroupCompleteness`、`updatedAt`。
- 详情：`previewContent`、`hash`、`branch`、`commit`、`chain[]`。
- 操作：核验/待归档/驳回（`PATCH /evidence/:fileId/verify`）。

### 15.6 运行与终端

- 运行列表/详情：`AgentRun` + `RunStep`。
- 右侧「终端」标签只消费只读运行日志流 `GET /api/v1/runs/:id/logs`，不提供交互式 Shell 或任意命令执行接口。
- 侧边聊天为独立演练会话（当前演示）。

### 15.7 新标签页

`NewTabSearchResult`：`id`、`kind: 'output' | 'file' | 'task' | 'subagent'`、`title`、`subtitle`、`tag?`、`outputId?`、`taskId?`、`subAgentId?`、`changeFileId?`。

搜索数据可来自 outputs、evidence、tasks、subagents 的合并索引；当前为前端本地搜索。

### 15.8 编排模板面板

`WorkflowsModule` 的右侧面板不是 `RightPanelTabKind`，而是：

`WorkflowsPanelTabKind = 'workflow' | 'newtab' | 'filter_preset' | 'filter_mine' | 'filter_running' | 'filter_alert'`。

需要数据：

- `WorkflowItem`（名称、状态、节点数、审批数、分支数、最近运行）。
- `WorkflowNode[]`（类型、标题、命令、工作目录、超时、失败策略）。
- `requiredConnectors[]`（连接器名 + 是否已连接）。

### 15.9 面板标签状态

`RightPanelTab`：

```json
{
  "id": "output:ev:ev-5",
  "kind": "output",
  "title": "前端自动化回归截屏.png",
  "outputId": "ev:ev-5",
  "evidenceId": "ev-5"
}
```

单例：`tasks`、`subagents`、`changes`、`terminal`；`output` 按 `outputId` 去重；`evidence` 按 `evidenceId` 去重；`newtab`、`sidechat` 可多个。

---

## 十六、内置模型网关定位（保留并细化）

### 16.1 定位

NexusAgent Workbench **不直接调用上游模型 API**。自定义模型统一由随应用分发的 Magpie 承接：

- 仅监听 `127.0.0.1`，不暴露公网。
- 负责 OpenAI Chat / OpenAI Responses / Anthropic Messages / Gemini 协议转换。
- 自定义 API 的 Key 只存后端；前端只显示「已配置 / 末四位」。
- 平台不向 Agent 写入全局配置，不读取 Agent 登录凭据；模型调用时仅向对应 Agent 子进程注入环境变量。
- 不做自动模型 Failover。

### 16.2 已验证能力（Magpie §16）

- release 单文件可下载、SHA256 + ed25519 验签、可直接运行。
- `serve` 动态端口；`GET /api/hello` 健康检查；`healthcheck --addr`。
- OpenAI Chat / Anthropic Messages / OpenAI Responses（非流式）三种协议转换。
- 管理 API provider CRUD；响应 Key 为 `{set, mask}`，不含完整 Key。
- Codex CLI 0.171.0 + Magpie 0.1.4650/0.1.4651 可用；0.1.4624 返回空 502。
- Claude Code 2.1.330 按进程环境变量走网关可用。

### 16.3 未验证能力

- Codex 桌面版经 Magpie。
- Electron 打包、安装器、代码签名、ARM64、杀毒误报。
- 自更新长时间不下载/不替换。
- Codex 默认启动（插件市场同步）在隔离网络下的完整链路。
- 管理 API 的 `admin any` 局域网模式。
- 多实例/并发、长时间 CPU/内存稳定性。
- Gemini CLI、Cursor、Antigravity、Qoder、TRAE、Kiro、OpenCode。
- 真实 Key 在后端存储介质的加密/权限实现。

### 16.4 启动与健康检查

- 以 `MAGPIE_NO_ACCOUNTS=1` 启动，隔离 `HOME`、`USERPROFILE`、`XDG_*`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR`。
- 使用 `MAGPIE_ADDR=127.0.0.1:0` 动态端口，读取 `gateway.json` 的实际地址；不要依赖默认 `3425`。
- 不能以“子进程还活着”判断启动成功；必须 `/api/hello` 或 `healthcheck` 通过。
- 失败文案区分“端口被占用”与“健康检查超时”。
- 显式收紧配置目录 ACL，至少当前用户可访问；`providers.json` 含 Key，不能只改文件权限。

### 16.5 与 Agent 的边界

- 平台不调用 `magpie claude/codex <model>` 等会改写 Agent 全局配置的命令。
- 只在派发任务时向 Agent 子进程注入环境变量或 CLI 参数。
- 不读取 Agent 登录凭据；登录态检测只能是 `detected | not_detected | unknown`。

---

## 十七、当前实现差异与待办

### 17.1 已实现

- `GET /api/health`（含 `dataMode` 与 `sqliteDriver`）
- `GET /api/v1/bootstrap`（demo 内存种子 / real SQLite）
- `GET /api/v1/contracts`
- `GET /api/v1/projects`、`POST /api/v1/projects/open`、`GET /api/v1/fs/list`
- `GET/POST /api/v1/goals`、`GET /api/v1/goals/:id`、`POST /api/v1/goals/:id/split`
- `GET/POST /api/v1/tasks`、`GET /api/v1/tasks/:id`、`PATCH /api/v1/tasks/:id/status`
- `GET/POST /api/v1/approvals`、`GET /api/v1/approvals/:id`、`POST .../decision`、`POST .../resubmit`
- `GET/POST /api/v1/evidence`、`GET /api/v1/evidence/:id`、`PATCH .../verify`
- `GET/POST/DELETE /api/v1/model-providers`
- `GET/POST /api/v1/executors`、`PATCH /api/v1/executors/:id`
- `GET/PUT /api/v1/budget`
- `GET /api/v1/runs`、`GET /api/v1/runs/:id`、`POST /api/v1/runs`、`POST /api/v1/runs/:id/terminate`（仅 Fake 适配器；real 默认 42201）
- `GET /api/v1/stream`、`GET /api/v1/conversations/:id/stream`

### 17.2 未挂载 / 只回显路由

- `demoLegacyRoutes` 已于 RF-2（`a3efecd`）整份删除。RF-1 之后它只剩 2 条：`POST /api/v1/conversations/:id/messages` 与 `PATCH /api/v1/notifications/read-all`；这两条现由真实路由承担（`server/routes/conversationRoutes.ts`、`server/routes/inboxRoutes.ts`）。
- `POST /api/v1/agents`：未挂载，命中 `/api/v1` 统一 404 包络（`40400`，文案「{mode} 模式尚未实现该接口：POST /api/v1/agents」，`server/app.ts:356-365`）。是否提供持久化的智能体创建属**待决**事项，本文件不替产品拍板。
- `PATCH /api/v1/runs/:id/state`：未实现；暂停/恢复属 MVP 不做（`docs/PRD.md:108`、`:323`）。

### 17.3 未实现

- `GET/POST /api/v1/workflows`（编排页仍为本地演示数据）
- `GET/POST /api/v1/agents`（现只有 detect / capabilities；创建是否持久化见 17.2 待决）
- `PATCH /runs/:id/state`（暂停/恢复，MVP 不做）
- `POST /runs` 的 real 适配器路径（当前仅 Fake）
- 预授权规则、低危自动放行
- 目标子智能体的控制接口（`POST /goals/:id/subagents/:id/{pause|resume|stop}`）

### 17.4 安全待办

- 本机鉴权已覆盖全部 `/api/v1/*` 与 `/api/gemini/*`。
- `Idempotency-Key` 与 `If-Match` 已覆盖主要创建/更新接口；消息、工作流等未实现接口仍需补齐。
- 统一时间格式与分页信封。
- 审批 `commitHash` 校验与 `40902`、预算 `40904`、SSE 心跳/窗口溢出均已实现；SSE 客户端重连退避仍待确认。

### 17.5 文档/类型差异

完整清单见 `docs/DOMAIN_MODEL.md` 第九节。重点：

- Goal 无独立实体，`goalId` 实际是 `conv-*`。
- Worktree/Usage 无独立实体。
- `ApprovalDecisionReq` 缺 `commitHash`，且 `驳回` 与 `ApprovalItem.status` 不一致。
- `VerifyEvidenceReq.status` 是 `EvidenceFile.status` 的子集。
- `Conversation.mode` 含 `router`，`SendMessageReq.mode` 不含。
- `ModelProviderConfig.kind` 与 `AgentCatalogItem.kind` 不一致。
- `fs/list` 实际上限 500，不是 200。
