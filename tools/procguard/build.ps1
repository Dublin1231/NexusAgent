$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifestPath = Join-Path $scriptDir 'Cargo.toml'
$targetExe = Join-Path $scriptDir 'target\release\nexus-procguard.exe'
$binDir = Join-Path $scriptDir 'bin'
$fixedExe = Join-Path $binDir 'nexus-procguard.exe'

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
    if (Test-Path (Join-Path $cargoBin 'cargo.exe')) {
        $env:PATH = "$cargoBin;$env:PATH"
    }
}

cargo build --release --manifest-path $manifestPath
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

if (-not (Test-Path $targetExe)) {
    throw "Expected release binary not found at $targetExe"
}

New-Item -ItemType Directory -Force -Path $binDir | Out-Null
Copy-Item -Force $targetExe $fixedExe

Write-Output "[procguard-build] Built: $fixedExe ($((Get-Item $fixedExe).Length) bytes)"
