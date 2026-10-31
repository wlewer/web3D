# 强制把 Iris Xe 设备绑定到已暂存的 32.0.101.7088 (oem143.inf)
# 等价"设备管理器 → 更新驱动 → 让我挑选 → 32.0.101.7088"，可逆、不删旧驱动
$inf  = "C:\Windows\System32\DriverStore\FileRepository\iigd_dch.inf_amd64_046f5bd4083e9122\iigd_dch.inf"
$hwid = "PCI\VEN_8086&DEV_A7A0&SUBSYS_3E6119E5&REV_04"

if (-not (Test-Path $inf)) {
    Write-Host "[ERR] INF 不存在: $inf"
    exit 2
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
public class NewDev {
    [DllImport("newdev.dll", SetLastError = true, CharSet = CharSet.Auto)]
    public static extern bool UpdateDriverForPlugAndPlayDevices(
        IntPtr hwndParent, string hardwareId, string fullInfPath,
        uint installFlags, out bool rebootRequired);
}
'@

$reboot = $false
# installFlags = 1 (INSTALLFLAG_FORCE): 强制使用指定 INF，无视 Windows "最优驱动" 排名
$ok = [NewDev]::UpdateDriverForPlugAndPlayDevices([IntPtr]::Zero, $hwid, $inf, 1, [ref]$reboot)
$err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
Write-Host ("[RESULT] ok={0} rebootRequired={1} lastWin32Err={2}" -f $ok, $reboot, $err)
exit $(if ($ok) { 0 } else { 1 })
