@echo off
chcp 936 >nul
setlocal
echo ============================================================
echo  解除「来自 Internet」锁定（消除启动时的"无法验证发布者"弹框）
echo ============================================================
echo   原因：Windows 会给下载/解压得到的文件打 Zone.Identifier 标记，
echo         双击 .bat 时就会弹"打开文件 - 安全警告"。本脚本清除该标记。
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\ops\unblock-delivery.ps1" -Root "%~dp0."
echo.
echo [完成] 已解除脚本文件的锁定。
echo        之后双击 启动本地开发.bat / 停止系统.bat 将不再弹出安全警告。
echo.
echo [备选] 若仍有弹框：右键分发的 ZIP → 属性 → 勾选「解除锁定」→ 确定 → 再解压
echo        （一次搞定，解压出来的所有文件都不带标记）。
pause
endlocal
