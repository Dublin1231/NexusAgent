# nexus-procguard

Windows Job Object process-tree guard for NexusAgent (`BE-310`).

## Purpose

Wraps a child Agent process (`codex.exe`, `claude.exe`, etc.) in an anonymous Windows Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (`0x2000`) and **no breakaway flags** (`JOB_OBJECT_LIMIT_BREAKAWAY_OK` / `JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK` are never set).

Key guarantees:
1. **In-Job at birth (zero race window):** Spawns `<exe>` via `CreateProcessW(CREATE_SUSPENDED | CREATE_NO_WINDOW)` with inherited `stdin`/`stdout`/`stderr`, creates the Job Object, assigns the suspended child process, verifies `LimitFlags` (`0x2000` only) and `IsProcessInJob == true` via `QueryInformationJobObject`, and only then calls `ResumeThread`. If any step fails, the suspended child is terminated and `nexus-procguard.exe` exits non-zero (fail-closed, never falls back).
2. **No existing-PID attach/attach-by-PID mode:** Only spawns new child processes directly inside a fresh Job Object.
3. **Pure stdio & exit code passthrough:** `stdin`, `stdout`, and `stderr` are inherited 1:1 by the child process without framing or extra stdout output; the child's exit code is returned verbatim on normal exit.
4. **Parent-process watchdog:** Watches the backend parent PID (`--parent-pid` or auto-detected OS parent PID) via `WaitForMultipleObjects`. When the parent disappears, `nexus-procguard.exe` closes the Job handle, causing Windows to terminate the entire descendant tree atomically (including descendants whose intermediate wrapper exited and broke PPID chains).
5. **Codex sandbox setup / ACL protection:** Before closing the Job handle on exit or parent disappearance, checks `JobObjectBasicProcessIdList` for active `codex-windows-sandbox-setup.exe` processes (and, if `--setup-ready-file` was supplied, waits if the marker file has not yet been created), bounded by `--setup-grace-ms` (default `15000` ms). Once setup completes (or immediately when no setup is active), closes the Job handle without weakening `LimitFlags`.

## CLI Contract (for `BE-305`)

```text
nexus-procguard.exe [OPTIONS] -- <exe> [args...]
```

| Option | Default | Description |
|---|---|---|
| `--parent-pid <pid>` | OS parent PID | Backend process PID to monitor. Recommended to pass `process.pid` explicitly from Node. |
| `--setup-grace-ms <ms>` | `15000` | Maximum milliseconds to wait for an active `codex-windows-sandbox-setup.exe` (or pending `--setup-ready-file`) before closing the Job on parent exit. |
| `--setup-ready-file <path>` | None | Optional marker file path created by the caller once initial sandbox setup (`thread/start`) finishes. |
| `--job-info-file <path>` | None | Optional path to write a JSON Job verification record (`limitFlags`, `hasKillOnJobClose`, `hasBreakawayOk`, `hasSilentBreakawayOk`, `rootInJob`). |
| `-h`, `--help` | — | Print help and exit `0`. |
| `-V`, `--version` | — | Print version and exit `0`. |

### Invocation from Node.js (`BE-305`)

- Always spawn `nexus-procguard.exe` with `shell: false` and `windowsHide: true`.
- `<exe>` must resolve to a native executable (`.exe`); `.cmd`/`.bat`/`.ps1` shims are rejected.
- Never pass `--` arguments before `--`; all arguments after `--` are passed verbatim to `<exe>`.

Example:

```js
spawn(
  procguardExePath,
  ['--parent-pid', String(process.pid), '--', codexExePath, 'app-server'],
  { stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true }
);
```

## Build

Prerequisites:
- **Rust stable** toolchain with the **MSVC** target (`x86_64-pc-windows-msvc` / `aarch64-pc-windows-msvc`).

Build output path: `tools/procguard/bin/nexus-procguard.exe` (copied from `tools/procguard/target/release/nexus-procguard.exe`). The `bin/` directory is **not tracked in git** (ignored via `tools/procguard/.gitignore`) and must be generated locally before running or testing the binary:

```powershell
# Node.js (recommended)
node tools/procguard/build.mjs

# PowerShell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/procguard/build.ps1
```

## Tests & Acceptance

```powershell
# Rust unit & integration tests
cargo test --manifest-path tools/procguard/Cargo.toml

# End-to-end Windows acceptance test (requires nexus-procguard.exe built via build.mjs)
node tools/procguard/tests/acceptance.mjs
```

Notes on `tools/procguard/tests/acceptance.mjs`:
- Uses repository-relative paths and `os.tmpdir()` only (no user-specific or session-specific paths).
- Exits with code `1` and prompts to run `node tools/procguard/build.mjs` if `tools/procguard/bin/nexus-procguard.exe` is missing.
- Covers 3 scenarios: `fake-tree` + parent kill, broken PPID chain + parent kill, and real `codex.exe` unelevated sandbox + `app-server` (0 LLM calls). If `codex` is not installed/resolvable, TEST 3 prints `SKIP` with the reason without failing the run.
- TEST 3 creates a temporary workspace under `os.tmpdir()` and retains that directory (along with the newly added capability/sandbox SID on its ACL, printed in the report) instead of deleting it; cleanup of those retained ACLs/directories is handled by `BE-310b`.

Zero external crate dependencies (pure Rust `std` + Win32 `kernel32` FFI; crate license `MIT`).
