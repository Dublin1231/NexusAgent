mod cli;
mod win32;

use std::ffi::OsString;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use cli::{help_text, parse_args, CliConfig, ParseAction};
use win32::{
    assign_process_to_job, create_strict_kill_job, create_suspended_child, detect_os_parent_pid,
    get_exit_code, is_process_in_job, open_alive_parent, open_process_for_wait,
    query_job_limit_flags, query_job_pids, query_process_image_basename, resolve_executable,
    resume_thread, terminate_process, wait_child_or_parent, wait_single_timeout, Dword,
    Handle, OwnedHandle, WaitOutcome, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
};

const CODEX_SANDBOX_SETUP_EXE: &str = "codex-windows-sandbox-setup.exe";
const DUPLICATE_SAME_ACCESS: Dword = 0x0000_0002;

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> Handle;
    fn DuplicateHandle(
        h_source_process_handle: Handle,
        h_source_handle: Handle,
        h_target_process_handle: Handle,
        lp_target_handle: *mut Handle,
        dw_desired_access: Dword,
        b_inherit_handle: i32,
        dw_options: Dword,
    ) -> i32;
}

fn main() {
    let action = match parse_args(std::env::args_os()) {
        Ok(a) => a,
        Err(msg) => {
            eprintln!("[nexus-procguard] {msg}");
            eprintln!("Run with --help for usage.");
            std::process::exit(2);
        }
    };

    match action {
        ParseAction::Help => {
            print!("{}", help_text());
            std::process::exit(0);
        }
        ParseAction::Version => {
            println!("{} {}", env!("CARGO_PKG_NAME"), env!("CARGO_PKG_VERSION"));
            std::process::exit(0);
        }
        ParseAction::Run(cfg) => {
            let code = run(cfg);
            std::process::exit(code);
        }
    }
}

fn verify_strict_job(job: &OwnedHandle, child_proc: &OwnedHandle) -> Result<Dword, String> {
    let flags = query_job_limit_flags(job)
        .map_err(|e| format!("QueryInformationJobObject(ExtendedLimit) failed: {e}"))?;
    if (flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) == 0 {
        return Err(format!(
            "Job LimitFlags 0x{flags:X} missing JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE"
        ));
    }
    if (flags & JOB_OBJECT_LIMIT_BREAKAWAY_OK) != 0 {
        return Err(format!(
            "Job LimitFlags 0x{flags:X} unexpectedly sets JOB_OBJECT_LIMIT_BREAKAWAY_OK"
        ));
    }
    if (flags & JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) != 0 {
        return Err(format!(
            "Job LimitFlags 0x{flags:X} unexpectedly sets JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK"
        ));
    }
    let in_job = is_process_in_job(child_proc, job)
        .map_err(|e| format!("IsProcessInJob check failed: {e}"))?;
    if !in_job {
        return Err("Child process is not reported as a member of the Job Object".to_string());
    }
    Ok(flags)
}

static JOB_INFO_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn build_temp_job_info_path(path: &Path) -> std::io::Result<PathBuf> {
    let file_name = path.file_name().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "job-info path must include a file name",
        )
    })?;
    let seq = JOB_INFO_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut tmp_name = OsString::from(file_name);
    tmp_name.push(format!(".tmp-{}-{seq}", std::process::id()));
    Ok(match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(&tmp_name),
        _ => PathBuf::from(&tmp_name),
    })
}

fn write_job_info_file(
    path: &Path,
    root_pid: Dword,
    parent_pid: Dword,
    limit_flags: Dword,
    member_pids: &[Dword],
    seq: u64,
    refresh_failures: u64,
    updated_at_ms: u64,
) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let has_kill_on_close = (limit_flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) != 0;
    let has_breakaway_ok = (limit_flags & JOB_OBJECT_LIMIT_BREAKAWAY_OK) != 0;
    let has_silent_breakaway_ok = (limit_flags & JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) != 0;
    let member_list = member_pids
        .iter()
        .map(|pid| pid.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let json = format!(
        "{{\"rootPid\":{root_pid},\"parentPid\":{parent_pid},\"limitFlags\":\"0x{limit_flags:X}\",\"limitFlagsInt\":{limit_flags},\"hasKillOnJobClose\":{has_kill_on_close},\"hasBreakawayOk\":{has_breakaway_ok},\"hasSilentBreakawayOk\":{has_silent_breakaway_ok},\"rootInJob\":true,\"memberPids\":[{member_list}],\"memberCount\":{},\"seq\":{seq},\"updatedAt\":{updated_at_ms},\"refreshFailures\":{refresh_failures}}}\n",
        member_pids.len()
    );

    let tmp_path = build_temp_job_info_path(path)?;
    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(json.as_bytes())?;
        file.flush()?;
        drop(file);
        fs::rename(&tmp_path, path)
    })();
    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

struct JobInfoWriter {
    path: PathBuf,
    root_pid: Dword,
    parent_pid: Dword,
    limit_flags: Dword,
    seq: u64,
    refresh_failures: u64,
}

impl JobInfoWriter {
    fn new(path: PathBuf, root_pid: Dword, parent_pid: Dword, limit_flags: Dword) -> Self {
        Self {
            path,
            root_pid,
            parent_pid,
            limit_flags,
            seq: 1,
            refresh_failures: 0,
        }
    }

    fn write_snapshot(&self, member_pids: &[Dword], seq: u64) -> std::io::Result<()> {
        let updated_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        write_job_info_file(
            &self.path,
            self.root_pid,
            self.parent_pid,
            self.limit_flags,
            member_pids,
            seq,
            self.refresh_failures,
            updated_at_ms,
        )
    }

    /// First snapshot, written before ResumeThread. A failed query still records rootPid.
    fn write_initial(&mut self, job: &OwnedHandle) -> std::io::Result<()> {
        let member_pids =
            query_job_pids(job).unwrap_or_else(|_| vec![self.root_pid]);
        self.write_snapshot(&member_pids, self.seq)
    }

    /// One refresh tick: query members, then atomically replace the file.
    /// Any failure (query, temp write, rename/ACCESS_DENIED) only increments
    /// refreshFailures and skips this round; the child process is untouched.
    fn refresh_once(&mut self, job: &OwnedHandle) -> bool {
        let member_pids = match query_job_pids(job) {
            Ok(pids) => pids,
            Err(_) => {
                self.refresh_failures = self.refresh_failures.wrapping_add(1);
                return false;
            }
        };
        let next_seq = self.seq + 1;
        match self.write_snapshot(&member_pids, next_seq) {
            Ok(()) => {
                self.seq = next_seq;
                true
            }
            Err(_) => {
                self.refresh_failures = self.refresh_failures.wrapping_add(1);
                false
            }
        }
    }
}

struct JobInfoRefresher {
    stop_tx: mpsc::Sender<()>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl JobInfoRefresher {
    fn stop(mut self) {
        let _ = self.stop_tx.send(());
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn duplicate_job_handle(job: &OwnedHandle) -> std::io::Result<OwnedHandle> {
    let current = unsafe { GetCurrentProcess() };
    let mut duplicate: Handle = std::ptr::null_mut();
    let ok = unsafe {
        DuplicateHandle(
            current,
            job.raw(),
            current,
            &mut duplicate,
            0,
            0,
            DUPLICATE_SAME_ACCESS,
        )
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    OwnedHandle::from_raw(duplicate)
}

/// Starts the periodic job-info refresher when interval_ms > 0.
/// Returns None for interval_ms == 0 (legacy write-once behavior) and when the
/// Job handle cannot be duplicated (logged, the guarded child keeps running).
fn start_job_info_refresher(
    job: &OwnedHandle,
    state: JobInfoWriter,
    interval_ms: u64,
) -> Option<JobInfoRefresher> {
    if interval_ms == 0 {
        return None;
    }
    let duplicate = match duplicate_job_handle(job) {
        Ok(handle) => handle,
        Err(e) => {
            eprintln!("[nexus-procguard] job-info refresher disabled: DuplicateHandle failed: {e}");
            return None;
        }
    };
    let raw = duplicate.raw() as usize;
    std::mem::forget(duplicate);

    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let handle = std::thread::spawn(move || {
        let job = match OwnedHandle::from_raw(raw as Handle) {
            Ok(handle) => handle,
            Err(_) => return,
        };
        let mut state = state;
        loop {
            match stop_rx.recv_timeout(Duration::from_millis(interval_ms)) {
                Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {
                    state.refresh_once(&job);
                }
            }
        }
    });

    Some(JobInfoRefresher {
        stop_tx,
        handle: Some(handle),
    })
}

/// Finds active PIDs inside `job` whose executable image is Codex's Windows sandbox
/// setup/ACL helper (`codex-windows-sandbox-setup.exe`).
fn active_setup_pids(job: &OwnedHandle) -> Vec<Dword> {
    let pids = match query_job_pids(job) {
        Ok(list) => list,
        Err(_) => return Vec::new(),
    };
    pids.into_iter()
        .filter(|&pid| {
            query_process_image_basename(pid)
                .map(|name| name == CODEX_SANDBOX_SETUP_EXE)
                .unwrap_or(false)
        })
        .collect()
}

/// Protects Codex sandbox setup / ACL writing phases from premature `KILL_ON_JOB_CLOSE`
/// termination while keeping the strict no-breakaway Job Object intact:
/// 1) If `codex-windows-sandbox-setup.exe` is currently running inside the Job, waits
///    for those setup processes to finish (bounded by `setup_grace_ms`).
/// 2) If `--setup-ready-file` was provided by the caller and does not yet exist when
///    the parent exits, waits up to `setup_grace_ms` for either the ready marker to
///    appear or the root child process to exit cleanly.
/// If neither condition is active, returns immediately with 0ms delay.
fn wait_for_codex_setup_if_active(
    job: &OwnedHandle,
    child_proc: &OwnedHandle,
    setup_grace_ms: u64,
    setup_ready_file: Option<&Path>,
    child_already_exited: bool,
) {
    if setup_grace_ms == 0 {
        return;
    }

    let deadline = Instant::now() + Duration::from_millis(setup_grace_ms);
    let mut ready_pending = !child_already_exited
        && setup_ready_file
            .map(|p| !p.exists())
            .unwrap_or(false);

    loop {
        let setup_pids = active_setup_pids(job);
        if setup_ready_file.map(|p| p.exists()).unwrap_or(false) {
            ready_pending = false;
        }
        if setup_pids.is_empty() && !ready_pending {
            return;
        }

        let now = Instant::now();
        if now >= deadline {
            return;
        }
        let remaining_ms = deadline
            .saturating_duration_since(now)
            .as_millis()
            .min(100) as Dword;

        if let Some(&setup_pid) = setup_pids.first() {
            if let Some(h_setup) = open_process_for_wait(setup_pid) {
                let _ = wait_single_timeout(&h_setup, remaining_ms.max(10));
                continue;
            }
        }

        if ready_pending {
            if matches!(wait_single_timeout(child_proc, 0), Ok(true)) {
                ready_pending = false;
                continue;
            }
            sleep(Duration::from_millis(remaining_ms.max(10) as u64));
        }
    }
}

fn run(cfg: CliConfig) -> i32 {
    let parent_pid = match cfg.parent_pid {
        Some(p) => p,
        None => match detect_os_parent_pid() {
            Ok(p) => p,
            Err(e) => {
                eprintln!("[nexus-procguard] failed to detect OS parent PID: {e}");
                return 1;
            }
        },
    };

    let h_parent = match open_alive_parent(parent_pid) {
        Ok(h) => h,
        Err(e) => {
            eprintln!("[nexus-procguard] parent PID {parent_pid} unavailable: {e}");
            return 1;
        }
    };

    let resolved_exe = match resolve_executable(&cfg.executable) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[nexus-procguard] {e}");
            return 1;
        }
    };

    let h_job = match create_strict_kill_job() {
        Ok(j) => j,
        Err(e) => {
            eprintln!("[nexus-procguard] failed to create strict KILL_ON_JOB_CLOSE Job: {e}");
            return 1;
        }
    };

    let child = match create_suspended_child(&resolved_exe, &cfg.args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[nexus-procguard] failed to create suspended child process: {e}");
            return 1;
        }
    };

    if let Err(e) = assign_process_to_job(&h_job, &child.h_process) {
        eprintln!(
            "[nexus-procguard] AssignProcessToJobObject failed for pid {}: {e}; terminating suspended child",
            child.pid
        );
        terminate_process(&child.h_process, 1);
        return 1;
    }

    let limit_flags = match verify_strict_job(&h_job, &child.h_process) {
        Ok(flags) => flags,
        Err(e) => {
            eprintln!(
                "[nexus-procguard] strict Job verification failed for pid {}: {e}; terminating suspended child",
                child.pid
            );
            terminate_process(&child.h_process, 1);
            return 1;
        }
    };

    let mut job_info_writer = None;
    if let Some(info_path) = cfg.job_info_file.as_deref() {
        let mut writer = JobInfoWriter::new(
            info_path.to_path_buf(),
            child.pid,
            parent_pid,
            limit_flags,
        );
        if let Err(e) = writer.write_initial(&h_job) {
            eprintln!(
                "[nexus-procguard] failed to write --job-info-file {}: {e}; terminating suspended child",
                info_path.display()
            );
            terminate_process(&child.h_process, 1);
            return 1;
        }
        job_info_writer = Some(writer);
    }

    if let Err(e) = resume_thread(&child.h_thread) {
        eprintln!(
            "[nexus-procguard] ResumeThread failed for pid {}: {e}; terminating child",
            child.pid
        );
        terminate_process(&child.h_process, 1);
        return 1;
    }

    // Drop thread handle once resumed; keep process and job handles.
    drop(child.h_thread);

    let mut refresher = job_info_writer.and_then(|writer| {
        start_job_info_refresher(&h_job, writer, cfg.job_info_interval_ms)
    });

    match wait_child_or_parent(&child.h_process, &h_parent) {
        Ok(WaitOutcome::ChildExited) => {
            let exit_code = get_exit_code(&child.h_process).unwrap_or(1) as i32;
            wait_for_codex_setup_if_active(
                &h_job,
                &child.h_process,
                cfg.setup_grace_ms,
                cfg.setup_ready_file.as_deref(),
                true,
            );
            if let Some(refresher) = refresher.take() {
                refresher.stop();
            }
            drop(h_job);
            exit_code
        }
        Ok(WaitOutcome::ParentExited) => {
            wait_for_codex_setup_if_active(
                &h_job,
                &child.h_process,
                cfg.setup_grace_ms,
                cfg.setup_ready_file.as_deref(),
                false,
            );
            if let Some(refresher) = refresher.take() {
                refresher.stop();
            }
            drop(h_job);
            1
        }
        Err(e) => {
            eprintln!("[nexus-procguard] WaitForMultipleObjects failed: {e}");
            if let Some(refresher) = refresher.take() {
                refresher.stop();
            }
            drop(h_job);
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::win32::{
        assign_process_to_job, create_strict_kill_job, create_suspended_child, query_job_pids,
        resolve_executable, resume_thread, SuspendedChild, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use std::ffi::{OsStr, OsString};
    use std::fs;
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("nexus-procguard-{tag}-{nanos}"))
    }

    fn member_pids_from_json(content: &str) -> Vec<Dword> {
        let marker = "\"memberPids\":[";
        let start = content.find(marker).unwrap() + marker.len();
        let end = start + content[start..].find(']').unwrap();
        content[start..end]
            .split(',')
            .filter(|part| !part.is_empty())
            .map(|part| part.parse().unwrap())
            .collect()
    }

    /// Starts `cmd.exe /c ping ...` inside a strict Job so the Job has a live
    /// member plus a grandchild (ping.exe) to observe in memberPids.
    fn start_ping_job() -> (OwnedHandle, SuspendedChild) {
        let job = create_strict_kill_job().unwrap();
        let exe = resolve_executable(OsStr::new("cmd.exe")).unwrap();
        let args = vec![
            OsString::from("/c"),
            OsString::from("ping"),
            OsString::from("-n"),
            OsString::from("10"),
            OsString::from("127.0.0.1"),
        ];
        let child = create_suspended_child(&exe, &args).unwrap();
        assign_process_to_job(&job, &child.h_process).unwrap();
        resume_thread(&child.h_thread).unwrap();
        (job, child)
    }

    #[test]
    fn write_job_info_is_atomic_and_leaves_no_temp_files() {
        let dir = temp_dir("atomic");
        let target = dir.join("job-info.json");

        write_job_info_file(
            &target,
            1234,
            5678,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            &[1234],
            1,
            0,
            1_700_000_000_000,
        )
        .unwrap();

        let content = fs::read_to_string(&target).unwrap();
        assert!(content.starts_with('{') && content.ends_with("}\n"));
        assert!(content.contains("\"rootInJob\":true,"));
        assert!(content.contains("\"rootPid\":1234"));
        assert!(content.contains("\"parentPid\":5678"));
        assert!(content.contains("\"memberPids\":[1234]"));
        assert!(content.contains("\"memberCount\":1"));
        assert!(content.contains("\"seq\":1"));
        assert!(content.contains("\"updatedAt\":1700000000000"));
        assert!(content.contains("\"refreshFailures\":0"));

        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["job-info.json".to_string()]);

        // Concurrent reader polling exists() + read_to_string() must never observe partial JSON.
        let stop = Arc::new(AtomicBool::new(false));
        let stop_reader = Arc::clone(&stop);
        let target_reader = target.clone();
        let reader = std::thread::spawn(move || {
            while !stop_reader.load(Ordering::Relaxed) {
                if target_reader.exists() {
                    match fs::read_to_string(&target_reader) {
                        Ok(text) => {
                            assert!(
                                text.starts_with("{\"rootPid\":") && text.ends_with("}\n"),
                                "observed partial job-info content: {text:?}"
                            );
                        }
                        Err(err)
                            if matches!(
                                err.kind(),
                                std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                            ) => {}
                        Err(err) => panic!("unexpected read error: {err}"),
                    }
                }
            }
        });

        for i in 0..80u32 {
            let _ = fs::remove_file(&target);
            write_job_info_file(
                &target,
                2000 + i,
                1000,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                &[2000 + i],
                1,
                0,
                1_700_000_000_000 + u64::from(i),
            )
            .unwrap();
        }
        stop.store(true, Ordering::Relaxed);
        reader.join().unwrap();

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn interval_zero_keeps_write_once_behavior() {
        let dir = temp_dir("interval-zero");
        fs::create_dir_all(&dir).unwrap();
        let job = create_strict_kill_job().unwrap();
        let writer = JobInfoWriter::new(
            dir.join("job-info.json"),
            std::process::id(),
            std::process::id(),
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        );

        assert!(start_job_info_refresher(&job, writer, 0).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_increments_seq_and_lists_job_members() {
        let dir = temp_dir("refresh");
        let target = dir.join("job-info.json");
        let (job, child) = start_ping_job();

        let mut writer = JobInfoWriter::new(
            target.clone(),
            child.pid,
            std::process::id(),
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        );
        writer.write_initial(&job).unwrap();

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut saw_grandchild = false;
        while Instant::now() < deadline {
            writer.refresh_once(&job);
            let content = fs::read_to_string(&target).unwrap();
            let members = member_pids_from_json(&content);
            if members.len() >= 2 && members.contains(&child.pid) {
                saw_grandchild = true;
                break;
            }
            sleep(Duration::from_millis(100));
        }

        let content = fs::read_to_string(&target).unwrap();
        assert!(saw_grandchild, "memberPids 应同时包含 root 与子进程: {content}");
        assert!(member_pids_from_json(&content).contains(&child.pid));
        assert!(writer.seq >= 2);
        assert!(content.contains(&format!("\"seq\":{}", writer.seq)));
        assert_eq!(writer.refresh_failures, 0);
        assert!(query_job_pids(&job).unwrap().contains(&child.pid));

        drop(job);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_failure_skips_round_and_counts_without_touching_child() {
        let dir = temp_dir("refresh-fail");
        let target = dir.join("job-info.json");
        let (job, child) = start_ping_job();

        let mut writer = JobInfoWriter::new(
            target.clone(),
            child.pid,
            std::process::id(),
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        );
        writer.write_initial(&job).unwrap();

        let exclusive = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&target)
            .unwrap();

        assert!(!writer.refresh_once(&job));
        assert_eq!(writer.seq, 1);
        assert_eq!(writer.refresh_failures, 1);
        drop(exclusive);

        assert!(writer.refresh_once(&job));
        assert_eq!(writer.seq, 2);
        let content = fs::read_to_string(&target).unwrap();
        assert!(content.contains("\"seq\":2"));
        assert!(content.contains("\"refreshFailures\":1"));
        assert!(query_job_pids(&job).unwrap().contains(&child.pid));

        drop(job);
        let _ = fs::remove_dir_all(&dir);
    }
}
