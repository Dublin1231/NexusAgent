use std::ffi::{OsStr, OsString};
use std::io;
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::Path;
use std::ptr::{null, null_mut};

pub type Handle = *mut core::ffi::c_void;
pub type Bool = i32;
pub type Dword = u32;

pub const INVALID_HANDLE_VALUE: Handle = (-1isize) as Handle;
pub const INFINITE: Dword = 0xFFFF_FFFF;
pub const WAIT_OBJECT_0: Dword = 0x0000_0000;
pub const WAIT_TIMEOUT: Dword = 0x0000_0102;
pub const WAIT_FAILED: Dword = 0xFFFF_FFFF;

pub const CREATE_SUSPENDED: Dword = 0x0000_0004;
pub const CREATE_NO_WINDOW: Dword = 0x0800_0000;
pub const STARTF_USESTDHANDLES: Dword = 0x0000_0100;
pub const HANDLE_FLAG_INHERIT: Dword = 0x0000_0001;

pub const STD_INPUT_HANDLE: i32 = -10;
pub const STD_OUTPUT_HANDLE: i32 = -11;
pub const STD_ERROR_HANDLE: i32 = -12;

pub const JOB_OBJECT_BASIC_PROCESS_ID_LIST_CLASS: i32 = 3;
pub const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;

pub const JOB_OBJECT_LIMIT_BREAKAWAY_OK: Dword = 0x0000_0800;
pub const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK: Dword = 0x0000_1000;
pub const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: Dword = 0x0000_2000;

pub const PROCESS_QUERY_LIMITED_INFORMATION: Dword = 0x1000;
pub const SYNCHRONIZE: Dword = 0x0010_0000;

pub const TH32CS_SNAPPROCESS: Dword = 0x0000_0002;
pub const ERROR_MORE_DATA: Dword = 234;
pub const STILL_ACTIVE: Dword = 259;

#[repr(C)]
pub struct StartupInfoW {
    pub cb: Dword,
    pub lp_reserved: *mut u16,
    pub lp_desktop: *mut u16,
    pub lp_title: *mut u16,
    pub dw_x: Dword,
    pub dw_y: Dword,
    pub dw_x_size: Dword,
    pub dw_y_size: Dword,
    pub dw_x_count_chars: Dword,
    pub dw_y_count_chars: Dword,
    pub dw_fill_attribute: Dword,
    pub dw_flags: Dword,
    pub w_show_window: u16,
    pub cb_reserved2: u16,
    pub lp_reserved2: *mut u8,
    pub h_std_input: Handle,
    pub h_std_output: Handle,
    pub h_std_error: Handle,
}

#[repr(C)]
pub struct ProcessInformation {
    pub h_process: Handle,
    pub h_thread: Handle,
    pub dw_process_id: Dword,
    pub dw_thread_id: Dword,
}

#[repr(C)]
pub struct JobObjectBasicLimitInformation {
    pub per_process_user_time_limit: i64,
    pub per_job_user_time_limit: i64,
    pub limit_flags: Dword,
    pub minimum_working_set_size: usize,
    pub maximum_working_set_size: usize,
    pub active_process_limit: Dword,
    pub affinity: usize,
    pub priority_class: Dword,
    pub scheduling_class: Dword,
}

#[repr(C)]
pub struct IoCounters {
    pub read_operation_count: u64,
    pub write_operation_count: u64,
    pub other_operation_count: u64,
    pub read_transfer_count: u64,
    pub write_transfer_count: u64,
    pub other_transfer_count: u64,
}

#[repr(C)]
pub struct JobObjectExtendedLimitInformation {
    pub basic_limit_information: JobObjectBasicLimitInformation,
    pub io_info: IoCounters,
    pub process_memory_limit: usize,
    pub job_memory_limit: usize,
    pub peak_process_memory_used: usize,
    pub peak_job_memory_used: usize,
}

#[repr(C)]
pub struct JobObjectBasicProcessIdListHeader {
    pub number_of_assigned_processes: Dword,
    pub number_of_processes_in_list: Dword,
    pub process_id_list: [usize; 1],
}

#[repr(C)]
pub struct ProcessEntry32W {
    pub dw_size: Dword,
    pub cnt_usage: Dword,
    pub th32_process_id: Dword,
    pub th32_default_heap_id: usize,
    pub th32_module_id: Dword,
    pub cnt_threads: Dword,
    pub th32_parent_process_id: Dword,
    pub pc_pri_class_base: i32,
    pub dw_flags: Dword,
    pub sz_exe_file: [u16; 260],
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateJobObjectW(lp_job_attributes: *const core::ffi::c_void, lp_name: *const u16) -> Handle;
    fn SetInformationJobObject(
        h_job: Handle,
        job_object_information_class: i32,
        lp_job_object_information: *const core::ffi::c_void,
        cb_job_object_information_length: Dword,
    ) -> Bool;
    fn QueryInformationJobObject(
        h_job: Handle,
        job_object_information_class: i32,
        lp_job_object_information: *mut core::ffi::c_void,
        cb_job_object_information_length: Dword,
        lp_return_length: *mut Dword,
    ) -> Bool;
    fn IsProcessInJob(process_handle: Handle, job_handle: Handle, result: *mut Bool) -> Bool;
    fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> Bool;
    fn OpenProcess(dw_desired_access: Dword, b_inherit_handle: Bool, dw_process_id: Dword) -> Handle;
    fn GetStdHandle(n_std_handle: i32) -> Handle;
    fn SetHandleInformation(h_object: Handle, dw_mask: Dword, dw_flags: Dword) -> Bool;
    fn CreateProcessW(
        lp_application_name: *const u16,
        lp_command_line: *mut u16,
        lp_process_attributes: *const core::ffi::c_void,
        lp_thread_attributes: *const core::ffi::c_void,
        b_inherit_handles: Bool,
        dw_creation_flags: Dword,
        lp_environment: *const core::ffi::c_void,
        lp_current_directory: *const u16,
        lp_startup_info: *const StartupInfoW,
        lp_process_information: *mut ProcessInformation,
    ) -> Bool;
    fn ResumeThread(h_thread: Handle) -> Dword;
    fn TerminateProcess(h_process: Handle, u_exit_code: u32) -> Bool;
    fn WaitForSingleObject(h_handle: Handle, dw_milliseconds: Dword) -> Dword;
    fn WaitForMultipleObjects(
        n_count: Dword,
        lp_handles: *const Handle,
        b_wait_all: Bool,
        dw_milliseconds: Dword,
    ) -> Dword;
    fn GetExitCodeProcess(h_process: Handle, lp_exit_code: *mut Dword) -> Bool;
    fn CloseHandle(h_object: Handle) -> Bool;
    fn SearchPathW(
        lp_path: *const u16,
        lp_file_name: *const u16,
        lp_extension: *const u16,
        n_buffer_length: Dword,
        lp_buffer: *mut u16,
        lp_file_part: *mut *mut u16,
    ) -> Dword;
    fn QueryFullProcessImageNameW(
        h_process: Handle,
        dw_flags: Dword,
        lp_exe_name: *mut u16,
        lpdw_size: *mut Dword,
    ) -> Bool;
    fn GetCurrentProcessId() -> Dword;
    fn CreateToolhelp32Snapshot(dw_flags: Dword, th32_process_id: Dword) -> Handle;
    fn Process32FirstW(h_snapshot: Handle, lppe: *mut ProcessEntry32W) -> Bool;
    fn Process32NextW(h_snapshot: Handle, lppe: *mut ProcessEntry32W) -> Bool;
    fn GetLastError() -> Dword;
}

/// RAII wrapper around a Win32 kernel handle.
pub struct OwnedHandle(Handle);

impl OwnedHandle {
    pub fn from_raw(h: Handle) -> io::Result<Self> {
        if h.is_null() || h == INVALID_HANDLE_VALUE {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(h))
        }
    }

    pub fn raw(&self) -> Handle {
        self.0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(self.0);
            }
            self.0 = null_mut();
        }
    }
}

pub fn current_pid() -> Dword {
    unsafe { GetCurrentProcessId() }
}

pub fn to_wide_null(s: &OsStr) -> Vec<u16> {
    let mut v: Vec<u16> = s.encode_wide().collect();
    v.push(0);
    v
}

/// Quotes a single Windows command-line argument according to `CommandLineToArgvW` rules.
pub fn quote_win32_arg(arg: &OsStr) -> OsString {
    let wide: Vec<u16> = arg.encode_wide().collect();
    let needs_quotes = wide.is_empty()
        || wide
            .iter()
            .any(|&c| c == b' ' as u16 || c == b'\t' as u16 || c == b'"' as u16);

    if !needs_quotes {
        return arg.to_os_string();
    }

    let mut out: Vec<u16> = Vec::with_capacity(wide.len() + 4);
    out.push(b'"' as u16);
    let mut backslashes: usize = 0;

    for &c in &wide {
        if c == b'\\' as u16 {
            backslashes += 1;
        } else if c == b'"' as u16 {
            for _ in 0..(backslashes * 2 + 1) {
                out.push(b'\\' as u16);
            }
            out.push(b'"' as u16);
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push(b'\\' as u16);
            }
            out.push(c);
            backslashes = 0;
        }
    }

    for _ in 0..(backslashes * 2) {
        out.push(b'\\' as u16);
    }
    out.push(b'"' as u16);
    OsString::from_wide(&out)
}

/// Builds a mutable NUL-terminated UTF-16 command line for `CreateProcessW`.
pub fn build_command_line(exe: &OsStr, args: &[OsString]) -> Vec<u16> {
    let mut combined = quote_win32_arg(exe);
    for arg in args {
        combined.push(" ");
        combined.push(quote_win32_arg(arg));
    }
    to_wide_null(&combined)
}

/// Resolves the target executable without invoking a shell. Rejects batch/script shims
/// such as `.cmd`, `.bat`, or `.ps1` so callers cannot accidentally bypass `shell:false`.
pub fn resolve_executable(exe: &OsStr) -> io::Result<OsString> {
    let exe_wide = to_wide_null(exe);
    let ext_wide = to_wide_null(OsStr::new(".exe"));
    let mut buf: Vec<u16> = vec![0; 4096];
    let len = unsafe {
        SearchPathW(
            null(),
            exe_wide.as_ptr(),
            ext_wide.as_ptr(),
            buf.len() as Dword,
            buf.as_mut_ptr(),
            null_mut(),
        )
    };
    if len == 0 || (len as usize) >= buf.len() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!(
                "Failed to resolve executable {:?}: {}",
                exe,
                io::Error::last_os_error()
            ),
        ));
    }
    let resolved = OsString::from_wide(&buf[..len as usize]);
    let ext_lower = Path::new(&resolved)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    if let Some(ext) = ext_lower {
        if ext == "cmd" || ext == "bat" || ext == "ps1" {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "Refusing to execute script shim {:?}; resolve native .exe directly without shell",
                    resolved
                ),
            ));
        }
    }
    Ok(resolved)
}

pub fn create_strict_kill_job() -> io::Result<OwnedHandle> {
    let raw = unsafe { CreateJobObjectW(null(), null()) };
    let job = OwnedHandle::from_raw(raw)?;
    let mut info: JobObjectExtendedLimitInformation = unsafe { zeroed() };
    info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let ok = unsafe {
        SetInformationJobObject(
            job.raw(),
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            (&info as *const JobObjectExtendedLimitInformation).cast(),
            size_of::<JobObjectExtendedLimitInformation>() as Dword,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

pub fn query_job_limit_flags(job: &OwnedHandle) -> io::Result<Dword> {
    let mut info: JobObjectExtendedLimitInformation = unsafe { zeroed() };
    let mut ret_len: Dword = 0;
    let ok = unsafe {
        QueryInformationJobObject(
            job.raw(),
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            (&mut info as *mut JobObjectExtendedLimitInformation).cast(),
            size_of::<JobObjectExtendedLimitInformation>() as Dword,
            &mut ret_len,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.basic_limit_information.limit_flags)
}

pub fn is_process_in_job(proc_handle: &OwnedHandle, job: &OwnedHandle) -> io::Result<bool> {
    let mut res: Bool = 0;
    let ok = unsafe { IsProcessInJob(proc_handle.raw(), job.raw(), &mut res) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(res != 0)
}

/// Queries all PIDs currently inside the Job Object.
pub fn query_job_pids(job: &OwnedHandle) -> io::Result<Vec<Dword>> {
    let mut capacity: usize = 64;
    loop {
        let header_bytes = size_of::<JobObjectBasicProcessIdListHeader>();
        let extra_entries = capacity.saturating_sub(1);
        let total_bytes = header_bytes + extra_entries * size_of::<usize>();
        let mut buf: Vec<u8> = vec![0; total_bytes];
        let mut ret_len: Dword = 0;
        let ok = unsafe {
            QueryInformationJobObject(
                job.raw(),
                JOB_OBJECT_BASIC_PROCESS_ID_LIST_CLASS,
                buf.as_mut_ptr().cast(),
                total_bytes as Dword,
                &mut ret_len,
            )
        };
        if ok != 0 {
            let header = unsafe { &*(buf.as_ptr().cast::<JobObjectBasicProcessIdListHeader>()) };
            let count = header.number_of_processes_in_list as usize;
            let list_ptr = header.process_id_list.as_ptr();
            let mut pids = Vec::with_capacity(count);
            for i in 0..count {
                let raw_pid = unsafe { *list_ptr.add(i) };
                pids.push(raw_pid as Dword);
            }
            return Ok(pids);
        }
        let err = unsafe { GetLastError() };
        if err == ERROR_MORE_DATA && capacity < 8192 {
            capacity *= 2;
            continue;
        }
        return Err(io::Error::from_raw_os_error(err as i32));
    }
}

pub fn query_process_image_basename(pid: Dword) -> Option<String> {
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    let handle = OwnedHandle::from_raw(raw).ok()?;
    let mut buf: Vec<u16> = vec![0; 1024];
    let mut size: Dword = buf.len() as Dword;
    let ok = unsafe { QueryFullProcessImageNameW(handle.raw(), 0, buf.as_mut_ptr(), &mut size) };
    if ok == 0 || size == 0 {
        return None;
    }
    let full = OsString::from_wide(&buf[..size as usize]);
    Path::new(&full)
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
}

pub struct SuspendedChild {
    pub h_process: OwnedHandle,
    pub h_thread: OwnedHandle,
    pub pid: Dword,
}

fn prepare_std_handle(std_id: i32) -> Handle {
    let h = unsafe { GetStdHandle(std_id) };
    if h.is_null() || h == INVALID_HANDLE_VALUE {
        return null_mut();
    }
    unsafe {
        SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    }
    h
}

/// Spawns the child executable in `CREATE_SUSPENDED | CREATE_NO_WINDOW` state
/// inheriting the current process's stdin/stdout/stderr handles.
pub fn create_suspended_child(resolved_exe: &OsStr, args: &[OsString]) -> io::Result<SuspendedChild> {
    let app_wide = to_wide_null(resolved_exe);
    let mut cmd_wide = build_command_line(resolved_exe, args);

    let h_in = prepare_std_handle(STD_INPUT_HANDLE);
    let h_out = prepare_std_handle(STD_OUTPUT_HANDLE);
    let h_err = prepare_std_handle(STD_ERROR_HANDLE);

    let mut si: StartupInfoW = unsafe { zeroed() };
    si.cb = size_of::<StartupInfoW>() as Dword;
    si.dw_flags = STARTF_USESTDHANDLES;
    si.h_std_input = h_in;
    si.h_std_output = h_out;
    si.h_std_error = h_err;

    let mut pi: ProcessInformation = unsafe { zeroed() };
    let flags = CREATE_SUSPENDED | CREATE_NO_WINDOW;
    let ok = unsafe {
        CreateProcessW(
            app_wide.as_ptr(),
            cmd_wide.as_mut_ptr(),
            null(),
            null(),
            1, // bInheritHandles = TRUE
            flags,
            null(),
            null(),
            &si,
            &mut pi,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }

    let h_process = OwnedHandle::from_raw(pi.h_process)?;
    let h_thread = OwnedHandle::from_raw(pi.h_thread)?;
    Ok(SuspendedChild {
        h_process,
        h_thread,
        pid: pi.dw_process_id,
    })
}

pub fn assign_process_to_job(job: &OwnedHandle, proc_handle: &OwnedHandle) -> io::Result<()> {
    let ok = unsafe { AssignProcessToJobObject(job.raw(), proc_handle.raw()) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn resume_thread(thread: &OwnedHandle) -> io::Result<()> {
    let prev_suspend_count = unsafe { ResumeThread(thread.raw()) };
    if prev_suspend_count == u32::MAX {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn terminate_process(proc_handle: &OwnedHandle, exit_code: u32) {
    unsafe {
        TerminateProcess(proc_handle.raw(), exit_code);
    }
}

pub fn get_exit_code(proc_handle: &OwnedHandle) -> io::Result<Dword> {
    let mut code: Dword = 0;
    let ok = unsafe { GetExitCodeProcess(proc_handle.raw(), &mut code) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(code)
}

pub fn open_alive_parent(pid: Dword) -> io::Result<OwnedHandle> {
    if pid == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "parent PID cannot be 0",
        ));
    }
    if pid == current_pid() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "parent PID cannot equal current nexus-procguard PID",
        ));
    }
    let raw = unsafe { OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    let handle = OwnedHandle::from_raw(raw)?;
    let wait = unsafe { WaitForSingleObject(handle.raw(), 0) };
    if wait == WAIT_OBJECT_0 {
        return Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            format!("parent process {pid} has already exited"),
        ));
    }
    if wait == WAIT_FAILED {
        return Err(io::Error::last_os_error());
    }
    let mut code: Dword = 0;
    if unsafe { GetExitCodeProcess(handle.raw(), &mut code) } != 0 && code != STILL_ACTIVE {
        return Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            format!("parent process {pid} is not active (exit_code={code})"),
        ));
    }
    Ok(handle)
}

pub fn detect_os_parent_pid() -> io::Result<Dword> {
    let self_pid = current_pid();
    let snap = OwnedHandle::from_raw(unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) })?;
    let mut entry: ProcessEntry32W = unsafe { zeroed() };
    entry.dw_size = size_of::<ProcessEntry32W>() as Dword;
    if unsafe { Process32FirstW(snap.raw(), &mut entry) } == 0 {
        return Err(io::Error::last_os_error());
    }
    loop {
        if entry.th32_process_id == self_pid {
            return Ok(entry.th32_parent_process_id);
        }
        if unsafe { Process32NextW(snap.raw(), &mut entry) } == 0 {
            break;
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "could not locate current process in process snapshot",
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitOutcome {
    ChildExited,
    ParentExited,
}

pub fn wait_child_or_parent(child: &OwnedHandle, parent: &OwnedHandle) -> io::Result<WaitOutcome> {
    let handles = [child.raw(), parent.raw()];
    let res = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
    if res == WAIT_OBJECT_0 {
        Ok(WaitOutcome::ChildExited)
    } else if res == WAIT_OBJECT_0 + 1 {
        Ok(WaitOutcome::ParentExited)
    } else {
        Err(io::Error::last_os_error())
    }
}

pub fn wait_single_timeout(handle: &OwnedHandle, timeout_ms: Dword) -> io::Result<bool> {
    let res = unsafe { WaitForSingleObject(handle.raw(), timeout_ms) };
    if res == WAIT_OBJECT_0 {
        Ok(true)
    } else if res == WAIT_TIMEOUT {
        Ok(false)
    } else {
        Err(io::Error::last_os_error())
    }
}

pub fn open_process_for_wait(pid: Dword) -> Option<OwnedHandle> {
    let raw = unsafe { OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    OwnedHandle::from_raw(raw).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win32_struct_sizes_match_windows_x64_abi() {
        #[cfg(target_arch = "x86_64")]
        {
            assert_eq!(size_of::<StartupInfoW>(), 104);
            assert_eq!(size_of::<ProcessInformation>(), 24);
            assert_eq!(size_of::<JobObjectBasicLimitInformation>(), 64);
            assert_eq!(size_of::<IoCounters>(), 48);
            assert_eq!(size_of::<JobObjectExtendedLimitInformation>(), 144);
        }
    }

    #[test]
    fn quote_win32_arg_handles_spaces_quotes_and_trailing_backslashes() {
        assert_eq!(quote_win32_arg(OsStr::new("plain")), "plain");
        assert_eq!(quote_win32_arg(OsStr::new("")), "\"\"");
        assert_eq!(quote_win32_arg(OsStr::new("a b")), "\"a b\"");
        assert_eq!(quote_win32_arg(OsStr::new("a\"b")), "\"a\\\"b\"");
        assert_eq!(quote_win32_arg(OsStr::new("C:\\dir name\\")), "\"C:\\dir name\\\\\"");
        assert_eq!(quote_win32_arg(OsStr::new("a\\\"b")), "\"a\\\\\\\"b\"");
    }

    #[test]
    fn resolve_executable_rejects_cmd_shim() {
        let err = resolve_executable(OsStr::new("foo.cmd")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::NotFound);
        let cmd_exe = resolve_executable(OsStr::new("cmd.exe")).unwrap();
        assert!(cmd_exe.to_string_lossy().to_ascii_lowercase().ends_with("cmd.exe"));
    }
}
