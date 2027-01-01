# Windows 便携版启动脚本（本地编译 + 本地在线更新器）

本目录是 `D:\影策` 便携部署实际使用的启动脚本副本（不含任何密钥、Token 或本地数据），支持两种摆放方式：

## 方式一：放在仓库 `scripts/portable/` 内直接运行

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\portable\start-yingce-portable.ps1
# 或双击本目录的「启动影策.cmd」
```

停止服务：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\portable\stop-yingce.ps1
```

## 方式二：组装成便携包目录（与脚本自动识别兼容）

```text
D:\影策\
├─ start-yingce-portable.ps1      # 从本目录复制这 4 个文件到根目录
├─ start-yingce-hidden.ps1
├─ stop-yingce.ps1
├─ 启动影策.cmd
├─ open-ai-canvas\                # 本仓库源码
└─ .runtime\                      # 便携工具链（不入 Git，自行放入或改用系统 PATH）
   ├─ go\bin\
   ├─ bun\
   ├─ gcc\w64devkit\bin\
   ├─ ffmpeg\ffmpeg.exe
   └─ updater\                    # 自动编译 local-updater.exe 并生成随机 token
```

## 行为说明

- 首次自动编译后端 `.local/yingce-server.exe`（`CGO_ENABLED=1`）与 `.runtime/updater/local-updater.exe`；
- 首次自动安装 `backend/agent-runtime/pi` 依赖并构建前端 `web/dist`；
- 默认放行 `127.0.0.1,localhost` 本机网关，可通过环境变量 `CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS` 追加内网网关 IP；
- 后台隐藏运行后端（`127.0.0.1:8080`）与 Vite 预览（`127.0.0.1:3000`），日志写入 `.logs/`；
- 本地在线更新器通过 Unix Socket + 随机 token 与后端连接，升级完成后自动调用本目录的 `start-yingce-hidden.ps1` 拉起新服务。

> 注意：Git 仓库源码（包括本地提交的定制功能）不会随上游官方 Release 自动包含；在线更新默认拉取官方仓库 Release。
