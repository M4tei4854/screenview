<#
    Removes ScreenView from Claude Code. This project folder stays.

        powershell -ExecutionPolicy Bypass -File .\uninstall.ps1

    -ClaudeDir is for tests.
#>
param([string]$ClaudeDir = (Join-Path $env:USERPROFILE '.claude'))

$ErrorActionPreference = 'Stop'
$Root = Join-Path $ClaudeDir 'screenview'
$App = Join-Path $Root 'app'

if (Test-Path -LiteralPath (Join-Path $App 'bridge.js')) { & node (Join-Path $App 'bridge.js') --stop }
Get-Process electron -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($App + '\', [StringComparison]::OrdinalIgnoreCase) } |
    Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500

foreach ($path in $Root, (Join-Path $ClaudeDir 'agents\screenview.md'), (Join-Path $ClaudeDir 'skills\screenview-on'), (Join-Path $ClaudeDir 'skills\screenview-off')) {
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force; Write-Output "Removed $path" }
}
Write-Output 'ScreenView is removed.'
