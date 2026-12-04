@echo off
cd /d "D:\APP-WEB\web3D"
"D:\APP-WEB\web3D\.venv312\Scripts\python.exe" "D:\APP-WEB\web3D\scripts\check_training_bindings.py" --quiet >> "D:\APP-WEB\web3D\models\opensplat\_audit\training_rounds\scheduler.log" 2>&1
