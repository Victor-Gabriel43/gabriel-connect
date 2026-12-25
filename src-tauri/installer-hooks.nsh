; Runs after the app files are copied: Tailscale, its login and the RustDesk engine.
; Sysnative: this installer is 32-bit and the script needs the 64-bit PowerShell.
!macro NSIS_HOOK_POSTINSTALL
  IfSilent gc_setup_done
  DetailPrint "Preparando a conexão..."
  ExecWait '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\deploy\setup.ps1" -Script client\setup-client.ps1'
  gc_setup_done:
!macroend
