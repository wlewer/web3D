# 验证端口清理逻辑（与 bat 中的一致）
# 显式设置控制台输出编码为 UTF-8,否则中文 "释放端口" 在 chcp 65001 下仍会乱码
param([int]$Port = 8000)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
    $i = 0
    do {
        $conns = Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue
        if ($conns) {
            $conns | ForEach-Object {
                try {
                    Stop-Process -Id $_.OwningProcess -Force -ErrorAction Stop
                    Write-Host "释放端口 $Port : 杀掉 PID $($_.OwningProcess)"
                } catch {}
            }
            Start-Sleep -Milliseconds 800
            $i++
        }
    } while ($conns -and $i -lt 3)
} catch {}
Write-Host "--- 清理结束 ---"