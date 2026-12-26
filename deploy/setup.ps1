# Started by the installers: runs one setup script and keeps the window open at the end.
param([Parameter(Mandatory = $true)][string]$Script, [switch]$CloseWhenDone)
# Opened from PowerShell 7, Windows PowerShell inherits its module path and loses cmdlets such as Get-FileHash.
$env:PSModulePath = "$env:ProgramFiles\WindowsPowerShell\Modules;$env:WINDIR\System32\WindowsPowerShell\v1.0\Modules"
$code = 0
try { & (Join-Path $PSScriptRoot $Script); $code = $LASTEXITCODE }
catch { Write-Host "`n  [xx] $($_.Exception.Message)" -ForegroundColor Red; $code = 1 }
if ($code -ne 0) { Write-Host "`nNão terminou. Corrija o item acima e abra o instalador de novo." -ForegroundColor Yellow }
if ($code -eq 0 -and $CloseWhenDone) { exit 0 }
Read-Host "`nPressione Enter para fechar" | Out-Null
exit $code
