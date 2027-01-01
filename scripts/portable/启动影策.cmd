@echo off
chcp 65001 >nul
pushd "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-yingce-portable.ps1"
if errorlevel 1 pause
popd
