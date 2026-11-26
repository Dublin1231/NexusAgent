use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

fn procguard_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_nexus-procguard"))
}

fn temp_dir(name: &str) -> PathBuf {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("nexus-procguard-it-{name}-{ts}"));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn cli_rejects_invalid_invocations_and_cmd_shims() {
    let bin = procguard_bin();

    let missing_sep = Command::new(&bin).arg("cmd.exe").output().unwrap();
    assert_eq!(missing_sep.status.code(), Some(2));
    assert!(missing_sep.stdout.is_empty());

    let dir = temp_dir("shim");
    let shim = dir.join("fake.cmd");
    fs::write(&shim, "@echo off\r\necho should-not-run\r\n").unwrap();
    let shim_res = Command::new(&bin)
        .arg("--")
        .arg(&shim)
        .output()
        .unwrap();
    assert_ne!(shim_res.status.code(), Some(0));
    assert!(shim_res.stdout.is_empty());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn passes_through_stdio_and_exact_exit_codes() {
    let bin = procguard_bin();

    let mut child = Command::new(&bin)
        .args([
            "--",
            "cmd.exe",
            "/d",
            "/c",
            "set /p line= && call echo STDOUT:%line%&& echo STDERR:err>&2&& exit /b 42",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"hello-pipe\r\n")
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(42));
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(stdout.trim(), "STDOUT:hello-pipe");
    assert_eq!(stderr.trim(), "STDERR:err");
}

#[test]
fn writes_strict_job_info_without_breakaway_flags() {
    let bin = procguard_bin();
    let dir = temp_dir("jobinfo");
    let info_path = dir.join("job-info.json");

    let out = Command::new(&bin)
        .arg("--job-info-file")
        .arg(&info_path)
        .args(["--", "cmd.exe", "/d", "/c", "exit /b 0"])
        .output()
        .unwrap();

    assert_eq!(out.status.code(), Some(0));
    let json = fs::read_to_string(&info_path).unwrap();
    assert!(json.contains("\"limitFlags\":\"0x2000\""), "json={json}");
    assert!(json.contains("\"hasKillOnJobClose\":true"), "json={json}");
    assert!(json.contains("\"hasBreakawayOk\":false"), "json={json}");
    assert!(json.contains("\"hasSilentBreakawayOk\":false"), "json={json}");
    assert!(json.contains("\"rootInJob\":true"), "json={json}");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn kills_child_tree_when_parent_pid_disappears() {
    let bin = procguard_bin();
    let dir = temp_dir("parent-kill");
    let child_pid_file = dir.join("child.pid");

    // Simulated backend parent process that stays alive until killed.
    let mut fake_parent = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let parent_pid = fake_parent.id();

    let ps_child_cmd = format!(
        "$PID | Out-File -FilePath '{}' -Encoding ascii; Start-Sleep -Seconds 30",
        child_pid_file.display()
    );
    let mut guard = Command::new(&bin)
        .arg("--parent-pid")
        .arg(parent_pid.to_string())
        .args(["--", "powershell.exe", "-NoProfile", "-Command", &ps_child_cmd])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    // Wait until the guarded child writes a valid non-empty PID.
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut child_pid: Option<u32> = None;
    while Instant::now() < deadline {
        if let Ok(text) = fs::read_to_string(&child_pid_file) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                child_pid = Some(pid);
                break;
            }
        }
        sleep(Duration::from_millis(50));
    }
    let child_pid = child_pid.expect("guarded child did not write PID in time");

    // Kill the simulated backend parent.
    fake_parent.kill().unwrap();
    let _ = fake_parent.wait();

    let status = guard.wait().unwrap();
    assert!(!status.success());

    // Verify guarded child PID is no longer alive.
    let check = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-Command",
            &format!("if (Get-Process -Id {child_pid} -ErrorAction SilentlyContinue) {{ exit 1 }}"),
        ])
        .status()
        .unwrap();
    assert!(check.success(), "child_pid={child_pid} leaked after parent exit");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn protects_pending_setup_phase_until_ready_file_created() {
    let bin = procguard_bin();
    let dir = temp_dir("setup-grace");
    let ready_file = dir.join("setup.ready");
    let completed_file = dir.join("acl-write.done");

    let mut fake_parent = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let parent_pid = fake_parent.id();

    let ps_setup_cmd = format!(
        "Start-Sleep -Milliseconds 600; 'done' | Out-File -FilePath '{}' -Encoding ascii; 'ready' | Out-File -FilePath '{}' -Encoding ascii; Start-Sleep -Seconds 30",
        completed_file.display(),
        ready_file.display()
    );
    let mut guard = Command::new(&bin)
        .arg("--parent-pid")
        .arg(parent_pid.to_string())
        .arg("--setup-grace-ms")
        .arg("5000")
        .arg("--setup-ready-file")
        .arg(&ready_file)
        .args(["--", "powershell.exe", "-NoProfile", "-Command", &ps_setup_cmd])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    // Kill parent early (150ms), while setup is still mid-flight.
    sleep(Duration::from_millis(150));
    fake_parent.kill().unwrap();
    let _ = fake_parent.wait();

    let status = guard.wait().unwrap();
    assert!(!status.success());
    assert!(
        completed_file.exists(),
        "setup phase was killed before completing its write"
    );
    assert!(ready_file.exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn protects_active_codex_setup_helper_process_on_parent_exit() {
    let bin = procguard_bin();
    let dir = temp_dir("setup-exe-guard");
    let fake_setup_exe = dir.join("codex-windows-sandbox-setup.exe");
    // Use PING.EXE renamed to codex-windows-sandbox-setup.exe (~1s runtime)
    fs::copy("C:\\Windows\\System32\\PING.EXE", &fake_setup_exe).unwrap();

    let mut fake_parent = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let parent_pid = fake_parent.id();

    let t0 = Instant::now();
    let mut guard = Command::new(&bin)
        .arg("--parent-pid")
        .arg(parent_pid.to_string())
        .arg("--setup-grace-ms")
        .arg("5000")
        .args([
            "--",
            fake_setup_exe.to_str().unwrap(),
            "-n",
            "2",
            "127.0.0.1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();

    // Kill parent immediately (150ms) while codex-windows-sandbox-setup.exe is running (~1000ms).
    sleep(Duration::from_millis(150));
    fake_parent.kill().unwrap();
    let _ = fake_parent.wait();

    let status = guard.wait().unwrap();
    let elapsed = t0.elapsed();
    assert!(!status.success());
    assert!(
        elapsed >= Duration::from_millis(800),
        "codex-windows-sandbox-setup.exe was killed prematurely in {elapsed:?}"
    );

    let _ = fs::remove_dir_all(&dir);
}
