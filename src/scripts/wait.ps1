<#
    ScreenView bridge script: wait.ps1  (BLUEPRINT.md section 7.3)

    The heart of the realtime loop. Blocks (250ms internal poll) until the
    first of: new to_claude.jsonl lines, a meaningful screen change, the
    app going away (stopped/stale pid), or the timeout. Always emits one
    JSON object and persists .cursor.json for whatever it reported.

    Priority per poll tick (matches section 7.3's listed order):
      1. new to_claude.jsonl lines (reason: user_message | control)
      2. meaningful screen change, i.e. changedPct >= 3 (reason: screen_changed)
         - heartbeat-only frame bumps (changedPct < 3) are absorbed into the
           cursor silently and never wake the loop
         - suppressed entirely while paused
      3. app not alive / state.json active:false (reason: stopped)
      4. elapsed >= TimeoutSec (reason: timeout)

    Interpretation note (see HANDOFF-B.md): when a batch of new
    to_claude.jsonl lines contains ANY control event, reason is reported
    as "control" (this covers the spec's explicit "control wins for end"
    case and, for the ambiguous mixed pause/resume + user_message case,
    biases toward the control reason). The full events array always
    contains everything new, in order, regardless of which reason wins,
    so the caller never loses information.
#>
param(
    [string]$Root = (Join-Path $env:USERPROFILE ".claude\screenview"),
    [int]$TimeoutSec = 45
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

function Read-Cursor {
    param([string]$Path)
    $default = @{ toClaudeBytes = [int64]0; frameSeq = [int64]0 }
    if (-not (Test-Path -LiteralPath $Path)) { return $default }
    try {
        $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
        if ([string]::IsNullOrWhiteSpace($raw)) { return $default }
        $obj = ConvertFrom-Json -InputObject $raw
        $tb = [int64]0
        $fs = [int64]0
        if ($obj.PSObject.Properties.Name -contains 'toClaudeBytes') { $tb = [int64]$obj.toClaudeBytes }
        if ($obj.PSObject.Properties.Name -contains 'frameSeq') { $fs = [int64]$obj.frameSeq }
        return @{ toClaudeBytes = $tb; frameSeq = $fs }
    } catch {
        return $default
    }
}

function Read-NewCompleteLines {
    <#
        Reads bytes appended past FromOffset, but only consumes up to and
        including the LAST newline byte (0x0A) -- a trailing partial line
        (mid-append by the app) is left unconsumed so a later call picks
        it up whole. Returns @{ Text = <consumed text>; EndOffset = <byte
        offset the cursor may safely advance to> }. Byte-exact: EndOffset
        is computed from the raw byte scan, never from re-encoded text, so
        emoji/multibyte content cannot skew the cursor.
    #>
    param([string]$Path, [int64]$FromOffset)
    $fs = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
        $len = $fs.Length
        if ($FromOffset -lt 0 -or $FromOffset -gt $len) { $FromOffset = 0 }
        $count = $len - $FromOffset
        if ($count -le 0) { return @{ Text = ""; EndOffset = $FromOffset } }
        $fs.Seek($FromOffset, [System.IO.SeekOrigin]::Begin) | Out-Null
        $buf = New-Object byte[] $count
        $readTotal = 0
        while ($readTotal -lt $count) {
            $n = $fs.Read($buf, $readTotal, $count - $readTotal)
            if ($n -le 0) { break }
            $readTotal += $n
        }
        # Find the last 0x0A within what we actually read.
        $lastNl = -1
        for ($i = $readTotal - 1; $i -ge 0; $i--) {
            if ($buf[$i] -eq 0x0A) { $lastNl = $i; break }
        }
        if ($lastNl -lt 0) {
            # No complete line yet -- consume nothing.
            return @{ Text = ""; EndOffset = $FromOffset }
        }
        $consumed = $lastNl + 1
        $text = [System.Text.Encoding]::UTF8.GetString($buf, 0, $consumed)
        return @{ Text = $text; EndOffset = ($FromOffset + $consumed) }
    } finally {
        $fs.Close()
    }
}

function ConvertTo-EventArray {
    param([string]$Text)
    $result = New-Object System.Collections.ArrayList
    if (-not [string]::IsNullOrEmpty($Text)) {
        $lines = $Text -split "`n"
        foreach ($line in $lines) {
            $trimmed = $line.TrimEnd("`r")
            if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
            try {
                $obj = ConvertFrom-Json -InputObject $trimmed
                [void]$result.Add($obj)
            } catch {
                # skip a malformed / partially-written line defensively
            }
        }
    }
    return , @($result.ToArray())
}

try {
    $sessionDir = Join-Path $Root "session"
    $framesDir = Join-Path $sessionDir "frames"
    $statePath = Join-Path $sessionDir "state.json"
    $cursorPath = Join-Path $sessionDir ".cursor.json"
    $toClaudePath = Join-Path $sessionDir "to_claude.jsonl"
    $metaPath = Join-Path $framesDir "meta.json"
    $framePath = Join-Path $framesDir "latest.png"

    $cursor = Read-Cursor -Path $cursorPath
    $deadline = (Get-Date).AddSeconds($TimeoutSec)

    while ($true) {
        $state = Read-JsonFile -Path $statePath
        $alive = Test-AppAlive -State $state
        $paused = $false
        if ($null -ne $state -and $state.PSObject.Properties.Name -contains 'paused') {
            $paused = [bool]$state.paused
        }

        $meta = Read-JsonFile -Path $metaPath
        $metaSeq = [int64]0
        if ($null -ne $meta -and $meta.PSObject.Properties.Name -contains 'seq') {
            $metaSeq = [int64]$meta.seq
        }

        # 1. New complete lines in to_claude.jsonl
        if (Test-Path -LiteralPath $toClaudePath) {
            $curLen = (Get-Item -LiteralPath $toClaudePath).Length
            if ($curLen -gt $cursor.toClaudeBytes) {
                $chunk = Read-NewCompleteLines -Path $toClaudePath -FromOffset $cursor.toClaudeBytes
                $events = ConvertTo-EventArray -Text $chunk.Text
                if ($events.Count -gt 0) {
                    $hasControl = $false
                    foreach ($e in $events) {
                        if ($e.type -eq 'control') { $hasControl = $true }
                    }
                    $reason = 'user_message'
                    if ($hasControl) { $reason = 'control' }

                    # Advance the cursor to exactly the bytes consumed --
                    # never past a trailing partial line, never past bytes
                    # appended after our read.
                    $cursor.toClaudeBytes = [int64]$chunk.EndOffset
                    $cursor.frameSeq = $metaSeq
                    Write-JsonAtomic -Path $cursorPath -Obj $cursor

                    Write-Result -Obj @{
                        ok = $true
                        reason = $reason
                        events = $events
                        frameSeq = $metaSeq
                        framePath = $framePath
                        paused = $paused
                    }
                }
            }
        }

        # 2. Screen changed (only when not paused; heartbeat frames don't wake)
        if ((-not $paused) -and ($metaSeq -gt $cursor.frameSeq)) {
            $changedPct = 0
            if ($null -ne $meta -and $meta.PSObject.Properties.Name -contains 'changedPct') {
                $changedPct = [double]$meta.changedPct
            }
            if ($changedPct -ge 3) {
                # Only advance the frame cursor: to_claude.jsonl bytes stay
                # untouched so a message racing this wakeup is reported by
                # the next wait.ps1 call instead of being skipped.
                $cursor.frameSeq = $metaSeq
                Write-JsonAtomic -Path $cursorPath -Obj $cursor

                Write-Result -Obj @{
                    ok = $true
                    reason = 'screen_changed'
                    events = @()
                    frameSeq = $metaSeq
                    framePath = $framePath
                    paused = $paused
                }
            } else {
                # heartbeat-only bump: absorb silently, keep waiting
                $cursor.frameSeq = $metaSeq
                Write-JsonAtomic -Path $cursorPath -Obj $cursor
            }
        }

        # 3. App stopped (state.json active:false, or stale/dead pid)
        if (-not $alive) {
            Write-Result -Obj @{
                ok = $true
                reason = 'stopped'
                events = @()
                frameSeq = $metaSeq
                framePath = $framePath
                paused = $paused
            }
        }

        # 4. Timeout
        if ((Get-Date) -ge $deadline) {
            Write-Result -Obj @{
                ok = $true
                reason = 'timeout'
                events = @()
                frameSeq = $cursor.frameSeq
                framePath = $framePath
                paused = $paused
            }
        }

        Start-Sleep -Milliseconds 250
    }
} catch {
    Write-Result -Obj @{ ok = $false; error = $_.Exception.Message } -ExitCode 1
}
