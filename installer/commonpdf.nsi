; Per-user installer for CommonPDF (no administrator rights needed).
; Built on Linux by build.sh: makensis -DVERSION=x.y.z -DROOT=<repo> -DOUTFILE=<exe> installer/commonpdf.nsi
; Silent install for IT: CommonPDF-Setup.exe /S [/SHARED=\\server\remediation\shared] [/NOASSOC]

Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef ROOT
  !define ROOT ".."
!endif
!ifndef OUTFILE
  !define OUTFILE "CommonPDF-Setup.exe"
!endif

!define PRODUCT "iAccessiblePDF"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\CommonPDF"
!define PROGID "CommonPDF.Document"
!define WEBVIEW2_GUID "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

Name "${PRODUCT}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\CommonPDF"
BrandingText "${PRODUCT} ${VERSION}"
Icon "${ROOT}\app\native\app.ico"
UninstallIcon "${ROOT}\app\native\app.ico"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Internal use"

Var SharedFolder
Var NoAssoc

!define MUI_ICON "${ROOT}\app\native\app.ico"
!define MUI_UNICON "${ROOT}\app\native\app.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install ${PRODUCT} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "iAccessiblePDF is a keyboard-first PDF accessibility remediation tool: fix tags, reading order, tables, alternate text and document settings, then check the file against PDF/UA, WCAG and Section 508.$\r$\n$\r$\nIt installs for your Windows account only and does not need administrator rights."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\CommonPDF.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start iAccessiblePDF"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\Keyboard cheat sheet.html"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Open the printable keyboard cheat sheet"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/SHARED=" $SharedFolder
  ${If} ${Errors}
    StrCpy $SharedFolder ""
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/NOASSOC" $1
  ${If} ${Errors}
    StrCpy $NoAssoc "0"
  ${Else}
    StrCpy $NoAssoc "1"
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

Function WaitForApp
  retry:
    FindWindow $0 "CommonPDFWindow"
    ${If} $0 <> 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "iAccessiblePDF is running. Save your work and close it, then click Retry." /SD IDCANCEL IDRETRY retry
      Abort "Installation cancelled: iAccessiblePDF is running."
    ${EndIf}
FunctionEnd

Section "CommonPDF" SecMain
  SectionIn RO
  Call WaitForApp
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File "${ROOT}\build\app\CommonPDF.exe"
  File "${ROOT}\build\app\WebView2Loader.dll"
  SetOutPath "$INSTDIR\verapdf"
  File /r "${ROOT}\build\app\verapdf\*.*"
  SetOutPath "$INSTDIR"
  File "/oname=Keyboard cheat sheet.html" "${ROOT}\panel\dist\cheat-sheet.html"
  File "/oname=README.txt" "${ROOT}\installer\README-app.txt"
  SetOutPath "$INSTDIR\ui"
  File "${ROOT}\build\app\ui\index.html"

  ${If} $SharedFolder != ""
  ${AndIfNot} ${FileExists} "$LOCALAPPDATA\CommonPDF\settings.json"
    Push $SharedFolder
    Call JsonEscape
    Pop $0
    CreateDirectory "$LOCALAPPDATA\CommonPDF"
    FileOpen $1 "$LOCALAPPDATA\CommonPDF\settings.json" w
    FileWrite $1 '{"sharedFolder":"$0","recent":[]}'
    FileClose $1
    DetailPrint "Shared folder: $SharedFolder"
  ${EndIf}

  WriteUninstaller "$INSTDIR\Uninstall CommonPDF.exe"
  Delete "$SMPROGRAMS\CommonPDF.lnk"
  Delete "$DESKTOP\CommonPDF.lnk"
  CreateShortCut "$SMPROGRAMS\iAccessiblePDF.lnk" "$INSTDIR\CommonPDF.exe"
  CreateShortCut "$DESKTOP\iAccessiblePDF.lnk" "$INSTDIR\CommonPDF.exe"

  ; "Open with CommonPDF" for PDF files (does not take over the default PDF app).
  ${If} $NoAssoc != "1"
    WriteRegStr HKCU "Software\Classes\${PROGID}" "" "PDF document"
    WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" '"$INSTDIR\CommonPDF.exe",0'
    WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" '"$INSTDIR\CommonPDF.exe" "%1"'
    WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "${PROGID}" ""
    WriteRegStr HKCU "Software\Classes\Applications\CommonPDF.exe\shell\open\command" "" '"$INSTDIR\CommonPDF.exe" "%1"'
    WriteRegStr HKCU "Software\Classes\Applications\CommonPDF.exe\SupportedTypes" ".pdf" ""
    WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\CommonPDF" "" "Remediate with iAccessiblePDF"
    WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\CommonPDF" "Icon" '"$INSTDIR\CommonPDF.exe",0'
    WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\CommonPDF\command" "" '"$INSTDIR\CommonPDF.exe" "%1"'
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" '"$INSTDIR\CommonPDF.exe",0'
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Internal"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall CommonPDF.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0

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
    MessageBox MB_YESNO|MB_ICONINFORMATION "The Microsoft Edge WebView2 Runtime was not found. CommonPDF needs it.$\r$\n$\r$\nOpen the download page now?" /SD IDNO IDNO +2
    ExecShell "open" "https://developer.microsoft.com/microsoft-edge/webview2/#download-section"
  ${Else}
    DetailPrint "WebView2 Runtime: $1"
  ${EndIf}
SectionEnd

Section "Uninstall"
  FindWindow $0 "CommonPDFWindow"
  ${If} $0 <> 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Close iAccessiblePDF, then run the uninstaller again." /SD IDOK
    Abort
  ${EndIf}
  Delete "$INSTDIR\CommonPDF.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Keyboard cheat sheet.html"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\ui\index.html"
  RMDir "$INSTDIR\ui"
  Delete "$INSTDIR\Uninstall CommonPDF.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\CommonPDF.lnk"
  Delete "$DESKTOP\CommonPDF.lnk"
  Delete "$SMPROGRAMS\iAccessiblePDF.lnk"
  Delete "$DESKTOP\iAccessiblePDF.lnk"
  DeleteRegKey HKCU "Software\Classes\${PROGID}"
  DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "${PROGID}"
  DeleteRegKey HKCU "Software\Classes\Applications\CommonPDF.exe"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.pdf\shell\CommonPDF"
  DeleteRegKey HKCU "${UNINST_KEY}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ; Settings, templates, reports and backups in %LOCALAPPDATA%\CommonPDF are kept.
SectionEnd
