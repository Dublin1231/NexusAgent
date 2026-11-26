<#
.SYNOPSIS
  VR-205 Method A: Spawns fake-tree.mjs (node -> cmd -> node -> ping -t),
  terminates with `taskkill /PID <pid> /T /F`, checks recursive children via
  Get-CimInstance Win32_Process, and records elapsed time.
#>

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Get-DescendantTree {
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
    if ($byId.ContainsKey($cur)) { $result.Add($byId[$cur]) }
    if ($byParent.ContainsKey($cur)) {
      foreach ($ch in $byParent[$cur]) { $queue.Enqueue([int]$ch.ProcessId) }
    }
  }
  return $result
}

$nodePath = (Get-Command node).Source
$scriptPath = (Resolve-Path (Join-Path $PSScriptRoot "fake-tree.mjs")).Path
$proc = Start-Process -FilePath $nodePath -ArgumentList "`"$scriptPath`"" -PassThru -WindowStyle Hidden
$rootPid = $proc.Id
Write-Output "[win-taskkill-test] Spawned fake-tree.mjs rootPid=$rootPid"

Start-Sleep -Seconds 2
$treeBefore = Get-DescendantTree -RootPid $rootPid
Write-Output "[win-taskkill-test] Tree BEFORE taskkill (count=$($treeBefore.Count)):"
$treeBefore | ForEach-Object { Write-Output ("  PID=$($_.ProcessId) PPID=$($_.ParentProcessId) Name=$($_.Name)") }
$trackedPids = @($treeBefore | ForEach-Object { [int]$_.ProcessId })

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$killOut = & taskkill /PID $rootPid /T /F 2>&1
$killExit = $LASTEXITCODE
$sw.Stop()

Write-Output "[win-taskkill-test] taskkill /PID $rootPid /T /F exitCode=$killExit elapsedMs=$($sw.ElapsedMilliseconds)"
$killOut | ForEach-Object { Write-Output ("  " + $_.ToString()) }

Start-Sleep -Milliseconds 100
$swCheck = [System.Diagnostics.Stopwatch]::StartNew()
$treeAfterByParent = Get-DescendantTree -RootPid $rootPid
$aliveTracked = @(Get-Process -Id $trackedPids -ErrorAction SilentlyContinue)
$swCheck.Stop()

Write-Output "[win-taskkill-test] Post-kill recursive ParentProcessId scan (scanMs=$($swCheck.ElapsedMilliseconds)): count=$($treeAfterByParent.Count), trackedAlive=$($aliveTracked.Count)"
if ($treeAfterByParent.Count -gt 0 -or $aliveTracked.Count -gt 0) {
  $treeAfterByParent | ForEach-Object { Write-Output "  LEAK (tree): PID=$($_.ProcessId) Name=$($_.Name)" }
  $aliveTracked | ForEach-Object { Write-Output "  LEAK (tracked): PID=$($_.Id) Name=$($_.ProcessName)" }
  exit 1
}
Write-Output "[win-taskkill-test] SUCCESS: 0 leaked processes across $($trackedPids.Count) tracked PIDs."
