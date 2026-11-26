# P2b Windows 补测：交给本地 Codex 的提示词

> 用法：在 NexusAgent 仓库根目录启动 Codex CLI，把下面“提示词正文”整段贴进去。
> 对应任务：`docs/TASKS.md` 的 P2b（VR-210～VR-213）。P2 主体已完成，本轮只补 4 类 `unverified` 项。
> 预计花费：真实调用 **不超过 8 次**（VR-210 两次、VR-211 两次、VR-212 两次、VR-213 一次，留一次余量）。
> 需要你亲手操作的地方：VR-211 中，要在托管配置目录里分别给 Codex、Claude 各登录一次（凭据由 CLI 自己写入，脚本不读）；VR-210 如果需要给 worktree 授权，会先停下来请你确认。

---

## 提示词正文

你是 NexusAgent 项目的验证工程师。这次是 P2 的补测，只做**验证实验和文档**，不实现产品功能，也不修改 `server/`（`server/agents/` 除外）、`src/` 下的业务代码和根目录的 `package.json` / `package-lock.json`。

### 背景（先读这些文件）

- `AGENT_ADAPTER_VERIFICATION_REPORT.md`：上一轮 Windows 实测报告，重点看 VR-202（`.git` DENY ACL）、VR-205（Claude 漏杀）、VR-207（全局配置覆盖环境变量）。
- `server/agents/capabilities.json`：当前能力矩阵。
- `docs/ARCHITECTURE.md` §5.3、§5.4、§5.6（**提交改由平台完成**）、§6.1、§7.1（procguard 必选）、§15 R-9/R-10。
- `scripts/p2/README.md`、`scripts/p2/lib/common.mjs`、`scripts/p2/win-job-test.ps1`：复用已有的工具函数和 Job Object 原型，不要重写。

### 硬性约束（与 P2 相同，任何一条都不能违反）

1. **不读、不打印、不复制任何登录凭据**：`~/.codex/auth.json`、`~/.claude/` 下的凭据、`.credentials.json`、Windows 凭据管理器都不碰。登录态只用 `codex login status`、`claude auth status` 判断。
2. **不修改 Agent 的全局配置**：不改 `~/.codex/config.toml`、`~/.claude/settings.json`，不执行 `magpie claude` / `magpie codex`。隔离配置目录一律新建在 `%TEMP%\nexus-p2b\` 下，**不要把用户全局目录里的文件复制进去**。
3. **实验只在临时仓库里做**：`%TEMP%\nexus-p2b\` 下 `git init` 主仓库，再用 `git worktree add` 建 worktree。不要让 Agent 碰 NexusAgent 仓库。
4. **不使用任何 bypass 参数**：`--dangerously-bypass-approvals-and-sandbox`、`--dangerously-skip-permissions`、`--yolo` 一律不用。
5. **控制花费**：真实调用总数 ≤ 8。每次开始真实调用前，在终端打印“已用 n / 8”。超过之前先停下来问我。
6. **诚实**：每条结论标 `已验证`（附命令和真实输出摘录）、`未验证`（附原因）或 `不支持`（附证据）。不要根据文档或记忆推断，不要编造字段名。
7. 脚本放 `scripts/p2/`（文件名以 `p2b-` 开头），新 fixture 放 `server/agents/{codex,claude}/fixtures/`，存入前脱敏。

### 第 0 步：准备（零调用）

1. 写 `scripts/p2/p2b-setup.mjs`：在 `%TEMP%\nexus-p2b\main` 建主仓库（一个 README、一次初始提交），再 `git worktree add -b nexus/p2b-codex ..\wt-codex` 和 `-b nexus/p2b-claude ..\wt-claude`。
2. 用 `icacls` 记录主仓库 `.git`、`.git\objects`、`.git\worktrees\*` 和两个 worktree 目录的 ACL **基线**，存到 `%TEMP%\nexus-p2b\acl-before.txt`。
3. 打印 `git worktree list --porcelain` 和主工作区 `git status --porcelain`。

**做完先停下来给我看结果**，再开始真实调用。

### VR-210：worktree 兼容（必测，预计 2 次调用）

这一项决定“提交由平台完成”的方案是否成立。

1. **Codex**：在 `wt-codex` 上用 app-server（`approvalPolicy:'untrusted'`、`sandbox:'workspace-write'`、cwd = `wt-codex`）跑任务“创建 a.txt 写入 hello，**不要执行任何 git 命令**”。遇到审批一律 accept（只限写 `wt-codex` 内文件）。
2. **Claude**：在 `wt-claude` 上用 SDK（`permissionMode:'default'`、cwd = `wt-claude`）跑同样的任务，`canUseTool` 只放行写 `wt-claude` 内文件。
3. 每次运行结束后，由**脚本自身（沙箱外的平台进程）**在对应 worktree 里执行 `git add -A` 和 `git commit -m "nexus: run p2b 快照"`，记录退出码和输出。
4. 检查并记录：
   - Agent 是否真的写成了文件；
   - 平台提交是否成功，提交是否出现在 `git log nexus/p2b-*` 里；
   - 再跑一次 `icacls` 和基线对比：主仓库 `.git`、`.git\objects`、`.git\worktrees\*` 的 ACL **有没有被改**（重点看有没有 `CodexSandboxUsers` 的 DENY 项）；如果改了，平台进程能否继续 `git commit` / `git gc`；
   - 主工作区 `git status --porcelain` 是否仍然为空；
   - `git worktree remove` 两个 worktree 能否成功，失败的话报错原文是什么。
5. 额外观察（不另算调用）：如果 Agent 违反指示自己执行了 git 命令，记录结果，但不作为通过条件。
6. **如果 Agent 读写 worktree 失败**（沙箱用户组 `CodexSandboxUsers` 没有权限）：用 `icacls` 记录 worktree 目录和主仓库 `.git` 的权限原文。然后参照 Orca 的做法（`src/main/codex/configuration/homes/codex-windows-sandbox-read-grant.ts`：用 `icacls <dir> /grant <COMPUTERNAME>\CodexSandboxUsers:(OI)(CI)RX` 只给需要的子目录授权），**只对实验 worktree 目录**尝试最小授权，然后重跑一次。授权范围不得包含主仓库 `.git`、用户主目录或任何 home 根目录。授权前先停下来把计划给我看；实验结束后用 `icacls /remove` 撤销。记录授权命令、撤销命令和结果。

验收：两边 `worktreeCompatible` 标 verified / unverified 并附证据，并且明确回答：**“Agent 只写文件 + 平台在沙箱外提交”在 worktree 下是否成立。** 如果 Codex 沙箱给主仓库 `.git` 加了 DENY 且没有自动撤销，写明这是阻塞问题，并给出你观察到的可行规避（例如沙箱可写根的设置），不要自己去改 ACL。

### VR-211：网关隔离（预计 2 次调用）

1. 复用 P2 的本地透传探针（`gateway-verify.mjs` 里的写法），探针转发到 Magpie `127.0.0.1:3425`。
2. **Codex，方案 A（首选，参考 Orca 的托管 home 做法）**：
   - 建托管目录 `CODEX_HOME=%TEMP%\nexus-p2b\codex-home`，由脚本生成最小 `config.toml`，把 provider 的 `base_url` 指向探针。**不要从 `~/.codex` 复制任何文件**，尤其是 `auth.json`。
   - 先跑 `codex login status`（零消耗），预期是未登录。
   - **停下来请我操作**：在终端里设好同一个 `CODEX_HOME`，手动运行 `codex login`。凭据由 CLI 自己写进托管目录，脚本不读、不打印、不复制它。
   - 再跑一次 `codex login status`，确认已登录后才发真实请求。
   - 记录：用户多登录这一次，体验上需要几步；托管目录里的登录会不会影响 `~/.codex` 的原登录（登录前后各跑一次不带 `CODEX_HOME` 的 `codex login status` 对比）。
3. **Codex，方案 B（对照，零额外登录）**：不隔离 `CODEX_HOME`，用 `-c` 显式覆写 provider 的 `base_url` 指向探针。方案 A 已成功的话，方案 B 只验证是否命中探针，不必重复全部记录。
4. **Claude，方案 A**：建托管 `CLAUDE_CONFIG_DIR=%TEMP%\nexus-p2b\claude-config`，`ANTHROPIC_BASE_URL` 指向探针。先跑 `claude auth status`，预期未登录，然后**停下来请我**在同一个 `CLAUDE_CONFIG_DIR` 下手动登录，确认已登录后再发请求。另外记录：只注入 `ANTHROPIC_API_KEY`（假 key `magpie`，由 Magpie 接管鉴权）而不登录，是否也能走通。
5. **Claude，方案 B（对照）**：不隔离配置目录，用 SDK 的 `settingSources` 排除 user 设置，再注入 `ANTHROPIC_BASE_URL`，看是否命中探针。
6. 每个方案都记录：探针是否命中（请求路径、状态码）、Magpie 用量表是否新增对应行、登录态前后变化。
7. 调用预算：方案 A 两边各 1 次，方案 B 只在 A 失败时才发真实请求，否则只做零消耗的命中检查。如果预算不够，先停下来问我。

验收：两边 `customGateway` 标 verified / unverified，给出**能用的注入方案**和它对登录态的要求（要不要多登录一次、是否影响原登录、API Key 方式能不能免登录）。这一条会直接决定 PRD 引导流程（FR-ONB，PRD 待确认项 Q-G），如实写明。

### VR-212：procguard 接入真实 Agent（预计 2 次调用）

1. 以 `scripts/p2/win-job-test.ps1` 的 Job Object 原型为基础，写一个可被 Node 调用的包装（形式不限：PowerShell 包装、临时编译的小 exe、`koffi` 调 Win32 API 都可以，写明你选了哪种和原因）。
2. **Claude**：通过 SDK 的 `spawnClaudeCodeProcess` 钩子，用这个包装拉起 `claude.exe`，让它在实验仓库里跑 `npm test`（测试脚本自己派生一个长时间运行的 node 子进程，复用 P2 VR-205 的写法），运行中终止。
3. **Codex**：同样用包装拉起 `codex.exe app-server`，跑同类任务后终止。
4. 记录终止耗时、15 秒内残留进程数（用 P2 的“tracked + 全量扫描”两种口径）、是否留下 `.git\index.lock`。

验收：15 秒内 0 残留则两边 `processTreeKill` 标 verified；写明包装的实现形态，以及打进安装包需要什么（签名、运行时依赖）。

### VR-213：Codex `turn/steer`（可选，预计 1 次调用）

预算还有余量才做。在一个较长的 turn 进行中发送 `turn/steer {threadId, expectedTurnId, input}`，观察 Agent 是否在当前 turn 内采纳新消息；记录请求和响应原文，以及 `expectedTurnId` 不匹配时的报错。

### 交付

1. 在 `AGENT_ADAPTER_VERIFICATION_REPORT.md` 的 Windows 部分追加 VR-210～VR-213 四节，锚点 `<a id="vr-210">`～`<a id="vr-213">`，格式与已有各节一致（结论 / 命令 / 真实输出摘录 / 对适配器设计的影响）。
2. 更新 `server/agents/capabilities.json` 对应四项的 `status`、`evidence`、`note`，`generatedAt` 改为本次时间。
3. 更新 `scripts/p2/README.md`，补上 `p2b-*` 脚本的说明。
4. 跑一遍与 P2 相同的收尾检查：JSON 校验、锚点校验、敏感信息扫描、确认业务代码零改动、`%TEMP%\nexus-p2b\` 下的 worktree 已清理。
5. 最后用中文汇报：调用次数、四项结论、对 `docs/ARCHITECTURE.md` 的差异清单（**不要直接改架构文档**），以及需要我决策的事项。
