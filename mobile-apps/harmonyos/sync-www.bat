@echo off
REM 把共享 H5（capacitor-app/www）同步到鸿蒙 rawfile，供 LocalHttpServer 以 http://localhost 提供
setlocal
cd /d "%~dp0"
set SRC=..\capacitor-app\www
set DST=entry\src\main\resources\rawfile\www

if not exist "%DST%" mkdir "%DST%"
xcopy "%SRC%" "%DST%" /E /Y /I > nul
echo [sync-www] 已同步 H5 -> rawfile/www
endlocal
