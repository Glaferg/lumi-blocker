@echo off
cd /d "%~dp0"
if not exist "%~dp0Launch-Lumi.vbs" (
  powershell.exe -NoProfile -Command "(New-Object -ComObject WScript.Shell).Popup('Please right-click the Install Lumi zip, choose Extract All, then open Install Lumi from the new folder.',0,'Lumi',64) | Out-Null"
  exit /b 1
)
wscript.exe //nologo "%~dp0Launch-Lumi.vbs"
exit /b 0
