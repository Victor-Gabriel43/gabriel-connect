<#
.SYNOPSIS
  Prepares a PC to run Gabriel Connect. The app installer runs it; nothing else to download.

.DESCRIPTION
  1. Installs Tailscale if missing (asks for admin rights) and opens its login.
  2. Lets the Windows firewall accept requests on TCP 21118, only for the screen engine
     that comes with the app and only from the private network (100.64.0.0/10).

  The app itself writes the engine settings and starts it hidden.
#>
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\tailscale.ps1')

Write-Host "`n== 1/2 Rede privada (Tailscale)" -ForegroundColor Cyan
Install-Tailscale
$st = Connect-Tailscale
Write-Host "  [ok] Conectado: $($st.Self.HostName)" -ForegroundColor Green

Write-Host "`n== 2/2 Permissão no firewall" -ForegroundColor Cyan
$rule = 'Gabriel Connect - Receber pedidos'
netsh advfirewall firewall show rule name="$rule" | Out-Null
if ($LASTEXITCODE -ne 0) {
  Write-Host '  O Windows vai pedir permissão. Clique em Sim.' -ForegroundColor Yellow
  # The engine unpacks itself here before running.
  $engine = Join-Path $env:LOCALAPPDATA 'rustdesk\rustdesk.exe'
  try {
    $run = Start-Process netsh.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList (
      "advfirewall firewall add rule name=`"$rule`" dir=in action=allow program=`"$engine`" " +
      'protocol=TCP localport=21118 remoteip=100.64.0.0/10 profile=any')
    if ($run.ExitCode -ne 0) { throw "código $($run.ExitCode)" }
  } catch { throw 'Sem essa permissão ninguém consegue pedir acesso a este PC. Abra o instalador de novo e clique em Sim.' }
}
Write-Host '  [ok] Este PC pode receber pedidos da sua rede privada.' -ForegroundColor Green
Write-Host "`nTudo pronto." -ForegroundColor Green
exit 0
