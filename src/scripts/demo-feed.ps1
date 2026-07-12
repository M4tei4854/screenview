<#
    ScreenView bridge script: demo-feed.ps1  (BLUEPRINT.md section 7.6)

    Appends a canned user_message to to_claude.jsonl (tagged with the
    current frame seq from frames\meta.json) so QA can exercise wait.ps1
    without touching the sidebar UI at all.

    Usage: demo-feed.ps1 [-Text "..."] [-Root <path>]
#>
param(
    [string]$Text = "Demo message from demo-feed.ps1: what do you see on my screen right now?",
    [string]$Root = (Join-Path $env:USERPROFILE ".claude\screenview")
)

$ErrorActionPreference = 'Stop'

function New-Utf8NoBomEncoding {
    New-Object System.Text.UTF8Encoding($false)
}

function Append-TextUtf8NoBom {
    param([string]$Path, [string]$Content)
    $enc = New-Utf8NoBomEncoding
    [System.IO.File]::AppendAllText($Path, $Content, $enc)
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

function Write-Result {
    param($Obj, [int]$ExitCode = 0)
    $json = ConvertTo-Json -InputObject $Obj -Compress -Depth 10
    Write-Output $json
    exit $ExitCode
}

try {
    $sessionDir = Join-Path $Root "session"
    $framesDir = Join-Path $sessionDir "frames"
    $toClaudePath = Join-Path $sessionDir "to_claude.jsonl"
    $metaPath = Join-Path $framesDir "meta.json"

    if (-not (Test-Path -LiteralPath $sessionDir)) {
        New-Item -ItemType Directory -Path $sessionDir -Force | Out-Null
    }

    $seq = 0
    $meta = Read-JsonFile -Path $metaPath
    if ($null -ne $meta -and $meta.PSObject.Properties.Name -contains 'seq') {
        $seq = [int64]$meta.seq
    }

    $evt = @{ type = 'user_message'; text = $Text; frameSeq = $seq; ts = (Get-IsoTimestamp) }
    $line = ConvertTo-Json -InputObject $evt -Compress -Depth 10
    Append-TextUtf8NoBom -Path $toClaudePath -Content ($line + "`n")

    Write-Result -Obj @{ ok = $true; frameSeq = $seq; text = $Text }
} catch {
    Write-Result -Obj @{ ok = $false; error = $_.Exception.Message } -ExitCode 1
}
