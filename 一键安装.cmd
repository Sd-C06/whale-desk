@echo off
chcp 65001 >nul
setlocal
echo ========================================================
echo   WhaleDesk - DeepSeek Harness 一键安装向导
echo ========================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Mode portable -InstallWallpaper
if errorlevel 1 (
    echo.
    echo [安装未完成] 请检查上方提示，或将本目录交给 DeepSeek Harness Agent 按 AGENT_SETUP.md 协助排错。
    pause
    exit /b 1
)
echo.
pause
