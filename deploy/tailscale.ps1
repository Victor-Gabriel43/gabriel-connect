# Shared by setup-client.ps1 and install-host.ps1 (dot-sourced).
$Tailscale = 'C:\Program Files\Tailscale\tailscale.exe'

function Get-TailscaleStatus {
  try { & $Tailscale status --json | ConvertFrom-Json } catch { $null }
}

# Installs Tailscale from pkgs.tailscale.com. No matching SHA-256, no install.
function Install-Tailscale {
  if (Test-Path $Tailscale) { return }
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $base = 'https://pkgs.tailscale.com/stable'
  $name = (Invoke-RestMethod -Uri "$base/?mode=json" -UseBasicParsing).MSIs.amd64
  if ($name -notmatch '^tailscale-setup-[\d.]+-amd64\.msi$') { throw 'Não encontrei o instalador do Tailscale.' }
  $expected = "$(Invoke-RestMethod -Uri "$base/$name.sha256" -UseBasicParsing)".Trim()
  if ($expected -notmatch '^[0-9a-fA-F]{64}$') { throw 'O Tailscale não publicou o SHA-256. Nada foi instalado.' }
  Write-Host "  Baixando $name..."
  $msi = Join-Path $env:TEMP $name
  Invoke-WebRequest -Uri "$base/$name" -OutFile $msi -UseBasicParsing
  if ((Get-FileHash $msi -Algorithm SHA256).Hash -ne $expected) { Remove-Item $msi; throw 'O SHA-256 do Tailscale não bate. Nada foi instalado.' }
  Write-Host '  Instalando o Tailscale (o Windows pode pedir permissão)...'
  $run = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Verb RunAs -Wait -PassThru
  Remove-Item $msi -ErrorAction SilentlyContinue
  if ($run.ExitCode -notin 0, 3010) { throw "O instalador do Tailscale falhou (código $($run.ExitCode))." }
  if (-not (Test-Path $Tailscale)) { throw 'O Tailscale não foi instalado.' }
}

# Opens the login page and waits. The person signs in; no password passes through here.
function Connect-Tailscale {
  if (-not (Get-Process tailscale-ipn -ErrorAction SilentlyContinue)) {
    # Through explorer.exe, so it does not inherit administrator rights.
    explorer.exe 'C:\Program Files\Tailscale\tailscale-ipn.exe'
  }
  $opened = $false; $asked = $false
  $limit = (Get-Date).AddMinutes(10)
  while ((Get-Date) -lt $limit) {
    $st = Get-TailscaleStatus
    if ($st.BackendState -eq 'Running') { return $st }
    if ($st.BackendState -eq 'NeedsMachineAuth' -and -not $asked) {
      Write-Host '  Aprove este PC em https://login.tailscale.com/admin/machines' -ForegroundColor Yellow; $asked = $true
    }
    if ($st.BackendState -eq 'Stopped' -and -not $asked) {
      Start-Process $Tailscale -ArgumentList 'up' -WindowStyle Hidden; $asked = $true
    }
    if ($st.BackendState -eq 'NeedsLogin') {
      if ($st.AuthURL -like 'https://login.tailscale.com/*') {
        if (-not $opened) {
          Write-Host '  Entre na sua conta na página que abriu no navegador. Use a MESMA conta nos dois PCs.' -ForegroundColor Yellow
          Write-Host "  Se não abriu: $($st.AuthURL)"
          explorer.exe "$($st.AuthURL)"; $opened = $true
        }
      } elseif (-not $asked) {
        Start-Process $Tailscale -ArgumentList 'login' -WindowStyle Hidden; $asked = $true
      }
    }
    Start-Sleep -Seconds 2
  }
  throw 'O login no Tailscale não terminou em 10 minutos. Abra o instalador de novo.'
}
