<#
    Installs or updates ScreenView. Double-click "Install ScreenView.cmd",
    which runs this file with the right permission for this one time.

    The new version is prepared next to the old one and only takes its place
    when it is complete, so a failed update leaves the old version working.

    Windows PowerShell 5.1, plain ASCII. -ClaudeDir is for tests.
#>
param([string]$ClaudeDir = (Join-Path $env:USERPROFILE '.claude'))

$ErrorActionPreference = 'Stop'

$Source   = Join-Path $PSScriptRoot 'src'
$Root     = Join-Path $ClaudeDir 'screenview'
$App      = Join-Path $Root 'app'
$NewApp   = Join-Path $Root 'app.new'
$OldApp   = Join-Path $Root 'app.old'
$Bridge   = (Join-Path $App 'bridge.js').Replace('\', '/')

function Say([string]$Text) { Write-Output "[ScreenView] $Text" }

function Remove-Folder([string]$Path) {
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force }
}

function Copy-Filled([string]$From, [string]$To) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $To) -Force | Out-Null
    $text = [IO.File]::ReadAllText($From, [Text.Encoding]::UTF8).Replace('{{BRIDGE}}', $Bridge)
    [IO.File]::WriteAllText($To, $text, (New-Object Text.UTF8Encoding($false)))
}

function Close-Panel {
    if (Test-Path -LiteralPath (Join-Path $App 'bridge.js')) { & node (Join-Path $App 'bridge.js') --stop | Out-Null }
    # Version 1 has no bridge, and a stuck panel does not listen.
    Get-Process electron -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($App + '\', [StringComparison]::OrdinalIgnoreCase) } |
        Stop-Process -Force -ErrorAction SilentlyContinue
}

function Move-Patiently([string]$From, [string]$To) {
    for ($try = 1; ; $try++) {
        try { Move-Item -LiteralPath $From -Destination $To; return }
        catch { if ($try -ge 10) { throw }; Start-Sleep -Milliseconds 500 }
    }
}

try {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if ($null -eq $node) { throw 'Node.js is missing. Install version 20 or newer from https://nodejs.org and try again.' }
    $major = [int](("$(& node --version)").TrimStart('v').Split('.')[0])
    if ($major -lt 20) { throw "Node.js $major is too old. Install version 20 or newer from https://nodejs.org and try again." }

    Say 'Preparing the new version. The first time, this can take a few minutes...'
    New-Item -ItemType Directory -Path $Root -Force | Out-Null
    Remove-Folder $NewApp
    Copy-Item -LiteralPath (Join-Path $Source 'app') -Destination $NewApp -Recurse
    Push-Location $NewApp
    try {
        & npm.cmd install --omit=dev --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'The download failed. Check your internet connection and try again.' }
        # Electron's program files are a separate download (about 150 MB the first time).
        & node node_modules\electron\install.js
        if ($LASTEXITCODE -ne 0) { throw 'The download failed. Check your internet connection and try again.' }
    } finally { Pop-Location }
    if (-not (Test-Path -LiteralPath (Join-Path $NewApp 'node_modules\electron\dist\electron.exe'))) {
        throw 'The download is incomplete. Try again.'
    }

    Say 'Closing the panel if it is open...'
    Close-Panel

    Say 'Switching to the new version...'
    Remove-Folder $OldApp
    if (Test-Path -LiteralPath $App) { Move-Patiently $App $OldApp }
    try { Move-Patiently $NewApp $App }
    catch {
        if (Test-Path -LiteralPath $OldApp) { Move-Patiently $OldApp $App }
        throw
    }

    Copy-Filled (Join-Path $Source 'agent\screenview.md') (Join-Path $ClaudeDir 'agents\screenview.md')
    foreach ($name in 'screenview-on', 'screenview-off') {
        Copy-Filled (Join-Path $Source "skills\$name\SKILL.md") (Join-Path $ClaudeDir "skills\$name\SKILL.md")
    }

    Remove-Folder $OldApp
    Remove-Folder (Join-Path $Root 'scripts')                       # version 1
    Remove-Item -LiteralPath (Join-Path $Root 'VERSION.txt') -Force -ErrorAction SilentlyContinue

    $version = (Get-Content -LiteralPath (Join-Path $App 'package.json') -Raw | ConvertFrom-Json).version
    Say "Version $version is installed. Open a NEW Claude Code session and type /screenview-on"
    exit 0
} catch {
    if (Test-Path -LiteralPath $NewApp) { Remove-Item -LiteralPath $NewApp -Recurse -Force -ErrorAction SilentlyContinue }
    Say "Not installed: $($_.Exception.Message)"
    if (Test-Path -LiteralPath $App) { Say 'The version you had still works.' }
    exit 1
}
