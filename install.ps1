<#
    ScreenView installer  (BLUEPRINT.md section 15)

    Run from the repo root:

        .\install.ps1

    Order of operations (do not reorder -- each step assumes the previous
    one succeeded):
      1. Verify Node >= 20 (else fail with a clear message)
      2. Copy src\app -> $Root\app, src\scripts -> $Root\scripts
      3. npm install --no-audit --no-fund in $Root\app
         (failure rolls back the copied dirs -- nothing half-installed)
      4. Copy the two skills into %USERPROFILE%\.claude\skills\
         (created if missing -- it does not exist on a fresh machine)
      5. Write VERSION.txt
      6. Print a summary + reminder to restart the Claude Code session

    PowerShell 5.1 only: no &&/||, no ?:, no ??, no ?. . UTF-8 without BOM
    for any files this script writes.

    -Root / -SkillsDir default to the real install locations. They exist
    only so this script can be dry-run against a scratch directory during
    development; the real install always uses the defaults.
#>
param(
    [string]$Root = (Join-Path $env:USERPROFILE ".claude\screenview"),
    [string]$SkillsDir = (Join-Path $env:USERPROFILE ".claude\skills")
)

$ErrorActionPreference = 'Stop'

function New-Utf8NoBomEncoding {
    New-Object System.Text.UTF8Encoding($false)
}

function Write-TextUtf8NoBom {
    param([string]$Path, [string]$Content)
    $enc = New-Utf8NoBomEncoding
    [System.IO.File]::WriteAllText($Path, $Content, $enc)
}

function Info {
    param([string]$Message)
    Write-Output "[install] $Message"
}

function Fail {
    param([string]$Message)
    Write-Output "[install] ERROR: $Message"
    exit 1
}

$RepoRoot = $PSScriptRoot
$SrcApp = Join-Path $RepoRoot "src\app"
$SrcScripts = Join-Path $RepoRoot "src\scripts"
$SrcSkillsOn = Join-Path $RepoRoot "src\skills\screenview-on"
$SrcSkillsOff = Join-Path $RepoRoot "src\skills\screenview-off"

$DstApp = Join-Path $Root "app"
$DstScripts = Join-Path $Root "scripts"
$DstSkillsOn = Join-Path $SkillsDir "screenview-on"
$DstSkillsOff = Join-Path $SkillsDir "screenview-off"

Info "Installing ScreenView to $Root"

# --- 1. Verify Node >= 20 ---------------------------------------------
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $nodeCmd) {
    Fail "Node.js was not found on PATH. Install Node.js 20 or later from https://nodejs.org, then re-run install.ps1."
}
$verRaw = (& node --version)
$verStr = "$verRaw".Trim()
$m = [regex]::Match($verStr, '^v?(\d+)\.')
if (-not $m.Success) {
    Fail "Could not parse a Node.js version from '$verStr'. ScreenView requires Node >= 20."
}
$major = [int]$m.Groups[1].Value
if ($major -lt 20) {
    Fail "Node.js $verStr found, but ScreenView requires Node >= 20. Install a newer Node.js and re-run install.ps1."
}
Info "Node $verStr OK"

if (-not (Test-Path -LiteralPath $SrcApp)) {
    Fail "src\app not found at $SrcApp -- the Electron app must be built before running install.ps1."
}
if (-not (Test-Path -LiteralPath $SrcScripts)) {
    Fail "src\scripts not found at $SrcScripts."
}
if (-not (Test-Path -LiteralPath $SrcSkillsOn) -or -not (Test-Path -LiteralPath $SrcSkillsOff)) {
    Fail "src\skills\screenview-on and src\skills\screenview-off must both exist."
}

# --- 2. Copy app + scripts (idempotent: wipe any previous copy first) --
Info "Copying app -> $DstApp"
if (-not (Test-Path -LiteralPath $Root)) {
    New-Item -ItemType Directory -Path $Root -Force | Out-Null
}
if (Test-Path -LiteralPath $DstApp) {
    Remove-Item -LiteralPath $DstApp -Recurse -Force
}
Copy-Item -LiteralPath $SrcApp -Destination $DstApp -Recurse -Force

Info "Copying scripts -> $DstScripts"
if (Test-Path -LiteralPath $DstScripts) {
    Remove-Item -LiteralPath $DstScripts -Recurse -Force
}
Copy-Item -LiteralPath $SrcScripts -Destination $DstScripts -Recurse -Force

function Rollback-Copy {
    Info "Rolling back copied directories..."
    Remove-Item -LiteralPath $DstApp -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $DstScripts -Recurse -Force -ErrorAction SilentlyContinue
}

# --- 3. npm install in $Root\app ---------------------------------------
Info "Running npm install --no-audit --no-fund in $DstApp (this can take a minute)..."
$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if ($null -eq $npmCmd) {
    Rollback-Copy
    Fail "npm was not found on PATH. Install Node.js (which bundles npm), then re-run install.ps1."
}

$prevLocation = Get-Location
Set-Location -LiteralPath $DstApp
& npm install --no-audit --no-fund
$npmExit = $LASTEXITCODE
Set-Location -LiteralPath $prevLocation

if ($npmExit -ne 0) {
    Rollback-Copy
    Fail "npm install failed (exit $npmExit). Fix hint: check your network connection and npm registry access (try 'npm config get registry'), then re-run install.ps1."
}
Info "npm install OK"

# --- 4. Copy skills into %USERPROFILE%\.claude\skills\ -----------------
if (-not (Test-Path -LiteralPath $SkillsDir)) {
    Info "Creating $SkillsDir"
    New-Item -ItemType Directory -Path $SkillsDir -Force | Out-Null
}
Info "Installing skill screenview-on -> $DstSkillsOn"
if (Test-Path -LiteralPath $DstSkillsOn) {
    Remove-Item -LiteralPath $DstSkillsOn -Recurse -Force
}
Copy-Item -LiteralPath $SrcSkillsOn -Destination $DstSkillsOn -Recurse -Force

Info "Installing skill screenview-off -> $DstSkillsOff"
if (Test-Path -LiteralPath $DstSkillsOff) {
    Remove-Item -LiteralPath $DstSkillsOff -Recurse -Force
}
Copy-Item -LiteralPath $SrcSkillsOff -Destination $DstSkillsOff -Recurse -Force

# --- 5. Write VERSION.txt ------------------------------------------------
$versionPath = Join-Path $Root "VERSION.txt"
$installedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
Write-TextUtf8NoBom -Path $versionPath -Content "1.0.0`ninstalled: $installedAt`n"

# --- 6. Summary -----------------------------------------------------------
Write-Output ""
Write-Output "ScreenView installed successfully."
Write-Output "  App:      $DstApp"
Write-Output "  Scripts:  $DstScripts"
Write-Output "  Skills:   $DstSkillsOn"
Write-Output "            $DstSkillsOff"
Write-Output "  Version:  $versionPath"
Write-Output ""
Write-Output "Restart your Claude Code session so the skills register, then type /screenview-on to begin."
exit 0
