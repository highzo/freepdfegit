@echo off
chcp 65001 >nul
cd /d "%~dp0"

rem 优先用 Electron 桌面版（有自己的窗口，体验最好）
if exist "node_modules\electron\dist\electron.exe" (
  start "" "node_modules\electron\dist\electron.exe" .
  exit /b
)

rem 其次用打包好的绿色版
for %%f in ("release\freepdfegit-*-win-x64.exe") do (
  if exist "%%f" (
    start "" "%%f"
    exit /b
  )
)

rem 最后退回浏览器模式：起本地服务再开默认浏览器
where node >nul 2>nul
if errorlevel 1 (
  echo 没有找到 Node.js，也没找到打包好的 exe。
  echo 请直接双击 release 目录里的 freepdfegit-*-win-x64.exe
  pause
  exit /b
)
start "" http://127.0.0.1:8899/
node server.js --no-browser
