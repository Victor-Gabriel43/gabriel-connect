; Close the engine first, or its file cannot be replaced or removed. Session 0 (a RustDesk service) is left alone.
!macro GC_CLOSE_ENGINE
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM rustdesk.exe /FI "SESSION ge 1"'
  Pop $0
!macroend
!macro NSIS_HOOK_PREINSTALL
  !insertmacro GC_CLOSE_ENGINE
!macroend
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro GC_CLOSE_ENGINE
!macroend

; Removes the firewall permission (Windows asks). Skipped on updates and silent runs.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIfNot} ${Silent}
    ExecShellWait "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall delete rule name="Gabriel Connect - Receber pedidos"' SW_HIDE
  ${EndIf}
!macroend

; Runs after the app files are copied: Tailscale, its login and the firewall permission.
; Sysnative: this installer is 32-bit and the script needs the 64-bit PowerShell.
!macro NSIS_HOOK_POSTINSTALL
  IfSilent gc_setup_done
  DetailPrint "Preparando a conexão..."
  ExecWait '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\deploy\setup.ps1" -Script client\setup-client.ps1 -CloseWhenDone'
  gc_setup_done:
!macroend
