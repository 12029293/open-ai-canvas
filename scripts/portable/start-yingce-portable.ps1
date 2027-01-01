[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

# 支持两种目录布局：
# 1) 便携包布局：脚本与 open-ai-canvas 目录同级（如 D:\影策\start-yingce-portable.ps1）
# 2) 仓库内布局：脚本位于 <repo>/scripts/portable/ 下，仓库目录名任意（如 open-ai-canvas-main）
$scriptDir = $PSScriptRoot
if (Test-Path -LiteralPath (Join-Path $scriptDir "open-ai-canvas\backend")) {
    $baseDir = $scriptDir
    $repoDir = Join-Path $baseDir "open-ai-canvas"
} else {
    $repoDir = (Resolve-Path (Join-Path $scriptDir "..\..")).Path
    $baseDir = Split-Path $repoDir -Parent
}

$runtimeDir = Join-Path $baseDir ".runtime"
$backendDir = Join-Path $repoDir "backend"
$piDir = Join-Path $backendDir "agent-runtime\pi"
$webDir = Join-Path $repoDir "web"
$dataDir = Join-Path $repoDir ".local\project-workbench-debug"
$goBuildCache = Join-Path $repoDir ".local\cache\go-build"
$goModuleCache = Join-Path $repoDir ".local\cache\go-mod"
$ffmpegDir = Join-Path $runtimeDir "ffmpeg"
$updaterDir = Join-Path $runtimeDir "updater"
$updaterBinary = Join-Path $updaterDir "local-updater.exe"
$updaterTokenFile = Join-Path $updaterDir "token"
$updaterSocket = Join-Path $updaterDir "updater.sock"
New-Item -ItemType Directory -Force -Path $updaterDir | Out-Null

if (Test-Path -LiteralPath (Join-Path $ffmpegDir "ffmpeg.exe")) {
    $env:PATH = $ffmpegDir + ";" + $env:PATH
}
$env:PATH = (Join-Path $runtimeDir "gcc\w64devkit\bin") + ";" + (Join-Path $runtimeDir "bun") + ";" + (Join-Path $runtimeDir "go\bin") + ";" + $env:PATH
$env:CGO_ENABLED = "1"
$env:BUN_INSTALL_CACHE_DIR = Join-Path $repoDir ".local\cache\bun"

# 加载根目录 .env（可选）
$dotEnvPath = Join-Path $repoDir ".env"
if (Test-Path -LiteralPath $dotEnvPath) {
    foreach ($rawLine in Get-Content -LiteralPath $dotEnvPath -Encoding UTF8) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        $eq = $line.IndexOf("=")
        if ($eq -lt 1) { continue }
        $key = $line.Substring(0, $eq).Trim()
        $val = $line.Substring($eq + 1).Trim().Trim('"').Trim("'")
        if ($key -match '^[A-Za-z_][A-Za-z0-9_]*$') {
            Set-Item -Path "Env:$key" -Value $val
        }
    }
}

if (-not (Test-Path -LiteralPath $updaterTokenFile)) {
    $tokenBytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($tokenBytes)
    $tokenHex = -join ($tokenBytes | ForEach-Object { $_.ToString("x2") })
    [System.IO.File]::WriteAllText($updaterTokenFile, $tokenHex)
}
$env:CANVAS_UPDATER_TOKEN = [System.IO.File]::ReadAllText($updaterTokenFile).Trim()
$env:CANVAS_UPDATER_SOCKET = $updaterSocket
$env:CANVAS_LOCAL_UPDATER_ROOT = $baseDir
$env:CANVAS_LOCAL_UPDATER_REPO_DIR = $repoDir
$env:CANVAS_LOCAL_UPDATER_LAUNCHER = Join-Path $scriptDir "start-yingce-hidden.ps1"
$env:CANVAS_LOCAL_UPDATER_STOP_SCRIPT = Join-Path $scriptDir "stop-yingce.ps1"
if (-not $env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS) { $env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS = "127.0.0.1,localhost" }
if (-not $env:CANVAS_PUBLIC_BASE_URL) { $env:CANVAS_PUBLIC_BASE_URL = "http://127.0.0.1:8080" }
$env:CANVAS_PI_RUNTIME_DIR = $piDir

$updaterSources = @(
    (Join-Path $backendDir "cmd\local-updater\main.go"),
    (Join-Path $backendDir "internal\localupdater\manager.go"),
    (Join-Path $backendDir "internal\localupdater\helpers.go"),
    (Join-Path $backendDir "internal\hostupdate\server.go")
)
$needsUpdaterBuild = -not (Test-Path -LiteralPath $updaterBinary)
if (-not $needsUpdaterBuild) {
    $binaryTime = (Get-Item -LiteralPath $updaterBinary).LastWriteTimeUtc
    foreach ($source in $updaterSources) {
        if ((Test-Path -LiteralPath $source) -and (Get-Item -LiteralPath $source).LastWriteTimeUtc -gt $binaryTime) {
            $needsUpdaterBuild = $true
            break
        }
    }
}
if ($needsUpdaterBuild) {
    Push-Location $backendDir
    try {
        $env:GOCACHE = $goBuildCache
        $env:GOMODCACHE = $goModuleCache
        & go build -o $updaterBinary ./cmd/local-updater
        if ($LASTEXITCODE -ne 0) {
            throw "Local updater build failed."
        }
    } finally {
        Pop-Location
    }
}

if (Test-Path -LiteralPath $updaterSocket) {
    $updaterProc = Get-CimInstance Win32_Process -Filter "Name='local-updater.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -ieq $updaterBinary } | Select-Object -First 1
    if (-not $updaterProc) {
        Remove-Item -LiteralPath $updaterSocket -Force -ErrorAction SilentlyContinue
    }
}

foreach ($commandName in @("go", "bun")) {
    if (-not (Get-Command $commandName -ErrorAction SilentlyContinue)) {
        throw "Required runtime was not found: $commandName (请确认已安装或将便携运行时放入 $runtimeDir)"
    }
}

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
if (-not $nodeCmd) {
    throw "未找到 Node.js：画布 Agent 运行时需要 Node.js >= 22.19.0，请安装并加入 PATH。"
}

# Agent 运行时（Pi）依赖不入库，首次自动安装
$piMarker = Join-Path $piDir "node_modules\@earendil-works\pi-ai"
if ((Test-Path -LiteralPath (Join-Path $piDir "package.json")) -and -not (Test-Path -LiteralPath $piMarker)) {
    Write-Host "Installing agent runtime dependencies (backend/agent-runtime/pi)..." -ForegroundColor Yellow
    $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
    Push-Location $piDir
    try {
        if ($npmCmd) {
            if (Test-Path -LiteralPath (Join-Path $piDir "package-lock.json")) {
                & $npmCmd.Source ci --no-audit --no-fund
                if ($LASTEXITCODE -ne 0) { & $npmCmd.Source install --no-audit --no-fund }
            } else {
                & $npmCmd.Source install --no-audit --no-fund
            }
        } else {
            & bun install
        }
        if ($LASTEXITCODE -ne 0) { throw "Agent runtime dependency install failed." }
    } finally {
        Pop-Location
    }
}

foreach ($directory in @($dataDir, $goBuildCache, $goModuleCache, $env:BUN_INSTALL_CACHE_DIR)) {
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
}

$serverBinary = Join-Path $repoDir ".local\yingce-server.exe"
if (-not (Test-Path -LiteralPath $serverBinary)) {
    Push-Location $backendDir
    try {
        $env:GOCACHE = $goBuildCache
        $env:GOMODCACHE = $goModuleCache
        & go build -o $serverBinary ./cmd/server
        if ($LASTEXITCODE -ne 0) {
            throw "Backend build failed."
        }
    } finally {
        Pop-Location
    }
}

$viteEntry = Join-Path $webDir "node_modules\vite\bin\vite.js"
$webIndex = Join-Path $webDir "dist\index.html"
if (-not (Test-Path -LiteralPath $viteEntry) -or -not (Test-Path -LiteralPath $webIndex)) {
    Write-Host "Installing web dependencies..." -ForegroundColor Yellow
    Push-Location $webDir
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $webDir "node_modules\.bin\vite.exe"))) {
            & bun install --frozen-lockfile
            if ($LASTEXITCODE -ne 0) {
                throw "bun install failed."
            }
        }
        Write-Host "Building web production bundle..." -ForegroundColor Yellow
        & "$webDir\node_modules\.bin\vite.exe" build
        if ($LASTEXITCODE -ne 0) {
            throw "Web build failed."
        }
    } finally {
        Pop-Location
    }
}

function Test-ListeningPort([int]$Port) {
    try {
        return $null -ne (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1)
    } catch {
        return $false
    }
}

function Test-YingceServiceReady([int]$Port) {
    try {
        $path = if ($Port -eq 8080) { "/api/health/ready" } else { "/" }
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port$path" -UseBasicParsing -TimeoutSec 2
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

$powerShellPath = (Get-Command powershell.exe -ErrorAction Stop).Source
$logDir = Join-Path $baseDir ".logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$hiddenLauncher = Join-Path $scriptDir "start-yingce-hidden.ps1"

function Start-UpdaterIfNeeded {
    $running = Get-CimInstance Win32_Process -Filter "Name='local-updater.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -ieq $updaterBinary } | Select-Object -First 1
    if ($running -and (Test-Path -LiteralPath $updaterSocket)) {
        return
    }
    if ($running) {
        Stop-Process -Id $running.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $updaterSocket) {
        Remove-Item -LiteralPath $updaterSocket -Force -ErrorAction SilentlyContinue
    }
    $updaterLauncher = Start-Process -FilePath $powerShellPath -WindowStyle Hidden -WorkingDirectory $updaterDir -ArgumentList @("-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "`"$hiddenLauncher`"", "-Mode", "updater", "-RootDir", "`"$baseDir`"") -PassThru
    for ($i = 0; $i -lt 20; $i++) {
        if (Test-Path -LiteralPath $updaterSocket) { break }
        Start-Sleep -Milliseconds 250
    }
    Write-Host "Local updater starting (launcher pid=$($updaterLauncher.Id), socket=$((Test-Path -LiteralPath $updaterSocket)))..." -ForegroundColor Green
}

Start-UpdaterIfNeeded

$alreadyBackend = Test-YingceServiceReady 8080
$alreadyWeb = Test-YingceServiceReady 3000

if ($alreadyBackend -and $alreadyWeb) {
    Write-Host "Yingce is already running. Opening http://localhost:3000/ ..." -ForegroundColor Green
    Start-Process "http://localhost:3000/"
    return
}

foreach ($port in @(3000, 8080)) {
    if (Test-ListeningPort $port) {
        $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        $ownerId = if ($conn) { $conn.OwningProcess } else { 0 }
        $procInfo = if ($ownerId) { Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" -ErrorAction SilentlyContinue } else { $null }
        $cmdLine = if ($procInfo) { [string]$procInfo.CommandLine } else { "" }
        $ownerName = if ($procInfo) { [string]$procInfo.Name } else { "" }
        $isYingceOwned = ($ownerName -in @("node.exe", "bun.exe") -and $cmdLine -match "open-ai-canvas|yingce|vite") -or ($ownerName -eq "yingce-server.exe")
        if ($isYingceOwned) {
            Write-Host "Cleaning up stale Yingce process on port $port (pid=$ownerId)..." -ForegroundColor Yellow
            try { Stop-Process -Id $ownerId -Force -ErrorAction Stop; Start-Sleep -Milliseconds 600 } catch {}
            if (Test-ListeningPort $port) {
                throw "Port $port is still in use by pid=$ownerId (could not be stopped)."
            }
        } else {
            throw "Port $port is already in use by another program (pid=$ownerId, name=$ownerName)."
        }
    }
}

Start-Process -FilePath $powerShellPath -WindowStyle Hidden -WorkingDirectory $backendDir -ArgumentList @("-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "`"$hiddenLauncher`"", "-Mode", "backend", "-RootDir", "`"$baseDir`"")
Start-Process -FilePath $powerShellPath -WindowStyle Hidden -WorkingDirectory $webDir -ArgumentList @("-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", "`"$hiddenLauncher`"", "-Mode", "web", "-RootDir", "`"$baseDir`"")

Write-Host "Yingce is starting." -ForegroundColor Green
Write-Host "Open http://localhost:3000 after both services finish startup."
Write-Host "Service logs: $logDir"
$ready = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $webUp = $false
    $backendUp = $false
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:3000/" -UseBasicParsing -TimeoutSec 2
        $webUp = $response.StatusCode -eq 200
    } catch {
        $webUp = $false
    }
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:8080/api/health/ready" -UseBasicParsing -TimeoutSec 2
        $backendUp = $response.StatusCode -eq 200
    } catch {
        $backendUp = $false
    }
    if ($webUp -and $backendUp) {
        $ready = $true
        break
    }
    Start-Sleep -Milliseconds 500
}
if ($ready) {
    Start-Process "http://localhost:3000/"
} else {
    Write-Warning "Services are still starting. Check the logs under $logDir and then open http://localhost:3000/."
}
