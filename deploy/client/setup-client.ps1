<#
.SYNOPSIS
  Prepares YOUR PC (João Pessoa) to run Gabriel Connect.

.DESCRIPTION
  Downloads the official RustDesk release from GitHub as a PORTABLE engine
  (no Windows service, nothing installed), verifies its SHA-256 against the
  digest GitHub publishes, and writes a client config so this copy never
  registers with RustDesk's public ID server. No admin rights needed.

  Engine folder: %LOCALAPPDATA%\GabrielConnect\engine\rustdesk.exe
  Gabriel Connect finds it there automatically.
#>
[CmdletBinding()]
param([string]$Version = 'latest')

$ErrorActionPreference = 'Stop'
$Engine = Join-Path $env:LOCALAPPDATA 'GabrielConnect\engine'
$Exe = Join-Path $Engine 'rustdesk.exe'
New-Item -ItemType Directory -Force -Path $Engine | Out-Null

$api = if ($Version -eq 'latest') { 'https://api.github.com/repos/rustdesk/rustdesk/releases/latest' }
       else { "https://api.github.com/repos/rustdesk/rustdesk/releases/tags/$Version" }
$rel = Invoke-RestMethod -Uri $api -Headers @{ 'User-Agent' = 'gabriel-connect-setup' }
$asset = $rel.assets | Where-Object { $_.name -match '^rustdesk-[\d.]+-x86_64\.exe$' } | Select-Object -First 1
if (-not $asset) { throw "Release $($rel.tag_name) has no x86_64 .exe asset." }

Write-Host "RustDesk $($rel.tag_name): $($asset.name)"
$tmp = "$Exe.download"
Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmp -UseBasicParsing

$hash = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
if ($asset.digest -notmatch '^sha256:[0-9a-fA-F]{64}$') {
  Remove-Item $tmp
  throw "GitHub did not publish a SHA-256 for $($asset.name). Nothing was installed."
}
$expected = ($asset.digest -replace '^sha256:', '').ToLower()
if ($hash -ne $expected) { Remove-Item $tmp; throw "SHA-256 mismatch! expected $expected got $hash" }
Write-Host "SHA-256 ok: $hash" -ForegroundColor Green
$sig = Get-AuthenticodeSignature $tmp
Write-Host "Assinatura: $($sig.Status) $($sig.SignerCertificate.Subject)"
Move-Item -Force $tmp $Exe

# Portable RustDesk reads %APPDATA%\RustDesk\config\RustDesk2.toml.
$cfgDir = Join-Path $env:APPDATA 'RustDesk\config'
New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
$cfg = Join-Path $cfgDir 'RustDesk2.toml'
if (Test-Path $cfg) { Copy-Item $cfg "$cfg.bak" -Force }
$toml = @"
rendezvous_server = ''
nat_type = 0
serial = 0

[options]
custom-rendezvous-server = '127.0.0.1'
relay-server = '127.0.0.1'
enable-lan-discovery = 'N'
stop-service = 'Y'
"@
# Windows PowerShell 5.1 adds a BOM with -Encoding utf8; write plain UTF-8 instead.
[IO.File]::WriteAllText($cfg, $toml, (New-Object Text.UTF8Encoding($false)))
Write-Host "Config do cliente: $cfg (sem servidor público, sem aceitar conexões)" -ForegroundColor Green
Write-Host "Motor pronto: $Exe" -ForegroundColor Green
