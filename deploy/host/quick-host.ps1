<#
.SYNOPSIS
  Quick access, nothing installed: opens RustDesk with a one-time password.

.DESCRIPTION
  Carried by GabrielConnect-Acesso-Rapido.exe (runs as Administrator). Access lasts
  while this window is open. Only one PC of the same Tailscale account may connect:
  RustDesk's whitelist and two temporary firewall rules enforce it. On closing with
  Enter, RustDesk stops and the rules are removed.
#>
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\tailscale.ps1')
$Port = 21118
$Rule = 'Gabriel Connect - Acesso rapido'
$Engine = Join-Path $env:LOCALAPPDATA 'GabrielConnect\engine'
$Exe = Join-Path $Engine 'rustdesk.exe'
$Unpacked = Join-Path $env:LOCALAPPDATA 'rustdesk\rustdesk.exe'
function Stop-Engine {
  Get-Process rustdesk -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ([IO.Path]::GetFullPath($_.Path) -in $Exe, $Unpacked) } | Stop-Process -Force
}

if (Get-Service -Name RustDesk -ErrorAction SilentlyContinue) {
  throw 'O RustDesk já está instalado como serviço neste PC. Desinstale em Configurações > Aplicativos e abra de novo.'
}

Write-Host "`n== Preparando" -ForegroundColor Cyan
Install-Tailscale
$st = Connect-Tailscale
$myIp = $st.Self.TailscaleIPs[0]
$pcs = @()
if ($st.Peer) {
  $pcs = @($st.Peer.PSObject.Properties.Value | Where-Object { $_.OS -eq 'windows' } | ForEach-Object {
    [pscustomobject]@{ Name = $_.HostName; Ip = ($_.TailscaleIPs | Where-Object { $_ -like '100.*' } | Select-Object -First 1) }
  })
}
if ($pcs.Count -eq 0) { throw 'Nenhum outro PC nesta conta do Tailscale. Entre com a mesma conta nos dois.' }
$pc = $pcs[0]
while ($pcs.Count -gt 1) {
  for ($i = 0; $i -lt $pcs.Count; $i++) { Write-Host "    $($i + 1)) $($pcs[$i].Name)  $($pcs[$i].Ip)" }
  $pick = (Read-Host '  Número do PC que vai controlar este').Trim(' ', '.', ')')
  if ($pick -match '^\d{1,3}$' -and [int]$pick -ge 1 -and [int]$pick -le $pcs.Count) { $pc = $pcs[[int]$pick - 1]; break }
}
Write-Host "  Só $($pc.Name) ($($pc.Ip)) poderá controlar este PC." -ForegroundColor Green

Stop-Engine
New-Item -ItemType Directory -Force -Path $Engine | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'rustdesk.exe') $Exe -Force

$cfgDir = Join-Path $env:APPDATA 'RustDesk\config'
New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
$cfg = Join-Path $cfgDir 'RustDesk2.toml'
# Put back when access ends, so RustDesk does not keep accepting connections.
$before = if (Test-Path $cfg) { [IO.File]::ReadAllText($cfg) } else { $null }
$toml = @"
rendezvous_server = ''
nat_type = 0
serial = 0

[options]
custom-rendezvous-server = '127.0.0.1'
relay-server = '127.0.0.1'
enable-lan-discovery = 'N'
allow-remote-config-modification = 'N'
direct-server = 'Y'
direct-access-port = '$Port'
whitelist = '$($pc.Ip)'
approve-mode = 'password'
verification-method = 'use-temporary-password'
temporary-password-length = '10'
"@
$utf8 = New-Object Text.UTF8Encoding($false)

# Block rules win over allow rules, so the block covers every address except the controller's.
$b = ([Net.IPAddress]$pc.Ip).GetAddressBytes(); [Array]::Reverse($b)
$n = [BitConverter]::ToUInt32($b, 0)
$toIp = { param($v) $x = [BitConverter]::GetBytes([uint32]$v); [Array]::Reverse($x); ([Net.IPAddress]$x).ToString() }
$others = "0.0.0.0-$(& $toIp ($n - 1))", "$(& $toIp ($n + 1))-255.255.255.255", '2000::/3', 'fc00::/7', 'fe80::/10'
Get-NetFirewallRule -DisplayName "$Rule*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
try {
  [IO.File]::WriteAllText($cfg, $toml, $utf8)
  New-NetFirewallRule -DisplayName "$Rule (permitir)" -Direction Inbound -Program $Unpacked -Protocol TCP -LocalPort $Port -RemoteAddress $pc.Ip -Action Allow -Profile Any | Out-Null
  New-NetFirewallRule -DisplayName "$Rule (bloquear outros)" -Direction Inbound -Protocol TCP -LocalPort $Port -RemoteAddress $others -Action Block -Profile Any | Out-Null

  Start-Process $Exe
  $ready = $false
  for ($i = 0; $i -lt 60 -and -not $ready; $i++) {
    Start-Sleep -Seconds 1
    $ready = [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
  }
  if (-not $ready) { throw "O RustDesk abriu, mas não ficou ouvindo na porta $Port." }

  Write-Host "`n  PRONTO. Este PC já pode ser acessado." -ForegroundColor Green
  Write-Host "`n    IP:     $myIp" -ForegroundColor White
  Write-Host '    Senha:  está na janela do RustDesk que abriu' -ForegroundColor White
  Write-Host "`n  Deixe esta janela aberta durante o acesso."
  Read-Host '  Para ENCERRAR o acesso, pressione Enter aqui' | Out-Null
}
finally {
  Stop-Engine
  Start-Sleep -Milliseconds 500
  if ($null -ne $before) { [IO.File]::WriteAllText($cfg, $before, $utf8) } else { Remove-Item $cfg -ErrorAction SilentlyContinue }
  Get-NetFirewallRule -DisplayName "$Rule*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}
Write-Host '  Acesso encerrado.' -ForegroundColor Green
exit 0
