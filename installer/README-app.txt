iAccessiblePDF - keyboard-first PDF accessibility remediation
==============================================================

Start iAccessiblePDF from the Start menu, or right-click a PDF and choose
"Remediate with iAccessiblePDF".

Files
  Ctrl+O          open a PDF
  Ctrl+S          save (the first save keeps a backup of the original)
  Ctrl+Shift+S    save as
  Ctrl+W          close
  Ctrl+= / Ctrl+- zoom, Ctrl+0 fit width

Working
  F6              switch between the page and the tag panel
  J / K           next / previous tag (on the page and in the panel)
  Click the page  select the tag that owns that content
  ?               every shortcut (also in "Keyboard cheat sheet.html")
  Ctrl+Z / Ctrl+Y undo / redo

Where your data lives
  %LOCALAPPDATA%\CommonPDF\settings.json   shared folder, recent files
  %LOCALAPPDATA%\CommonPDF\templates       fix templates
  %LOCALAPPDATA%\CommonPDF\profiles        checker profiles
  %LOCALAPPDATA%\CommonPDF\reports         HTML reports
  %LOCALAPPDATA%\CommonPDF\backups         copy of each file before its first save
  %LOCALAPPDATA%\CommonPDF\commonpdf.log   log for support

Limits of this version
  - Password-protected or encrypted PDFs must be unlocked first.
  - iAccessiblePDF does not auto-tag. Untagged files get an empty tag tree that you
    fill from the Content view (Alt+2).
  - Page appearance is never changed: iAccessiblePDF edits tags, artifacts,
    metadata, bookmarks and form tooltips only.

Updates
  The Updates button checks GitHub (when the repository is public) and the shared
  folder. In the shared folder, put the installer next to CommonPDF-latest.json:
    { "version": "0.4.0", "file": "CommonPDF-Setup-0.4.0.exe" }
  Updating closes the app, installs over this copy and reopens it.

Requires the Microsoft Edge WebView2 Runtime (included with Windows 11 and
current Windows 10).
