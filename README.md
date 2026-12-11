# iAccessiblePDF

A standalone, keyboard-first PDF accessibility remediation app for Windows
(`CommonPDF.exe`). It does not need Adobe Acrobat. Open a PDF, fix its tags with
the keyboard (or by clicking the page), check it against PDF/UA, WCAG, Section 508
and HHS, and save. There is no auto-tagging.

Version 0.3 is the first standalone build. It includes everything the 0.2 Acrobat
plug-in panel had:

- **Page view:** pages rendered with pdf.js. Click content to select its tag, the
  selected tag is outlined, untagged content is outlined in orange in the Content
  view, and **O** numbers the reading order on the page.
- **Tags:** retag with single keys, alt/actual/expansion text and language, move,
  wrap, unwrap, merge, delete, and artifacts (including header/footer).
- **Content view:** tag untagged page content or mark it as an artifact; files
  without tags get a tag tree with one click (**Create tag tree**).
- **Document view:** title, language, Display document title, PDF/UA identifier,
  tab order, bookmarks from headings, role map, form field tooltips and fonts.
- **Table editor, Search, Checker** (with manual checklist and HTML report), **Bulk
  tools** (headers/footers, retag by font size, fix templates, batch folder report).
- **Undo/redo** for every edit, including content tagging, unwrap, merge,
  bookmarks and tab order.
- **Safe saving:** page appearance is never changed, unchanged page content is
  copied byte for byte, a backup of the original is kept before the first save,
  and the file is written to a temporary file first and then swapped in.

## Install

1. Run `CommonPDF-Setup-<version>.exe`. It installs for your Windows account only
   and does not need administrator rights. Windows SmartScreen warns because the
   installer is not signed yet: choose **More info → Run anyway**.
2. Start **iAccessiblePDF** from the Start menu, or right-click a PDF and choose
   **Remediate with iAccessiblePDF**.

There is also a portable zip: unzip it anywhere and run `CommonPDF.exe`.
Both need the Microsoft Edge WebView2 Runtime, which is included with Windows 11 and
current Windows 10.

## Updates

The toolbar has an **Updates** button. On startup iAccessiblePDF checks for a newer
installer. When it finds one the button turns into **Update to x.y.z**. Clicking it
downloads the installer, closes the app, installs over this copy, and reopens it.
Unsaved work is discarded after a confirmation. Your settings, templates and backups
in `%LOCALAPPDATA%\CommonPDF` stay.

The check looks in two places:

- **GitHub releases** of `osglvelarde/CommonPDF`. This works when the repository is
  public. It is private today, so the app cannot see those releases.
- **The shared folder** (Bulk → Team settings). Put the new installer there next to
  a `CommonPDF-latest.json` file:

```json
{ "version": "0.4.0", "file": "CommonPDF-Setup-0.4.0.exe" }
```

The file name has to be exactly `CommonPDF-Setup-` plus the version plus `.exe`.
CommonPDF only downloads installers from this repository's GitHub releases, and
only runs a file with that name.

## Keyboard

| Keys | Action |
| --- | --- |
| Ctrl+O / Ctrl+S / Ctrl+Shift+S / Ctrl+W | Open, save, save as, close |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom in, zoom out, fit width |
| F6 | Switch between the page and the panel |
| J / K, Shift+J / Shift+K | Next / previous tag, extend the selection |
| P, 1–6, F, L, I, T, R, D, Shift+D, S… | Retag (P, H1–H6, Figure, L, LI, Table, TR, TD, TH, Span…) |
| E, Shift+E, G, Alt+E | Alt text, actual text, language, expansion text |
| A, Shift+A | Artifact, header/footer artifact |
| W, Shift+U, M, Delete | Wrap, unwrap, merge, delete an empty tag |
| Alt+Arrows | Move the tag |
| Alt+1 … Alt+6 | Tags, Content, Document, Table, Check, Bulk views |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| / and ? | Command palette, all shortcuts |

The report view saves its HTML report with **Ctrl+Shift+E**. The installer also
puts a printable `Keyboard cheat sheet.html` next to the app.

## Data and team setup

Everything per user lives in `%LOCALAPPDATA%\CommonPDF`:
`settings.json` (shared folder, recent files), `templates`, `profiles`, `reports`,
`backups` (a copy of each file before its first save) and `commonpdf.log`.

- **Shared folder:** set it in **Bulk → Team settings**, or install with
  `CommonPDF-Setup-0.3.8.exe /S /SHARED=\\server\remediation\shared`.
- `/NOASSOC` skips the "Remediate with iAccessiblePDF" entry on PDF files.
- **Signing:** set `REMEDIATE_SIGN_PFX` (and `REMEDIATE_SIGN_PASS`) before
  `./build.sh app` to sign the exe and installer with osslsigncode, or use
  `tools/sign.ps1` on Windows.

## Architecture

```
CommonPDF.exe   (app/native/main.cpp: Win32 + WebView2)
 │  window, file dialogs, file read/write (temp file + rename), folder scan,
 │  serves ui\index.html at https://app.commonpdf/
 └─ WebView2 ── postMessage ──  ui/index.html  (React + TypeScript)
                                 ├─ AppShell.tsx   ribbon, pdf.js page view, overlays
                                 ├─ pdf/host.ts    PdfHost: the remediation protocol
                                 ├─ pdf/model.ts   PdfModel: tag tree, edits, save (pdf-lib)
                                 ├─ pdf/content.ts content-stream parser/writer
                                 ├─ pdf/interp.ts  content interpreter (boxes, MCIDs, text)
                                 └─ engine.ts + views (same panel as the 0.2 plug-in)
```

`PdfHost` speaks the same JSON protocol the Acrobat plug-in spoke, so the panel,
checker and bulk tools are shared. All edits are held in memory and written on
save. Saving rebuilds the structure tree and ParentTree, keeps existing object
numbers where it can, rewrites only the page content streams that changed, updates
XMP metadata, and removes unreachable objects.

| Path | Contents |
| --- | --- |
| `app/native` | `main.cpp` (WebView2 host), resources, icon, manifest |
| `panel/src/pdf` | PDF engine: `model.ts`, `host.ts`, `content.ts`, `interp.ts`, `fonts.ts`, `cos.ts`, `xmp.ts` |
| `panel/src` | UI: `AppShell.tsx`, `native.ts` (Windows and browser back ends), `engine.ts`, views, `checks.ts`, `bulk.ts`, `report.ts` |
| `panel/tests` | Vitest: engine, phases, PDF round trips on real files (`tests/fixtures`) |
| `panel/e2e` | Playwright: app walkthroughs on real PDFs and the older demo walkthroughs (with video) |
| `installer` | `commonpdf.nsi` (app), `remediate.nsi` (legacy plug-in) |
| `plugin`, `core` | Legacy Acrobat plug-in; `core` JSON/UTF helpers are shared with the app |

## Build (Linux, cross-compiling)

Requires `mingw-w64` (posix threads), `nsis`, `zip`, Node 20+.

```bash
third_party/fetch.sh        # WebView2 SDK, include shims (and Acrobat SDK for the plug-in)
./build.sh app              # UI, CommonPDF.exe, installer and portable zip
./build.sh                  # everything, including the legacy plug-in
```

Output: `dist/CommonPDF-Setup-<version>.exe` and `dist/CommonPDF-<version>-portable.zip`.
`CommonPDF.exe --selftest out.txt` starts the app, waits for the UI and writes `ok`
or the error (used for smoke tests).

## Develop

```bash
cd panel
npm run dev                 # the app in a browser (in-memory files; drop or open a PDF)
npm test                    # unit + PDF round-trip tests
npm run build && npx playwright test   # end-to-end walkthroughs (records video)
npx vite-node scripts/probe.ts some.pdf   # load/scan/save timing and a tree check
```

`?demo` opens the old simulated-Acrobat demo. In the app, DevTools are available
with right-click → Inspect.

## First test on Windows: checklist

1. Install, start iAccessiblePDF, **Ctrl+O** a tagged PDF: pages render and the tag tree loads.
2. Click text on the page: its tag is outlined and selected in the panel. **J/K** follow on the page.
3. Press **2** (H2), **E** on a Figure to type alt text; **Ctrl+Z / Ctrl+Y**.
4. **Alt+2** on a page with untagged content: orange outlines; **1**/**Enter**/**A** tag or artifact it.
5. **Alt+3**: title, language, bookmarks, tooltips. **Alt+5**: run the check.
6. **Ctrl+S**, close, reopen: changes persist. Open the saved file in Acrobat or
   PAC and compare the tags and the checker results.
7. Open an untagged PDF: **Create tag tree**, tag the content, save, reopen.

Send `%LOCALAPPDATA%\CommonPDF\commonpdf.log` with any report.

## Known limitations (0.3)

- Not yet run on a real Windows machine with WebView2. The exe, installer and
  file association were tested under Wine, which has no WebView2, so only the
  start-up and error path ran there. The UI and PDF engine were tested in Chromium.
- Encrypted PDFs (including files with only an owner password) must be unlocked first.
- Marked content inside form XObjects can be tagged and read, but not turned into
  artifacts.
- Content boxes come from font metrics; for unusual fonts the outlines can be
  slightly larger or smaller than the glyphs.
- No auto-tagging, no OCR, no editing of page content or appearance.

## Legacy: Acrobat plug-in (0.2)

The Acrobat Pro plug-in (`plugin/`, `installer/remediate.nsi`, release v0.2.0) is
kept but no longer developed. `./build.sh plugin installer` still builds it.
