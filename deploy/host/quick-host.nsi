; Builds GabrielConnect-Acesso-Rapido.exe: carries RustDesk (pass its path as /DENGINE=) and runs quick-host.ps1.
Unicode true
!ifndef OUT
  !define OUT "GabrielConnect-Acesso-Rapido.exe"
!endif
Name "Gabriel Connect - Acesso rápido"
OutFile "${OUT}"
Icon "..\..\src-tauri\icons\icon.ico"
RequestExecutionLevel admin
SetCompress off
ShowInstDetails nevershow
AutoCloseWindow true
VIProductVersion "1.0.1.0"
VIAddVersionKey "ProductName" "Gabriel Connect"
VIAddVersionKey "FileDescription" "Gabriel Connect - Acesso rápido"
VIAddVersionKey "FileVersion" "1.0.1"
VIAddVersionKey "LegalCopyright" ""
Page instfiles

Section
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\deploy"
  File "..\setup.ps1"
  File "..\tailscale.ps1"
  SetOutPath "$PLUGINSDIR\deploy\host"
  File "quick-host.ps1"
  File "/oname=rustdesk.exe" "${ENGINE}"
  ; Sysnative: this installer is 32-bit and the script needs the 64-bit PowerShell.
  ExecWait '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\deploy\setup.ps1" -Script host\quick-host.ps1' $0
  SetErrorLevel $0
  SetOutPath "$TEMP"
SectionEnd
