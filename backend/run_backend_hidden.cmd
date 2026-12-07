@echo off
cd /d D:\APP-WEB\web3D\backend
"D:\APP-WEB\web3D\.venv312\Scripts\python.exe" -m uvicorn app.main:app --host 0.0.0.0 --port 8000 >> "D:\APP-WEB\web3D\backend\restart.out" 2>> "D:\APP-WEB\web3D\backend\restart.err"
