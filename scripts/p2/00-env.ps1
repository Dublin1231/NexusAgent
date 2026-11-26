<#
.SYNOPSIS
  P2 Step 0: Windows environment inventory & CLI flag check (read-only, no credential access).
#>

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Invoke-SafeCommand {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$Arguments = @()
  )
  try {
    $cmd = Get-Command $FilePath -ErrorAction SilentlyContinue
    if (-not $cmd) {
      return [pscustomobject]@{
        Found = $false
        ExitCode = $null
        Output = "<NOT FOUND>"
        Lines = @()
      }
    }
    $raw = & $FilePath @Arguments 2>&1
    $exitCode = $LASTEXITCODE
    $lines = @($raw | ForEach-Object { $_.ToString() })
    return [pscustomobject]@{
      Found = $true
      ExitCode = $exitCode
      Output = ($lines -join "`n").Trim()
      Lines = $lines
    }
  } catch {
    return [pscustomobject]@{
      Found = $false
      ExitCode = $null
      Output = "ERROR: $($_.Exception.Message)"
      Lines = @()
    }
  }
}

function Get-WindowsVersionText {
  try {
    $os = Get-CimInstance Win32_OperatingSystem
    return "$($os.Caption) (Version $($os.Version), Build $($os.BuildNumber), Arch $($os.OSArchitecture))"
  } catch {
    return [System.Environment]::OSVersion.VersionString
  }
}

function Get-RelevantHelpBlocks {
  param(
    [string[]]$Lines,
    [string]$Pattern = 'json|stream|approval|approve|sandbox|resume|permission'
  )
  if (-not $Lines -or $Lines.Count -eq 0) {
    return @()
  }

  $blocks = New-Object System.Collections.Generic.List[object]
  $current = New-Object System.Collections.Generic.List[string]
  $inCommands = $false

  foreach ($line in $Lines) {
    $trimmedEnd = $line.TrimEnd()

    # Detect top-level section headers like "Commands:" or "Options:"
    if ($trimmedEnd -match '^[A-Za-z][A-Za-z ]*:\s*$') {
      if ($current.Count -gt 0) {
        $blocks.Add(@($current))
        $current = New-Object System.Collections.Generic.List[string]
      }
      $inCommands = ($trimmedEnd -match '^Commands:\s*$')
      $current.Add($trimmedEnd)
      continue
    }

    $isOptionStart = ($trimmedEnd -match '^\s{1,6}(?:-[A-Za-z0-9],\s*)?--?[A-Za-z0-9-]+(?:\s|$|<|\[|=|,)')
    $isCommandStart = ($inCommands -and ($trimmedEnd -match '^\s{2}[a-z][a-z0-9|-]*(?:\s+\[|\s+<|\s{2,})'))

    if ($isOptionStart -or $isCommandStart) {
      if ($current.Count -gt 0) {
        $blocks.Add(@($current))
        $current = New-Object System.Collections.Generic.List[string]
      }
    }

    $current.Add($trimmedEnd)
  }

  if ($current.Count -gt 0) {
    $blocks.Add(@($current))
  }

  $out = New-Object System.Collections.Generic.List[string]
  foreach ($blk in $blocks) {
    $joined = ($blk -join "`n")
    # Skip top-level prose/usage headers unless they are an option or command entry
    $first = $blk[0]
    $isEntry = ($first -match '^\s{1,6}(?:-[A-Za-z0-9],\s*)?--?[A-Za-z0-9-]+') -or ($first -match '^\s{2}[a-z][a-z0-9|-]*(?:\s+\[|\s+<|\s{2,})')
    if ($isEntry -and ($joined -match $Pattern)) {
      # Trim trailing blank lines inside block
      $endIdx = $blk.Count - 1
      while ($endIdx -ge 0 -and [string]::IsNullOrWhiteSpace($blk[$endIdx])) {
        $endIdx--
      }
      for ($k = 0; $k -le $endIdx; $k++) {
        $out.Add($blk[$k])
      }
    }
  }
  return $out
}

$winVer = Get-WindowsVersionText
$psVer = "$($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition))"
$tempPath = $env:TEMP

$nodeRes = Invoke-SafeCommand -FilePath 'node' -Arguments @('--version')
$npmRes = Invoke-SafeCommand -FilePath 'npm' -Arguments @('--version')
$gitRes = Invoke-SafeCommand -FilePath 'git' -Arguments @('--version')
$whereCodex = Invoke-SafeCommand -FilePath 'where.exe' -Arguments @('codex')
$codexVer = Invoke-SafeCommand -FilePath 'codex' -Arguments @('--version')
$whereClaude = Invoke-SafeCommand -FilePath 'where.exe' -Arguments @('claude')
$claudeVer = Invoke-SafeCommand -FilePath 'claude' -Arguments @('--version')
$whereMagpie = Invoke-SafeCommand -FilePath 'where.exe' -Arguments @('magpie')

$magpieProcs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^magpie' } | ForEach-Object { "$($_.ProcessName)(PID=$($_.Id))" })
$magpieProcText = if ($magpieProcs.Count -gt 0) { $magpieProcs -join ', ' } else { '<未运行>' }

$gitCheck = "未知"
if ($gitRes.Found -and $gitRes.Output -match '(\d+)\.(\d+)') {
  $major = [int]$Matches[1]
  $minor = [int]$Matches[2]
  $ok = ($major -gt 2) -or ($major -eq 2 -and $minor -ge 38)
  $gitCheck = if ($ok) { "$($gitRes.Output) (满足 >= 2.38)" } else { "$($gitRes.Output) (不满足 >= 2.38)" }
} elseif ($gitRes.Found) {
  $gitCheck = $gitRes.Output
} else {
  $gitCheck = $gitRes.Output
}

$summary = @(
  [pscustomobject]@{ Item = 'Windows 版本'; Value = $winVer }
  [pscustomobject]@{ Item = 'PowerShell 版本'; Value = $psVer }
  [pscustomobject]@{ Item = 'Node 版本'; Value = $nodeRes.Output }
  [pscustomobject]@{ Item = 'npm 版本'; Value = $npmRes.Output }
  [pscustomobject]@{ Item = 'Git 版本 (要求 >= 2.38)'; Value = $gitCheck }
  [pscustomobject]@{ Item = 'where codex'; Value = ($whereCodex.Lines -join '; ') }
  [pscustomobject]@{ Item = 'codex --version'; Value = $codexVer.Output }
  [pscustomobject]@{ Item = 'where claude'; Value = ($whereClaude.Lines -join '; ') }
  [pscustomobject]@{ Item = 'claude --version'; Value = $claudeVer.Output }
  [pscustomobject]@{ Item = '%TEMP% 路径'; Value = $tempPath }
  [pscustomobject]@{ Item = 'where magpie (附加)'; Value = ($whereMagpie.Lines -join '; ') }
  [pscustomobject]@{ Item = 'magpie 运行进程 (附加)'; Value = $magpieProcText }
)

Write-Output "=== P2 Step 0: 环境盘点表 ==="
$summary | Format-Table -AutoSize -Wrap | Out-String -Width 240 | Write-Output

$helpTargets = @(
  @{ Title = 'codex --help'; File = 'codex'; Args = @('--help') }
  @{ Title = 'codex app-server --help'; File = 'codex'; Args = @('app-server', '--help') }
  @{ Title = 'codex exec --help'; File = 'codex'; Args = @('exec', '--help') }
  @{ Title = 'claude --help'; File = 'claude'; Args = @('--help') }
)

foreach ($target in $helpTargets) {
  Write-Output "=== $($target.Title) (关键词: json/stream/approval/sandbox/resume/permission 原文) ==="
  $res = Invoke-SafeCommand -FilePath $target.File -Arguments $target.Args
  if (-not $res.Found) {
    Write-Output "<命令未找到或无法执行: $($res.Output)>"
    continue
  }
  Write-Output "ExitCode: $($res.ExitCode)"
  $matched = Get-RelevantHelpBlocks -Lines $res.Lines
  if ($matched.Count -eq 0) {
    Write-Output "<未匹配到关键词，完整输出如下>"
    Write-Output $res.Output
  } else {
    $matched | ForEach-Object { Write-Output $_ }
  }
  Write-Output ""
}
