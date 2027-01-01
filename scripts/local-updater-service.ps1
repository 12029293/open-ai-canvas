# 本地在线更新器（local-updater）在重建完成后调用的服务拉起脚本。
# 调用约定：local-updater 固定传入 -Mode backend|web -RootDir <RootDir>，其余配置经环境变量继承。
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$RootDir
)

$ErrorActionPreference = "Stop"

$repoDir = $env:CANVAS_LOCAL_UPDATER_REPO_DIR
if (-not $repoDir) {
    if (Test-Path -LiteralPath (Join-Path $RootDir "backend")) { $repoDir = $RootDir }
    else { $repoDir = Join-Path $RootDir "open-ai-canvas" }
}

$logDir = Join-Path $repoDir ".local\logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$goCache = Join-Path $repoDir ".local\cache\go-build"
$goModCache = Join-Path $repoDir ".local\cache\go-mod"

if ($Mode -eq "backend") {
    $binary = Join-Path $repoDir ".local\yingce-server.exe"
    $backendDir = Join-Path $repoDir "backend"
    if (-not (Test-Path -LiteralPath $binary)) {
        # 兜底：首次未编译二进制时先构建
        $env:GOCACHE = $goCache
        $env:GOMODCACHE = $goModCache
        $env:CGO_ENABLED = "1"
        Push-Location $backendDir
        try {
            & go build -o $binary ./cmd/server
            if ($LASTEXITCODE -ne 0) { throw "后端二进制构建失败" }
        } finally {
            Pop-Location
        }
    }

    $dataDir = Join-Path $repoDir ".local\project-workbench-debug"
    $env:CANVAS_BACKEND_ADDR = "127.0.0.1:8080"
    $env:CANVAS_BACKEND_DATA_DIR = $dataDir
    $env:CANVAS_PI_RUNTIME_DIR = Join-Path $backendDir "agent-runtime\pi"
    if (-not $env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS) { $env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS = "127.0.0.1,localhost" }
    if (-not $env:CANVAS_PUBLIC_BASE_URL) { $env:CANVAS_PUBLIC_BASE_URL = "http://127.0.0.1:8080" }
    $env:GOCACHE = $goCache
    $env:GOMODCACHE = $goModCache

    $outLog = Join-Path $logDir "yingce-backend.log"
    $errLog = Join-Path $logDir "yingce-backend.err.log"
    $proc = Start-Process -FilePath $binary -WorkingDirectory $backendDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    $proc.WaitForExit()
}
elseif ($Mode -eq "web") {
    $webDir = Join-Path $repoDir "web"
    $viteJs = Join-Path $webDir "node_modules\vite\bin\vite.js"
    if (-not (Test-Path -LiteralPath $viteJs)) {
        $bun = (Get-Command bun -ErrorAction SilentlyContinue).Source
        if ($bun) {
            Push-Location $webDir
            try { & $bun install --frozen-lockfile } finally { Pop-Location }
        }
    }

    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
    $env:VITE_API_PROXY_TARGET = "http://127.0.0.1:8080"
    $outLog = Join-Path $logDir "yingce-web.log"
    $errLog = Join-Path $logDir "yingce-web.err.log"
    if ($nodeCmd -and (Test-Path -LiteralPath $viteJs)) {
        $proc = Start-Process -FilePath $nodeCmd.Source -ArgumentList @($viteJs, "preview", "--host", "127.0.0.1", "--strictPort", "--port", "3000") -WorkingDirectory $webDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    } else {
        $bunCmd = (Get-Command bun -ErrorAction SilentlyContinue).Source
        if (-not $bunCmd) { throw "未找到 node 或 bun，无法启动前端预览" }
        $proc = Start-Process -FilePath $bunCmd -ArgumentList @("x", "vite", "preview", "--host", "127.0.0.1", "--strictPort", "--port", "3000") -WorkingDirectory $webDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    }
    $proc.WaitForExit()
}
else {
    throw "unknown mode: $Mode"
}
