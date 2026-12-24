' Demarre Mutator X sur cet ordinateur (sans fenetre noire) puis ouvre l'application.
Option Explicit
Dim sh, fso, dir, i, exe, p
Const URL = "http://localhost:4848"
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

If Not Running() Then
  sh.CurrentDirectory = dir
  sh.Environment("Process")("MX_LOCAL") = "1"
  sh.Environment("Process")("PORT") = "4848"
  On Error Resume Next
  sh.Run "node server\index.js", 0, False
  If Err.Number <> 0 Then
    MsgBox "Node.js est introuvable. Installez-le depuis https://nodejs.org puis relancez Mutator X.", 48, "Mutator X"
    WScript.Quit 1
  End If
  On Error GoTo 0
  For i = 1 To 40
    WScript.Sleep 300
    If Running() Then Exit For
  Next
  If Not Running() Then
    MsgBox "Mutator X n'a pas demarre. Le port 4848 est peut-etre deja utilise.", 48, "Mutator X"
    WScript.Quit 1
  End If
End If

exe = ""
For Each p In Array("%ProgramFiles%\Google\Chrome\Application\chrome.exe", "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe", "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe")
  If exe = "" And fso.FileExists(sh.ExpandEnvironmentStrings(p)) Then exe = sh.ExpandEnvironmentStrings(p)
Next
If exe <> "" Then
  sh.Run """" & exe & """ --app=" & URL, 1, False
Else
  sh.Run URL, 1, False
End If

Function Running()
  Dim h
  Running = False
  On Error Resume Next
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  h.setTimeouts 500, 500, 1000, 1000
  h.open "GET", "http://127.0.0.1:4848/api/status", False
  h.send
  If Err.Number = 0 Then
    If h.status = 200 And InStr(h.responseText, """setup""") > 0 Then Running = True
  End If
  On Error GoTo 0
End Function
