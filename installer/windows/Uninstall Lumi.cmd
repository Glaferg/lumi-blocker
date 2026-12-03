@echo off
cd /d "%~dp0"
if not exist "%~dp0Launch-Uninstall-Lumi.vbs" (
  powershell.exe -NoProfile -Command "(New-Object -ComObject WScript.Shell).Popup('Please right-click the Uninstall Lumi zip, choose Extract All, then open Uninstall Lumi from the new folder.',0,'Lumi',64) | Out-Null"
  exit /b 1
)
wscript.exe //nologo "%~dp0Launch-Uninstall-Lumi.vbs"
exit /b 0
