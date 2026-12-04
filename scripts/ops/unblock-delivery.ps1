# Remove Mark-of-the-Web (Zone.Identifier) from delivery scripts so Windows stops
# showing "Open File - Security Warning / unknown publisher" when double-clicking .bat.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File unblock-delivery.ps1 [-Root <dir>]
param([string]$Root = (Join-Path $PSScriptRoot '..\..'))

$skip = 'node_modules|\.git|\.cache|dist|release-offline|static-models|uploads'
$ext  = '^\.(bat|cmd|ps1|sh|exe|dll|msi|zip|vbs|reg|lnk)$'
$count = 0

Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch $skip -and $_.Extension -match $ext } |
  ForEach-Object {
    try { Unblock-File -LiteralPath $_.FullName -ErrorAction Stop; $count++ } catch { }
  }

Write-Output ('UNBLOCKED=' + $count)
