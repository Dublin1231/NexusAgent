<#
.SYNOPSIS
  VR-212 procguard helper: wraps a child process in a Windows Job Object
  (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE).

  Two modes:
  1) -CtrlPort <port> -AppName <exe> -CmdLineB64 <b64> -Cwd <dir>  (RECOMMENDED: zero race window)
     Spawns the target process via CreateProcess(CREATE_SUSPENDED | CREATE_NO_WINDOW)
     with bInheritHandles=$true and STARTF_USESTDHANDLES (inheriting Node's stdin/stdout/stderr
     pipes directly), calls AssignProcessToJobObject BEFORE ResumeThread, and conducts control
     traffic (ready/pid/kill/result) exclusively over a loopback TCP socket so stdout/stderr
     stay 100% pure for the child's JSON-RPC / stdio stream.
  2) Legacy stdio mode (no -CtrlPort): 'adopt' / 'start' over stdin/stdout JSON.

  Reuses WinJobNative struct definitions from scripts/p2/win-job-test.ps1.
#>

param(
    [int]$CtrlPort = 0,
    [string]$AppName = '',
    [string]$CmdLineB64 = '',
    [string]$Cwd = ''
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WinJobNative {
    public const uint CREATE_SUSPENDED = 0x00000004;
    public const uint CREATE_NO_WINDOW = 0x08000000;
    public const int  STARTF_USESTDHANDLES = 0x00000100;
    public const uint HANDLE_FLAG_INHERIT = 0x00000001;
    public const int  STD_INPUT_HANDLE  = -10;
    public const int  STD_OUTPUT_HANDLE = -11;
    public const int  STD_ERROR_HANDLE  = -12;
    public const int  JobObjectBasicProcessIdList = 3;
    public const int  JobObjectExtendedLimitInformation = 9;
    public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    public const uint JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x00000800;
    public const uint JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x00001000;
    public const uint PROCESS_SET_QUOTA = 0x0100;
    public const uint PROCESS_TERMINATE = 0x0001;
    public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    public const uint WAIT_OBJECT_0 = 0x00000000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetInformationJobObject(
        IntPtr hJob,
        int JobObjectInfoClass,
        ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo,
        int cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool QueryInformationJobObject(
        IntPtr hJob,
        int JobObjectInfoClass,
        IntPtr lpJobObjectInfo,
        int cbJobObjectInfoLength,
        out int lpReturnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool IsProcessInJob(
        IntPtr ProcessHandle,
        IntPtr JobHandle,
        out bool Result);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcess(
        string lpApplicationName,
        System.Text.StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    public static bool EnableKillOnJobClose(IntPtr hJob) {
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int cb = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        return SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, ref info, cb);
    }

    public static uint QueryJobLimitFlags(IntPtr hJob) {
        int cb = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr ptr = Marshal.AllocHGlobal(cb);
        try {
            int retLen = 0;
            if (!QueryInformationJobObject(hJob, JobObjectExtendedLimitInformation, ptr, cb, out retLen)) {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
            var info = (JOBOBJECT_EXTENDED_LIMIT_INFORMATION)Marshal.PtrToStructure(ptr, typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            return info.BasicLimitInformation.LimitFlags;
        } finally {
            Marshal.FreeHGlobal(ptr);
        }
    }

    public static int[] QueryJobProcessIdList(IntPtr hJob) {
        int maxPids = 512;
        int cb = 8 + maxPids * IntPtr.Size;
        IntPtr ptr = Marshal.AllocHGlobal(cb);
        try {
            int retLen = 0;
            if (!QueryInformationJobObject(hJob, JobObjectBasicProcessIdList, ptr, cb, out retLen)) {
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            }
            int numAssigned = Marshal.ReadInt32(ptr, 0);
            int numReturned = Marshal.ReadInt32(ptr, 4);
            var pids = new int[numReturned];
            int offset = 8;
            for (int i = 0; i < numReturned; i++) {
                pids[i] = Marshal.ReadIntPtr(ptr, offset + i * IntPtr.Size).ToInt32();
            }
            return pids;
        } finally {
            Marshal.FreeHGlobal(ptr);
        }
    }

    public static bool CheckProcessInJob(IntPtr hJob, int pid) {
        IntPtr hp = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hp == IntPtr.Zero) return false;
        try {
            bool res = false;
            if (!IsProcessInJob(hp, hJob, out res)) return false;
            return res;
        } finally {
            CloseHandle(hp);
        }
    }
}
"@

function Get-Descendants([int]$rootPid) {
    $allProcs = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
    $byParent = @{}
    foreach ($p in $allProcs) {
        $ppid = [int]$p.ParentProcessId
        if (-not $byParent.ContainsKey($ppid)) { $byParent[$ppid] = @() }
        $byParent[$ppid] += [int]$p.ProcessId
    }
    $queue = [System.Collections.Generic.Queue[int]]::new()
    $queue.Enqueue($rootPid)
    $visited = @{}
    while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue()
        if ($visited.ContainsKey($cur)) { continue }
        $visited[$cur] = $true
        if ($byParent.ContainsKey($cur)) {
            foreach ($ch in $byParent[$cur]) { $queue.Enqueue($ch) }
        }
    }
    return @($visited.Keys | ForEach-Object { [int]$_ })
}

function Invoke-JobCloseAndWait([IntPtr]$hJob, [int]$rootPid) {
    $allPids = Get-Descendants $rootPid
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    [WinJobNative]::CloseHandle($hJob) | Out-Null
    $residualCount = $allPids.Count
    while ($sw.ElapsedMilliseconds -lt 5000) {
        $alive = @(Get-Process -Id $allPids -ErrorAction SilentlyContinue)
        $residualCount = $alive.Count
        if ($residualCount -eq 0) { break }
        Start-Sleep -Milliseconds 50
    }
    $sw.Stop()
    return @{
        elapsedMs    = [int]$sw.ElapsedMilliseconds
        residual     = $residualCount
        trackedCount = $allPids.Count
        rootPid      = $rootPid
    }
}

# ═══════════════════════════════════════════════════════════════════════════
# MODE 1: TCP sideband control + CREATE_SUSPENDED + inherited stdio pipes
# ═══════════════════════════════════════════════════════════════════════════
if ($CtrlPort -gt 0) {
    $tcp = [System.Net.Sockets.TcpClient]::new()
    $tcp.Connect('127.0.0.1', $CtrlPort)
    $stream = $tcp.GetStream()
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    $writer = [System.IO.StreamWriter]::new($stream, $utf8NoBom)
    $writer.AutoFlush = $true
    $reader = [System.IO.StreamReader]::new($stream, $utf8NoBom)

    function Send-Tcp($obj) {
        $writer.WriteLine(($obj | ConvertTo-Json -Compress))
    }

    $hJob = [IntPtr]::Zero
    $hProc = [IntPtr]::Zero
    $childExitCode = 0

    try {
        $cmdLine = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CmdLineB64))
        $hJob = [WinJobNative]::CreateJobObject([IntPtr]::Zero, $null)
        if ($hJob -eq [IntPtr]::Zero) {
            Send-Tcp @{ error = "CreateJobObject failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
            exit 1
        }
        if (-not [WinJobNative]::EnableKillOnJobClose($hJob)) {
            Send-Tcp @{ error = "EnableKillOnJobClose failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
            exit 1
        }

        $hIn  = [WinJobNative]::GetStdHandle([WinJobNative]::STD_INPUT_HANDLE)
        $hOut = [WinJobNative]::GetStdHandle([WinJobNative]::STD_OUTPUT_HANDLE)
        $hErr = [WinJobNative]::GetStdHandle([WinJobNative]::STD_ERROR_HANDLE)
        foreach ($h in @($hIn, $hOut, $hErr)) {
            if ($h -ne [IntPtr]::Zero -and $h -ne [IntPtr]::new(-1)) {
                [WinJobNative]::SetHandleInformation($h, [WinJobNative]::HANDLE_FLAG_INHERIT, [WinJobNative]::HANDLE_FLAG_INHERIT) | Out-Null
            }
        }

        $si = New-Object WinJobNative+STARTUPINFO
        $si.cb = [Runtime.InteropServices.Marshal]::SizeOf([type][WinJobNative+STARTUPINFO])
        $si.dwFlags = [WinJobNative]::STARTF_USESTDHANDLES
        $si.hStdInput  = $hIn
        $si.hStdOutput = $hOut
        $si.hStdError  = $hErr
        $pi = New-Object WinJobNative+PROCESS_INFORMATION

        $flags = [WinJobNative]::CREATE_SUSPENDED -bor [WinJobNative]::CREATE_NO_WINDOW
        $cmdBuilder = New-Object System.Text.StringBuilder $cmdLine
        $created = [WinJobNative]::CreateProcess($AppName, $cmdBuilder, [IntPtr]::Zero, [IntPtr]::Zero, $true, $flags, [IntPtr]::Zero, $Cwd, [ref]$si, [ref]$pi)
        if (-not $created) {
            Send-Tcp @{ error = "CreateProcess($AppName) failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
            exit 1
        }

        $hProc = $pi.hProcess
        if (-not [WinJobNative]::AssignProcessToJobObject($hJob, $hProc)) {
            $err = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
            [WinJobNative]::CloseHandle($pi.hThread) | Out-Null
            Send-Tcp @{ error = "AssignProcessToJobObject failed: $err" }
            exit 1
        }

        # Resume ONLY AFTER AssignProcessToJobObject succeeds -> zero race window
        [WinJobNative]::ResumeThread($pi.hThread) | Out-Null
        $rootPid = $pi.dwProcessId
        [WinJobNative]::CloseHandle($pi.hThread) | Out-Null

        Send-Tcp @{ mode = 'suspended-started'; pid = $rootPid }

        # Wait for either TCP "kill" command or natural process exit
        $readTask = $reader.ReadLineAsync()
        while ($true) {
            if ($readTask.IsCompleted) {
                $line = $readTask.Result
                if ($null -eq $line) {
                    # Control socket disconnected unexpectedly -> fail-closed kill
                    $res = Invoke-JobCloseAndWait $hJob $rootPid
                    $hJob = [IntPtr]::Zero
                    break
                }
                $cmdObj = $line | ConvertFrom-Json
                if ($cmdObj.cmd -eq 'inspect') {
                    $limitFlags = [WinJobNative]::QueryJobLimitFlags($hJob)
                    $jobPids = @([WinJobNative]::QueryJobProcessIdList($hJob))
                    $probeChecks = @()
                    if ($cmdObj.pids) {
                        foreach ($p in $cmdObj.pids) {
                            $probeChecks += @{ pid = [int]$p; inJob = [WinJobNative]::CheckProcessInJob($hJob, [int]$p) }
                        }
                    }
                    Send-Tcp @{
                        cmd = 'inspect'
                        limitFlags = ('0x' + $limitFlags.ToString('X'))
                        limitFlagsInt = [uint32]$limitFlags
                        hasKillOnJobClose = (($limitFlags -band [WinJobNative]::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) -ne 0)
                        hasBreakawayOk = (($limitFlags -band [WinJobNative]::JOB_OBJECT_LIMIT_BREAKAWAY_OK) -ne 0)
                        hasSilentBreakawayOk = (($limitFlags -band [WinJobNative]::JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) -ne 0)
                        jobPids = $jobPids
                        probeChecks = $probeChecks
                    }
                } elseif ($cmdObj.cmd -eq 'kill') {
                    $res = Invoke-JobCloseAndWait $hJob $rootPid
                    $hJob = [IntPtr]::Zero
                    Send-Tcp $res
                    break
                }
                $readTask = $reader.ReadLineAsync()
            }
            $waitRes = [WinJobNative]::WaitForSingleObject($hProc, 30)
            if ($waitRes -eq [WinJobNative]::WAIT_OBJECT_0) {
                $code = [uint32]0
                [WinJobNative]::GetExitCodeProcess($hProc, [ref]$code) | Out-Null
                $childExitCode = [int]$code
                Send-Tcp @{ mode = 'natural-exit'; exitCode = $childExitCode; pid = $rootPid }
                # Still drain a pending kill if Node sends one right after natural exit
                if ($readTask.Wait(300)) {
                    $line = $readTask.Result
                    if ($line) {
                        $cmdObj = $line | ConvertFrom-Json
                        if ($cmdObj.cmd -eq 'kill') {
                            $res = Invoke-JobCloseAndWait $hJob $rootPid
                            $hJob = [IntPtr]::Zero
                            Send-Tcp $res
                        }
                    }
                }
                break
            }
        }
    } finally {
        if ($hJob -ne [IntPtr]::Zero) { [WinJobNative]::CloseHandle($hJob) | Out-Null }
        if ($hProc -ne [IntPtr]::Zero) { [WinJobNative]::CloseHandle($hProc) | Out-Null }
        try { $tcp.Close() } catch {}
    }
    exit $childExitCode
}

# ═══════════════════════════════════════════════════════════════════════════
# MODE 2: Legacy stdio control mode ('adopt' / 'start')
# ═══════════════════════════════════════════════════════════════════════════
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding  = [System.Text.Encoding]::UTF8
$hJob = [IntPtr]::Zero

function Send-Json($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}

Send-Json @{ ready = $true }

try {
    $startCmd = ([Console]::In.ReadLine()) | ConvertFrom-Json
    $hJob = [WinJobNative]::CreateJobObject([IntPtr]::Zero, $null)
    if ($hJob -eq [IntPtr]::Zero -or -not [WinJobNative]::EnableKillOnJobClose($hJob)) {
        Send-Json @{ error = "Job setup failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
        exit 1
    }

    if ($startCmd.cmd -eq 'adopt') {
        $adoptPid = [int]$startCmd.pid
        $access = [WinJobNative]::PROCESS_SET_QUOTA -bor [WinJobNative]::PROCESS_TERMINATE
        $hProc = [WinJobNative]::OpenProcess($access, $false, $adoptPid)
        if ($hProc -eq [IntPtr]::Zero -or -not [WinJobNative]::AssignProcessToJobObject($hJob, $hProc)) {
            if ($hProc -ne [IntPtr]::Zero) { [WinJobNative]::CloseHandle($hProc) | Out-Null }
            Send-Json @{ error = "adopt($adoptPid) failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
            exit 1
        }
        [WinJobNative]::CloseHandle($hProc) | Out-Null
        $rootPid = $adoptPid
        Send-Json @{ pid = $rootPid; mode = 'adopted' }
    } elseif ($startCmd.cmd -eq 'start') {
        $si = New-Object WinJobNative+STARTUPINFO
        $si.cb = [Runtime.InteropServices.Marshal]::SizeOf([type][WinJobNative+STARTUPINFO])
        $pi = New-Object WinJobNative+PROCESS_INFORMATION
        $flags = [WinJobNative]::CREATE_SUSPENDED -bor [WinJobNative]::CREATE_NO_WINDOW
        $cmdBuilder = New-Object System.Text.StringBuilder $startCmd.cmdline
        $created = [WinJobNative]::CreateProcess($startCmd.appname, $cmdBuilder, [IntPtr]::Zero, [IntPtr]::Zero, $false, $flags, [IntPtr]::Zero, $startCmd.cwd, [ref]$si, [ref]$pi)
        if (-not $created -or -not [WinJobNative]::AssignProcessToJobObject($hJob, $pi.hProcess)) {
            Send-Json @{ error = "start failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
            exit 1
        }
        [WinJobNative]::ResumeThread($pi.hThread) | Out-Null
        $rootPid = $pi.dwProcessId
        [WinJobNative]::CloseHandle($pi.hThread) | Out-Null
        [WinJobNative]::CloseHandle($pi.hProcess) | Out-Null
        Send-Json @{ pid = $rootPid; mode = 'started' }
    } else {
        Send-Json @{ error = "unknown cmd: $($startCmd.cmd)" }
        exit 1
    }

    $killCmd = ([Console]::In.ReadLine()) | ConvertFrom-Json
    if ($killCmd.cmd -ne 'kill') {
        Send-Json @{ error = "expected kill, got $($killCmd.cmd)" }
        exit 1
    }
    $res = Invoke-JobCloseAndWait $hJob $rootPid
    $hJob = [IntPtr]::Zero
    Send-Json $res
    Send-Json @{ cmd = 'exit' }
} finally {
    if ($hJob -ne [IntPtr]::Zero) { [WinJobNative]::CloseHandle($hJob) | Out-Null }
}
