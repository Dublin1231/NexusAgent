# P2 Windows 无头驱动验证：交给本地 Codex 的提示词

> 用法：在 NexusAgent 仓库根目录启动 Codex CLI，把下面“提示词正文”整段贴进去。Codex 负责写脚本、跑实验、整理报告；碰到需要你判断的地方，它会停下来问你。
> 对应任务：`docs/TASKS.md` 的 VR-201～VR-209。产出会直接决定 P3b 真实适配器怎么写。
> 预计花费：真实调用控制在 20 次以内，每次只做很小的任务。

---

## 提示词正文

你是 NexusAgent 项目的验证工程师。这次只做**验证实验和文档**，不实现产品功能，也不修改 `server/`、`src/` 下的业务代码。

### 背景（先读这些文件）

- `docs/ARCHITECTURE.md` §5（Agent 适配层）、§7（进程管理）、§8（用量）、§15（风险 R-1、R-2）
- `docs/TASKS.md` 的 P2 一节（VR-201～VR-209）
- `docs/AGENT_ADAPTER_INTERFACE.md`、`AGENT_ADAPTER_VERIFICATION_REPORT.md`（这是上一次在 Linux 容器里做的报告，**不能当作 Windows 的依据**）
- `docs/ORCA_REFERENCE.md` §0、§2、§3（Orca 怎么驱动 Codex app-server 和 Claude）
- `docs/MAGPIE_EMBED_SPIKE.md` §16（网关注入方式，CLI 模式已经验证过）

我们要知道的是：在**这台 Windows 电脑**上，能不能用结构化方式（不开终端）驱动 Codex CLI 和 Claude Code，具体包括拿到事件流、拦截审批并回传决定、拿到 token 用量、干净地杀掉整棵进程树、检测登录态、经网关调用。

### 硬性约束（任何一条都不能违反）

1. **不读、不打印、不复制任何登录凭据文件**：`~/.codex/auth.json`、`~/.claude/` 下的凭据、`.credentials.json`、Windows 凭据管理器、钥匙串都不碰。登录态只能通过 CLI 自己的命令判断。
2. **不修改 Agent 的全局配置**：不改 `~/.codex/config.toml`、`~/.claude/settings.json`，不执行 `magpie claude` / `magpie codex`。需要的配置一律用命令行参数或**只作用于子进程的环境变量**传入。
3. **实验只在临时仓库里做**：在 `%TEMP%\nexus-p2\` 下用 `git init` 建实验仓库，**不要让 Agent 在 NexusAgent 仓库里改任何东西**。
4. **不使用任何 bypass 参数**：`--dangerously-bypass-approvals-and-sandbox`、`--dangerously-skip-permissions`、`--yolo` 一律不用。
5. **控制花费**：每次让 Agent 做的任务都要很小（例如“创建 hello.txt 写一行字”“列出当前目录文件”），真实调用总共不超过 20 次。超过之前先停下来问我。
6. **诚实**：每条结论都要标 `已验证`（附实际执行的命令和截取的真实输出）、`未验证`（附原因）或 `不支持`（附证据）。**不要根据文档或记忆推断行为**，不要编造字段名。
7. 实验脚本放 `scripts/p2/`，录下的原始事件放 `server/agents/codex/fixtures/` 和 `server/agents/claude/fixtures/`（`.jsonl`，存入前先脱敏：Key、token、邮箱、用户名、绝对路径里的用户名替换成 `<REDACTED>`）。

### 第 0 步：环境盘点（先做，做完给我看结果再继续）

写 `scripts/p2/00-env.ps1`，输出一张表：Windows 版本、Node 版本、Git 版本（要求 ≥2.38）、`where codex`、`codex --version`、`where claude`、`claude --version`、PowerShell 版本、`%TEMP%` 路径。用 `codex --help`、`codex app-server --help`、`codex exec --help`、`claude --help` 列出与 json、stream、approval、sandbox、resume、permission 相关的参数原文。

**看完结果先停下来**，告诉我哪些实验能做、哪些缺工具做不了。

### VR-201：Codex 结构化事件

1. 首选 `codex app-server`（stdio JSON-RPC）：写 `scripts/p2/codex-appserver.mjs`，用 Node `child_process.spawn`（`shell:false`、`windowsHide:true`）拉起它，按 `--help` 和实际握手结果走 initialize → 新建 thread（cwd 指向实验仓库，sandbox 设为工作区可写）→ 发起一个 turn（任务：“创建 hello.txt，内容为 hi，然后 git add 并 commit”）。把双向所有消息原样写进 `fixtures/appserver-basic.jsonl`。
   - 如果方法名和上面猜的不一样，以实际为准，并记下真实的方法名。
2. 对照组 `codex exec --json`：同一个任务再跑一遍，录 `fixtures/exec-basic.jsonl`。
3. 在报告里列一张事件对照表：真实事件名 → 我们的归一化事件（`turn.status`、`item.text.delta`、`item.started`/`item.completed`、`permission.requested`、`usage.delta`），每种至少给一个真实样例。分别说明怎么识别“开始 / 一个步骤 / 需要审批 / 成功结束 / 失败”，以及退出码是多少。

### VR-202：Codex 审批拦截与回传

在 app-server 模式下设置“需要审批”的策略，让 Agent 执行一个会被拦下的命令（例如在实验仓库里删除 hello.txt）：

1. 记录审批请求消息的原文（方法名、id、命令、cwd 等字段）。
2. 分三次实验：回“同意”、回“拒绝”、**等 60 秒再回“同意”**。记录 Agent 各自的反应，以及挂起期间进程是否一直正常等待（不超时、不自己继续）。
3. 文件修改类的审批（如果有单独的请求类型）同样记录一次。
4. exec 模式下有没有任何审批拦截点？如实写。

### VR-203：Claude Code 结构化驱动

1. 首选 `@anthropic-ai/claude-agent-sdk`：先查它的许可证并写进报告；在 `scripts/p2/` 下单独 `npm init` 一个实验目录安装，**不要装进 NexusAgent 的 package.json**。写 `claude-sdk.mjs`，用 `query()` 指定 cwd = 实验仓库、`permissionMode` 为默认模式，并提供 `canUseTool` 回调。同样做三组实验：同意、拒绝、挂起 60 秒后同意。录 `fixtures/sdk-basic.jsonl`、`fixtures/sdk-approval.jsonl`。
2. 测试 `interrupt()`：任务进行中调用它，记录事件和进程状态。
3. 弄清楚 SDK 拉起的 `claude` 子进程的 pid 怎么拿（SDK 的选项、事件里的字段，或者按父进程扫描进程树），三种方法都试一下，写明哪种可行。
4. 测试 steer：通过 prompt 的 AsyncIterable 在运行中再推一条 user 消息，看 Agent 是否接收。
5. 对照组：`claude -p --output-format stream-json --verbose`（如果支持，再加 `--input-format stream-json`），录 `fixtures/cli-stream.jsonl`。查一下 `--permission-prompt-tool` 是否存在、怎么用（只记录，不必实现 MCP）。

### VR-204：用量字段

对 VR-201 和 VR-203 录到的事件，找出所有包含 token 或费用的字段，列出：事件名、字段路径、是增量还是累计、有没有缓存 token、有没有模型名。用一次运行的数值核对：加总后是否等于结束事件里的总数。

### VR-205：进程树终止

1. 写一个假 Agent `scripts/p2/fake-tree.mjs`：它会拉起两层子进程（例如 node → cmd → node，其中一个运行 `ping -t 127.0.0.1` 一直不退出）。
2. 方法 A：`taskkill /PID <pid> /T /F`，之后用 `Get-CimInstance Win32_Process` 按 ParentProcessId 递归检查是否有残留，并记录用时。
3. 方法 B（可行性原型）：评估用 Job Object 包住进程。可以先用 PowerShell 加 C# `Add-Type` 调 `CreateJobObject` / `AssignProcessToJobObject` / `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 做一个最小原型，验证关闭 Job 句柄后整棵树是否都退出。不要求做成 exe，只需要结论和代码。
4. 用真实 Codex 和 Claude 各做一次：让它们运行 `npm test` 这类会派生子进程的命令（实验仓库里放一个最小的 package.json，test 脚本是 `node -e "setInterval(()=>{},1000)"`），在运行中执行方法 A，确认 15 秒内是否完全没有残留。

### VR-206：登录态检测（不读凭据文件）

1. Codex：`codex login status`（或 `--help` 里的等价命令），记录已登录时的输出和退出码。**不要为了测“未登录”去登出**，只记录已登录的情况；未登录的情况标为“未验证”，除非你能用一个临时的、空的 `CODEX_HOME` 子进程环境模拟出来（只设在子进程上，不影响我的真实登录）。
2. Claude：找一个不消耗额度的探测方式（例如 `claude auth status`，或者 `--help` 里看到的类似命令）。找不到就如实写“没有零消耗的检测方式”，**不要发真实请求来检测**。
3. 结论按三态整理：已登录 / 已安装未登录 / 未检测到；做不到的写 `unknown`。

### VR-207：经网关（只在 Magpie 已经在本机运行时做，否则标未验证并跳过）

按 `MAGPIE_EMBED_SPIKE.md` §16，只在**子进程环境变量**里注入 `OPENAI_BASE_URL`（Codex app-server）或 `ANTHROPIC_BASE_URL`（Claude SDK），各跑一次最小任务，从 Magpie 的日志或统计确认请求确实经过了网关。之前只验证过 CLI 交互模式，这次验证的是 app-server 和 SDK 模式。

### VR-208：会话续接

1. Codex：完成一个 turn 后记下 thread id，强杀进程，重新拉起 app-server 后尝试 resume 并继续追问“刚才创建了什么文件”，看能不能续上。
2. Claude：用 SDK 的 resume 选项（或 `claude -p --resume <id>`）做同样的实验。
3. 写明续接需要保存哪些标识。

### VR-209：汇总

1. 生成 `server/agents/capabilities.json`，结构如下（每一项都必须有证据锚点，指向报告里的小节）：

```json
{
  "generatedAt": "<ISO 时间>",
  "machine": { "os": "...", "node": "...", "git": "..." },
  "codex-cli": {
    "version": "...",
    "preferredProtocol": "app-server | exec-json",
    "capabilities": {
      "headless":          { "status": "verified|unverified|unsupported", "evidence": "REPORT#vr-201" },
      "structuredEvents":  { "status": "...", "evidence": "..." },
      "approvalControl":   { "status": "...", "evidence": "..." },
      "steer":             { "status": "...", "evidence": "..." },
      "usage":             { "status": "...", "evidence": "..." },
      "processTreeKill":   { "status": "...", "evidence": "..." },
      "loginDetection":    { "status": "...", "evidence": "..." },
      "customGateway":     { "status": "...", "evidence": "..." },
      "resume":            { "status": "...", "evidence": "..." },
      "worktreeCompatible":{ "status": "...", "evidence": "..." }
    }
  },
  "claude-code": { "...": "同上结构" }
}
```

2. 改写 `AGENT_ADAPTER_VERIFICATION_REPORT.md`：在开头新增一节 “Windows 本机验证（2026-11-xx）”，旧的 Linux 内容移到附录并注明“非 Windows 依据”。每个 VR 一小节（锚点 `#vr-201` 等），格式统一为：**结论**（已验证 / 未验证 / 不支持）→ **命令** → **真实输出摘录** → **对适配器设计的影响**（对照 `ARCHITECTURE.md` §5.3/§5.4，写明首选方案是否成立，不成立就说明回退到哪个方案）。
3. 最后列出“和架构文档不一致的地方”，例如真实的方法名和文档写的不一样、某个能力不存在等。**不要直接改 `ARCHITECTURE.md`**，列出来交给我决定。

### 交付清单

- `scripts/p2/*`（可重复执行的实验脚本，带 README 说明每个脚本的用途和运行方式）
- `server/agents/codex/fixtures/*.jsonl`、`server/agents/claude/fixtures/*.jsonl`（已脱敏）
- `server/agents/capabilities.json`
- 更新后的 `AGENT_ADAPTER_VERIFICATION_REPORT.md`
- 一段总结：哪些能力已经可以进入 P3b，哪些需要回退或降级，还有哪些问题需要我决定

### 工作方式

- 按顺序做：第 0 步 → VR-201 → 202 → 203 → 204 → 205 → 206 → 207 → 208 → 209。**第 0 步、VR-202、VR-205 做完各停一次**，把结果给我看后再继续。
- 每个实验出现异常（卡住超过 2 分钟、出现预期之外的文件修改、花费超出预期），立即停止并报告。
- 不确定的地方直接问我，不要猜。

---

## 你（本人）需要做的事

1. 开始前确认 Codex CLI 和 Claude Code 在本机都已登录（在终端各执行一次简单命令即可）。
2. 如果要做 VR-207，先按之前的方式把 Magpie 跑起来。
3. 在三个停顿点（第 0 步、VR-202、VR-205）看一下结果，回复“继续”或给出调整。
4. 全部完成后，把 Codex 的最终总结和 `capabilities.json` 发给我，我据此更新架构文档并安排 P3b。
