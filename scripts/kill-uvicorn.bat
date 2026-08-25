@echo off
REM ============================================================
REM Web3D: kill old backend process on port 8000
REM Logic lives in kill-uvicorn.ps1 (precise by port, avoids bat escaping hell)
REM Usage: scripts\kill-uvicorn.bat   (run in cmd / double-click)
REM ============================================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0kill-uvicorn.ps1"
