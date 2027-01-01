[CmdletBinding()]
param(
    # 额外放行的内网/本机网关主机名（不含协议和端口），例如 -AllowPrivateHosts 192.168.1.20,gateway.internal
    [string[]]$AllowPrivateHosts = @(),
    # 可信内网部署下允许后端访问全部私网地址（默认 false，仅放行回环与指定主机）
    [switch]$AllowAllPrivateUpstreams
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "windows-proxy.ps1")
Import-CanvasWindowsProxy

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$backendDir = Join-Path $repoRoot "backend"
$piDir = Join-Path $backendDir "agent-runtime\pi"
$webDir = Join-Path $repoRoot "web"
$dataDir = Join-Path $repoRoot ".local\project-workbench-debug"
$goBuildCache = Join-Path $repoRoot ".local\cache\go-build"
$goModuleCache = Join-Path $repoRoot ".local\cache\go-mod"

# 1. 加载仓库根目录 .env（若存在），让私网白名单等配置对源码运行生效
$dotEnvPath = Join-Path $repoRoot ".env"
if (Test-Path -LiteralPath $dotEnvPath) {
    foreach ($rawLine in Get-Content -LiteralPath $dotEnvPath -Encoding UTF8) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        if ($line.StartsWith("export ")) { $line = $line.Substring(7).Trim() }
        $eq = $line.IndexOf("=")
        if ($eq -lt 1) { continue }
        $key = $line.Substring(0, $eq).Trim()
        $val = $line.Substring($eq + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        if ($key -match '^[A-Za-z_][A-Za-z0-9_]*$') {
            Set-Item -Path "Env:$key" -Value $val
        }
    }
}

# 2. 基础运行时检查（Agent 运行时需要 Node.js）
foreach ($commandName in @("go", "bun")) {
    if (-not (Get-Command $commandName -ErrorAction SilentlyContinue)) {
        throw "未找到 $commandName，请先安装项目要求的运行时并加入 PATH。"
    }
}
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
if (-not $nodeCmd) {
    throw "未找到 Node.js。画布 Agent 依赖 Node.js >= 22.19.0 运行，请先安装 Node.js LTS 并加入 PATH 后重试。"
}
$nodeVersionText = (& $nodeCmd.Source -v) -replace '^v', ''
$nodeParts = $nodeVersionText.Split(".")
$nodeMajor = [int]$nodeParts[0]
$nodeMinor = [int]$nodeParts[1]
if ($nodeMajor -lt 22 -or ($nodeMajor -eq 22 -and $nodeMinor -lt 19)) {
    Write-Host "警告：当前 Node.js 版本为 v$nodeVersionText，Agent 运行时要求 >= 22.19.0，若 Agent 启动失败请升级 Node.js。" -ForegroundColor Yellow
}

foreach ($directory in @($dataDir, $goBuildCache, $goModuleCache)) {
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
}

# 3. 前端依赖
$viteBinary = Join-Path $webDir "node_modules\.bin\vite"
if (-not (Test-Path -LiteralPath $viteBinary)) {
    Write-Host "web/node_modules 不存在，正在执行 bun install --frozen-lockfile..." -ForegroundColor Yellow
    Push-Location $webDir
    try {
        & bun install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) {
            throw "bun install 失败，无法启动前端。"
        }
    } finally {
        Pop-Location
    }
}

# 4. Agent 运行时（Pi）依赖：node_modules 不随 Git 分发，首次启动必须自动安装
$piPackageJson = Join-Path $piDir "package.json"
if (Test-Path -LiteralPath $piPackageJson) {
    $piMarker = Join-Path $piDir "node_modules\@earendil-works\pi-ai"
    if (-not (Test-Path -LiteralPath $piMarker)) {
        Write-Host "backend/agent-runtime/pi/node_modules 不存在，正在安装 Agent 运行时依赖（首次约需 1-3 分钟）..." -ForegroundColor Yellow
        $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
        Push-Location $piDir
        try {
            if ($npmCmd) {
                if (Test-Path -LiteralPath (Join-Path $piDir "package-lock.json")) {
                    & $npmCmd.Source ci --no-audit --no-fund
                    if ($LASTEXITCODE -ne 0) {
                        Write-Host "npm ci 未成功，改用 npm install 重试..." -ForegroundColor Yellow
                        & $npmCmd.Source install --no-audit --no-fund
                    }
                } else {
                    & $npmCmd.Source install --no-audit --no-fund
                }
                if ($LASTEXITCODE -ne 0) {
                    throw "Agent 运行时依赖安装失败（npm exit $LASTEXITCODE）。请检查网络后手动执行：cd backend/agent-runtime/pi; npm install"
                }
            } else {
                & bun install
                if ($LASTEXITCODE -ne 0) {
                    throw "未找到 npm 且 bun install 失败，请安装 Node.js 自带的 npm 后重试。"
                }
            }
        } finally {
            Pop-Location
        }
    }
}

# 5. 出网白名单与运行时目录环境变量
$privateHostSet = @{}
$mergedPrivateHosts = New-Object System.Collections.Generic.List[string]
$addPrivateHost = {
    param([string]$rawHost)
    $h = $rawHost.Trim().ToLowerInvariant()
    if (-not $h -or $h.Contains("://")) { return }
    if (-not $privateHostSet.ContainsKey($h)) {
        $privateHostSet[$h] = $true
        $mergedPrivateHosts.Add($h)
    }
}
foreach ($h in @("127.0.0.1", "localhost")) { & $addPrivateHost $h }
if ($env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS) {
    foreach ($h in $env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS.Split(",")) { & $addPrivateHost $h }
}
foreach ($group in $AllowPrivateHosts) {
    if (-not $group) { continue }
    foreach ($h in $group.Split(",")) { & $addPrivateHost $h }
}
$privateHostsJoined = $mergedPrivateHosts -join ","

if ($AllowAllPrivateUpstreams) { $env:CANVAS_ALLOW_PRIVATE_UPSTREAMS = "true" }
if (-not $env:CANVAS_PUBLIC_BASE_URL) { $env:CANVAS_PUBLIC_BASE_URL = "http://127.0.0.1:8080" }
$publicBaseUrl = $env:CANVAS_PUBLIC_BASE_URL
$allowAllPrivate = $env:CANVAS_ALLOW_PRIVATE_UPSTREAMS

# 6. 自动编译并启动本地在线更新器（让系统更新页面支持本地便携在线更新，而不是 Host Updater unsupported）
$updaterEnabled = $false
$updaterToken = ""
$updaterSocket = ""
try {
    $updaterWorkDir = Join-Path $repoRoot ".local\updater"
    New-Item -ItemType Directory -Force -Path $updaterWorkDir | Out-Null
    $tokenFile = Join-Path $updaterWorkDir "token"
    if (-not (Test-Path -LiteralPath $tokenFile)) {
        $bytes = New-Object byte[] 32
        [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        $tokenHex = -join ($bytes | ForEach-Object { $_.ToString("x2") })
        [System.IO.File]::WriteAllText($tokenFile, $tokenHex)
    }
    $updaterToken = ([System.IO.File]::ReadAllText($tokenFile)).Trim()
    $updaterSocket = Join-Path $updaterWorkDir "updater.sock"
    if ($updaterSocket.Length -gt 95) {
        $updaterSocket = Join-Path $env:TEMP ("yc-updater-" + [Math]::Abs($repoRoot.GetHashCode()).ToString() + ".sock")
    }
    $updaterExe = Join-Path $updaterWorkDir "local-updater.exe"
    $updaterSources = @(
        (Join-Path $backendDir "cmd\local-updater\main.go"),
        (Join-Path $backendDir "internal\localupdater\manager.go"),
        (Join-Path $backendDir "internal\localupdater\helpers.go")
    )
    $needBuild = -not (Test-Path -LiteralPath $updaterExe)
    if (-not $needBuild) {
        $binTime = (Get-Item -LiteralPath $updaterExe).LastWriteTimeUtc
        foreach ($src in $updaterSources) {
            if ((Test-Path -LiteralPath $src) -and (Get-Item -LiteralPath $src).LastWriteTimeUtc -gt $binTime) { $needBuild = $true }
        }
    }
    if ($needBuild) {
        Write-Host "正在编译本地更新器 local-updater.exe..." -ForegroundColor Yellow
        Push-Location $backendDir
        try {
            & go build -o $updaterExe ./cmd/local-updater
            if ($LASTEXITCODE -ne 0) { throw "local-updater 编译失败" }
        } finally {
            Pop-Location
        }
    }

    $runningUpdater = Get-CimInstance Win32_Process -Filter "Name='local-updater.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -ieq $updaterExe } | Select-Object -First 1
    if (-not $runningUpdater) {
        if (Test-Path -LiteralPath $updaterSocket) { Remove-Item -LiteralPath $updaterSocket -Force -ErrorAction SilentlyContinue }
        $env:CANVAS_LOCAL_UPDATER_ROOT = $updaterWorkDir
        $env:CANVAS_LOCAL_UPDATER_REPO_DIR = $repoRoot
        $env:CANVAS_LOCAL_UPDATER_LAUNCHER = Join-Path $repoRoot "scripts\local-updater-service.ps1"
        $env:CANVAS_UPDATER_TOKEN = $updaterToken
        $env:CANVAS_UPDATER_SOCKET = $updaterSocket
        $upOut = Join-Path $updaterWorkDir "updater.log"
        $upErr = Join-Path $updaterWorkDir "updater.err.log"
        Start-Process -FilePath $updaterExe -WorkingDirectory $updaterWorkDir -WindowStyle Hidden -RedirectStandardOutput $upOut -RedirectStandardError $upErr | Out-Null
        $upDeadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $upDeadline) {
            if (Test-Path -LiteralPath $updaterSocket) { break }
            Start-Sleep -Milliseconds 400
        }
    }
    if (Test-Path -LiteralPath $updaterSocket) {
        $updaterEnabled = $true
        Write-Host "本地在线更新器已连接：$updaterSocket" -ForegroundColor Green
    }
} catch {
    Write-Host "本地在线更新器启动失败：$_（将继续启动画布，但系统更新页不可用）" -ForegroundColor Yellow
}

foreach ($port in @(3000, 8080)) {
    try {
        $inUse = $null -ne (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -First 1)
    } catch { $inUse = $false }
    if ($inUse) {
        throw "端口 $port 已被占用，请先关闭占用进程后重试。"
    }
}

$powerShellPath = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $powerShellPath) {
    $powerShellPath = (Get-Command powershell.exe -ErrorAction SilentlyContinue).Source
}
if (-not $powerShellPath) {
    throw "未找到 PowerShell，无法打开前后端独立窗口。"
}

function ConvertTo-PowerShellLiteral([string]$Value) {
    return "'" + $Value.Replace("'", "''") + "'"
}

$backendDirLiteral = ConvertTo-PowerShellLiteral $backendDir
$webDirLiteral = ConvertTo-PowerShellLiteral $webDir
$dataDirLiteral = ConvertTo-PowerShellLiteral $dataDir
$piDirLiteral = ConvertTo-PowerShellLiteral $piDir
$privateHostsLiteral = ConvertTo-PowerShellLiteral $privateHostsJoined
$publicBaseUrlLiteral = ConvertTo-PowerShellLiteral $publicBaseUrl
$allowAllLiteral = ConvertTo-PowerShellLiteral $allowAllPrivate
$updaterTokenLiteral = ConvertTo-PowerShellLiteral $updaterToken
$updaterSocketLiteral = ConvertTo-PowerShellLiteral $updaterSocket

$backendCommand = @"
`$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $backendDirLiteral
`$env:CANVAS_BACKEND_ADDR = '127.0.0.1:8080'
`$env:CANVAS_BACKEND_DATA_DIR = $dataDirLiteral
if ($updaterEnabled) {
    `$env:CANVAS_UPDATER_TOKEN = $updaterTokenLiteral
    `$env:CANVAS_UPDATER_SOCKET = $updaterSocketLiteral
}
`$env:CANVAS_PI_RUNTIME_DIR = $piDirLiteral
`$env:CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS = $privateHostsLiteral
`$env:CANVAS_PUBLIC_BASE_URL = $publicBaseUrlLiteral
if ('$allowAllLiteral' -ne '') { `$env:CANVAS_ALLOW_PRIVATE_UPSTREAMS = '$allowAllLiteral' }
`$env:GOCACHE = $(ConvertTo-PowerShellLiteral $goBuildCache)
`$env:GOMODCACHE = $(ConvertTo-PowerShellLiteral $goModuleCache)
`$env:GOPROXY = 'https://goproxy.cn,direct'
Write-Host '影策后端：http://127.0.0.1:8080' -ForegroundColor Cyan
go run ./cmd/server
"@

$webCommand = @"
`$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $webDirLiteral
`$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:8080'
Write-Host '影策前端：http://localhost:3000' -ForegroundColor Cyan
bun run dev
"@

$backendProcess = Start-Process -FilePath $powerShellPath -WindowStyle Normal -WorkingDirectory $backendDir -PassThru -ArgumentList @("-NoLogo", "-NoExit", "-NoProfile", "-Command", $backendCommand)
$webProcess = Start-Process -FilePath $powerShellPath -WindowStyle Normal -WorkingDirectory $webDir -PassThru -ArgumentList @("-NoLogo", "-NoExit", "-NoProfile", "-Command", $webCommand)

Write-Host "已打开前后端开发窗口。" -ForegroundColor Green
Write-Host "后端窗口 PID: $($backendProcess.Id)；前端窗口 PID: $($webProcess.Id)"
Write-Host "本机回环网关已加入出网白名单：$privateHostsJoined" -ForegroundColor DarkGray
Write-Host "访问 http://localhost:3000；分别在两个窗口按 Ctrl+C 停止服务。"
