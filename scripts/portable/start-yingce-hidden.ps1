# Yingce hidden service launcher. Called by start-yingce-portable.ps1 or local-updater with -WindowStyle Hidden.
# Sets env vars, changes to the work directory and redirects output to log files.
param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$RootDir,
    [string]$RepoDir = ""
)

$ErrorActionPreference = "Stop"
if (-not $RepoDir) { $RepoDir = $env:CANVAS_LOCAL_UPDATER_REPO_DIR }
if (-not $RepoDir -or -not (Test-Path -LiteralPath (Join-Path $RepoDir "backend"))) {
    if (Test-Path -LiteralPath (Join-Path $RootDir "open-ai-canvas\backend")) {
        $RepoDir = Join-Path $RootDir "open-ai-canvas"
    } else {
        $RepoDir = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
    }
}
$repoDir = $RepoDir
$runtimeDir = Join-Path $RootDir ".runtime"
$logDir = Join-Path $RootDir ".logs"
$ffmpegDir = Join-Path $runtimeDir "ffmpeg"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$env:PATH = $ffmpegDir + ";" + $env:PATH

$updaterDir = Join-Path $runtimeDir "updater"
$updaterTokenFile = Join-Path $updaterDir "token"
$updaterSocket = Join-Path $updaterDir "updater.sock"
if (Test-Path -LiteralPath $updaterTokenFile) {
    $env:CANVAS_UPDATER_TOKEN = (Get-Content -LiteralPath $updaterTokenFile -Raw).Trim()
    $env:CANVAS_UPDATER_SOCKET = $updaterSocket
    $env:CANVAS_LOCAL_UPDATER_ROOT = $RootDir
}
$env:CANVAS_LOCAL_UPDATER_REPO_DIR = $repoDir
$env:CANVAS_LOCAL_UPDATER_LAUNCHER = Join-Path $PSScriptRoot "start-yingce-hidden.ps1"
$env:CANVAS_LOCAL_UPDATER_STOP_SCRIPT = Join-Path $PSScriptRoot "stop-yingce.ps1"

function Clear-SandboxEnv {
    foreach ($name in @([System.Environment]::GetEnvironmentVariables().Keys)) {
        if ($name -match "^(CODEBUDDY_|SANDBOX_|SANDBOXCENTER_|GENIE_|WORKBUDDY_)") {
            Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        }
    }
}

if ($Mode -eq "updater") {
    try {
        $updaterBinary = Join-Path $updaterDir "local-updater.exe"
        $logFile = Join-Path $logDir "yingce-updater.log"
        $errFile = Join-Path $logDir "yingce-updater.err.log"
        Clear-SandboxEnv
        $proc = Start-Process -FilePath $updaterBinary -WorkingDirectory $updaterDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $logFile -RedirectStandardError $errFile
        $proc.WaitForExit()
    } catch {
        [System.IO.File]::WriteAllText((Join-Path $logDir "yingce-updater.launch.err.log"), ($_ | Out-String))
        throw
    }
}
elseif ($Mode -eq "backend") {
    $backendDir = Join-Path $repoDir "backend"
    $dataDir = Join-Path $repoDir ".local\project-workbench-debug"
    $serverBinary = Join-Path $repoDir ".local\yingce-server.exe"
    $piDir = Join-Path $backendDir "agent-runtime\pi"
    $logFile = Join-Path $logDir "yingce-backend.log"
    $errFile = Join-Path $logDir "yingce-backend.err.log"
    $env:CANVAS_BACKEND_ADDR = "127.0.0.1:8080"
    $env:CANVAS_BACKEND_DATA_DIR = $dataDir
    $env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS = "127.0.0.1,localhost"
    if (-not $env:CANVAS_PUBLIC_BASE_URL) { $env:CANVAS_PUBLIC_BASE_URL = "http://127.0.0.1:8080" }
    if (-not $env:CANVAS_PI_RUNTIME_DIR) { $env:CANVAS_PI_RUNTIME_DIR = $piDir }
    $env:CANVAS_FFMPEG_PATH = Join-Path $ffmpegDir "ffmpeg.exe"
    $env:GOCACHE = Join-Path $repoDir ".local\cache\go-build"
    $env:GOMODCACHE = Join-Path $repoDir ".local\cache\go-mod"
    Clear-SandboxEnv
    $proc = Start-Process -FilePath $serverBinary -WorkingDirectory $backendDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $logFile -RedirectStandardError $errFile
    $proc.WaitForExit()
}
elseif ($Mode -eq "web") {
    $webDir = Join-Path $repoDir "web"
    $logFile = Join-Path $logDir "yingce-web.log"
    $errFile = Join-Path $logDir "yingce-web.err.log"
    $env:VITE_API_PROXY_TARGET = "http://127.0.0.1:8080"
    $nodeExe = $null
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if ($nodeCmd) {
        $nodeExe = $nodeCmd.Source
    }
    if (-not $nodeExe) {
        throw "Required runtime was not found: node (Vite preview must run on Node, not Bun.)"
    }
    $viteJs = Join-Path $webDir "node_modules\vite\bin\vite.js"
    $proc = Start-Process -FilePath $nodeExe -ArgumentList @($viteJs, "preview", "--host", "127.0.0.1", "--strictPort", "--port", "3000") -WorkingDirectory $webDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $logFile -RedirectStandardError $errFile
    $proc.WaitForExit()
}
else {
    throw "unknown mode: $Mode"
}
