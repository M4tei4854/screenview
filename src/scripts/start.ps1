<#
    ScreenView bridge script: start.ps1  (BLUEPRINT.md section 7.1)

    Launches the Electron sidebar app detached, waits for it to report an
    active state, and resets the read cursor so the realtime loop does not
    replay events from a previous session.

    PowerShell 5.1 only. No &&/||, no ?:, no ??, no ?. . UTF-8 without BOM
    everywhere (BLUEPRINT.md section 3).
#>
param(
    [string]$Root = (Join-Path $env:USERPROFILE ".claude\screenview")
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

function Write-JsonAtomic {
    param([string]$Path, $Obj)
    $dir = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $tmp = "$Path.tmp." + [System.Guid]::NewGuid().ToString('N')
    $json = ConvertTo-Json -InputObject $Obj -Compress -Depth 10
    Write-TextUtf8NoBom -Path $tmp -Content $json
    Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function Read-JsonFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
        if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
        return ConvertFrom-Json -InputObject $raw
    } catch {
        return $null
    }
}

function Test-AppAlive {
    param($State)
    if ($null -eq $State) { return $false }
    if (-not $State.active) { return $false }
    if ($null -eq $State.pid) { return $false }
    $proc = Get-Process -Id $State.pid -ErrorAction SilentlyContinue
    if ($null -eq $proc) { return $false }
    return $true
}

function Write-Result {
    param($Obj, [int]$ExitCode = 0)
    $json = ConvertTo-Json -InputObject $Obj -Compress -Depth 10
    Write-Output $json
    exit $ExitCode
}

try {
    $sessionDir = Join-Path $Root "session"
    $framesDir = Join-Path $sessionDir "frames"
    $statePath = Join-Path $sessionDir "state.json"
    $cursorPath = Join-Path $sessionDir ".cursor.json"
    $toClaudePath = Join-Path $sessionDir "to_claude.jsonl"
    $toSidebarPath = Join-Path $sessionDir "to_sidebar.jsonl"
    $statusPath = Join-Path $sessionDir "claude_status.json"
    $metaPath = Join-Path $framesDir "meta.json"
    $electronExe = Join-Path $Root "app\node_modules\electron\dist\electron.exe"
    $appDir = Join-Path $Root "app"

    # 1. Already running?
    $existingState = Read-JsonFile -Path $statePath
    if (Test-AppAlive -State $existingState) {
        Write-Result -Obj @{ ok = $true; alreadyRunning = $true; pid = $existingState.pid }
    }

    if (-not (Test-Path -LiteralPath $electronExe)) {
        Write-Result -Obj @{ ok = $false; error = "ScreenView app is not installed (missing $electronExe). Run install.ps1 first." } -ExitCode 1
    }

    # 2. Archive rule: every fresh session starts clean.
    if (Test-Path -LiteralPath $sessionDir) {
        Remove-Item -LiteralPath $toClaudePath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $toSidebarPath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $cursorPath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $statusPath -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $framesDir) {
            Remove-Item -Path (Join-Path $framesDir "*") -Force -Recurse -ErrorAction SilentlyContinue
        }
    }
    New-Item -ItemType Directory -Path $sessionDir -Force | Out-Null
    New-Item -ItemType Directory -Path $framesDir -Force | Out-Null

    # 3. Launch the app detached.
    $proc = Start-Process -FilePath $electronExe -ArgumentList "`"$appDir`"" -WindowStyle Hidden -PassThru

    # 4. Poll up to 15s for state.json to report an alive pid.
    $deadline = (Get-Date).AddSeconds(15)
    $started = $false
    $finalState = $null
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 250
        $finalState = Read-JsonFile -Path $statePath
        if (Test-AppAlive -State $finalState) {
            $started = $true
            break
        }
    }

    if (-not $started) {
        if ($proc -and (-not $proc.HasExited)) {
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        }
        Write-Result -Obj @{ ok = $false; error = "Timed out waiting for ScreenView app to report an active state within 15s." } -ExitCode 1
    }

    # 5. Reset cursor to end-of-files / current frame seq.
    $tcLen = 0
    if (Test-Path -LiteralPath $toClaudePath) {
        $tcLen = (Get-Item -LiteralPath $toClaudePath).Length
    }
    $seq = 0
    $meta = Read-JsonFile -Path $metaPath
    if ($null -ne $meta -and $meta.PSObject.Properties.Name -contains 'seq') {
        $seq = [int64]$meta.seq
    }
    Write-JsonAtomic -Path $cursorPath -Obj @{ toClaudeBytes = $tcLen; frameSeq = $seq }

    Write-Result -Obj @{ ok = $true; pid = $finalState.pid }
} catch {
    Write-Result -Obj @{ ok = $false; error = $_.Exception.Message } -ExitCode 1
}
