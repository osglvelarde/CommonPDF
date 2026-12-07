REMEDIATE FOR ACROBAT 0.2 - QUICK START
=======================================

Open a PDF in Adobe Acrobat Pro, then:

  Ctrl+Alt+P    Show / hide the Remediate panel (also: Remediate menu)
  Ctrl+Alt+T    Tag Mode on / off. In Tag Mode, single keys act on the page.
  Esc           Leave Tag Mode (page) / back to the Tags view (panel)
  F6            Switch focus between the page and the panel
  Alt+1 ... 6   Views: Tags, Content, Document, Table, Check, Bulk

A printable list of every shortcut: "Keyboard cheat sheet.html" in this
folder, or Bulk view > Print keyboard cheat sheet.

SELECT
  Click on the page (Tag Mode)   select the tag under the mouse
  J / K                          next / previous tag in reading order
  Shift+J / Shift+K              extend the selection
  U                              parent tag
  X / Shift+X                    next / previous problem
  Ctrl+F                         find tags (text, type:H2, page:3, noalt, empty, issue)
                                 Enter next match, Ctrl+Enter select all matches

TAG (applies to every selected tag)
  P paragraph     1-6 H1-H6     F Figure      C Caption
  L list          I LI          Shift+L Lbl   B LBody
  T Table         R TR          D TD          Shift+D TH
  S Span          Shift+S Sect  0 Div         Q BlockQuote   N Note
  .               repeat the last action on the next tag

EDIT
  E or Enter      alternate text (Enter saves, Shift+Enter new line, Esc cancels)
  Shift+E         actual text
  Alt+E           expansion text (abbreviations)
  G               language
  A               mark the tag's content as an artifact (decorative)
  Shift+A         mark as header/footer artifact (Pagination)
  Ctrl+Z / Ctrl+Y undo / redo
  /               command palette (type any tag or command)
  ?               all shortcuts

STRUCTURE
  W               wrap the selected tags in a new tag (choose the type)
  Shift+U         unwrap: replace a tag by its children
  M               merge the selected tags into the first
  Delete          delete an empty tag
  Alt+Up/Down     move the tag up / down among its siblings
  Alt+Right/Left  move into the previous sibling / out to the parent
  O               reading-order numbers on the page

  Undo covers retagging, text, moves, artifacts, wrap, table attributes,
  document settings, tooltips and role map. Unwrap, merge, tagging untagged
  content and bookmarks are not undoable with Ctrl+Z: use File > Revert.

VIEWS
  Content (Alt+2)   content that is neither tagged nor an artifact, page by page.
                    J/K move, Space mark, P / 1-6 / F... tag, A artifact,
                    Shift+A header/footer, ] / [ next / previous page.
  Document (Alt+3)  title, language, display title, PDF/UA identifier, tab order,
                    bookmarks from headings, role map, form field tooltips, fonts.
  Table (Alt+4)     arrows move, H header/data cell, S scope, Shift+R header row,
                    Shift+C header column, Ctrl+arrows row/column spans.
  Check (Alt+5)     PDF/UA-1 (Matterhorn), WCAG 2.0/2.1/2.2 AA, Section 508, HHS.
                    J/K move, Enter go to issue, P pass / F fail / N n/a for
                    manual checks, E note, Ctrl+S save the HTML report.
  Bulk (Alt+6)      headers/footers to artifacts, retag by font size, fix
                    templates, check a whole folder (batch report), team settings.

All changes are normal edits to the PDF: save with Ctrl+S as usual.

TEAM SETUP
  * Shared folder: Bulk view > Team settings, or install with
      Remediate-Setup-0.2.0.exe /S /SHARED=\\server\remediation\shared
    Templates, profiles and keymap.json in that folder are used by everyone.
  * Custom shortcuts: copy keymap.sample.json to keymap.json (in
    %LOCALAPPDATA%\AcroRemediate or the shared folder) and edit it.
    "null" removes a default shortcut. Reopen the panel to apply.
  * Reports are saved in %LOCALAPPDATA%\AcroRemediate\reports.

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
