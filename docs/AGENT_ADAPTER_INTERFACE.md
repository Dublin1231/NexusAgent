# Agent Adapter 接口契约

> 版本：v1.0（2026-11-24）
>
> 适用范围：NexusAgent Workbench 控制层调用本机已有编码 Agent 的抽象接口。
>
> 依据：
> - `docs/MAGPIE_EMBED_SPIKE.md` §16（D 发布级补充验证，2026-11-21 启动、2026-11-23 完成）
> - `AGENT_ADAPTER_VERIFICATION_REPORT.md`（2026-11-20，Linux gVisor 容器）
>
> **诚实边界**：`AGENT_ADAPTER_VERIFICATION_REPORT.md` 运行在无桌面、无 Agent、无订阅凭证的 Linux 容器中，不能作为 Windows 本机依据。本文只把 Magpie §16.8 实测过的能力标为“已验证”，其余一律“未验证”。

> ⚠️ **已被取代（2026-11-25）**：本文是 P2 之前的旧契约，接口和能力状态都已过时，**实现时不要以本文为准**。
> - 接口：以 `docs/ARCHITECTURE.md` §5.1（Adapter + Session，`createSession` / `hooks.onPermissionRequest` / `stop` 返回 `leaked`）为准。本文第二、三节的有状态 `start()` / `events()` 接口已废弃。
> - 事件：以架构 §5.2 为准（`permission.requested` 取代本文的 `approval.requested`，`item.started/completed` 取代 `item.tool_call`）。
> - 能力状态：以 `server/agents/capabilities.json` 为准（Windows 实测，每项带报告锚点）。本文第四节矩阵只保留为历史记录。
> - 进程树终止：Windows 下必须用 Job Object（procguard），`taskkill` 只用于开发期（架构 §7.1，VR-205）。
> - 网关注入：只注环境变量会被用户全局配置覆盖，需要隔离配置目录（架构 §5.3/§5.4，VR-207）。
> - 仍然有效的部分：第五节的“允许 / 禁止”约束、第六节的错误码、第七节的 UI 边界。

---

## 一、设计目标

控制层不直接实现每个 Agent 的私有协议，而是通过统一 `AgentAdapter` 驱动本机已安装的 Agent 进程：

- 发现本机是否安装/可执行；
- 在指定工作目录启动一次任务；
- 把 Agent 的 stdout/stderr/结构化事件统一成一条事件流；
- 运行中注入引导文本；
- 终止进程树；
- 声明能力边界，供调度器决定是否可派发、是否可用自定义网关、是否需要人工审批。

---

## 二、TypeScript 接口

```ts
export type AgentAdapterId =
  | 'codex-cli'
  | 'claude-code'
  | 'codex-desktop'
  | 'gemini-cli'
  | 'cursor'
  | 'antigravity'
  | 'qoder'
  | 'trae'
  | 'kiro'
  | 'opencode';

export interface AgentDetectResult {
  installed: boolean;
  executablePath?: string;
  version?: string;
  /** 只做只读探测，不读取登录凭据内容 */
  loginState: 'detected' | 'not_detected' | 'unknown';
  detail?: string;
}

export interface AgentTaskInput {
  taskId: string;
  goalId: string;
  prompt: string;
  /** 工作目录；团队协作时应为独立 worktree，而不是主工作区 */
  workdir: string;
  /** 模型名；为空时由 Agent 自身默认值决定 */
  model?: string;
  /** 只读 / 可写 / 需审批 */
  permission: '只读' | '可写' | '需审批';
  /** 期望的最大执行时长；0 表示不限制（不推荐） */
  timeoutMs?: number;
}

export interface AgentStartOptions {
  task: AgentTaskInput;
  /** 仅注入当前子进程，不写全局配置 */
  env: Record<string, string>;
  /** 额外的 CLI 参数；由适配器白名单控制，不允许任意拼接 shell */
  args?: string[];
}

export interface AgentCapabilities {
  /** 是否支持无头（非交互）单次执行 */
  headless: boolean;
  /** 是否支持通过本机模型网关使用自定义模型 */
  customGateway: boolean;
  /** 是否提供结构化事件（JSONL/NDJSON），而不是纯文本 stdout */
  structuredEvents: boolean;
  /** 是否支持通过参数/配置限制为只读或写前确认 */
  approvalControl: boolean;
  /** 是否支持在不消耗额度的前提下检测登录态 */
  loginDetection: boolean;
  /** 是否已在独立 git worktree 中验证 */
  worktreeCompatible: boolean;
  /** 是否已验证 Windows 下终止进程树不残留 */
  processTreeKill: boolean;
  /** 是否支持运行中 steer */
  steer: boolean;
}

export interface AgentAdapter {
  readonly id: AgentAdapterId;
  readonly displayName: string;

  detect(): Promise<AgentDetectResult>;

  start(options: AgentStartOptions): Promise<{
    pid: number;
    startedAt: string;
  }>;

  /** 统一事件流；调用方消费到流结束即任务结束 */
  events(): AsyncIterable<AgentEvent>;

  /** 运行中注入引导文本；不支持时抛 AgentAdapterError('UNSUPPORTED') */
  steer(text: string): Promise<void>;

  /** 终止当前任务及其子进程树 */
  stop(options?: { reason?: string; timeoutMs?: number }): Promise<void>;

  readonly capabilities: AgentCapabilities;
}
```

---

## 三、生命周期

```text
detect()
  -> start({ task, env, args })
  -> events()  // 持续消费
  -> steer(text) / stop()
  -> 流结束
```

### 3.1 `detect()`

- 只读探测可执行文件、版本、登录态。
- 不读取 `~/.codex/auth.json`、`~/.claude/.credentials.json` 等凭据内容。
- 登录态只能是 `detected | not_detected | unknown`，不能返回 token、cookie、账号密码。
- 当前所有 Agent 的登录态检测方式都**未验证**；前端“已登录（演示）”是 mock。

### 3.2 `start(task, workdir, env)`

- `workdir` 必须是已存在的目录；团队协作时必须是独立 worktree。
- `env` 只对当前子进程生效，不写入 Agent 全局配置。
- 不允许通过 `shell: true` 拼接命令；参数以数组传递。
- 启动后必须返回 `pid` 与 `startedAt`，供后续 `stop()` 与审计使用。
- 启动失败必须区分：未安装、不可执行、工作目录不存在、网关不可达、登录态缺失。

### 3.3 `events()`

统一事件流建议包含：

| 统一事件 | 说明 | 当前状态 |
| :--- | :--- | :--- |
| `turn.status` | 任务开始/运行/结束 | 仅 mock 出现；未实现 |
| `item.text.delta` | 推理摘要/回答增量 | 仅 mock 出现；未实现 |
| `item.completed` | 一轮回答完成，带耗时/Token | 仅 mock 出现；未实现 |
| `item.tool_call` | 工具调用开始/结束 | **未定义、未实现** |
| `approval.requested` | Agent 请求人工审批 | **未定义、未实现** |
| `run.error` | 进程错误/超时/退出码非 0 | **未定义、未实现** |
| `heartbeat` | 心跳 | **未定义、未实现** |

事件名与 payload 的现状见 `docs/DOMAIN_MODEL.md` 第五节。不得把未定义事件写成已支持。

### 3.4 `steer(text)`

- 仅对支持 steer 的 Agent 有效；不支持时返回 `UNSUPPORTED`。
- 当前前端 `sendRunInstruction` 只是往 `AgentRun.steps` 追加一条本地步骤，不是真实 steer。
- 真实 steer 的实现方式（stdin / 文件 / HTTP / 信号）按 Agent 分别待验证。

### 3.5 `stop()`

- 必须终止整个进程树，而不只是父进程。
- Windows 下建议使用 Job Object 或 `taskkill /PID <pid> /T /F`；具体方式待验证。
- 终止后必须检查：
  - 无僵尸子进程；
  - 工作区无 `.git/index.lock` 残留；
  - 端口/临时文件已释放。
- 运行中终止：先把运行落为「已终止 / cancelled」终态并作废挂起审批，再对活动会话执行 `stop('user', 5000)`——先协议中断，超时后按 `graceMs` 强杀进程树。`createSession` 窗口内终止只 stop 新会话，不写 `run.started`，也不产生第二终态。

---

## 四、能力矩阵与验证状态（历史记录，当前状态见 `server/agents/capabilities.json`）

**2026-11-25 Windows 实测后的状态（P2 + P2b，摘自 capabilities.json）**：

| Agent | 自定义网关 | 无头驱动 | 结构化事件 | 审批控制 | 登录态检测 | worktree | 进程树终止 | steer | 续接 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Codex CLI 0.172.0（app-server） | 已验证（VR-211） | 已验证 | 已验证 | 已验证 | 已验证 | 已验证（elevated, ~/.codex，VR-210；managed_unelevated 未验证） | 未验证（VR-205 / VR-212，按出生即入 Job 口径） | 未验证（VR-213） | 已验证 |
| Claude Code 2.1.331（Agent SDK） | 已验证（VR-211 / VR-212） | 已验证 | 已验证 | 已验证 | 已验证 | 已验证（VR-210） | 已验证（VR-212，caveat: 子进程归属未经 Job 查询确认） | 已验证 | 已验证 |

下面是 2026-11-24 的旧矩阵，只作留档：

> “已验证”只指 Magpie §16.8 中实际跑通的**模型请求路径**；“未验证”包括无头驱动、登录态检测、审批控制、worktree、进程树终止等。

| Agent | 自定义网关 | 无头驱动 | 结构化事件 | 审批控制 | 登录态检测 | worktree | 进程树终止 | steer |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Claude Code | **已验证**（§16.8） | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Codex CLI | **已验证**（§16.8，0.171.0 + Magpie 0.1.4650/0.1.4651） | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Codex 桌面版 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Gemini CLI | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Cursor | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Antigravity | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Qoder | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| TRAE | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Kiro | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| OpenCode | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| 自定义模型（纯 HTTP） | **已验证**（Magpie 协议转换） | 不适用 | 不适用 | 不适用 | 不适用 | 不适用 | 不适用 | 不适用 |

### 4.1 “已验证”的具体含义

**Claude Code 2.1.330**：

```text
ANTHROPIC_BASE_URL=http://127.0.0.1:<port>
ANTHROPIC_API_KEY=magpie
model=d-mock/mock-model
```

输出 `MAGPIE_D_OK`。这证明“按进程注入环境变量 → Magpie → 上游 Chat”可用，不证明无头任务、审批、worktree、进程终止可用。

**Codex CLI 0.171.0**：

- Magpie `0.1.4650` / `0.1.4651`：`/v1/responses` → Magpie → 上游 Chat，输出 `MAGPIE_D_OK`。
- Magpie `0.1.4624`：同一配置返回空 502，不可用。
- 测试时收敛了启动参数（`--disable plugins --disable remote_plugin --disable apps --disable recommended_plugins`）并设置代理隔离；只覆盖模型请求路径，默认启动链路仍未验证。

### 4.2 “未验证”的具体含义

以下能力没有在 Windows 本机实测，不能写进产品承诺：

- 无头单次执行与自动退出；
- 流式 JSONL/结构化事件；
- 只读/写前确认/工作区内可写；
- Windows `CTRL_BREAK` / 进程树终止；
- 登录态只读检测；
- `git worktree` 兼容性；
- 运行中 steer；
- Codex 桌面版经 Magpie；
- Electron 打包、安装器、代码签名、ARM64、杀毒误报；
- Magpie 长时间运行稳定性、多实例/并发。

---

## 五、自定义网关注入约束

### 5.1 允许

- 按**当前子进程**注入环境变量或 CLI 参数。
- 只把网关地址指向 `127.0.0.1:<实际端口>`。
- 由后端读取网关实际端口（`gateway.json` 或显式 `--addr`），不依赖默认 `3425`。
- 由后端持有 API Key，前端只显示 `hasKey` / `apiKeyLast4`。

### 5.2 禁止

- 不修改 Agent 全局配置：
  - 不写 `~/.codex/config.toml`；
  - 不写 `~/.claude/settings.json`；
  - 不执行 `magpie claude/codex <model>` 等会改写全局配置的命令。
- 不读取 Agent 登录凭据：
  - 不读 `~/.codex/auth.json`；
  - 不读 `~/.claude/.credentials.json`；
  - 不读系统钥匙串。
- 不把 API Key 写入前端、日志、事件流、存证正文。
- 不做自动模型 Failover。
- 不把“子进程还活着”当作网关启动成功；必须以 `/api/hello` 或 `healthcheck` 为准。

### 5.3 目录隔离

启动 Magpie 时必须隔离：

```text
HOME
USERPROFILE
XDG_CONFIG_HOME
XDG_CACHE_HOME
XDG_DATA_HOME
XDG_STATE_HOME
CODEX_HOME
CLAUDE_CONFIG_DIR
```

并设置 `MAGPIE_NO_ACCOUNTS=1`。仍建议使用独立配置目录与显式 ACL，不能只依赖环境变量。

---

## 六、错误模型

| 错误码（建议） | 场景 | 调用方处理 |
| :--- | :--- | :--- |
| `AGENT_NOT_INSTALLED` | `detect()` 未找到可执行文件 | 标记来源不可用 |
| `AGENT_NOT_LOGGED_IN` | 登录态 `not_detected` | 提示用户先登录；不自动读取凭据 |
| `AGENT_START_FAILED` | 进程启动失败 | 记录 stderr，转人工 |
| `AGENT_UNSUPPORTED` | 调用未实现能力（steer/approval） | 降级或禁用按钮 |
| `AGENT_TIMEOUT` | 超过 `timeoutMs` | 终止进程树，标记运行失败 |
| `AGENT_EXIT_NONZERO` | 退出码非 0 | 记录日志，不自动重试 |
| `AGENT_PROCESS_TREE_LEAK` | 终止后仍有子进程 | 上报并提示人工清理 |
| `GATEWAY_UNREACHABLE` | `/api/hello` 失败 | 区分端口占用与健康检查超时 |

错误码是**目标契约**，当前 `server.ts` 没有实现 Agent 适配器，也没有这些错误码。

- 网关 `/v1/models` 启动前预检为一次性连接（请求头 `Connection: close`），不使用 keep-alive 池化连接；失败文案附带 `err.cause`（name / code / message）用于定位（`server/agents/claude/claudeAdapter.ts:350-377`、`server/agents/codex/codexAdapter.ts:513-552`，RF-FIX1 `caa38e8`）。

---

## 七、控制层与 UI 的边界

- UI 只展示 `detect()` 结果与 `capabilities`，不直接拼 CLI 命令。
- UI 的“启动/停止/检测登录态”按钮必须调用后端接口，不能在前端模拟成功。
- 当前前端 `CustomModelSourcesPanel` 的网关启动/停止/连接测试、`FirstLaunchOnboarding` 的登录态检测、`RunsModule` 的终止/steer 都是演示，不得当作已接入。
- 真实接入后，运行页的 `AgentRun.steps` 应由 `events()` 归一化写入，而不是前端本地追加。

---

## 八、接入顺序建议

1. 先在 Windows 本机用 `node scripts/verify-agent-adapters.mjs` 复测安装状态。
2. 优先实现 Codex CLI 与 Claude Code 的 `detect()`、`start()`、`stop()`、`events()`。
3. 再补 `steer()` 与 `approvalControl`。
4. 最后接入其余 Agent；没有稳定无头 CLI 的 IDE 类 Agent 保持“仅外链/暂不支持自动派发”。

任何一步没有 Windows 本机实测，都保持“未验证”，不要用 Linux 容器结果替代。
