# Scan for Mark-of-the-Web (Zone.Identifier) on executable/script files.
# Exit 0 = clean, 1 = found (list printed), 2 = bad usage.
param([string]$Root = (Join-Path $PSScriptRoot '..\..'), [switch]$Quiet)

$skip = 'node_modules|\.git|\.cache|dist|release-offline|static-models|uploads'
$ext  = '^\.(bat|cmd|ps1|sh|exe|dll|msi|zip|vbs|reg|lnk)$'
$hits = @()

Get-ChildItem -LiteralPath $Root -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch $skip -and $_.Extension -match $ext } |
  ForEach-Object {
    $streams = Get-Item -LiteralPath $_.FullName -Stream * -ErrorAction SilentlyContinue
    if ($streams | Where-Object { $_.Stream -eq 'Zone.Identifier' }) { $hits += $_.FullName }
  }

if ($hits.Count -gt 0) {
  if (-not $Quiet) { $hits | ForEach-Object { Write-Output ('MOTW ' + $_) } }
  exit 1
}
if (-not $Quiet) { Write-Output 'NO_MOTW_SCRIPTS' }
exit 0
