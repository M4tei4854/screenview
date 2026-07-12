<#
    ScreenView uninstaller  (BLUEPRINT.md section 15)

        .\uninstall.ps1

    Stops the app if it is running, removes the install root
    (%USERPROFILE%\.claude\screenview -- app, scripts, session state,
    all frames) and both skill directories. Idempotent: running it when
    nothing is installed just reports that and exits 0.

    PowerShell 5.1 only: no &&/||, no ?:, no ??, no ?. .

    -Root / -SkillsDir exist only for dry-run testing against a scratch
    directory; the real uninstall always uses the defaults.
#>
param(
    [string]$Root = (Join-Path $env:USERPROFILE ".claude\screenview"),
    [string]$SkillsDir = (Join-Path $env:USERPROFILE ".claude\skills")
)

$ErrorActionPreference = 'Stop'

function Info {
    param([string]$Message)
    Write-Output "[uninstall] $Message"
}

$statePath = Join-Path $Root "session\state.json"
$skillOn = Join-Path $SkillsDir "screenview-on"
$skillOff = Join-Path $SkillsDir "screenview-off"

# --- 1. Stop the app if it is running -----------------------------------
$stoppedPid = $null
if (Test-Path -LiteralPath $statePath) {
    $state = $null
    try {
        $raw = [System.IO.File]::ReadAllText($statePath, [System.Text.Encoding]::UTF8)
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
            $state = ConvertFrom-Json -InputObject $raw
        }
    } catch {
        $state = $null
    }
    if ($null -ne $state -and $state.active -and $null -ne $state.pid) {
        $proc = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
        if ($null -ne $proc) {
            Info "Stopping running ScreenView app (pid $($state.pid))..."
            Stop-Process -Id $state.pid -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 500
            $still = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
            if ($null -ne $still) {
                Stop-Process -Id $state.pid -Force -ErrorAction SilentlyContinue
                Start-Sleep -Milliseconds 300
            }
            $stoppedPid = $state.pid
        }
    }
}

# --- 2. Remove the install root (includes any frames on disk) -----------
$removedRoot = $false
if (Test-Path -LiteralPath $Root) {
    Info "Removing $Root"
    Remove-Item -LiteralPath $Root -Recurse -Force
    $removedRoot = $true
}

# --- 3. Remove both skill directories ------------------------------------
$removedSkills = 0
foreach ($skillDir in @($skillOn, $skillOff)) {
    if (Test-Path -LiteralPath $skillDir) {
        Info "Removing $skillDir"
        Remove-Item -LiteralPath $skillDir -Recurse -Force
        $removedSkills = $removedSkills + 1
    }
}

# --- 4. Summary -----------------------------------------------------------
Write-Output ""
if ($removedRoot -or $removedSkills -gt 0 -or $null -ne $stoppedPid) {
    if ($null -ne $stoppedPid) {
        Write-Output "ScreenView uninstalled (stopped running app pid $stoppedPid, removed install root and $removedSkills skill dir(s))."
    } else {
        Write-Output "ScreenView uninstalled (removed install root: $removedRoot, skill dirs removed: $removedSkills)."
    }
    Write-Output "No screenshots remain on disk. Restart your Claude Code session so the removed skills unregister."
} else {
    Write-Output "ScreenView was not installed -- nothing to remove."
}
exit 0
