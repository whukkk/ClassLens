@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0\.."

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js。请先安装 Node.js 22.5 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [班镜] 首次运行，正在安装服务端依赖...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络环境。
    pause
    exit /b 1
  )
)

echo [班镜] 正在初始化 SQLite 数据库...
node server/db/init.js
if errorlevel 1 (
  echo [错误] 数据库初始化失败。
  pause
  exit /b 1
)

if "%PORT%"=="" set PORT=3210
echo [班镜] 正在启动服务：http://127.0.0.1:%PORT%
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:%PORT%"
node server/index.js
pause
