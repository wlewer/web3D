# 端口清理（按 socket 状态精准处理）
#
# 2026-09-26 重写：旧版 Get-NetTCPConnection -LocalPort $Port 拿到的是**全部状态**的连接，
# 含 TIME_WAIT / CLOSE_WAIT —— 这些 socket 已无关联进程，Stop-Process 必然抛错并被
# catch{} 静默吞掉，循环空转 3 次后脚本照样打印「清理结束」，端口却仍处于 TIME_WAIT。
# Windows 上 TIME_WAIT 仍占用本地端口且 asyncio/uvicorn 在 Windows 不支持 SO_REUSEPORT，
# bind 即 winerror 10048 —— 这正是「后端日志出现 Application startup complete 之后
# 才报 bind 失败、脚本却提示『启动超时』」的根因。
#
# 新语义：
#   - LISTENING      → 真进程占用，杀掉并等待端口真正消失
#   - TIME_WAIT 等   → 无进程，杀不了；报告状态，由调用方决定是否等待/放弃
#   - -CheckOnly     → 只体检不杀进程，供启动脚本在拉起服务前做前置校验（exit 1 = 不可用）
param(
    [int]$Port = 8000,
    [switch]$CheckOnly
)
# ★ 2026-11-04：不要设成 UTF8——PowerShell 的 [Console]::OutputEncoding 会**改整个共享控制台**的
#   输出码页（SetConsoleOutputCP）。设 UTF8 会让调用方(启动.bat 是 GBK/936 编码)后续 echo 的中文
#   全变乱码（实测 [3]/[4]/[5] 段乱码正是此因）。这里用系统 GBK(936) 保持不变，与 .bat 一致。
[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(936)

function Get-PortState([int]$p) {
    $listening = @(Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
    $other = @(Get-NetTCPConnection -LocalPort $p -ErrorAction SilentlyContinue |
        Where-Object { $_.State -ne 'Listen' })
    return [pscustomobject]@{ Listen = $listening; Other = $other; All = @($listening) + $other }
}

$st = Get-PortState $Port

if ($st.All.Count -eq 0) {
    Write-Host "端口 $Port : 空闲可用"
    exit 0
}

if ($CheckOnly) {
    # exit 语义：0=完全空闲可 bind；2=无监听但有 TIME_WAIT 残余（等待可自愈）；1=仍被监听（重试无效）
    if ($st.Listen.Count -gt 0) {
        $pids = ($st.Listen | ForEach-Object { $_.OwningProcess } | Sort-Object -Unique) -join ', '
        Write-Host "端口 $Port : 仍被监听占用 PID $pids -> 重试无意义，请先关闭该进程"
        exit 1
    }
    if ($st.Other.Count -gt 0) {
        $others = ($st.Other | ForEach-Object { $_.State } | Sort-Object -Unique) -join ','
        Write-Host "端口 $Port : 无监听进程，但存残余连接状态 $others (约60s自然释放，等一会可自愈)"
        exit 2
    }
    exit 0
}

$i = 0
while ($st.Listen.Count -gt 0 -and $i -lt 5) {
    $st.Listen | ForEach-Object {
        try {
            Stop-Process -Id $_.OwningProcess -Force -ErrorAction Stop
            Write-Host "端口 $Port : 已结束监听进程 PID $($_.OwningProcess)"
        } catch {
            Write-Host "端口 $Port : PID $($_.OwningProcess) 已不存在，跳过"
        }
    }
    Start-Sleep -Milliseconds 900
    $i++
    $st = Get-PortState $Port
}

$st = Get-PortState $Port
if ($st.Listen.Count -gt 0) {
    $pids = ($st.Listen | ForEach-Object { $_.OwningProcess } | Sort-Object -Unique) -join ', '
    Write-Host "端口 $Port : 清理失败，仍被 PID $pids 监听占用"
    exit 1
}
if ($st.Other.Count -gt 0) {
    $others = ($st.Other | ForEach-Object { $_.State } | Sort-Object -Unique) -join ','
    Write-Host "端口 $Port : 监听已清除，残余 $others（启动服务时若报 10048 属 TIME_WAIT 未散）"
} else {
    Write-Host "端口 $Port : 已完全释放"
}
exit 0
