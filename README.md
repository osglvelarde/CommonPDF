# Remediate for Acrobat

A keyboard-first PDF tag remediation plug-in for Adobe Acrobat Pro (Windows).
It adds a Remediate panel (tag tree, properties, quick checks) and **Tag Mode**,
where single keys retag whatever is selected on the page.

Version 0.2 (phases 0–6) adds the following. There is no auto-tagging.

- **Artifacts:** mark content as artifacts, including header/footer (Pagination) artifacts.
- **Tag structure:** wrap, unwrap, merge and delete tags.
- **Content view:** shows untagged content and lets you tag it.
- **Document view:** title, language, PDF/UA identifier, tab order, bookmarks from headings,
  role map, form field tooltips and fonts.
- **Table editor:** header cells, scope and spans.
- **Pages and search:** reading-order overlay and tag search.
- **Checker:** PDF/UA-1 (Matterhorn), WCAG 2.0/2.1/2.2 AA, Section 508 and HHS, with a manual
  checklist and an HTML report.
- **Bulk tools:** headers/footers to artifacts, retag by font size, fix templates and a
  batch folder report.
- **Team setup:** a shared team folder, a printable keyboard cheat sheet and optional code signing.

## Install (testers)

1. Close Acrobat.
2. Run `Remediate-Setup-<version>.exe` (needs admin; Windows SmartScreen will warn because
   the installer is not signed yet: **More info → Run anyway**).
3. Start Acrobat Pro, open a tagged PDF, press **Ctrl+Alt+P** (or menu **Remediate → Remediation Panel**).

If there is no Remediate menu: **Edit → Preferences → General**, turn off
*Use only certified plug-ins*, restart Acrobat.

## Keyboard

| Keys | Action |
| --- | --- |
| Ctrl+Alt+P | Show / hide panel |
| Ctrl+Alt+T | Tag Mode on/off (Esc leaves) |
| F6 | Switch focus page ↔ panel |
| J / K, Shift+J / Shift+K | Next / previous tag, extend selection |
| U | Parent |
| X / Shift+X | Next / previous problem |
| P, 1–6, F, C, L, I, Shift+L, B, T, R, D, Shift+D, S, Shift+S, 0, Q, N | Tag as P, H1–H6, Figure, Caption, L, LI, Lbl, LBody, Table, TR, TD, TH, Span, Sect, Div, BlockQuote, Note |
| . | Repeat last tag on next tag at the same level |
| E / Enter, Shift+E, G | Edit alt text, actual text, language |
| Alt+arrows | Move tag up/down, into previous sibling / out to parent |
| A / Shift+A | Mark as artifact / header-footer artifact |
| W, Shift+U, M, Delete | Wrap in new tag, unwrap, merge, delete empty tag |
| Alt+E | Expansion text |
| O | Reading-order numbers on the page |
| Ctrl+F | Find tags (`type:H2`, `page:3`, `noalt`, `empty`, `issue`, `mapped`) |
| Alt+1 … Alt+6 | Views: Tags, Content, Document, Table, Check, Bulk |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| / | Command palette |
| ? | All shortcuts |

Each view has its own keys, listed in `installer/README.txt` and in the printable
`Keyboard cheat sheet.html`, which is installed next to the plug-in.

Ctrl+Z does not undo unwrap, merge, tagging untagged content, artifacting untagged content,
bookmarks, tab-order fixes or the PDF/UA identifier. Use **File → Revert**; the status bar
tells you when an action cannot be undone.

## Team setup

- **Shared folder:** set it in **Bulk → Team settings**, or install with
  `Remediate-Setup-0.2.0.exe /S /SHARED=\\server\remediation\shared`.
  Everyone then uses the templates, profiles and `keymap.json` in that folder.
  Use an ASCII-only path with `/SHARED`.
- **Shortcuts:** `keymap.json` goes in `%LOCALAPPDATA%\AcroRemediate` or in the shared folder
  (see `installer/keymap.sample.json`). There is no in-app key editor yet.
- **Signing:**
  - On Linux, set `REMEDIATE_SIGN_PFX` (and `REMEDIATE_SIGN_PASS`) before `./build.sh`.
    It signs the `.api` files and the installer with osslsigncode.
  - On Windows, run `tools/sign.ps1 -Thumbprint <cert>` or `-Pfx file.pfx`.

## Architecture

```
Acrobat.exe
 └─ plug_ins/Remediate/Remediate.api      C++ plug-in (Acrobat SDK)
     │  menu, Tag Mode key/click hooks, page highlight,
     │  structure tree export + edit primitives (setType, setText, move)
     └─ WebView2 tool window ── JSON messages ──  panel/index.html (React)
                                                  all keyboard logic, selection,
                                                  undo/redo, quick checks
```

The C++ side is a thin executor; everything a remediator interacts with lives in
the panel, so it can be developed and tested in a browser against `DemoHost`
(`panel/src/mockHost.ts`), a simulated Acrobat that speaks the same protocol.

| Path | Contents |
| --- | --- |
| `plugin/src` | Plug-in: `PluginMain.cpp` (handshake, menu, hooks, message handling, batch, overlays), `StructTree.cpp` (tag tree and structure edits), `DocMeta.cpp` (metadata, role map, fonts, fields, bookmarks), `PanelWindow.cpp` (WebView2 host), `WinFile.cpp` (files, folder picker) |
| `core` | Portable JSON + UTF helpers with unit tests |
| `panel/src` | Panel UI: `engine.ts` (state + actions), `keymap.ts`, `checks.ts` (rule catalog and profiles), `bulk.ts`, `report.ts`, `model.ts`, React views |
| `panel/tests`, `panel/e2e` | Vitest unit tests, Playwright keyboard walkthrough of the demo |
| `installer` | NSIS script, quick start, sample keymap |
| `tools/loadtest.c` | Loads the `.api` and calls `PlugInMain` (smoke test under Wine) |
| `tools/sign.ps1` | Signs the plug-in and installer with signtool on Windows |

## Build (Linux, cross-compiling)

Requires `mingw-w64` (posix threads), `nsis`, Node 20+, `git`, `curl`, `unzip`.

```bash
third_party/fetch.sh        # Acrobat SDK headers, WebView2 SDK, include shims
./build.sh                  # core tests, panel, x64 + x86 plug-ins, installer
./build.sh panel|plugin|installer|tests
```

Output: `dist/Remediate-Setup-<version>.exe`. The installer reads `Acrobat.exe`'s
PE header and installs the matching x64 or x86 plug-in.

The SDK headers come from a public mirror of the Acrobat SDK. For production,
download the official Acrobat SDK (Adobe login) and replace `third_party/acrobat-sdk`.

## Develop the panel

```bash
cd panel
npm run dev                 # demo in the browser: simulated Acrobat + panel
npm test                    # unit tests
npm run build && npx playwright test   # keyboard walkthrough (records video)
```

Inside Acrobat the panel has DevTools enabled (right-click → Inspect).

## First test in Acrobat: checklist

1. Remediate menu appears; **Ctrl+Alt+P** opens the panel and the tag tree loads.
2. **Ctrl+Alt+T**, click text on the page: the tag is outlined in magenta and selected in the panel.
3. Press **2**: the tag becomes H2 in the panel and in Acrobat's own Tags pane.
4. **J/K** move the selection; the page highlight follows.
5. On a Figure press **E**, type alt text, **Enter**: focus returns to the page.
6. **Ctrl+Z / Ctrl+Y** undo and redo; **Alt+Up** moves a tag.
7. **A** on a decorative tag; **W** on two selected tags (choose Sect); **Shift+U** unwraps it.
8. **Alt+2**: untagged content is outlined in orange; **Space**, then **P**, tags it; **A** artifacts it.
9. **Alt+3**: set the title and language, build bookmarks, and fill in the missing tooltips.
10. **Alt+4** on a table: **Shift+R** makes a header row. **O** shows the reading order on the page.
11. **Alt+5**: run the check, mark the manual items, press **Ctrl+S** for the report.
12. **Alt+6**: headers/footers, retag by font size, and a batch check on a small folder.
13. Save, reopen: changes persist; run Acrobat's Accessibility Checker.

Please send `%LOCALAPPDATA%\AcroRemediate\remediate.log` (menu **Remediate → Open Log Folder**)
with any report; it records key codes received in Tag Mode and every command's timing.

## Known limitations (0.2)

- Not yet run inside a real Acrobat; built and smoke-tested under Wine only.
  These parts are the most likely to need fixes:
  - structure edits on page content (tag/artifact untagged content, unwrap, merge);
  - opening files for the batch report;
  - drawing the orange highlights and order numbers on the page.
- The plug-in requires the PDMetadata HFT (present in Acrobat Pro).
- Ctrl+Alt menu accelerators may be shadowed by other software; the menu items always work.
- Unsigned unless built with a certificate (SmartScreen warning; "certified plug-ins only" must be off).
