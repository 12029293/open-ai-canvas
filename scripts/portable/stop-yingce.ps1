# Stop hidden Yingce services started by start-yingce-portable.ps1.
# Usage: powershell -ExecutionPolicy Bypass -File stop-yingce.ps1 [-KeepUpdater] [-RepoDir <path>]
param([switch]$KeepUpdater, [string]$RepoDir = "")

$ErrorActionPreference = "SilentlyContinue"
$rootDir = $PSScriptRoot
if (-not $RepoDir) {
    if (Test-Path -LiteralPath (Join-Path $rootDir "open-ai-canvas\backend")) {
        $RepoDir = Join-Path $rootDir "open-ai-canvas"
    } else {
        $RepoDir = (Resolve-Path (Join-Path $rootDir "..\..")).Path
    }
}
$serverBinary = Join-Path $RepoDir ".local\yingce-server.exe"
$updaterBinary = Join-Path (Join-Path $rootDir ".runtime") "updater\local-updater.exe"
$viteJs = Join-Path (Join-Path $RepoDir "web") "node_modules\vite\bin\vite.js"

$stopped = 0
Get-CimInstance Win32_Process | Where-Object {
    (-not $KeepUpdater -and $_.Name -ieq "local-updater.exe" -and $_.ExecutablePath -ieq $updaterBinary) -or
    ($_.Name -ieq "yingce-server.exe" -and $_.ExecutablePath -ieq $serverBinary) -or
    ($_.Name -ieq "node.exe" -and $_.CommandLine -like "*$viteJs*") -or
    ($_.Name -ieq "powershell.exe" -and $_.CommandLine -like "*start-yingce-hidden.ps1*" -and $_.CommandLine -like "*-Mode*" -and ($KeepUpdater -or $_.CommandLine -notlike "*-Mode updater*"))
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    $stopped++
}
Write-Host "Stopped $stopped Yingce process(es)."
