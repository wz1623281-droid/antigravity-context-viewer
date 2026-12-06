@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

if not exist "%~dp0cli.js" (
  echo 错误: 请先完整解压 ZIP 压缩包后再运行 win64-setup.bat。
  pause
  exit /b 1
)

set "NODE_EXE="
set "ELECTRON_RUN_AS_NODE="

where node >nul 2>&1
if not errorlevel 1 set "NODE_EXE=node"

if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%APPDATA%\Antigravity\bin\agy-node.cmd" set "NODE_EXE=%APPDATA%\Antigravity\bin\agy-node.cmd"

if defined NODE_EXE goto :FOUND_NODE

if not exist "%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe" goto :CHECK_PF
set "NODE_EXE=%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe"
set "ELECTRON_RUN_AS_NODE=1"
goto :FOUND_NODE

:CHECK_PF
if not exist "%ProgramFiles%\Antigravity\Antigravity.exe" goto :CHECK_CODEX
set "NODE_EXE=%ProgramFiles%\Antigravity\Antigravity.exe"
set "ELECTRON_RUN_AS_NODE=1"
goto :FOUND_NODE

:CHECK_CODEX
for /d %%D in ("%LOCALAPPDATA%\OpenAI\Codex\runtimes\cua_node\*") do (
  if exist "%%~fD\bin\node.exe" set "NODE_EXE=%%~fD\bin\node.exe"
)
if defined NODE_EXE goto :FOUND_NODE

echo 错误: 未检测到 Node.js 或 Antigravity 客户端。
echo 请先安装 Antigravity 或 Node.js 后重试。
pause
exit /b 1

:FOUND_NODE
set "LIVE_ONLY=0"
echo %* | findstr /i "live-only" >nul && set "LIVE_ONLY=1"

if "%LIVE_ONLY%"=="1" (
  echo [1/4] 启用免改盘简体中文模式...
  call "%NODE_EXE%" cli.js chinese:enable --live
  if errorlevel 1 goto :STEP_FAIL

  echo [2/4] 启用免改盘常驻守护与开机自启...
  call "%NODE_EXE%" cli.js guard:enable --live-only
  if errorlevel 1 goto :STEP_FAIL
) else (
  echo [1/4] 注入插件与汉化补丁到 Antigravity 客户端...
  call "%NODE_EXE%" cli.js install %*
  if errorlevel 1 (
    echo.
    echo 提示: 若提示 app.asar 被占用，请先完全退出 Antigravity 桌面客户端后再双击重试。
    goto :STEP_FAIL
  )

  echo [2/4] 启用简体中文界面配置...
  call "%NODE_EXE%" cli.js chinese:enable
  if errorlevel 1 goto :STEP_FAIL

  echo [3/4] 启用宿主更新静默恢复守护与开机自启...
  call "%NODE_EXE%" cli.js guard:enable
  if errorlevel 1 goto :STEP_FAIL
)

echo [4/4] 注册每 6 小时自动检查并同步匹配汉化新版...
call "%NODE_EXE%" scripts\auto-upgrade.js schedule:enable
if errorlevel 1 (
  echo 提示: 计划任务注册未完成，可稍后以普通权限或管理员命令行运行:
  echo   "%NODE_EXE%" scripts\auto-upgrade.js schedule:enable
)

echo.
echo 当前状态核查:
call "%NODE_EXE%" cli.js status
echo.
echo 部署完成！请重新打开 Antigravity 即可生效。
pause
exit /b 0

:STEP_FAIL
echo.
echo 部署未完成，退出码: %errorlevel%
pause
exit /b %errorlevel%
