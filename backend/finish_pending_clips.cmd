@echo off
echo started %date% %time% >> "D:\APP-WEB\web3D\backend\logs\finish_pending_clips.log"
cd /d "D:\APP-WEB\web3D"
"D:\APP-WEB\web3D\.venv312\Scripts\python.exe" "D:\APP-WEB\web3D\scripts\finish_pending_clips.py" >> "D:\APP-WEB\web3D\backend\logs\finish_pending_clips.log" 2>&1
echo finished rc=%errorlevel% >> "D:\APP-WEB\web3D\backend\logs\finish_pending_clips.log"
