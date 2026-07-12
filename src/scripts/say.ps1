<#
    ScreenView bridge script: say.ps1  (BLUEPRINT.md section 7.4)

    Reads the UTF-8 content of -File as the message text (message text
    always arrives by file, never by argument, to dodge quoting/newline
    hazards), appends one JSONL line to to_sidebar.jsonl using
    ConvertTo-Json -Compress for correct escaping, then sets
    claude_status.json to idle.

    Usage: say.ps1 -File <path> [-Kind chat|suggestion|system] [-Root <path>]
#>
param(
    [string]$File = "",
    [string]$Kind = "chat",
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

function Write-Result {
    param($Obj, [int]$ExitCode = 0)
    $json = ConvertTo-Json -InputObject $Obj -Compress -Depth 10
    Write-Output $json
    exit $ExitCode
}

try {
    if ([string]::IsNullOrWhiteSpace($File)) {
        Write-Result -Obj @{ ok = $false; error = "Missing required -File parameter." } -ExitCode 1
    }
    if (-not (Test-Path -LiteralPath $File)) {
        Write-Result -Obj @{ ok = $false; error = "File not found: $File" } -ExitCode 1
    }
    $validKinds = @('chat', 'suggestion', 'system')
    if ($validKinds -notcontains $Kind) {
        Write-Result -Obj @{ ok = $false; error = "Invalid -Kind '$Kind'. Must be one of: chat, suggestion, system." } -ExitCode 1
    }

    $sessionDir = Join-Path $Root "session"
    $toSidebarPath = Join-Path $sessionDir "to_sidebar.jsonl"
    $statusPath = Join-Path $sessionDir "claude_status.json"

    if (-not (Test-Path -LiteralPath $sessionDir)) {
        New-Item -ItemType Directory -Path $sessionDir -Force | Out-Null
    }

    $text = [System.IO.File]::ReadAllText($File, [System.Text.Encoding]::UTF8)
    # Strip exactly one trailing line ending (common when the message was
    # written by an editor), preserving all embedded newlines/quotes/etc.
    $text = $text -replace '(\r\n|\r|\n)\z', ''

    $lineObj = @{ type = $Kind; text = $text; ts = (Get-IsoTimestamp) }
    $line = ConvertTo-Json -InputObject $lineObj -Compress -Depth 10
    Append-TextUtf8NoBom -Path $toSidebarPath -Content ($line + "`n")

    Write-JsonAtomic -Path $statusPath -Obj @{ status = 'idle'; ts = (Get-IsoTimestamp) }

    Write-Result -Obj @{ ok = $true; kind = $Kind; bytes = [System.Text.Encoding]::UTF8.GetByteCount($text) }
} catch {
    Write-Result -Obj @{ ok = $false; error = $_.Exception.Message } -ExitCode 1
}
