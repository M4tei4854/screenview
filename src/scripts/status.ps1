<#
    ScreenView bridge script: status.ps1  (BLUEPRINT.md section 7.5)

    Writes claude_status.json atomically. Usage:
      status.ps1 -Status thinking|idle [-Root <path>]
#>
param(
    [string]$Status = "",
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
    $validStatuses = @('thinking', 'idle')
    if ($validStatuses -notcontains $Status) {
        Write-Result -Obj @{ ok = $false; error = "Invalid -Status '$Status'. Must be one of: thinking, idle." } -ExitCode 1
    }

    $sessionDir = Join-Path $Root "session"
    $statusPath = Join-Path $sessionDir "claude_status.json"

    Write-JsonAtomic -Path $statusPath -Obj @{ status = $Status; ts = (Get-IsoTimestamp) }

    Write-Result -Obj @{ ok = $true; status = $Status }
} catch {
    Write-Result -Obj @{ ok = $false; error = $_.Exception.Message } -ExitCode 1
}
