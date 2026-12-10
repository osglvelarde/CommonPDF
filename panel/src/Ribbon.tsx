import { useEffect, useRef, useState } from "react";
import type { Engine, EngineState } from "./engine";
import type { UpdateOffer } from "./update";
import {
  convertReason,
  createTreeReason,
  documentReason,
  insertReason,
  prettyChord,
  RIBBON_TABS,
  roleMapMenuTypes,
  standardMenuTypes,
  TAB_LABEL,
  wrapReason,
  type RibbonContext,
  type RibbonTab,
} from "./ribbonCatalog";

export interface RibbonFileProps {
  docOpen: boolean;
  docName?: string;
  docPath?: string;
  dirty: boolean;
  pageLabel: string | null;
  zoomLabel: string | null;
  fitWidth: boolean;
  busy: string | null;
  offer: UpdateOffer | null;
  updating: boolean;
  updateLabel: string | null;
  onOpen: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onClose: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onUpdate: () => void;
  onResetLayout?: () => void;
}

const HEADINGS = ["H1", "H2", "H3", "H4", "H5", "H6"];
const OTHER = [
  ["Span", "Span"],
  ["Link", "Link"],
  ["Form", "Form"],
  ["Note", "Note"],
  ["TOC", "TOC"],
  ["TOCI", "TOCI"],
  ["Reference", "Reference"],
] as const;

function Glyph({ name }: { name: string }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg className="glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {name === "open" && <path {...p} d="M3 7h6l2 2h10v10H3z" />}
      {name === "save" && (
        <>
          <path {...p} d="M5 3h11l4 4v14H5z" />
          <path {...p} d="M8 3v6h8M8 21v-6h8v6" />
        </>
      )}
      {name === "undo" && <path {...p} d="M8 8H4v4M4 12a8 8 0 1 0 2-5" />}
      {name === "redo" && <path {...p} d="M16 8h4v4M20 12a8 8 0 1 1-2-5" />}
      {name === "paragraph" && (
        <>
          <path {...p} d="M8 5h7a4 4 0 0 1 0 8H8z" />
          <path {...p} d="M8 5v14M12 13v6" />
        </>
      )}
      {name === "figure" && (
        <>
          <rect {...p} x="4" y="5" width="16" height="14" rx="1.5" />
          <path {...p} d="M7 15l3-3 2 2 3-4 2 5" />
        </>
      )}
      {name === "table" && (
        <>
          <rect {...p} x="4" y="5" width="16" height="14" rx="1" />
          <path {...p} d="M4 10h16M4 15h16M10 5v14M16 5v14" />
        </>
      )}
      {name === "list" && (
        <>
          <path {...p} d="M9 7h10M9 12h10M9 17h10" />
          <path {...p} d="M5 7h.01M5 12h.01M5 17h.01" />
        </>
      )}
      {name === "order" && <path {...p} d="M7 6h12M7 12h12M7 18h12M4 6h.01M4 12h.01M4 18h.01" />}
      {name === "doc" && (
        <>
          <path {...p} d="M7 3h7l5 5v13H7z" />
          <path {...p} d="M14 3v5h5M9 13h6M9 17h6" />
        </>
      )}
      {name === "search" && (
        <>
          <circle {...p} cx="11" cy="11" r="5" />
          <path {...p} d="M15 15l4 4" />
        </>
      )}
      {name === "check" && <path {...p} d="M5 12l5 5L20 6" />}
      {name === "window" && (
        <>
          <rect {...p} x="4" y="5" width="16" height="14" rx="1.5" />
          <path {...p} d="M4 9h16" />
        </>
      )}
    </svg>
  );
}

function CmdButton({
  label,
  icon,
  primary,
  reason,
  shortcut,
  pressed,
  testId,
  onClick,
}: {
  label: string;
  icon?: string;
  primary?: boolean;
  reason: string | null;
  shortcut?: string;
  pressed?: boolean;
  testId: string;
  onClick: () => void;
}) {
  const tip = reason ?? (shortcut ? `${label} (${shortcut})` : label);
  return (
    <button
      type="button"
      className={`rbtn${primary ? " primary" : ""}${pressed ? " on" : ""}`}
      data-testid={testId}
      aria-disabled={reason ? true : undefined}
      aria-pressed={pressed === undefined ? undefined : pressed}
      aria-keyshortcuts={shortcut || undefined}
      title={tip}
      onClick={onClick}
    >
      {icon && <Glyph name={icon} />}
      <span>{label}</span>
    </button>
  );
}

function RibbonMenu({
  label,
  disabled,
  hint,
  items,
  testId,
  onPick,
}: {
  label: string;
  /** No document is open, so the menu itself cannot be used. */
  disabled: boolean;
  /** Why choosing an item will not apply yet. The menu still opens. */
  hint: string | null;
  items: string[];
  testId: string;
  onPick: (type: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[cursor]?.focus();
  }, [open, cursor]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=menu]")) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const show = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    setBox({ left: r.left, top: r.bottom, width: Math.max(r.width, 168) });
    setCursor(0);
    setOpen(true);
  };
  const hide = (focusTrigger = true) => {
    setOpen(false);
    if (focusTrigger) btnRef.current?.focus();
  };

  const onButtonKey = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      show();
    }
  };
  const onMenuKey = (e: React.KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape" || e.key === "Tab") return hide();
    if (e.key === "ArrowDown") return setCursor((c) => Math.min(items.length - 1, c + 1));
    if (e.key === "ArrowUp") return setCursor((c) => Math.max(0, c - 1));
    if (e.key === "Home") return setCursor(0);
    if (e.key === "End") return setCursor(items.length - 1);
    if (e.key === "Enter" || e.key === " ") {
      const type = items[cursor];
      hide();
      if (type) onPick(type);
    }
  };

  return (
    <>
      <button
        type="button"
        ref={btnRef}
        className="rbtn menu"
        data-testid={testId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-disabled={disabled ? true : undefined}
        title={disabled ? "Open a PDF first" : (hint ?? label)}
        onClick={() => (disabled ? onPick("") : open ? hide(false) : show())}
        onKeyDown={onButtonKey}
      >
        <span>{label}</span>
      </button>
      {open && box && (
        <div
          role="menu"
          aria-label={label}
          className="rmenu"
          style={{ left: box.left, top: box.top, minWidth: box.width }}
          onKeyDown={onMenuKey}
        >
          {items.map((type, i) => (
            <button
              type="button"
              key={type}
              role="menuitem"
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              className={i === cursor ? "active" : ""}
              tabIndex={-1}
              onMouseEnter={() => setCursor(i)}
              onClick={() => {
                hide();
                onPick(type);
              }}
            >
              {type}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function TagRibbon({ mode, engine, state }: { mode: "insert" | "convert"; engine: Engine; state: EngineState }) {
  const ctx: RibbonContext = {
    open: state.doc.open,
    tagged: !!state.doc.tagged,
    view: state.view,
    selectionCount: state.selection.length,
    contentPaths: state.view === "content" ? (state.contentPick?.paths.length ?? 0) : 0,
  };
  const reason = mode === "insert" ? insertReason(ctx) : convertReason(ctx);
  const roles = roleMapMenuTypes(
    state.meta?.roleMap,
    state.idx.order.map((id) => state.idx.byId.get(id)?.t ?? ""),
  );
  const apply = (type: string) => {
    if (!type) {
      if (reason) engine.info(reason);
      return;
    }
    if (reason) {
      engine.info(reason);
      return;
    }
    if (mode === "insert") void engine.insertRole(type);
    else engine.run(`tag:${type}`);
  };
  const tip = (type: string) => engine.shortcutFor(`tag:${type}`);
  const id = (type: string) => `ribbon-${mode}-${type}`;

  return (
    <>
      <div className="rgroup" role="group" aria-label="Basic">
        <div className="cmds">
          <CmdButton label="Paragraph" icon="paragraph" primary reason={reason} shortcut={prettyChord(tip("P"))} testId={id("P")} onClick={() => apply("P")} />
          <CmdButton label="H" reason={reason} shortcut={prettyChord(tip("H"))} testId={id("H")} onClick={() => apply("H")} />
          <div className="hgrid" role="group" aria-label="Heading levels">
            {HEADINGS.map((h) => (
              <CmdButton key={h} label={h} reason={reason} shortcut={prettyChord(tip(h))} testId={id(h)} onClick={() => apply(h)} />
            ))}
          </div>
        </div>
        <div className="cap">Basic</div>
      </div>
      <div className="rgroup" role="group" aria-label="Figure">
        <div className="cmds">
          <CmdButton label="Figure" icon="figure" primary reason={reason} shortcut={prettyChord(tip("Figure"))} testId={id("Figure")} onClick={() => apply("Figure")} />
          <CmdButton label="Caption" reason={reason} shortcut={prettyChord(tip("Caption"))} testId={id("Caption")} onClick={() => apply("Caption")} />
        </div>
        <div className="cap">Figure</div>
      </div>
      <div className="rgroup" role="group" aria-label="Table">
        <div className="cmds">
          <CmdButton label="Table" icon="table" primary reason={reason} shortcut={prettyChord(tip("Table"))} testId={id("Table")} onClick={() => apply("Table")} />
          <div className="stack">
            {["TR", "TH", "TD"].map((t) => (
              <CmdButton key={t} label={t} reason={reason} shortcut={prettyChord(tip(t))} testId={id(t)} onClick={() => apply(t)} />
            ))}
          </div>
        </div>
        <div className="cap">Table</div>
      </div>
      <div className="rgroup" role="group" aria-label="List">
        <div className="cmds">
          <CmdButton label="List" icon="list" primary reason={reason} shortcut={prettyChord(tip("L"))} testId={id("L")} onClick={() => apply("L")} />
          <div className="stack">
            {[
              ["LI", "LI"],
              ["Lbl", "Lbl"],
              ["LBody", "LBody"],
            ].map(([t, label]) => (
              <CmdButton key={t} label={label} reason={reason} shortcut={prettyChord(tip(t))} testId={id(t)} onClick={() => apply(t)} />
            ))}
          </div>
        </div>
        <div className="cap">List</div>
      </div>
      <div className="rgroup" role="group" aria-label="Other Tags">
        <div className="cmds wrap">
          {OTHER.map(([t, label]) => (
            <CmdButton key={t} label={label} reason={reason} shortcut={prettyChord(tip(t))} testId={id(t)} onClick={() => apply(t)} />
          ))}
          <RibbonMenu label="Standard tags" disabled={!state.doc.open} hint={reason} items={standardMenuTypes()} testId={`ribbon-${mode}-standard`} onPick={apply} />
          {roles.length > 0 && <RibbonMenu label="Role map tags" disabled={!state.doc.open} hint={reason} items={roles} testId={`ribbon-${mode}-roles`} onPick={apply} />}
        </div>
        <div className="cap">Other Tags</div>
      </div>
      <div className="rgroup" role="group" aria-label="Structure">
        <div className="cmds">
          <CmdButton
            label="Wrap in Parent"
            reason={wrapReason(ctx)}
            shortcut={prettyChord(engine.shortcutFor("wrap"))}
            testId="ribbon-wrap"
            onClick={() => {
              const why = wrapReason(ctx);
              if (why) engine.info(why);
              else engine.run("wrap");
            }}
          />
          <CmdButton
            label="Create Tag Tree"
            primary
            reason={createTreeReason(ctx)}
            testId="ribbon-create-tree"
            onClick={() => {
              const why = createTreeReason(ctx);
              if (why) engine.info(why);
              else void engine.initTags();
            }}
          />
        </div>
        <div className="cap">Structure</div>
      </div>
    </>
  );
}

const WINDOWS: Array<{ id: string; label: string; group: string; icon: string }> = [
  { id: "tags", label: "Tags", group: "Views", icon: "list" },
  { id: "content", label: "Untagged Content", group: "Views", icon: "doc" },
  { id: "properties", label: "Properties", group: "Views", icon: "window" },
  { id: "bookmarks", label: "Bookmarks", group: "Views", icon: "list" },
  { id: "meta", label: "Metadata", group: "Views", icon: "doc" },
  { id: "checker", label: "Checker", group: "Checking", icon: "check" },
  { id: "results", label: "Results", group: "Checking", icon: "check" },
  { id: "search", label: "Search Tags", group: "Checking", icon: "search" },
  { id: "roles", label: "Role Map", group: "Checking", icon: "list" },
  { id: "table", label: "Table Editor", group: "Checking", icon: "table" },
  { id: "fonts", label: "Fonts", group: "Tools", icon: "doc" },
  { id: "fields", label: "Form Tooltips", group: "Tools", icon: "doc" },
  { id: "bulk", label: "Bulk Tools", group: "Tools", icon: "list" },
  { id: "batch", label: "Batch Check", group: "Tools", icon: "check" },
];

function windowPressed(id: string, state: EngineState): boolean {
  const section = state.toolSection;
  switch (id) {
    case "tags":
      return state.view === "tags" && !section && !state.searchOpen;
    case "content":
      return state.view === "content";
    case "properties":
      return state.view === "tags" && section === "properties";
    case "bookmarks":
      return state.view === "document" && section === "bookmarks";
    case "meta":
      return state.view === "document" && section === "meta";
    case "checker":
      return state.view === "report" && section === "checker";
    case "results":
      return state.view === "report" && section === "results";
    case "search":
      return state.searchOpen;
    case "roles":
      return state.view === "document" && section === "roles";
    case "table":
      return state.view === "table";
    case "fonts":
      return state.view === "document" && section === "fonts";
    case "fields":
      return state.view === "document" && section === "fields";
    case "bulk":
      return state.view === "bulk" && section !== "batch";
    case "batch":
      return state.view === "bulk" && section === "batch";
    default:
      return false;
  }
}

function openWindow(engine: Engine, id: string) {
  switch (id) {
    case "tags":
      return engine.openTool("tags");
    case "content":
      return engine.openTool("content");
    case "properties":
      return engine.openTool("tags", "properties");
    case "bookmarks":
      return engine.openTool("document", "bookmarks");
    case "meta":
      return engine.openTool("document", "meta", "meta-title");
    case "checker":
      return engine.openTool("report", "checker", "profile");
    case "results":
      return engine.openTool("report", "results");
    case "search":
      return engine.run("search");
    case "roles":
      return engine.openTool("document", "roles");
    case "table":
      return engine.openTool("table");
    case "fonts":
      return engine.openTool("document", "fonts");
    case "fields":
      return engine.openTool("document", "fields");
    case "bulk":
      return engine.openTool("bulk");
    case "batch":
      return engine.openTool("bulk", "batch");
    default:
      return undefined;
  }
}

export function Ribbon({ engine, state, file }: { engine: Engine; state: EngineState; file: RibbonFileProps }) {
  const [tab, setTab] = useState<RibbonTab>("insert");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const docReason = documentReason(file.docOpen);

  const onTabKey = (e: React.KeyboardEvent) => {
    const i = RIBBON_TABS.indexOf(tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % RIBBON_TABS.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + RIBBON_TABS.length) % RIBBON_TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = RIBBON_TABS.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const id = RIBBON_TABS[next];
    setTab(id);
    tabRefs.current[next]?.focus();
  };

  const goDoc = (section: string, focusId: string) => {
    if (docReason) {
      engine.info(docReason);
      return;
    }
    engine.openTool("document", section, focusId);
  };

  return (
    <div className="ribbon" data-ribbon-field data-testid="ribbon">
      <div className="qa" role="toolbar" aria-label="Quick access">
        <span className="brand">CommonPDF</span>
        <button type="button" data-testid="open" title="Open a PDF (Ctrl+O)" onClick={file.onOpen}>
          <Glyph name="open" /> Open
        </button>
        <button type="button" data-testid="save" title="Save (Ctrl+S)" disabled={!file.docOpen} onClick={file.onSave}>
          <Glyph name="save" /> Save
        </button>
        <button type="button" data-testid="undo" title={state.canUndo ? "Undo (Ctrl+Z)" : "Nothing to undo"} aria-disabled={state.canUndo ? undefined : true} onClick={() => (state.canUndo ? engine.run("undo") : engine.info("Nothing to undo"))}>
          <Glyph name="undo" /> Undo
        </button>
        <button type="button" data-testid="redo" title={state.canRedo ? "Redo (Ctrl+Y)" : "Nothing to redo"} aria-disabled={state.canRedo ? undefined : true} onClick={() => (state.canRedo ? engine.run("redo") : engine.info("Nothing to redo"))}>
          <Glyph name="redo" /> Redo
        </button>
        <span className="sep" />
        <button type="button" data-testid="save-as" title="Save as (Ctrl+Shift+S)" disabled={!file.docOpen} onClick={file.onSaveAs}>
          Save as…
        </button>
        <button type="button" title="Close (Ctrl+W)" disabled={!file.docOpen} onClick={file.onClose}>
          Close
        </button>
        {file.docOpen && file.zoomLabel && (
          <>
            <span className="sep" />
            <button type="button" title="Zoom out (Ctrl+-)" aria-label="Zoom out" onClick={file.onZoomOut}>
              −
            </button>
            <span className="zoom" data-testid="zoom">
              {file.zoomLabel}
            </span>
            <button type="button" title="Zoom in (Ctrl+=)" aria-label="Zoom in" onClick={file.onZoomIn}>
              +
            </button>
            <button type="button" className={file.fitWidth ? "on" : ""} title="Fit width (Ctrl+0)" onClick={file.onFit}>
              Fit width
            </button>
            {file.pageLabel && (
              <span className="pageno" data-testid="page-indicator">
                {file.pageLabel}
              </span>
            )}
          </>
        )}
        <span className="spacer" />
        {file.busy && <span className="busy">{file.busy}</span>}
        {file.docOpen && (
          <span className="file" title={file.docPath} data-testid="file-name">
            {file.dirty && (
              <span className="dirty" data-testid="dirty" aria-label="Unsaved changes">
                ●
              </span>
            )}
            {file.docName}
          </span>
        )}
      </div>

      <div className="ribbon-tabs" role="tablist" aria-label="Ribbon" onKeyDown={onTabKey}>
        {RIBBON_TABS.map((id, i) => (
          <button
            type="button"
            key={id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            role="tab"
            id={`ribbon-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`ribbon-panel-${id}`}
            tabIndex={tab === id ? 0 : -1}
            data-testid={`ribbon-tab-${id}`}
            onClick={() => setTab(id)}
          >
            {TAB_LABEL[id]}
          </button>
        ))}
      </div>

      <div className="ribbon-body" id={`ribbon-panel-${tab}`} role="tabpanel" aria-labelledby={`ribbon-tab-${tab}`} data-testid="ribbon-body">
        {tab === "settings" ? (
          <>
            <div className="rgroup" role="group" aria-label="Page">
              <div className="cmds">
                <CmdButton
                  label="Show reading order"
                  icon="order"
                  pressed={state.orderOverlay}
                  reason={docReason}
                  shortcut={prettyChord(engine.shortcutFor("readingOrder"))}
                  testId="ribbon-reading-order"
                  onClick={() => (docReason ? engine.info(docReason) : engine.run("readingOrder"))}
                />
              </div>
              <div className="cap">Page</div>
            </div>
            <div className="rgroup" role="group" aria-label="Document">
              <div className="cmds wrap">
                <CmdButton label="Title" reason={docReason} testId="ribbon-doc-title" onClick={() => goDoc("meta", "meta-title")} />
                <CmdButton label="Language" reason={docReason} testId="ribbon-doc-lang" onClick={() => goDoc("meta", "meta-lang")} />
                <CmdButton label="Display document title" reason={docReason} testId="ribbon-doc-display" onClick={() => goDoc("meta", "meta-display")} />
                <CmdButton label="PDF/UA identifier" reason={docReason} testId="ribbon-doc-pdfua" onClick={() => goDoc("meta", "meta-pdfua")} />
                <CmdButton label="Tab order" reason={docReason} testId="ribbon-doc-tabs" onClick={() => goDoc("meta", "meta-tabs")} />
              </div>
              <div className="cap">Document</div>
            </div>
            <div className="rgroup" role="group" aria-label="Application">
              <div className="cmds">
                <button
                  type="button"
                  className={`rbtn primary${file.offer ? " update" : ""}`}
                  data-testid="update"
                  disabled={file.updating}
                  title={file.offer ? `Install CommonPDF ${file.offer.version} and restart` : "Check for a new version"}
                  onClick={file.onUpdate}
                >
                  <Glyph name="check" />
                  <span>{file.updateLabel ?? (file.offer ? `Update to ${file.offer.version}` : "Updates")}</span>
                </button>
              </div>
              <div className="cap">Application</div>
            </div>
          </>
        ) : tab === "windows" ? (
          <>
            <div className="rgroup" role="group" aria-label="Layout">
              <div className="cmds">
                <CmdButton label="Reset Workspace Layout" reason={null} testId="workspace-reset" onClick={() => file.onResetLayout?.()} />
              </div>
              <div className="cap">Layout</div>
            </div>
            {["Views", "Checking", "Tools"].map((group) => (
              <div key={group} className="rgroup" role="group" aria-label={group}>
                <div className="cmds">
                  {WINDOWS.filter((w) => w.group === group).map((w) => (
                    <CmdButton
                      key={w.id}
                      label={w.label}
                      icon={w.icon}
                      primary
                      pressed={windowPressed(w.id, state)}
                      reason={docReason}
                      testId={`ribbon-window-${w.id}`}
                      onClick={() => (docReason ? engine.info(docReason) : openWindow(engine, w.id))}
                    />
                  ))}
                </div>
                <div className="cap">{group}</div>
              </div>
            ))}
          </>
        ) : (
          <TagRibbon mode={tab} engine={engine} state={state} />
        )}
        <div className="ribbon-fill" />
      </div>
    </div>
  );
}
