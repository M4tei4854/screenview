<#
    ScreenView bridge script: stop.ps1  (BLUEPRINT.md section 7.2)

    Ends the session: idle status + "Session ended." system line, politely
    (then forcefully) stops the app process if one is alive, wipes
    frames\* for privacy, and leaves the two .jsonl transcripts in place
    for debugging. Always succeeds if the end state is "nothing running,
    no frames on disk" -- even if nothing was running to begin with.

    state.json is written ONLY by the app (section 5.1) -- this script
    deliberately does not touch it. Killing the process is sufficient:
    wait.ps1 / start.ps1 detect a dead pid via the stale-pid rule even if
    state.json still says active:true.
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

function Append-TextUtf8NoBom {
    param([string]$Path, [string]$Content)
    $enc = New-Utf8NoBomEncoding
    [System.IO.File]::AppendAllText($Path, $Content, $enc)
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

function Get-IsoTimestamp {
    (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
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
    $toSidebarPath = Join-Path $sessionDir "to_sidebar.jsonl"
    $statusPath = Join-Path $sessionDir "claude_status.json"

    if (-not (Test-Path -LiteralPath $sessionDir)) {
        Write-Result -Obj @{ ok = $true; wasRunning = $false }
    }

    $state = Read-JsonFile -Path $statePath
    $wasRunning = Test-AppAlive -State $state

    Write-JsonAtomic -Path $statusPath -Obj @{ status = "idle"; ts = (Get-IsoTimestamp) }

    $sysLine = ConvertTo-Json -InputObject @{ type = "system"; text = "Session ended."; ts = (Get-IsoTimestamp) } -Compress -Depth 10
    Append-TextUtf8NoBom -Path $toSidebarPath -Content ($sysLine + "`n")

    Start-Sleep -Milliseconds 300

    if ($wasRunning) {
        $procId = $state.pid
        Stop-Process -Id $procId -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 200
        $stillAlive = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($null -ne $stillAlive) {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        }
    }

    if (Test-Path -LiteralPath $framesDir) {
        Remove-Item -Path (Join-Path $framesDir "*") -Force -Recurse -ErrorAction SilentlyContinue
    } else {
        New-Item -ItemType Directory -Path $framesDir -Force | Out-Null
    }

    Write-Result -Obj @{ ok = $true; wasRunning = $wasRunning }
} catch {
    Write-Result -Obj @{ ok = $false; error = $_.Exception.Message } -ExitCode 1
}
