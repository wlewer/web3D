@echo off
REM 生成占位图标（1x1 PNG）。正式发布前请替换为正式图标（1024x1024 app icon / 48x48 start icon）
setlocal
cd /d "%~dp0"
set MEDIA=AppScope\resources\base\media
if not exist "%MEDIA%" mkdir "%MEDIA%"

set B64=iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==

echo %B64% > "%MEDIA%\icon.png.b64"
certutil -decode "%MEDIA%\icon.png.b64" "%MEDIA%\icon.png" > nul

echo %B64% > "%MEDIA%\startIcon.png.b64"
certutil -decode "%MEDIA%\startIcon.png.b64" "%MEDIA%\startIcon.png" > nul

del "%MEDIA%\icon.png.b64" "%MEDIA%\startIcon.png.b64" > nul
echo [gen-assets] 图标已生成（占位 1x1，请替换为正式图标）
endlocal
