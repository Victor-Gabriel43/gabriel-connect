<#
.SYNOPSIS
  Prepares a Windows PC to be controlled by Gabriel Connect.

.DESCRIPTION
  Run ONCE on the PC to be controlled, as Administrator. The installer
  (GabrielConnect-PC-Controlado.exe) runs this script by itself.

  What it does:
    1. Installs Tailscale if missing, opens its login and turns on unattended mode
       (keeps the tunnel up before anyone logs in to Windows).
    2. Installs RustDesk (official MSI from GitHub, SHA-256 checked) and its Windows service.
    3. Sets a permanent password and hardens RustDesk:
         - no public ID server (invisible on the internet)
         - direct IP access on port 21118 only
         - IP whitelist with ONLY your PC's Tailscale IP
         - password-only approval, LAN discovery off
    4. Firewall: blocks TCP 21118 from every address except ControllerIp.
    5. Power: never sleep or hibernate on AC power.

  It does NOT turn on RustDesk two-factor (2FA): that needs the QR code
  scanned on your phone. Do it in RustDesk › Settings › Security after.

.PARAMETER ControllerIp
  Tailscale IP of YOUR PC (João Pessoa). Shown in Gabriel Connect ›
  Ajustes › Conexão, or with `tailscale ip -4` on your PC.
  Left out, the script lists the PCs of your Tailscale network and asks.

.PARAMETER VerifyOnly
  Only print the checks; change nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install-host.ps1 -ControllerIp 100.64.0.7
#>
[CmdletBinding()]
param(
  [ValidatePattern('^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$')]
  [string]$ControllerIp,
  [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'
$Port = 21118
$RuleAllow = 'Gabriel Connect - RustDesk via Tailscale'
$RuleBlock = 'Gabriel Connect - Block RustDesk from other PCs'
. (Join-Path $PSScriptRoot '..\tailscale.ps1')
$RustDesk = 'C:\Program Files\RustDesk\rustdesk.exe'

function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "  [ok] $t" -ForegroundColor Green }
function Warn($t) { Write-Host "  [!!] $t" -ForegroundColor Yellow }
function Fail($t) { Write-Host "  [xx] $t" -ForegroundColor Red }

# powercfg output is translated, but the last two hex values are always AC, then DC (seconds).
function Get-AcSeconds($setting) {
  $hex = @(powercfg /q SCHEME_CURRENT SUB_SLEEP $setting | Select-String '0x[0-9a-fA-F]{8}\s*$' | ForEach-Object { $_.Matches[0].Value.Trim() })
  if ($hex.Count -lt 2) { return $null }
  [Convert]::ToInt64($hex[-2], 16)
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Fail 'Abra o PowerShell como Administrador e rode de novo.'; exit 1 }

# ------------------------------------------------------------------ checks
function Test-Host {
  Step 'Verificação'
  $all = $true
  if (Test-Path $Tailscale) {
    $st = & $Tailscale status --json | ConvertFrom-Json
    if ($st.BackendState -eq 'Running') { Ok "Tailscale ligado. IP deste PC: $($st.Self.TailscaleIPs[0])" }
    else { Fail "Tailscale não está ligado ($($st.BackendState))."; $all = $false }
    if ($st.Self.PSObject.Properties.Name -contains 'KeyExpiry') { Warn 'Key expiry ATIVO: desative em login.tailscale.com › Machines › este PC › Disable key expiry.'; $all = $false }
    else { Ok 'Key expiry desativado.' }
  } else { Fail 'Tailscale não instalado.'; $all = $false }

  $svc = Get-Service -Name RustDesk -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -eq 'Running') { Ok 'Serviço RustDesk rodando.' } else { Fail 'Serviço RustDesk não está rodando.'; $all = $false }
  if ($svc -and $svc.StartType -eq 'Automatic') { Ok 'Serviço RustDesk inicia com o Windows.' } elseif ($svc) { Warn "Serviço RustDesk com início '$($svc.StartType)'."; $all = $false }

  $listen = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($listen) { Ok "RustDesk ouvindo na porta $Port." } else { Fail "Nada ouvindo na porta $Port (direct IP access desligado?)."; $all = $false }

  if (Get-NetFirewallRule -DisplayName $RuleBlock -ErrorAction SilentlyContinue) { Ok 'Firewall: porta bloqueada para outros PCs.' } else { Fail 'Regra de bloqueio do firewall ausente.'; $all = $false }

  $sleep = Get-AcSeconds 'STANDBYIDLE'
  if ($sleep -eq 0) { Ok 'Suspensão desativada na tomada.' } else { Warn 'Suspensão na tomada pode estar ativa.' }

  if ($all) { Write-Host "`nTudo certo. Teste a conexão pelo Gabriel Connect." -ForegroundColor Green }
  else { Write-Host "`nHá itens para corrigir acima." -ForegroundColor Yellow }
}

if ($VerifyOnly) { Test-Host; exit 0 }


# --------------------------------------------------------------- tailscale
Step '1/5 Tailscale'
Install-Tailscale
$st = Connect-Tailscale
Ok 'Tailscale conectado.'
$ErrorActionPreference = 'Continue'
& $Tailscale set --unattended=true
$ErrorActionPreference = 'Stop'
if ($LASTEXITCODE -eq 0) { Ok 'Modo unattended ligado (funciona antes do login do Windows).' }
else { Warn 'Não consegui ligar o unattended pela linha de comando. No ícone do Tailscale: Preferences › Run unattended.' }

# Only this one PC will be able to connect, so the person confirms which it is.
function Get-OtherPcs {
  $peers = (Get-TailscaleStatus).Peer
  if (-not $peers) { return }
  $peers.PSObject.Properties.Value | Where-Object { $_.OS -eq 'windows' } | ForEach-Object {
    $ip = $_.TailscaleIPs | Where-Object { $_ -like '100.*' } | Select-Object -First 1
    if ($ip) { [pscustomobject]@{ Name = $_.HostName; Ip = $ip } }
  }
}
while (-not $ControllerIp) {
  $pcs = @(Get-OtherPcs)
  if ($pcs.Count -eq 0) {
    Warn 'Nenhum outro PC com Windows nesta conta do Tailscale.'
    Read-Host '  Instale o Gabriel Connect no PC que vai controlar, entre na mesma conta e pressione Enter' | Out-Null
    continue
  }
  Write-Host '  Qual PC vai controlar este?'
  for ($i = 0; $i -lt $pcs.Count; $i++) { Write-Host "    $($i + 1)) $($pcs[$i].Name)  $($pcs[$i].Ip)" }
  $pick = Read-Host '  Digite o número'
  if ($pick -match '^\d{1,3}$' -and [int]$pick -ge 1 -and [int]$pick -le $pcs.Count) { $ControllerIp = $pcs[[int]$pick - 1].Ip }
}
Ok "Só $ControllerIp poderá controlar este PC."

# ---------------------------------------------------------------- rustdesk
Step '2/5 RustDesk'
if (-not (Test-Path $RustDesk)) {
  # winget no longer lists RustDesk, so get the official MSI. No published SHA-256, no install.
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/rustdesk/rustdesk/releases/latest' -UseBasicParsing
  $asset = $rel.assets | Where-Object { $_.name -match '^rustdesk-[\d.]+-x86_64\.msi$' } | Select-Object -First 1
  if (-not $asset) { Fail "A versão $($rel.tag_name) não tem o instalador .msi."; exit 1 }
  if ($asset.digest -notmatch '^sha256:[0-9a-fA-F]{64}$') { Fail 'O GitHub não publicou o SHA-256. Nada foi instalado.'; exit 1 }
  Write-Host "  Baixando $($asset.name)..."
  $msi = Join-Path $env:TEMP $asset.name
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $msi -UseBasicParsing
  $hash = (Get-FileHash $msi -Algorithm SHA256).Hash
  if ("sha256:$hash" -ne $asset.digest) { Remove-Item $msi; Fail 'O SHA-256 não bate. Nada foi instalado.'; exit 1 }
  Ok "SHA-256 confere: $hash"
  $run = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
  Remove-Item $msi -ErrorAction SilentlyContinue
  if ($run.ExitCode -notin 0, 3010) { Fail "O instalador do RustDesk falhou (código $($run.ExitCode))."; exit 1 }
  if (-not (Test-Path $RustDesk)) { Fail 'A instalação do RustDesk falhou.'; exit 1 }
}
Ok "RustDesk em $RustDesk"
if (-not (Get-Service -Name RustDesk -ErrorAction SilentlyContinue)) {
  & $RustDesk --install-service | Out-Null
  Start-Sleep -Seconds 5
}
Set-Service -Name RustDesk -StartupType Automatic
Start-Service -Name RustDesk -ErrorAction SilentlyContinue
Ok 'Serviço RustDesk instalado e automático.'

# --------------------------------------------------------- password + harden
Step '3/5 Senha e proteções do RustDesk'
Write-Host '  Crie uma senha forte (20+ caracteres). Ela NÃO aparece na tela e NÃO fica salva em arquivo.'
$sec1 = Read-Host '  Senha permanente' -AsSecureString
$sec2 = Read-Host '  Repita a senha' -AsSecureString
$p1 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec1))
$p2 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec2))
if ($p1 -ne $p2) { Fail 'As senhas não batem.'; exit 1 }
if ($p1.Length -lt 20) { Fail 'Use pelo menos 20 caracteres.'; exit 1 }
# PowerShell 5.1 does not escape these when it calls a program: the saved password would differ.
if ($p1 -match '["\\]') { Fail 'Não use aspas duplas nem barra invertida na senha.'; exit 1 }
$answer = (& $RustDesk --password $p1 | Out-String).Trim()
$p1 = $null; $p2 = $null
if ($answer -notmatch 'Done!') { Fail "O RustDesk não aceitou a senha: $answer"; exit 1 }
Ok 'Senha permanente definida.'

$options = [ordered]@{
  'custom-rendezvous-server' = '127.0.0.1'   # no public ID server: invisible on the internet
  'relay-server'             = '127.0.0.1'
  'direct-server'            = 'Y'           # accept direct IP connections
  'direct-access-port'       = "$Port"
  'whitelist'                = $ControllerIp # only your PC may connect
  'approve-mode'             = 'password'    # no click-to-accept prompts for strangers
  'verification-method'      = 'use-permanent-password'
  'enable-lan-discovery'     = 'N'
  'allow-remote-config-modification' = 'N'
}
foreach ($k in $options.Keys) {
  & $RustDesk --option $k $options[$k] | Out-Null
  $now = (& $RustDesk --option $k | Out-String).Trim()
  if ($now -ne $options[$k]) { Fail "$k ficou '$now', esperado '$($options[$k])'. Parei aqui."; exit 1 }
  Ok "$k = $now"
}
Restart-Service -Name RustDesk
Start-Sleep -Seconds 4

# ---------------------------------------------------------------- firewall
Step '4/5 Firewall'
Get-NetFirewallRule -DisplayName $RuleAllow, $RuleBlock -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $RuleAllow -Direction Inbound -Protocol TCP -LocalPort $Port `
  -RemoteAddress $ControllerIp -Action Allow -Profile Any | Out-Null
# RustDesk's installer allows its program from anywhere, and block rules win over allow
# rules. So block every address except the controller's: the ranges below and above it, and IPv6.
$b = ([Net.IPAddress]$ControllerIp).GetAddressBytes(); [Array]::Reverse($b)
$n = [BitConverter]::ToUInt32($b, 0)
$toIp = { param($v) $x = [BitConverter]::GetBytes([uint32]$v); [Array]::Reverse($x); ([Net.IPAddress]$x).ToString() }
$blocked = "0.0.0.0-$(& $toIp ($n - 1))", "$(& $toIp ($n + 1))-255.255.255.255", '2000::/3', 'fc00::/7', 'fe80::/10'
New-NetFirewallRule -DisplayName $RuleBlock -Direction Inbound -Protocol TCP -LocalPort $Port `
  -RemoteAddress $blocked -Action Block -Profile Any | Out-Null
Ok "Porta $Port só aceita $ControllerIp."

# ------------------------------------------------------------------- power
Step '5/5 Energia'
Write-Host "  Valores de antes, para desfazer (segundos): suspender $(Get-AcSeconds 'STANDBYIDLE'), hibernar $(Get-AcSeconds 'HIBERNATEIDLE')"
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
Ok 'Nunca suspender nem hibernar na tomada.'
Warn 'Na BIOS, ligue "Restore on AC Power Loss" = Power On (não dá para fazer por script).'

Test-Host

Write-Host @"

Falta fazer à mão:
  1. RustDesk › Configurações › Segurança › ative a verificação em duas etapas (2FA) e escaneie o QR no celular.
  2. login.tailscale.com › Machines › desative "Key expiry" deste PC e do seu.
  3. login.tailscale.com › Settings › Device approval: ligado.
"@ -ForegroundColor Cyan
Write-Host "`nNo Gabriel Connect, em Ajustes › Conexão, coloque este IP: $((Get-TailscaleStatus).Self.TailscaleIPs[0])" -ForegroundColor Green
exit 0
