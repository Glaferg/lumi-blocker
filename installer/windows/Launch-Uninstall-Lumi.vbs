Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
folder = Replace(folder, "'", "''")
command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -Command ""$ErrorActionPreference='Continue'; Set-Location -LiteralPath '" & folder & "'; Get-ChildItem -LiteralPath . -Recurse -File | Unblock-File; & '.\Uninstall-Lumi.ps1'"""
shell.Run command, 0, False
