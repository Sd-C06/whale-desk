@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
if not defined DSH_DESKTOP_INSTALL (
    for %%D in (
        "D:\Agent\DSH Desktop"
        "%LOCALAPPDATA%\Programs\DeepSeek Harness"
        "%LOCALAPPDATA%\Programs\DSH Desktop"
        "%LOCALAPPDATA%\DeepSeek Harness"
        "%ProgramFiles%\DeepSeek Harness"
        "%ProgramFiles%\DSH Desktop"
    ) do (
        if not defined DSH_DESKTOP_INSTALL if exist "%%~D\DeepSeek Harness.exe" set "DSH_DESKTOP_INSTALL=%%~D"
    )
)
if not defined DSH_DESKTOP_INSTALL (
    echo DeepSeek Harness Desktop not found. Set DSH_DESKTOP_INSTALL to the installation directory.
    pause
    exit /b 1
)
set "DESKTOP_EXE=%DSH_DESKTOP_INSTALL%\DeepSeek Harness.exe"
if not exist "%DESKTOP_EXE%" (
    echo DSH Desktop not found at "%DESKTOP_EXE%". Set DSH_DESKTOP_INSTALL to the installation directory.
    pause
    exit /b 1
)
start "" "%DESKTOP_EXE%"
