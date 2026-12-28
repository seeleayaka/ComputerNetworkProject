@echo off
chcp 65001 >nul
setlocal
pushd "%~dp0" || exit /b 1
where.exe node.exe >nul 2>&1
if errorlevel 1 goto missing
node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 goto missing
node.exe server.cjs --open
if errorlevel 1 goto failed
popd
exit /b 0

:missing
echo 请安装 Node.js 22 或更高版本，再重新打开本文件。
:failed
popd
pause
exit /b 1
