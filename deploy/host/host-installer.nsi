; Builds GabrielConnect-PC-Controlado.exe: carries the RustDesk MSI (deploy/get-engine.ps1) and runs install-host.ps1.
Unicode true
!ifndef OUT
  !define OUT "GabrielConnect-PC-Controlado.exe"
!endif
Name "Gabriel Connect - PC controlado"
OutFile "${OUT}"
Icon "..\..\src-tauri\icons\icon.ico"
RequestExecutionLevel admin
SetCompressor lzma
ShowInstDetails nevershow
AutoCloseWindow true
VIProductVersion "1.0.1.0"
VIAddVersionKey "ProductName" "Gabriel Connect"
VIAddVersionKey "FileDescription" "Gabriel Connect - PC controlado"
VIAddVersionKey "FileVersion" "1.0.1"
VIAddVersionKey "LegalCopyright" ""
Page instfiles

Section
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\deploy"
  File "..\setup.ps1"
  File "..\tailscale.ps1"
  SetOutPath "$PLUGINSDIR\deploy\host"
  File "install-host.ps1"
  File "..\..\src-tauri\engine\rustdesk.msi"
  ; Sysnative: this installer is 32-bit and the script needs the 64-bit PowerShell.
  ExecWait '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\deploy\setup.ps1" -Script host\install-host.ps1' $0
  SetErrorLevel $0
  SetOutPath "$TEMP"
SectionEnd
