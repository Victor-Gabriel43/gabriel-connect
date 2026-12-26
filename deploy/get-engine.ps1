# Developer step, once before building: puts the official RustDesk files in src-tauri/engine.
# They go inside the installers, so nobody has to download RustDesk. Version and SHA-256 are pinned.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Version = '1.5.5'
$Files = @{
  'rustdesk.exe' = @("releases/download/$Version/rustdesk-$Version-x86_64.exe", '24102101febd3cecd44a31b015c36221bb21bd5369a580435252b43353888cd9')
  'rustdesk.msi' = @("releases/download/$Version/rustdesk-$Version-x86_64.msi", 'ce62a2b8a9071c295eb7a8661854005caeca502a27d99fee377ebc5e775efa8b')
  'LICENCE'      = @("raw/refs/tags/$Version/LICENCE", $null)
}
$dir = Join-Path $PSScriptRoot '..\src-tauri\engine'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($name in $Files.Keys) {
  $path, $sha = $Files[$name]
  $out = Join-Path $dir $name
  if (-not (Test-Path $out)) { Invoke-WebRequest -Uri "https://github.com/rustdesk/rustdesk/$path" -OutFile $out -UseBasicParsing }
  if ($sha -and (Get-FileHash $out -Algorithm SHA256).Hash -ne $sha) { Remove-Item $out; throw "O SHA-256 de $name não bate." }
  Write-Host "[ok] $name"
}
