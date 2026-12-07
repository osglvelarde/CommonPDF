# Remediate for Acrobat

A keyboard-first PDF tag remediation plug-in for Adobe Acrobat Pro (Windows).
It adds a Remediate panel (tag tree, properties, quick checks) and **Tag Mode**,
where single keys retag whatever is selected on the page.

Phase 0 test build: tag tree, retag, alt/actual text, language, move, undo/redo,
page highlight, click-to-select, quick PDF/UA checks. No auto-tagging.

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
| Ctrl+Z / Ctrl+Y | Undo / redo |
| / | Command palette |
| ? | All shortcuts |

Teams can override keys with `%LOCALAPPDATA%\AcroRemediate\keymap.json`
(see `installer/keymap.sample.json`).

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
| `plugin/src` | Plug-in: `PluginMain.cpp` (handshake, menu, hooks, message handling), `StructTree.cpp` (tag tree), `PanelWindow.cpp` (WebView2 host) |
| `core` | Portable JSON + UTF helpers with unit tests |
| `panel/src` | Panel UI: `engine.ts` (state + actions), `keymap.ts`, `checks.ts`, `model.ts`, React views |
| `panel/tests`, `panel/e2e` | Vitest unit tests, Playwright keyboard walkthrough of the demo |
| `installer` | NSIS script, quick start, sample keymap |
| `tools/loadtest.c` | Loads the `.api` and calls `PlugInMain` (smoke test under Wine) |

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
7. Save, reopen: changes persist; run Acrobat's Accessibility Checker.

Please send `%LOCALAPPDATA%\AcroRemediate\remediate.log` (menu **Remediate → Open Log Folder**)
with any report; it records key codes received in Tag Mode and every command's timing.

## Known limitations (Phase 0)

- Not yet run inside a real Acrobat; built and smoke-tested under Wine only.
- Artifact marking, tag creation/unwrapping, table editor, role-map editor and full
  checkpoint reports are later phases.
- Ctrl+Alt menu accelerators may be shadowed by other software; the menu items always work.
- Installer and plug-in are unsigned (SmartScreen warning; "certified plug-ins only" must be off).
