use std::ffi::OsString;
use std::path::PathBuf;

pub const DEFAULT_SETUP_GRACE_MS: u64 = 15_000;

#[derive(Debug, PartialEq, Eq)]
pub enum ParseAction {
    Run(CliConfig),
    Help,
    Version,
}

#[derive(Debug, PartialEq, Eq)]
pub struct CliConfig {
    pub parent_pid: Option<u32>,
    pub setup_grace_ms: u64,
    pub setup_ready_file: Option<PathBuf>,
    pub job_info_file: Option<PathBuf>,
    pub job_info_interval_ms: u64,
    pub executable: OsString,
    pub args: Vec<OsString>,
}

pub fn help_text() -> &'static str {
    "\
nexus-procguard — Windows Job Object child process-tree guard

USAGE:
  nexus-procguard.exe [OPTIONS] -- <exe> [args...]

OPTIONS:
  --parent-pid <pid>        Backend parent PID to watch (default: OS parent PID)
  --setup-grace-ms <ms>     Max wait in ms for active Codex sandbox setup/ACL phase before Job close (default: 15000)
  --setup-ready-file <path> Optional marker file created by caller once sandbox setup completes
  --job-info-file <path>    Optional JSON output path for QueryInformationJobObject verification
  --job-info-interval-ms <ms> Refresh interval in ms for job-info member PIDs (default: 0 = write once)
  -h, --help                Print help information and exit
  -V, --version             Print version information and exit

NOTES:
  - Always creates a new child suspended inside a strict KILL_ON_JOB_CLOSE Job (no breakaway).
  - Never spawns via a shell; <exe> must resolve to a native executable (.exe).
  - stdin/stdout/stderr are inherited untouched; child exit code is passed through.
"
}

pub fn parse_args<I>(iter: I) -> Result<ParseAction, String>
where
    I: IntoIterator<Item = OsString>,
{
    let mut args_iter = iter.into_iter();
    let _program = args_iter.next();

    let mut parent_pid: Option<u32> = None;
    let mut setup_grace_ms: u64 = DEFAULT_SETUP_GRACE_MS;
    let mut setup_ready_file: Option<PathBuf> = None;
    let mut job_info_file: Option<PathBuf> = None;
    let mut job_info_interval_ms: u64 = 0;
    let mut seen_sep = false;
    let mut child_parts: Vec<OsString> = Vec::new();

    while let Some(arg) = args_iter.next() {
        if seen_sep {
            child_parts.push(arg);
            continue;
        }
        let s = arg
            .to_str()
            .ok_or_else(|| "non-UTF-8 option before '--' is not supported".to_string())?;
        match s {
            "--" => {
                seen_sep = true;
            }
            "-h" | "--help" => {
                return Ok(ParseAction::Help);
            }
            "-V" | "--version" => {
                return Ok(ParseAction::Version);
            }
            "--parent-pid" => {
                let val = args_iter
                    .next()
                    .ok_or_else(|| "--parent-pid requires a numeric PID".to_string())?;
                let val_str = val
                    .to_str()
                    .ok_or_else(|| "--parent-pid value must be valid UTF-8".to_string())?;
                let pid: u32 = val_str
                    .parse()
                    .map_err(|_| format!("invalid --parent-pid value: {val_str:?}"))?;
                if pid == 0 {
                    return Err("--parent-pid must be > 0".to_string());
                }
                parent_pid = Some(pid);
            }
            "--setup-grace-ms" => {
                let val = args_iter
                    .next()
                    .ok_or_else(|| "--setup-grace-ms requires a millisecond integer".to_string())?;
                let val_str = val
                    .to_str()
                    .ok_or_else(|| "--setup-grace-ms value must be valid UTF-8".to_string())?;
                let ms: u64 = val_str
                    .parse()
                    .map_err(|_| format!("invalid --setup-grace-ms value: {val_str:?}"))?;
                setup_grace_ms = ms;
            }
            "--setup-ready-file" => {
                let val = args_iter
                    .next()
                    .ok_or_else(|| "--setup-ready-file requires a file path".to_string())?;
                setup_ready_file = Some(PathBuf::from(val));
            }
            "--job-info-file" => {
                let val = args_iter
                    .next()
                    .ok_or_else(|| "--job-info-file requires a file path".to_string())?;
                job_info_file = Some(PathBuf::from(val));
            }
            "--job-info-interval-ms" => {
                let val = args_iter.next().ok_or_else(|| {
                    "--job-info-interval-ms requires a millisecond integer".to_string()
                })?;
                let val_str = val
                    .to_str()
                    .ok_or_else(|| "--job-info-interval-ms value must be valid UTF-8".to_string())?;
                job_info_interval_ms = val_str
                    .parse()
                    .map_err(|_| format!("invalid --job-info-interval-ms value: {val_str:?}"))?;
            }
            other => {
                return Err(format!("unknown option before '--': {other}"));
            }
        }
    }

    if !seen_sep {
        return Err("missing '--' separator before target executable".to_string());
    }
    if child_parts.is_empty() {
        return Err("missing target executable after '--'".to_string());
    }

    let executable = child_parts.remove(0);
    Ok(ParseAction::Run(CliConfig {
        parent_pid,
        setup_grace_ms,
        setup_ready_file,
        job_info_file,
        job_info_interval_ms,
        executable,
        args: child_parts,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(items: &[&str]) -> Vec<OsString> {
        items.iter().map(OsString::from).collect()
    }

    #[test]
    fn parses_parent_pid_and_child_args() {
        let action = parse_args(os(&[
            "nexus-procguard.exe",
            "--parent-pid",
            "1234",
            "--setup-grace-ms",
            "5000",
            "--",
            "codex.exe",
            "app-server",
            "--stdio",
        ]))
        .unwrap();

        assert_eq!(
            action,
            ParseAction::Run(CliConfig {
                parent_pid: Some(1234),
                setup_grace_ms: 5000,
                setup_ready_file: None,
                job_info_file: None,
                job_info_interval_ms: 0,
                executable: OsString::from("codex.exe"),
                args: vec![OsString::from("app-server"), OsString::from("--stdio")],
            })
        );
    }

    #[test]
    fn preserves_dash_flags_after_separator() {
        let action = parse_args(os(&[
            "nexus-procguard.exe",
            "--",
            "node.exe",
            "--parent-pid",
            "999",
        ]))
        .unwrap();

        assert_eq!(
            action,
            ParseAction::Run(CliConfig {
                parent_pid: None,
                setup_grace_ms: DEFAULT_SETUP_GRACE_MS,
                setup_ready_file: None,
                job_info_file: None,
                job_info_interval_ms: 0,
                executable: OsString::from("node.exe"),
                args: vec![OsString::from("--parent-pid"), OsString::from("999")],
            })
        );
    }

    #[test]
    fn parses_job_info_interval() {
        let action = parse_args(os(&[
            "nexus-procguard.exe",
            "--job-info-file",
            "jobs\\run.json",
            "--job-info-interval-ms",
            "1000",
            "--",
            "codex.exe",
        ]))
        .unwrap();

        match action {
            ParseAction::Run(cfg) => {
                assert_eq!(cfg.job_info_interval_ms, 1000);
                assert_eq!(cfg.job_info_file, Some(PathBuf::from("jobs\\run.json")));
            }
            other => panic!("unexpected action: {other:?}"),
        }
    }

    #[test]
    fn rejects_unknown_flags_and_missing_separator() {
        assert!(parse_args(os(&["nexus-procguard.exe", "node.exe"])).is_err());
        assert!(parse_args(os(&["nexus-procguard.exe", "--unknown", "--", "node.exe"])).is_err());
        assert!(parse_args(os(&["nexus-procguard.exe", "--parent-pid", "0", "--", "node.exe"])).is_err());
        assert!(parse_args(os(&["nexus-procguard.exe", "--"])).is_err());
    }
}
