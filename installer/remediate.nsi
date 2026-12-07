; Installer for the Remediate Acrobat plug-in.
; Built on Linux by build.sh: makensis -DVERSION=x.y.z -DROOT=<repo> -DOUTFILE=<exe> installer/remediate.nsi

Unicode true
ManifestDPIAware true
RequestExecutionLevel admin
SetCompressor /SOLID lzma

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef ROOT
  !define ROOT ".."
!endif
!ifndef OUTFILE
  !define OUTFILE "Remediate-Setup.exe"
!endif

!define PRODUCT "Remediate for Acrobat"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AcroRemediate"
!define WEBVIEW2_GUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"

Name "${PRODUCT}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\Adobe\Acrobat DC\Acrobat\plug_ins"
BrandingText "${PRODUCT} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Internal use"

Var AcrobatExe
Var Arch
Var SharedFolder

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install ${PRODUCT} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "This installs the Remediate plug-in into Adobe Acrobat Pro.$\r$\n$\r$\nRemediate adds a keyboard-first tag remediation panel (Remediate menu, Ctrl+Alt+P) and Tag Mode (Ctrl+Alt+T).$\r$\n$\r$\nPlease close Adobe Acrobat before continuing."
!insertmacro MUI_PAGE_WELCOME

!define MUI_DIRECTORYPAGE_TEXT_TOP "Setup found the Acrobat plug-ins folder below. The plug-in is installed into a Remediate subfolder.$\r$\n$\r$\nIf Acrobat is installed somewhere else, choose its plug_ins folder (next to Acrobat.exe)."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "Acrobat plug_ins folder"
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE ValidateDir
!insertmacro MUI_PAGE_DIRECTORY

!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Remediate is installed"
!define MUI_FINISHPAGE_TEXT "Start Adobe Acrobat Pro and open a tagged PDF.$\r$\n$\r$\n  Ctrl+Alt+P  show or hide the Remediate panel$\r$\n  Ctrl+Alt+T  Tag Mode (tag with single keys on the page)$\r$\n  ?  all shortcuts$\r$\n$\r$\nIf the Remediate menu does not appear, make sure Edit > Preferences > General > 'Use only certified plug-ins' is turned off."
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\Remediate\Keyboard cheat sheet.html"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Open the printable keyboard cheat sheet"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; Reads the machine type from a PE header: 34404 (0x8664) = x64, 332 (0x14C) = x86.
Function PeMachine
  Exch $0
  Push $1
  Push $2
  Push $3
  ClearErrors
  FileOpen $1 $0 r
  ${If} ${Errors}
    StrCpy $0 ""
  ${Else}
    FileSeek $1 0x3C SET
    FileReadByte $1 $2
    FileReadByte $1 $3
    IntOp $3 $3 << 8
    IntOp $2 $2 + $3
    IntOp $2 $2 + 4
    FileSeek $1 $2 SET
    FileReadByte $1 $2
    FileReadByte $1 $3
    IntOp $3 $3 << 8
    IntOp $0 $2 + $3
    FileClose $1
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

!macro FindAcrobatIn VIEW
  ${If} $AcrobatExe == ""
    SetRegView ${VIEW}
    ReadRegStr $0 HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\Acrobat.exe" ""
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0"
      StrCpy $AcrobatExe $0
    ${EndIf}
    SetRegView lastused
  ${EndIf}
!macroend

Function .onInit
  StrCpy $AcrobatExe ""
  ${If} ${RunningX64}
    !insertmacro FindAcrobatIn 64
  ${EndIf}
  !insertmacro FindAcrobatIn 32
  ${If} $AcrobatExe == ""
    ${If} ${FileExists} "$PROGRAMFILES64\Adobe\Acrobat DC\Acrobat\Acrobat.exe"
      StrCpy $AcrobatExe "$PROGRAMFILES64\Adobe\Acrobat DC\Acrobat\Acrobat.exe"
    ${ElseIf} ${FileExists} "$PROGRAMFILES32\Adobe\Acrobat DC\Acrobat\Acrobat.exe"
      StrCpy $AcrobatExe "$PROGRAMFILES32\Adobe\Acrobat DC\Acrobat\Acrobat.exe"
    ${EndIf}
  ${EndIf}
  ${If} $AcrobatExe != ""
    ${GetParent} $AcrobatExe $0
    StrCpy $INSTDIR "$0\plug_ins"
  ${EndIf}
  ; IT deployment: Remediate-Setup.exe /S /SHARED=\\server\remediation\shared
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/SHARED=" $SharedFolder
  ${If} ${Errors}
    StrCpy $SharedFolder ""
  ${EndIf}
FunctionEnd

; Escapes backslashes and quotes for a JSON string.
Function JsonEscape
  Exch $0
  Push $1
  Push $2
  Push $3
  StrCpy $1 ""
  StrCpy $2 0
  loop:
    StrCpy $3 $0 1 $2
    StrCmp $3 "" done
    StrCmp $3 "\" 0 +3
      StrCpy $1 "$1\\"
      Goto next
    StrCmp $3 '"' 0 +3
      StrCpy $1 '$1\"'
      Goto next
    StrCpy $1 "$1$3"
  next:
    IntOp $2 $2 + 1
    Goto loop
  done:
  StrCpy $0 $1
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

Function ValidateDir
  ${GetParent} $INSTDIR $0
  ${IfNot} ${FileExists} "$0\Acrobat.exe"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "Acrobat.exe was not found next to this folder:$\r$\n$INSTDIR$\r$\n$\r$\nThe plug-in only loads from Acrobat Pro's plug_ins folder. Install here anyway?" /SD IDYES IDYES +2
    Abort
  ${EndIf}
FunctionEnd

Function WaitForAcrobat
  retry:
    FindWindow $0 "AcrobatSDIWindow"
    ${If} $0 <> 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Adobe Acrobat is running. Close Acrobat (all windows), then click Retry." /SD IDCANCEL IDRETRY retry
      Abort "Installation cancelled: Acrobat is running."
    ${EndIf}
FunctionEnd

Section "Remediate plug-in" SecMain
  SectionIn RO
  Call WaitForAcrobat

  StrCpy $Arch "x64"
  ${GetParent} $INSTDIR $0
  ${If} ${FileExists} "$0\Acrobat.exe"
    Push "$0\Acrobat.exe"
    Call PeMachine
    Pop $1
    ${If} $1 == 332
      StrCpy $Arch "x86"
    ${EndIf}
  ${ElseIfNot} ${RunningX64}
    StrCpy $Arch "x86"
  ${EndIf}
  DetailPrint "Acrobat architecture: $Arch"

  SetOutPath "$INSTDIR\Remediate"
  SetOverwrite on
  ${If} $Arch == "x64"
    File "${ROOT}\build\plugin\x64\Remediate.api"
    File "${ROOT}\build\plugin\x64\WebView2Loader.dll"
  ${Else}
    File "${ROOT}\build\plugin\x86\Remediate.api"
    File "${ROOT}\build\plugin\x86\WebView2Loader.dll"
  ${EndIf}
  File "/oname=README.txt" "${ROOT}\installer\README.txt"
  File "${ROOT}\installer\keymap.sample.json"
  File "/oname=Keyboard cheat sheet.html" "${ROOT}\panel\dist\cheat-sheet.html"
  ${If} $SharedFolder != ""
    Push $SharedFolder
    Call JsonEscape
    Pop $0
    FileOpen $1 "$INSTDIR\Remediate\settings.default.json" w
    FileWrite $1 '{"sharedFolder":"$0"}'
    FileClose $1
    DetailPrint "Shared folder: $SharedFolder"
  ${EndIf}
  SetOutPath "$INSTDIR\Remediate\panel"
  File "${ROOT}\panel\dist\index.html"

  WriteUninstaller "$INSTDIR\Remediate\Uninstall Remediate.exe"

  SetRegView 64
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "Internal"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR\Remediate"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Remediate\Uninstall Remediate.exe"'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR\Remediate" "/S=0K" $0 $1 $2
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" $0
  SetRegView lastused

  ; WebView2 Runtime ships with Windows 11 and current Windows 10; warn if it is missing.
  StrCpy $1 ""
  SetRegView 64
  ReadRegStr $1 HKLM "Software\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_GUID}" "pv"
  ${If} $1 == ""
    ReadRegStr $1 HKLM "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_GUID}" "pv"
  ${EndIf}
  ${If} $1 == ""
    ReadRegStr $1 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_GUID}" "pv"
  ${EndIf}
  SetRegView lastused
  ${If} $1 == ""
  ${OrIf} $1 == "0.0.0.0"
    MessageBox MB_YESNO|MB_ICONINFORMATION "The Microsoft Edge WebView2 Runtime was not found. The Remediate panel needs it.$\r$\n$\r$\nOpen the download page now?" /SD IDNO IDNO +2
    ExecShell "open" "https://developer.microsoft.com/microsoft-edge/webview2/#download-section"
  ${Else}
    DetailPrint "WebView2 Runtime: $1"
  ${EndIf}
SectionEnd

Section "Uninstall"
  FindWindow $0 "AcrobatSDIWindow"
  ${If} $0 <> 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Close Adobe Acrobat, then run the uninstaller again." /SD IDOK
    Abort
  ${EndIf}
  Delete "$INSTDIR\Remediate.api"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\keymap.sample.json"
  Delete "$INSTDIR\Keyboard cheat sheet.html"
  Delete "$INSTDIR\settings.default.json"
  Delete "$INSTDIR\panel\index.html"
  RMDir "$INSTDIR\panel"
  Delete "$INSTDIR\Uninstall Remediate.exe"
  RMDir "$INSTDIR"
  SetRegView 64
  DeleteRegKey HKLM "${UNINST_KEY}"
  SetRegView lastused
SectionEnd
