<#
.SYNOPSIS
  VR-205 Method B Prototype: Windows Job Object (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
  Spawns `node scripts/p2/fake-tree.mjs` suspended, assigns it to a Job Object,
  resumes it so it spawns cmd -> node -> ping -t, verifies the full tree is running,
  then closes the Job handle and verifies all descendant processes terminate immediately.
#>

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class WinJobNative {
    public const uint CREATE_SUSPENDED = 0x00000004;
    public const uint CREATE_NO_WINDOW = 0x08000000;
    public const int JobObjectExtendedLimitInformation = 9;
    public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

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
    public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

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
    public static extern bool CloseHandle(IntPtr hObject);

    public static bool EnableKillOnJobClose(IntPtr hJob) {
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int cb = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        return SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, ref info, cb);
    }
}
"@

function Get-ProcessTree {
  param([int]$RootPid)
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
  $byParent = @{}
  $byId = @{}
  foreach ($p in $all) {
    $id = [int]$p.ProcessId
    $ppid = [int]$p.ParentProcessId
    $byId[$id] = $p
    if (-not $byParent.ContainsKey($ppid)) {
      $byParent[$ppid] = New-Object System.Collections.Generic.List[object]
    }
    $byParent[$ppid].Add($p)
  }
  $result = New-Object System.Collections.Generic.List[object]
  $queue = New-Object System.Collections.Generic.Queue[int]
  $visited = @{}
  $queue.Enqueue($RootPid)
  while ($queue.Count -gt 0) {
    $cur = $queue.Dequeue()
    if ($visited.ContainsKey($cur)) { continue }
    $visited[$cur] = $true
    if ($byId.ContainsKey($cur)) {
      $result.Add($byId[$cur])
    }
    if ($byParent.ContainsKey($cur)) {
      foreach ($ch in $byParent[$cur]) {
        $queue.Enqueue([int]$ch.ProcessId)
      }
    }
  }
  return $result
}

$nodePath = (Get-Command node).Source
$scriptPath = (Resolve-Path (Join-Path $PSScriptRoot "fake-tree.mjs")).Path
$cmdLine = "`"$nodePath`" `"$scriptPath`""
$workDir = (Get-Location).Path

$hJob = [WinJobNative]::CreateJobObject([IntPtr]::Zero, $null)
if ($hJob -eq [IntPtr]::Zero) {
  throw "CreateJobObject failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
}

if (-not [WinJobNative]::EnableKillOnJobClose($hJob)) {
  [WinJobNative]::CloseHandle($hJob) | Out-Null
  throw "SetInformationJobObject(KILL_ON_JOB_CLOSE) failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
}

$si = New-Object WinJobNative+STARTUPINFO
$si.cb = [Runtime.InteropServices.Marshal]::SizeOf([type][WinJobNative+STARTUPINFO])
$pi = New-Object WinJobNative+PROCESS_INFORMATION

$flags = [WinJobNative]::CREATE_SUSPENDED -bor [WinJobNative]::CREATE_NO_WINDOW
$cmdBuilder = New-Object System.Text.StringBuilder $cmdLine
$created = [WinJobNative]::CreateProcess($nodePath, $cmdBuilder, [IntPtr]::Zero, [IntPtr]::Zero, $false, $flags, [IntPtr]::Zero, $workDir, [ref]$si, [ref]$pi)
if (-not $created) {
  [WinJobNative]::CloseHandle($hJob) | Out-Null
  throw "CreateProcess failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
}

try {
  if (-not [WinJobNative]::AssignProcessToJobObject($hJob, $pi.hProcess)) {
    throw "AssignProcessToJobObject failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
  }
  [WinJobNative]::ResumeThread($pi.hThread) | Out-Null
  [WinJobNative]::CloseHandle($pi.hThread) | Out-Null
  [WinJobNative]::CloseHandle($pi.hProcess) | Out-Null

  $rootPid = $pi.dwProcessId
  Write-Output "[win-job-test] Spawned suspended + assigned to Job Object + resumed: rootPid=$rootPid"
  Start-Sleep -Seconds 2

  $treeBefore = Get-ProcessTree -RootPid $rootPid
  Write-Output "[win-job-test] Process tree BEFORE CloseHandle(hJob) (count=$($treeBefore.Count)):"
  $treeBefore | ForEach-Object { Write-Output ("  PID=$($_.ProcessId) PPID=$($_.ParentProcessId) Name=$($_.Name)") }

  $allPids = @($treeBefore | ForEach-Object { [int]$_.ProcessId })
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  [WinJobNative]::CloseHandle($hJob) | Out-Null
  $hJob = [IntPtr]::Zero

  # Poll briefly to measure actual exit latency (up to 5s)
  $remaining = @()
  while ($sw.ElapsedMilliseconds -lt 5000) {
    $remaining = @(Get-Process -Id $allPids -ErrorAction SilentlyContinue)
    if ($remaining.Count -eq 0) { break }
    Start-Sleep -Milliseconds 50
  }
  $sw.Stop()

  Write-Output "[win-job-test] Elapsed after CloseHandle(hJob): $($sw.ElapsedMilliseconds)ms"
  Write-Output "[win-job-test] Remaining PIDs from tree: $($remaining.Count)"
  if ($remaining.Count -gt 0) {
    $remaining | ForEach-Object { Write-Output "  LEAK: PID=$($_.Id) Name=$($_.ProcessName)" }
    exit 1
  }
  Write-Output "[win-job-test] SUCCESS: All $($allPids.Count) processes in tree terminated cleanly."
} finally {
  if ($hJob -ne [IntPtr]::Zero) {
    [WinJobNative]::CloseHandle($hJob) | Out-Null
  }
}
