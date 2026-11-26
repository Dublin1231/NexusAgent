<#
.SYNOPSIS
  APP-604 卸载 / 运维清理入口：清理产品记录的 Windows 沙箱能力 SID ACE。
  清理范围：worktree 目录、托管目录、%TEMP%（兜底历史残留）。
  严格遵循：① 备份 SDDL -> ② 按二进制 SID 仅删产品授权 ACE（不动基线）-> ③ 重新读取 DACL 校验 0 残留与基线一致。
  任何一步失败立即停止并保留备份，不做部分写回。
#>
param(
    [string]$DataDir = $(if ($env:NEXUS_DATA_DIR) { $env:NEXUS_DATA_DIR } elseif ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'NexusAgent' } else { Join-Path $env:USERPROFILE 'AppData\Local\NexusAgent' }),
    [string]$TempDir = $(if ($env:TEMP) { $env:TEMP } else { [System.IO.Path]::GetTempPath() }),
    [string[]]$TargetSid = @(),
    [string[]]$TargetPath = @(),
    [string[]]$BaselineSid = @(),
    [string]$Win32AclScriptPath = '',
    [switch]$IncludeTempRoot,
    [switch]$ConfirmOrphanSids,
    [string[]]$ConfirmedOrphanSid = @(),
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$repoRoot = Split-Path -Parent $PSScriptRoot
$win32AclScript = if ($Win32AclScriptPath) {
    $Win32AclScriptPath
} elseif (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'win32Acl.ps1')) {
    Join-Path $PSScriptRoot 'win32Acl.ps1'
} else {
    Join-Path $repoRoot 'server\process\win32Acl.ps1'
}
if (-not (Test-Path -LiteralPath $win32AclScript)) {
    throw "Missing Win32 ACL helper script: $win32AclScript"
}

$resolvedDataDir = [System.IO.Path]::GetFullPath($DataDir)
$backupDir = Join-Path $resolvedDataDir 'acl-backups'
$ledgerPath = Join-Path $backupDir 'sandbox-sids.json'

function Test-CapabilitySidCandidate {
    param([string]$Sid)
    if ([string]::IsNullOrWhiteSpace($Sid)) { return $false }
    $t = $Sid.Trim()
    if ($t -match '^S-1-15-3-\d+(?:-\d+)*$') { return $true }
    if ($t -match '^S-1-5-21-\d+-\d+-\d+-(\d+)$') {
        return ([int64]$Matches[1]) -ge 1000
    }
    return $false
}

function Get-CapabilitySidsFromSddl {
    param([string]$Sddl)
    if ([string]::IsNullOrWhiteSpace($Sddl)) { return @() }
    $matches = [regex]::Matches($Sddl, 'S-1-(?:5-21-\d+-\d+-\d+-\d+|15-3-\d+(?:-\d+)*)')
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $out = New-Object System.Collections.Generic.List[string]
    foreach ($m in $matches) {
        if ((Test-CapabilitySidCandidate $m.Value) -and $seen.Add($m.Value)) {
            $out.Add($m.Value)
        }
    }
    return ,$out.ToArray()
}

function Test-ProtectedPath {
    param([string]$PathToCheck)
    if ([string]::IsNullOrWhiteSpace($PathToCheck)) { return $true }
    $norm = [System.IO.Path]::GetFullPath($PathToCheck).TrimEnd('\', '/').ToLowerInvariant()
    if ($norm -match '^[a-z]:$' -or $norm -eq '\' -or $norm -eq '/') { return $true }

    $userProfile = $env:USERPROFILE
    $localAppData = $env:LOCALAPPDATA
    $sysRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
    $progFiles = if ($env:ProgramFiles) { $env:ProgramFiles } else { 'C:\Program Files' }
    $progFiles86 = if (${env:ProgramFiles(x86)}) { ${env:ProgramFiles(x86)} } else { 'C:\Program Files (x86)' }
    $progData = if ($env:ProgramData) { $env:ProgramData } else { 'C:\ProgramData' }

    foreach ($exact in @($userProfile, $localAppData)) {
        if ($exact -and $norm -eq $exact.TrimEnd('\', '/').ToLowerInvariant()) { return $true }
    }
    foreach ($prefix in @($(if ($userProfile) { Join-Path $userProfile '.config' }), $sysRoot, $progFiles, $progFiles86, $progData)) {
        if (-not $prefix) { continue }
        $pNorm = $prefix.TrimEnd('\', '/').ToLowerInvariant()
        if ($norm -eq $pNorm -or $norm.StartsWith("$pNorm\")) { return $true }
    }
    return $false
}

function Invoke-Win32Acl {
    param(
        [string]$Action,
        [string]$Target,
        [string[]]$Sids = @(),
        [switch]$IsDryRun
    )
    $argsList = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $win32AclScript, '-Action', $Action, '-Path', $Target)
    if ($Action -eq 'remove-sids') {
        $csv = ($Sids | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join ','
        $argsList += @('-SidsCsv', $csv)
        if ($IsDryRun) { $argsList += '-DryRun' }
    }
    $raw = & powershell.exe @argsList
    if ($LASTEXITCODE -ne 0) {
        throw "win32Acl.ps1 ($Action) failed with exit $LASTEXITCODE on $Target"
    }
    return ($raw | Out-String) | ConvertFrom-Json
}

function Get-AceSignatureList {
    param($Aces, [bool]$Inherited, [string[]]$ExcludedSids = @())
    $exSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($s in $ExcludedSids) { [void]$exSet.Add($s) }
    $list = New-Object System.Collections.Generic.List[string]
    foreach ($a in @($Aces)) {
        if ([bool]$a.isInherited -ne $Inherited) { continue }
        if ($a.sid -and $exSet.Contains([string]$a.sid)) { continue }
        $list.Add("$($a.aceType)|$($a.aceFlags)|$($a.accessMask)|$(([string]$a.sid).ToUpperInvariant())")
    }
    return ,$list.ToArray()
}

function Verify-AclAfterCleanup {
    param($Before, $After, [string[]]$RemovedSids)
    if ($Before.ownerSid -ne $After.ownerSid) {
        return "Owner SID changed: $($Before.ownerSid) -> $($After.ownerSid)"
    }
    if ($Before.groupSid -ne $After.groupSid) {
        return "Group SID changed: $($Before.groupSid) -> $($After.groupSid)"
    }
    if ([bool]$Before.isProtected -ne [bool]$After.isProtected) {
        return "SE_DACL_PROTECTED changed: $($Before.isProtected) -> $($After.isProtected)"
    }

    $remSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($s in $RemovedSids) { [void]$remSet.Add($s) }

    foreach ($a in @($After.aces)) {
        if (-not [bool]$a.isInherited -and $a.sid -and $remSet.Contains([string]$a.sid)) {
            return "Residual explicit target SID ACE remains: $($a.sid)"
        }
    }

    $expExplicit = Get-AceSignatureList -Aces $Before.aces -Inherited $false -ExcludedSids $RemovedSids
    $actExplicit = Get-AceSignatureList -Aces $After.aces -Inherited $false
    if ($expExplicit.Length -ne $actExplicit.Length) {
        return "Explicit ACE count mismatch: expected $($expExplicit.Length), got $($actExplicit.Length)"
    }
    for ($i = 0; $i -lt $expExplicit.Length; $i++) {
        if ($expExplicit[$i] -ne $actExplicit[$i]) {
            return "Explicit ACE[$i] mismatch: expected $($expExplicit[$i]), got $($actExplicit[$i])"
        }
    }

    $expInh = Get-AceSignatureList -Aces $Before.aces -Inherited $true -ExcludedSids $RemovedSids
    $actInh = Get-AceSignatureList -Aces $After.aces -Inherited $true
    if ($expInh.Length -ne $actInh.Length) {
        return "Inherited baseline ACE count mismatch: expected $($expInh.Length), got $($actInh.Length)"
    }
    for ($i = 0; $i -lt $expInh.Length; $i++) {
        if ($expInh[$i] -ne $actInh[$i]) {
            return "Inherited baseline ACE[$i] mismatch: expected $($expInh[$i]), got $($actInh[$i])"
        }
    }
    return $null
}

$ledger = $null
if (Test-Path -LiteralPath $ledgerPath) {
    $ledger = (Get-Content -LiteralPath $ledgerPath -Raw -Encoding UTF8) | ConvertFrom-Json
}

$workItems = New-Object System.Collections.Generic.List[object]
$seenPaths = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

function Add-WorkItem {
    param([string]$P, [string[]]$Sids, [string[]]$BaseSids, [string]$Reason)
    if ([string]::IsNullOrWhiteSpace($P)) { return }
    $full = [System.IO.Path]::GetFullPath($P)
    if ($seenPaths.Contains($full)) { return }
    [void]$seenPaths.Add($full)
    $workItems.Add([PSCustomObject]@{
        path = $full
        sids = @($Sids | Where-Object { Test-CapabilitySidCandidate $_ } | Select-Object -Unique)
        baselineSids = @($BaseSids | Select-Object -Unique)
        reason = $Reason
    })
}

if ($ConfirmOrphanSids) {
    $scanPaths = New-Object System.Collections.Generic.List[string]
    $scanSeen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $addScanPath = {
        param([string]$P)
        if ([string]::IsNullOrWhiteSpace($P)) { return }
        $full = [System.IO.Path]::GetFullPath($P).TrimEnd('\', '/')
        if (-not $full) { return }
        if ($scanSeen.Add($full)) { $scanPaths.Add($full) }
    }

    if ($null -ne $ledger -and $null -ne $ledger.entries) {
        foreach ($entry in $ledger.entries) { & $addScanPath ([string]$entry.targetPath) }
    }
    foreach ($tp in $TargetPath) { & $addScanPath $tp }

    $wtRoot = Join-Path $resolvedDataDir 'worktrees'
    if (Test-Path -LiteralPath $wtRoot) {
        foreach ($projDir in (Get-ChildItem -LiteralPath $wtRoot -Directory -ErrorAction SilentlyContinue)) {
            foreach ($wtDir in (Get-ChildItem -LiteralPath $projDir.FullName -Directory -ErrorAction SilentlyContinue)) {
                & $addScanPath $wtDir.FullName
                $wtGit = Join-Path $wtDir.FullName '.git'
                if (Test-Path -LiteralPath $wtGit) { & $addScanPath $wtGit }
            }
        }
    }
    if (Test-Path -LiteralPath $resolvedDataDir) {
        foreach ($managed in (Get-ChildItem -LiteralPath $resolvedDataDir -Directory -Filter 'codex-home*' -ErrorAction SilentlyContinue)) {
            & $addScanPath $managed.FullName
        }
    }
    if ($TempDir) { & $addScanPath $TempDir }

    $orphanCandidates = New-Object System.Collections.Generic.List[object]
    $ledgerBaseByPath = @{}
    if ($null -ne $ledger -and $null -ne $ledger.entries) {
        foreach ($entry in $ledger.entries) {
            $k = [System.IO.Path]::GetFullPath([string]$entry.targetPath).TrimEnd('\', '/').ToLowerInvariant()
            if (-not $ledgerBaseByPath.ContainsKey($k)) {
                $ledgerBaseByPath[$k] = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
            }
            foreach ($b in @($entry.baselineSids)) {
                if (-not [string]::IsNullOrWhiteSpace([string]$b)) { [void]$ledgerBaseByPath[$k].Add([string]$b) }
            }
            if ($entry.baselineSddl) {
                foreach ($b in (Get-CapabilitySidsFromSddl ([string]$entry.baselineSddl))) {
                    [void]$ledgerBaseByPath[$k].Add($b)
                }
            }
        }
    }

    foreach ($sp in $scanPaths) {
        if (Test-ProtectedPath $sp) { continue }
        if (-not (Test-Path -LiteralPath $sp)) { continue }
        $insp = Invoke-Win32Acl -Action 'inspect' -Target $sp
        $baseSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        foreach ($b in $BaselineSid) {
            if (-not [string]::IsNullOrWhiteSpace($b)) { [void]$baseSet.Add($b.Trim()) }
        }
        $k = $sp.ToLowerInvariant()
        if ($ledgerBaseByPath.ContainsKey($k)) {
            foreach ($b in $ledgerBaseByPath[$k]) { [void]$baseSet.Add($b) }
        }
        if ($insp.currentUserSid) { [void]$baseSet.Add([string]$insp.currentUserSid) }

        foreach ($ace in @($insp.aces)) {
            if ([bool]$ace.isInherited) { continue }
            if ($ace.lsaStatus -ne 'none_mapped') { continue }
            if (-not $ace.sid -or -not (Test-CapabilitySidCandidate ([string]$ace.sid))) { continue }
            if ($baseSet.Contains([string]$ace.sid)) { continue }
            $maskU32 = [uint32]$ace.accessMask
            $orphanCandidates.Add([PSCustomObject]@{
                targetPath = $sp
                sid = [string]$ace.sid
                aceType = [int]$ace.aceType
                aceFlags = [int]$ace.aceFlags
                accessMask = $maskU32
                accessMaskHex = ('0x{0:x}' -f $maskU32)
                lsaStatus = [string]$ace.lsaStatus
            })
        }
    }

    if ($orphanCandidates.Count -eq 0) {
        [PSCustomObject]@{
            status = 'no_orphan_sids'
            confirmed = $false
            dataDir = $resolvedDataDir
            orphanCandidates = @()
            results = @()
        } | ConvertTo-Json -Depth 6 -Compress
        exit 0
    }

    [Console]::Error.WriteLine('[BE-310b] Discovered orphan capability SID ACE candidates (explicit, non-inherited, 1332 none_mapped):')
    foreach ($c in $orphanCandidates) {
        [Console]::Error.WriteLine(("  path={0} | sid={1} | mask={2} ({3}) | aceType={4}" -f $c.targetPath, $c.sid, $c.accessMaskHex, $c.accessMask, $c.aceType))
    }

    $confirmedSidSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $isConfirmed = $false
    if (-not $DryRun) {
        if ($ConfirmedOrphanSid.Count -gt 0) {
            foreach ($cs in $ConfirmedOrphanSid) {
                if (Test-CapabilitySidCandidate $cs) { [void]$confirmedSidSet.Add($cs.Trim()) }
            }
            $isConfirmed = $confirmedSidSet.Count -gt 0
        } elseif (-not [Console]::IsInputRedirected -and [Environment]::UserInteractive) {
            [Console]::Error.Write("Confirm removal of listed orphan SID ACE(s)? [y/N] (default N = list only, no deletion): ")
            $reply = [Console]::ReadLine()
            if ($reply -and ($reply.Trim() -match '^(y|yes)$')) {
                foreach ($c in $orphanCandidates) { [void]$confirmedSidSet.Add([string]$c.sid) }
                $isConfirmed = $true
            }
        }
    }

    if (-not $isConfirmed) {
        [PSCustomObject]@{
            status = 'orphan_list_only'
            confirmed = $false
            dataDir = $resolvedDataDir
            orphanCandidates = @($orphanCandidates.ToArray())
            results = @()
        } | ConvertTo-Json -Depth 6 -Compress
        exit 0
    }

    $byPath = @{}
    foreach ($c in $orphanCandidates) {
        if (-not $confirmedSidSet.Contains([string]$c.sid)) { continue }
        if (-not $byPath.ContainsKey($c.targetPath)) {
            $byPath[$c.targetPath] = [System.Collections.Generic.List[string]]::new()
        }
        if (-not $byPath[$c.targetPath].Contains([string]$c.sid)) {
            $byPath[$c.targetPath].Add([string]$c.sid)
        }
    }
    foreach ($kv in $byPath.GetEnumerator()) {
        $r = if ($TempDir -and $kv.Key.Equals([System.IO.Path]::GetFullPath($TempDir).TrimEnd('\', '/'), [System.StringComparison]::OrdinalIgnoreCase)) { 'temp-fallback' } else { 'uninstall' }
        $baseList = @($BaselineSid)
        $k = $kv.Key.ToLowerInvariant()
        if ($ledgerBaseByPath.ContainsKey($k)) { $baseList += @($ledgerBaseByPath[$k]) }
        Add-WorkItem -P $kv.Key -Sids $kv.Value.ToArray() -BaseSids $baseList -Reason $r
    }
}

$globalCliSids = @($TargetSid | Where-Object { Test-CapabilitySidCandidate $_ } | Select-Object -Unique)
if (-not $ConfirmOrphanSids) {
    $ledgerAllSids = @()
    if ($null -ne $ledger -and $null -ne $ledger.entries) {
        foreach ($entry in $ledger.entries) {
            $entrySids = @($entry.sids) + $globalCliSids
            $entryBase = @($entry.baselineSids)
            $reason = switch ($entry.scope) {
                'worktree' { 'worktree-reclaim' }
                'managed' { 'managed-cleanup' }
                default { 'temp-fallback' }
            }
            Add-WorkItem -P ([string]$entry.targetPath) -Sids $entrySids -BaseSids $entryBase -Reason $reason
            $ledgerAllSids += @($entry.sids)
        }
    }

    foreach ($tp in $TargetPath) {
        Add-WorkItem -P $tp -Sids ($globalCliSids + $ledgerAllSids) -BaseSids $BaselineSid -Reason 'uninstall'
    }

    if ($IncludeTempRoot -and $TempDir) {
        $allSids = @($globalCliSids + $ledgerAllSids | Where-Object { Test-CapabilitySidCandidate $_ } | Select-Object -Unique)
        if ($allSids.Count -gt 0) {
            Add-WorkItem -P $TempDir -Sids $allSids -BaseSids $BaselineSid -Reason 'temp-fallback'
        }
    }
}

if ($workItems.Count -eq 0) {
    [PSCustomObject]@{
        status = 'no_recorded_targets'
        dataDir = $resolvedDataDir
        results = @()
    } | ConvertTo-Json -Depth 5 -Compress
    exit 0
}

New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
$results = New-Object System.Collections.Generic.List[object]

foreach ($item in $workItems) {
    if (Test-ProtectedPath $item.path) {
        throw "Refusing to clean protected path: $($item.path)"
    }
    if (-not (Test-Path -LiteralPath $item.path)) {
        $results.Add([PSCustomObject]@{ targetPath = $item.path; status = 'skipped_missing'; removedCount = 0; verified = $false })
        continue
    }

    $baseSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($b in $item.baselineSids) { [void]$baseSet.Add([string]$b) }
    $authSids = @($item.sids | Where-Object { -not $baseSet.Contains([string]$_) })
    if ($authSids.Count -eq 0) {
        $results.Add([PSCustomObject]@{ targetPath = $item.path; status = 'no_authorized_sids'; removedCount = 0; verified = $false })
        continue
    }

    # Step 1: Backup SDDL
    $before = Invoke-Win32Acl -Action 'inspect' -Target $item.path
    $stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ss-fffZ')
    $sha = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($item.path.ToLowerInvariant()))).Replace('-', '').Substring(0, 8).ToLowerInvariant()
    $slug = ([System.IO.Path]::GetFileName($item.path) -replace '[^a-zA-Z0-9._-]+', '_')
    if (-not $slug) { $slug = 'target' }
    $backupFile = Join-Path $backupDir "${stamp}_${slug}_${sha}.json"

    $backupObj = [ordered]@{
        version = 1
        id = "${stamp}_${slug}_${sha}"
        createdAt = (Get-Date).ToUniversalTime().ToString('o')
        targetPath = $item.path
        canonicalTargetPath = $item.path
        reason = $item.reason
        sddl = $before.sddl
        controlFlags = $before.controlFlags
        isProtected = $before.isProtected
        ownerSid = $before.ownerSid
        groupSid = $before.groupSid
        aces = $before.aces
        authorizedTargetSids = $authSids
        baselineSids = $item.baselineSids
        status = 'backed_up'
    }
    $backupObj | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $backupFile -Encoding UTF8

    # Step 2: Remove by binary SID
    try {
        $rem = Invoke-Win32Acl -Action 'remove-sids' -Target $item.path -Sids $authSids -IsDryRun:$DryRun
    } catch {
        $backupObj.status = 'failed'
        $backupObj.error = $_.Exception.Message
        $backupObj | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $backupFile -Encoding UTF8
        throw
    }

    if ($DryRun) {
        $results.Add([PSCustomObject]@{
            targetPath = $item.path
            status = 'dry_run'
            backupFile = $backupFile
            removedCount = $rem.removedCount
            verified = $false
        })
        continue
    }

    # Step 3: Re-read DACL & verify
    $after = Invoke-Win32Acl -Action 'inspect' -Target $item.path
    $removedSids = @($rem.removedAces | ForEach-Object { $_.sid } | Where-Object { $_ } | Select-Object -Unique)
    $verifySids = if ($removedSids.Count -gt 0) { $removedSids } else { $authSids }
    $errMsg = Verify-AclAfterCleanup -Before $before -After $after -RemovedSids $verifySids
    if ($null -ne $errMsg) {
        $backupObj.status = 'verification_failed'
        $backupObj.sddlAfter = $after.sddl
        $backupObj.error = $errMsg
        $backupObj | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $backupFile -Encoding UTF8
        throw "Verification failed for $($item.path) (backup preserved at $backupFile): $errMsg"
    }

    $status = if ($rem.removedCount -gt 0) { 'cleaned' } else { 'no_op' }
    $backupObj.status = $status
    $backupObj.removedCount = $rem.removedCount
    $backupObj.sddlAfter = $after.sddl
    $backupObj.verifiedAt = (Get-Date).ToUniversalTime().ToString('o')
    $backupObj | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $backupFile -Encoding UTF8

    $results.Add([PSCustomObject]@{
        targetPath = $item.path
        status = $status
        backupFile = $backupFile
        sddlBefore = $before.sddl
        sddlAfter = $after.sddl
        removedCount = $rem.removedCount
        removedSids = $removedSids
        verified = $true
    })
}

[PSCustomObject]@{
    status = 'ok'
    dataDir = $resolvedDataDir
    results = @($results.ToArray())
} | ConvertTo-Json -Depth 6 -Compress
