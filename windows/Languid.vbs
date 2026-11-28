' Starts the Languid tray (Languid.ps1, next to this file) with no console window at all.
' The Run key and `languid computer setup` start it through wscript.exe, a windowless host: a
' hidden start (window style 0) never opens a console or a Windows Terminal tab, which
' `powershell.exe -WindowStyle Hidden` does at login. wscript exits at once; the tray runs on.
Set fso = CreateObject("Scripting.FileSystemObject")
script = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "Languid.ps1")
CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & script & """", 0, False
