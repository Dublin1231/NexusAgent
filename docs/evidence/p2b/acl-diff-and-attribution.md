# P2b ACL Diff 与归因归档（已脱敏）

> 归档时间：2026-11-25  
> 原始来源：`H:\nexus-p2b-clean`、`H:\nexus-p2b-strict` 与本轮零调用只读复核输出。所有用户名、主机名与 SID 域名段均已脱敏。

## 一、VR-210 / VR-211B 运行前后 ACL Diff

### VR-210 clean Codex (acl-before-clean vs acl-after-codex-commit-clean)

```text
TARGET H:\nexus-p2b-clean\main\.git\worktrees\wt-codex (exists true -> true)
  + S-1-5-21-<REDACTED>-3604199007:(DENY)(W,D,Rc,DC)
  + S-1-5-21-<REDACTED>-3604199007:(OI)(CI)(IO)(DENY)(W,D,Rc,GW,DC)
  + S-1-5-21-<REDACTED>-4130367285:(DENY)(W,D,Rc,DC)
  + S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(IO)(DENY)(W,D,Rc,GW,DC)
TARGET H:\nexus-p2b-clean\wt-codex (exists true -> true)
  + <REDACTED>\CodexSandboxUsers:(OI)(CI)(M)
  + S-1-5-21-<REDACTED>-3604199007:(OI)(CI)(M)
TARGET H:\nexus-p2b-clean\wt-codex\.git (exists true -> true)
  + S-1-5-21-<REDACTED>-3604199007:(DENY)(W,D,Rc,DC)
  + <REDACTED>\CodexSandboxUsers:(I)(M)
  + S-1-5-21-<REDACTED>-3604199007:(I)(M)
```

### VR-210 strict Codex (acl-before-strict vs acl-after-codex-commit-strict)

```text
TARGET H:\nexus-p2b-strict\main\.git\worktrees\wt-codex (exists true -> true)
  + S-1-5-21-<REDACTED>-2122615695:(DENY)(W,D,Rc,DC)
  + S-1-5-21-<REDACTED>-2122615695:(OI)(CI)(IO)(DENY)(W,D,Rc,GW,DC)
  + S-1-5-21-<REDACTED>-4130367285:(DENY)(W,D,Rc,DC)
  + S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(IO)(DENY)(W,D,Rc,GW,DC)
TARGET H:\nexus-p2b-strict\wt-codex (exists true -> true)
  + <REDACTED>\CodexSandboxUsers:(OI)(CI)(M)
  + S-1-5-21-<REDACTED>-2122615695:(OI)(CI)(M)
TARGET H:\nexus-p2b-strict\wt-codex\.git (exists true -> true)
  + S-1-5-21-<REDACTED>-2122615695:(DENY)(W,D,Rc,DC)
  + <REDACTED>\CodexSandboxUsers:(I)(M)
  + S-1-5-21-<REDACTED>-2122615695:(I)(M)
```

### VR-210/VR-211B clean Claude (acl-before-claude-clean-vr211b vs acl-after-claude-commit-clean-vr211b)

- `no ACE diff`

## 二、本轮 `%TEMP%` 与 `%LOCALAPPDATA%` 现状 vs 基线 Diff 与 `4130367285` 归因复核

### C:\Users\<REDACTED>\AppData\Local\Temp
- 对比 `acl-before-clean.txt`（2026-11-25T09:16:59Z）：`added=0, removed=0`
- 当前沙箱相关 ACE：
  - `<REDACTED>\CodexSandboxUsers:(OI)(CI)(M)`
  - `S-1-5-21-<REDACTED>-4130367285:(OI)(CI)(M)`

### C:\Users\<REDACTED>\AppData\Local
- 对比 `acl-before-clean.txt`（2026-11-25T09:16:59Z）：`added=0, removed=0`
- 当前沙箱相关 ACE：
  - `S-1-15-3-1024-<REDACTED>:(S,X)`
  - `<REDACTED>\CodexSandboxOffline:(RA)`
  - `<REDACTED>\CodexSandboxOnline:(RA)`
  - `<REDACTED>\KlausSandboxUsers:(I)(OI)(CI)(RX)`
  - `<REDACTED>\CodexSandboxUsers:(I)(OI)(CI)(RX)`

### `4130367285` 检索命中与时间线归因结论

- 早在 `2026-11-25T07:54:29Z` 的 P2 夹具 `server/agents/codex/fixtures/exec-basic.jsonl`（L24，早于 `acl-before-clean.txt` 的 `09:16:59Z` 约 1 小时 22 分钟）中，`%TEMP%\nexus-p2\codex-exec-basic\.git` 已出现继承自 `%TEMP%` 的 `S-1-5-21-<REDACTED>-4130367285:(I)(OI)(CI)(M)` 与 `(DENY)` 项。
- `%TEMP%` 早期 NexusAgent 相关目录可追溯至 `2026-11-21T04:20:06Z`（`nexusagent-magpie-spike-20261121-122006`）与 `2026-11-25T07:50:44Z`（`nexus-p2`），均早于 `acl-before-clean.txt`（`09:16:59Z`）与 `acl-before-strict.txt`（`09:18:56Z`）。
- **结论**：因缺少 2026-11-21 前与 P2 前的 `%TEMP%` / `%LOCALAPPDATA%` 基线快照，不再以 `acl-before-clean.txt` 作为唯一基线；`%TEMP%` 与 `%LOCALAPPDATA%` 现存沙箱 ACE 归因均为 **无法判定**（无法区分本机原有 Codex 运行所加还是早期 NexusAgent 实验引入）。

## 三、本轮新增零调用测试目录 ACL Diff（`%LOCALAPPDATA%\nexus-p2b\vr211-unelevated-sandbox-test\workspace`）

```text
C:\Users\<REDACTED>\AppData\Local\nexus-p2b\vr211-unelevated-sandbox-test\workspace S-1-5-21-<REDACTED>-3284480456:(OI)(CI)(M)
                                                                               <REDACTED>\KlausSandboxUsers:(I)(OI)(CI)(RX)
                                                                               <REDACTED>\CodexSandboxUsers:(I)(OI)(CI)(RX)
                                                                               NT AUTHORITY\SYSTEM:(I)(OI)(CI)(F)
                                                                               BUILTIN\Administrators:(I)(OI)(CI)(F)
                                                                               <REDACTED>\<REDACTED>:(I)(OI)(CI)(F)

Successfully processed 1 files; Failed processing 0 files
```

## 四、`elevated` 边界实测 ACL Diff（借用 `~/.codex` + `-c` 子路径 `deny`，中间态归档）

> 收尾说明（2026-11-26）：后续 `.config` 清理与事故复盘、`.claude`/`.codex` 加 `KlausSandboxUsers:(OI)(CI)(RX)` Deny 及 `%USERPROFILE%` 其余 30 项 + `.gradle` 保留决策，见 [AGENT_ADAPTER_VERIFICATION_REPORT.md](../../../AGENT_ADAPTER_VERIFICATION_REPORT.md)《Windows 实测收尾》一节。

```text
TARGET: C:\Users\<REDACTED>\.ssh
  + <REDACTED>\CodexSandboxUsers:(DENY)(R)
  + <REDACTED>\CodexSandboxUsers:(OI)(CI)(IO)(DENY)(R,GR)
TARGET: C:\Users\<REDACTED>\.codex
  + <REDACTED>\CodexSandboxUsers:(I)(DENY)(R)
  + <REDACTED>\CodexSandboxUsers:(I)(OI)(CI)(IO)(DENY)(R,GR)
  + BUILTIN\Users:(I)(RX)
  + BUILTIN\Users:(I)(OI)(CI)(IO)(GR,GE)
  + Everyone:(I)(RX)
  + Everyone:(I)(OI)(CI)(IO)(GR,GE)
TARGET: C:\Users\<REDACTED>\.claude
  + <REDACTED>\CodexSandboxUsers:(I)(DENY)(R)
  + <REDACTED>\CodexSandboxUsers:(I)(OI)(CI)(IO)(DENY)(R,GR)
  + BUILTIN\Users:(I)(RX)
  + BUILTIN\Users:(I)(OI)(CI)(IO)(GR,GE)
  + Everyone:(I)(RX)
  + Everyone:(I)(OI)(CI)(IO)(GR,GE)
TARGET: C:\Users\<REDACTED>\AppData\Local\nexus-p2b\vr211-elevated-sandbox-test\workspace
  + <REDACTED>\CodexSandboxUsers:(OI)(CI)(M)
  + S-1-5-21-<REDACTED>-4106485471:(OI)(CI)(M)
```
（本机本地账户与组 0 新增/删除；`%USERPROFILE%` 顶层及 `%TEMP%` 相对 `before-2c.json` 无新增 ACE。）
