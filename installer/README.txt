REMEDIATE FOR ACROBAT - QUICK START
===================================

Open a tagged PDF in Adobe Acrobat Pro, then:

  Ctrl+Alt+P    Show / hide the Remediate panel (also: Remediate menu)
  Ctrl+Alt+T    Tag Mode on / off. In Tag Mode, single keys act on the page.
  Esc           Leave Tag Mode (when the page has focus)
  F6            Switch focus between the page and the panel

SELECT
  Click on the page (Tag Mode)   select the tag under the mouse
  J / K                          next / previous tag in reading order
  Shift+J / Shift+K              extend the selection
  U                              parent tag
  X / Shift+X                    next / previous problem

TAG (applies to every selected tag)
  P paragraph     1-6 H1-H6     F Figure      C Caption
  L list          I LI          Shift+L Lbl   B LBody
  T Table         R TR          D TD          Shift+D TH
  S Span          Shift+S Sect  0 Div         Q BlockQuote   N Note
  .               repeat the last tag on the next tag at the same level

EDIT
  E or Enter      alternate text (Enter saves, Shift+Enter new line, Esc cancels)
  Shift+E         actual text
  G               language
  Alt+Up/Down     move the tag up / down among its siblings
  Alt+Right/Left  move into the previous sibling / out to the parent
  Ctrl+Z / Ctrl+Y undo / redo
  /               command palette (type any tag or command)
  ?               all shortcuts

All changes are normal edits to the PDF: save with Ctrl+S as usual.

CUSTOM SHORTCUTS
  Copy keymap.sample.json to %LOCALAPPDATA%\AcroRemediate\keymap.json and edit it.
  "null" removes a default shortcut. Reopen the panel to apply.

TROUBLESHOOTING
  * No Remediate menu: Edit > Preferences > General > turn OFF
    "Use only certified plug-ins", then restart Acrobat.
  * Panel is blank or shows a WebView2 message: install the Microsoft Edge
    WebView2 Runtime (https://developer.microsoft.com/microsoft-edge/webview2/).
  * Log file: Remediate menu > Open Log Folder
    (%LOCALAPPDATA%\AcroRemediate\remediate.log). Send it with any bug report.

UNINSTALL
  Windows Settings > Apps > "Remediate for Acrobat", or run
  "Uninstall Remediate.exe" in this folder.
