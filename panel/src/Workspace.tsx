import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BulkView } from "./BulkView";
import { ContentView } from "./ContentView";
import { BookmarksSection, DocumentView } from "./DocumentView";
import type { Engine, EngineState, UserPrompt, ViewId } from "./engine";
import type { PdfHost } from "./pdf/host";
import { useRemediationKeys } from "./Panel";
import { Help, Palette } from "./Overlays";
import { Properties, focusTree } from "./Properties";
import { ReportView } from "./ReportView";
import { SearchBar, TagsView } from "./TagsView";
import { TableEditor } from "./TableEditor";
import { VeraPdfView } from "./VeraPdfView";
import { useEngine } from "./useEngine";
import {
  TOOL_LABEL,
  applyDrop,
  clampFloats,
  closeTool,
  defaultLayout,
  dock,
  floatTool,
  groupWith,
  hitDrop,
  isOpen,
  openTools,
  parseLayout,
  placeBeside,
  raiseFloat,
  resizeFloat,
  resizeBottom,
  resizeSide,
  resizeStack,
  reveal,
  type Drop,
  type Group,
  type Rect,
  type Side,
  type ToolId,
  type WorkspaceLayout,
} from "./workspaceLayout";

function toolFor(view: ViewId, section: string | null): ToolId | null {
  if (section === "properties") return "properties";
  if (section === "search") return "search";
  if (section === "bookmarks") return "bookmarks";
  switch (view) {
    case "tags":
      return "tags";
    case "content":
      return "content";
    case "document":
      return "document";
    case "table":
      return "table";
    case "verapdf":
      return "verapdf";
    case "report":
      return "results";
    case "bulk":
      return "bulk";
    default:
      return null;
  }
}

function focusOf(id: ToolId): { view: ViewId; section: string | null } {
  switch (id) {
    case "properties":
      return { view: "tags", section: "properties" };
    case "search":
      return { view: "tags", section: "search" };
    case "bookmarks":
      return { view: "document", section: "bookmarks" };
    case "content":
      return { view: "content", section: null };
    case "results":
      return { view: "report", section: "results" };
    case "table":
      return { view: "table", section: null };
    case "verapdf":
      return { view: "verapdf", section: null };
    case "document":
      return { view: "document", section: "meta" };
    case "bulk":
      return { view: "bulk", section: null };
    default:
      return { view: "tags", section: null };
  }
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

export function Workspace({
  engine,
  host,
  center,
  showUntagged,
}: {
  engine: Engine;
  host: PdfHost;
  center: React.ReactNode;
  showUntagged: (open: boolean) => void;
}) {
  const state = useEngine(engine);
  useRemediationKeys(engine);
  const [layout, setLayout] = useState<WorkspaceLayout>(() => parseLayout(host.settings.workspace));
  const [drag, setDrag] = useState<{ id: ToolId; drop: Drop } | null>(null);
  const [menu, setMenu] = useState<ToolId | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const rootRef = useRef<HTMLDivElement>(null);
  const parkRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<ToolId | null>(null);
  const opened = openTools(layout);
  const openKey = opened.join(",");
  const slots = useRef<Partial<Record<ToolId, HTMLDivElement>>>({});
  const attachers = useRef<Partial<Record<ToolId, (el: HTMLDivElement | null) => void>>>({});
  const slotFor = (id: ToolId) => {
    let slot = slots.current[id];
    if (!slot) {
      slot = document.createElement("div");
      slot.className = "dock-body-slot";
      slots.current[id] = slot;
    }
    return slot;
  };

  const commit = (next: WorkspaceLayout, focus?: ToolId) => {
    const clamped = rootRef.current ? clampFloats(next, rootRef.current.clientWidth, rootRef.current.clientHeight) : next;
    if (focus) pendingFocus.current = focus;
    setLayout(clamped);
    void host.saveWorkspace(clamped);
  };

  useEffect(() => {
    engine.onArrange = (view, section) => {
      const id = toolFor(view, section);
      if (!id) return;
      const next = reveal(layoutRef.current, id);
      commit(next, id);
    };
    return () => {
      engine.onArrange = null;
    };
  }, [engine, host]);

  useEffect(() => {
    showUntagged(openKey.split(",").includes("content"));
  }, [openKey, showUntagged]);

  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    document.querySelector<HTMLElement>(`[data-dock-title="${id}"]`)?.focus();
  }, [layout]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ro = new ResizeObserver(() => {
      const next = clampFloats(layoutRef.current, root.clientWidth, root.clientHeight);
      if (next !== layoutRef.current) {
        setLayout(next);
        void host.saveWorkspace(next);
      }
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, [host]);

  useEffect(() => {
    host.arrangeReset = () => commit(defaultLayout());
    return () => {
      host.arrangeReset = null;
    };
  }, [host]);

  useEffect(() => {
    host.focusPanelHandler = () => {
      const id = layoutRef.current.lastActive;
      if (!id || !isOpen(layoutRef.current, id) || id === "tags") focusTree(true);
      else document.querySelector<HTMLElement>(`[data-tool="${id}"] [data-dock-body]`)?.focus();
    };
  }, [host]);

  useEffect(() => {
    if (state.view === "tags" && !state.overlay && !state.editing && !state.searchOpen && !state.toolSection) focusTree();
  }, [state.overlay, state.editing, state.view, state.searchOpen, state.toolSection]);

  useEffect(() => {
    if (!state.toolSection || state.toolSection === "search") return;
    let cancelled = false;
    let tries = 0;
    let timer = 0;
    const go = () => {
      if (cancelled) return;
      const root = document.querySelector<HTMLElement>(`[data-section="${state.toolSection}"]`);
      const target = state.toolFocus ? document.querySelector<HTMLElement>(`[data-testid="${state.toolFocus}"]`) : null;
      if (!root && !target) {
        if (tries++ < 20) timer = window.setTimeout(go, 50);
        return;
      }
      (root ?? target)?.scrollIntoView({ block: "nearest" });
      const focusable =
        target ??
        (root && (root.matches("input, select, button, summary, [tabindex]") ? root : root.querySelector<HTMLElement>("input, select, button, summary, [tabindex]")));
      focusable?.focus();
    };
    timer = window.setTimeout(go, 40);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [state.toolSection, state.toolFocus, state.view]);

  const attachSlot = (id: ToolId) =>
    (attachers.current[id] ??= (el: HTMLDivElement | null) => {
      const slot = slots.current[id];
      if (!slot) return;
      const home = el ?? parkRef.current;
      if (home && slot.parentElement !== home) home.appendChild(slot);
    });

  const note = (id: ToolId) => {
    const focus = focusOf(id);
    engine.noteFocus(focus.view, focus.section);
    const raised = raiseFloat(layoutRef.current, id);
    if (raised !== layoutRef.current) commit(raised);
    else if (layoutRef.current.lastActive !== id) commit({ ...layoutRef.current, lastActive: id });
  };

  const measureDrop = (px: number, py: number): Drop => {
    const root = rootRef.current!;
    const workspace = rectOf(root);
    const pageEl = root.querySelector("[data-testid=pageview], .workspace-center");
    const page = pageEl ? rectOf(pageEl) : workspace;
    const groups = [...root.querySelectorAll<HTMLElement>("[data-group]")].map((el) => ({
      tool: el.dataset.group as ToolId,
      rect: rectOf(el),
    }));
    return hitDrop(px, py, workspace, page, groups);
  };

  const startDrag = (id: ToolId, event: React.PointerEvent) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".dock-icon, [role=menu]")) return;
    event.preventDefault();
    setMenu(null);
    const move = (e: PointerEvent) => setDrag({ id, drop: measureDrop(e.clientX, e.clientY) });
    const end = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("keydown", onEsc);
      const drop = measureDrop(e.clientX, e.clientY);
      setDrag(null);
      commit(applyDrop(layoutRef.current, id, drop), id);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("keydown", onEsc);
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("keydown", onEsc, true);
    setDrag({ id, drop: measureDrop(event.clientX, event.clientY) });
  };

  const preview = drag ? previewRect(drag.drop, rootRef.current) : null;

  return (
    <div
      className={`workspace${drag ? " dragging" : ""}`}
      ref={rootRef}
      data-testid="workspace"
      onFocusCapture={(e) => {
        const tool = (e.target as HTMLElement).closest<HTMLElement>("[data-tool]");
        if (tool?.dataset.tool) note(tool.dataset.tool as ToolId);
      }}
    >
      <div className="workspace-row">
      {layout.left && (
        <Column side="left" column={layout.left} layout={layout} menu={menu} setMenu={setMenu} startDrag={startDrag} attachSlot={attachSlot} commit={commit} active={layout.lastActive} engine={engine} state={state} />
      )}
      {layout.left && (
        <div
          className="dock-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panels on the left"
          tabIndex={0}
          data-dock-chrome
          data-testid="splitter-left"
          onKeyDown={(e) => resizeByKey(e, layout, "left", commit)}
          onPointerDown={(e) => dragSplit(e, "left", layoutRef, commit)}
        />
      )}
      <div className="workspace-center">
        <div className="workspace-center-page">{center}</div>
        {layout.bottom && (
          <>
            <div
              className="dock-split h"
              role="separator"
              aria-orientation="horizontal"
              aria-label={`Resize ${TOOL_LABEL[layout.bottom.tool]}`}
              tabIndex={0}
              data-dock-chrome
              data-testid="splitter-bottom"
              onKeyDown={(e) => {
                if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                e.preventDefault();
                commit(resizeBottom(layout, layout.bottom!.height + (e.key === "ArrowUp" ? 24 : -24)));
              }}
              onPointerDown={(e) => dragBottom(e, layoutRef, commit)}
            />
            <div className="dock-bottom" style={{ height: layout.bottom.height }} data-group={layout.bottom.tool}>
              <GroupFrame
                group={{ id: "bottom", tabs: [layout.bottom.tool], active: layout.bottom.tool, size: 1 }}
                layout={layout}
                menu={menu}
                setMenu={setMenu}
                startDrag={startDrag}
                attachSlot={attachSlot}
                commit={commit}
                active={layout.lastActive}
                engine={engine}
                state={state}
              />
            </div>
          </>
        )}
      </div>
      {layout.right && (
        <div
          className="dock-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panels on the right"
          tabIndex={0}
          data-dock-chrome
          data-testid="splitter-right"
          onKeyDown={(e) => resizeByKey(e, layout, "right", commit)}
          onPointerDown={(e) => dragSplit(e, "right", layoutRef, commit)}
        />
      )}
      {layout.right && (
        <Column side="right" column={layout.right} layout={layout} menu={menu} setMenu={setMenu} startDrag={startDrag} attachSlot={attachSlot} commit={commit} active={layout.lastActive} engine={engine} state={state} />
      )}
      </div>
      {layout.floats.map((f) => (
        <div
          key={f.id}
          className="dock-float"
          data-tool={f.id}
          style={{ left: f.x, top: f.y, width: f.w, height: f.h, zIndex: 5 + f.z }}
          onPointerDown={() => note(f.id)}
        >
          <GroupFrame
            group={{ id: f.id, tabs: [f.id], active: f.id, size: 1 }}
            layout={layout}
            menu={menu}
            setMenu={setMenu}
            startDrag={startDrag}
            attachSlot={attachSlot}
            commit={commit}
            active={layout.lastActive}
            engine={engine}
            state={state}
          />
          <button
            type="button"
            className="dock-resize"
            data-dock-chrome
            aria-label={`Resize ${TOOL_LABEL[f.id]}. Arrow keys resize. Shift plus arrow keys move.`}
            onKeyDown={(e) => resizeFloatKey(e, layout, f.id, commit)}
          />
        </div>
      ))}
      {preview && <div className="dock-preview" data-testid="dock-preview" style={preview} />}
      <div ref={parkRef} hidden />
      {opened.map((id) => createPortal(<ToolBody id={id} engine={engine} state={state} />, slotFor(id), id))}
      {state.prompt && <PromptDialog engine={engine} prompt={state.prompt} />}
      <footer className="status" role="status" aria-live="polite" data-testid="status">
        <button type="button" className="icon" onClick={() => engine.run("refresh")} title="Reload tag tree (F5)" aria-label="Reload tag tree">
          {"\u21BB"}
        </button>
        <button type="button" className="icon" onClick={() => engine.run("help")} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
          ?
        </button>
        <span className={state.status?.kind === "error" ? "err" : ""}>{state.status?.text ?? "Ready · press ? for shortcuts"}</span>
        <span className="spacer" />
        {(state.cutSelection.length || state.contentCutSelection.length) > 0 && <span>{state.cutSelection.length + state.contentCutSelection.length} elements ready to paste</span>}
        {engine.selectionSummary() && <span>{engine.selectionSummary()}</span>}
        {state.status?.ms !== undefined && <span className="ms">{state.status.ms} ms</span>}
        <span className="ver">v{state.version}</span>
      </footer>
      {state.overlay?.kind === "palette" && <Palette engine={engine} state={state} />}
      {state.overlay?.kind === "help" && <Help engine={engine} state={state} />}
    </div>
  );
}

function Column({
  side,
  column,
  layout,
  menu,
  setMenu,
  startDrag,
  attachSlot,
  commit,
  active,
  engine,
  state,
}: {
  side: "left" | "right";
  column: Side;
  layout: WorkspaceLayout;
  menu: ToolId | null;
  setMenu: (id: ToolId | null) => void;
  startDrag: (id: ToolId, event: React.PointerEvent) => void;
  attachSlot: (id: ToolId) => (el: HTMLDivElement | null) => void;
  commit: (next: WorkspaceLayout, focus?: ToolId) => void;
  active: ToolId | null;
  engine: Engine;
  state: EngineState;
}) {
  return (
    <div className="dock-column" style={{ width: column.width }} data-testid={`dock-${side}`}>
      {column.groups.map((group, index) => (
        <div key={group.id} className="dock-group-wrap" style={{ flex: group.size }} data-group={group.active}>
          {index > 0 && (
            <div
              className="dock-split h"
              role="separator"
              aria-orientation="horizontal"
              aria-label={`Resize ${TOOL_LABEL[column.groups[index - 1].active]} and ${TOOL_LABEL[group.active]}`}
              tabIndex={0}
              data-dock-chrome
              data-testid={`splitter-${side}-${index}`}
              onKeyDown={(e) => resizeStackKey(e, layout, side, index - 1, commit)}
              onPointerDown={(e) => dragStack(e, side, index - 1, layout, commit)}
            />
          )}
          <GroupFrame group={group} layout={layout} menu={menu} setMenu={setMenu} startDrag={startDrag} attachSlot={attachSlot} commit={commit} active={active} engine={engine} state={state} />
        </div>
      ))}
    </div>
  );
}

function GroupFrame({
  group,
  layout,
  menu,
  setMenu,
  startDrag,
  attachSlot,
  commit,
  active,
  engine,
  state,
}: {
  group: Group;
  layout: WorkspaceLayout;
  menu: ToolId | null;
  setMenu: (id: ToolId | null) => void;
  startDrag: (id: ToolId, event: React.PointerEvent) => void;
  attachSlot: (id: ToolId) => (el: HTMLDivElement | null) => void;
  commit: (next: WorkspaceLayout, focus?: ToolId) => void;
  active: ToolId | null;
  engine: Engine;
  state: EngineState;
}) {
  const id = group.active;
  return (
    <section className={`dock-panel${active === id ? " active" : ""}`} data-tool={id} aria-label={TOOL_LABEL[id]} data-testid={`dock-panel-${id}`}>
      <div className="dock-titlebar" data-dock-chrome>
        <div role="tablist" aria-label={`${TOOL_LABEL[id]} group`} className="dock-tabs">
          {group.tabs.map((tab, index) => (
            <button
              type="button"
              key={tab}
              role="tab"
              id={`dock-tab-${tab}`}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              className={tab === id ? "on" : ""}
              data-dock-title={tab}
              data-testid={`dock-tab-${tab}`}
              onPointerDown={(e) => startDrag(tab, e)}
              onClick={() => commit(reveal(layout, tab))}
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                e.stopPropagation();
                const dir = e.key === "ArrowRight" ? 1 : -1;
                const next = group.tabs[(index + dir + group.tabs.length) % group.tabs.length];
                commit(reveal(layout, next), next);
              }}
            >
              {TOOL_LABEL[tab]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="dock-icon"
          aria-haspopup="menu"
          aria-expanded={menu === id}
          aria-label={`${TOOL_LABEL[id]} panel options`}
          data-testid={`dock-options-${id}`}
          onClick={() => setMenu(menu === id ? null : id)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            e.stopPropagation();
            setMenu(id);
          }}
        >
          ▾
        </button>
        <button
          type="button"
          className="dock-icon"
          aria-label={`Close ${TOOL_LABEL[id]}`}
          data-testid={`dock-close-${id}`}
          onClick={() => {
            commit(closeTool(layout, id));
            document.querySelector<HTMLElement>("[data-testid=pageview]")?.focus();
          }}
        >
          ×
        </button>
        {menu === id && <PanelMenu id={id} layout={layout} commit={commit} close={() => setMenu(null)} engine={engine} state={state} />}
      </div>
      <div className="dock-body" data-dock-body tabIndex={-1} ref={attachSlot(id)} />
    </section>
  );
}

function PanelMenu({ id, layout, commit, close, engine, state }: { id: ToolId; layout: WorkspaceLayout; commit: (next: WorkspaceLayout, focus?: ToolId) => void; close: () => void; engine: Engine; state: EngineState }) {
  const others = openTools(layout).filter((tool) => tool !== id);
  const docked = others.filter((tool) => !layout.floats.some((f) => f.id === tool));
  const items: Array<{ label: string; checked?: boolean; run: () => void }> = [
    ...(id === "tags"
      ? [
          { label: "Show mapped roles", checked: state.settings.tagDisplay.mappedRoles, run: () => engine.setTagDisplay({ mappedRoles: !state.settings.tagDisplay.mappedRoles }) },
          { label: "Show page numbers", checked: state.settings.tagDisplay.pageNumbers, run: () => engine.setTagDisplay({ pageNumbers: !state.settings.tagDisplay.pageNumbers }) },
          { label: "Show inline descriptions", checked: state.settings.tagDisplay.inlineDescriptions, run: () => engine.setTagDisplay({ inlineDescriptions: !state.settings.tagDisplay.inlineDescriptions }) },
          { label: "Show Content Nodes", checked: state.settings.tagDisplay.contentNodes, run: () => engine.setTagDisplay({ contentNodes: !state.settings.tagDisplay.contentNodes }) },
          { label: "Show Text Content", checked: state.settings.tagDisplay.textContent, run: () => engine.setTagDisplay({ textContent: !state.settings.tagDisplay.textContent }) },
          { label: "Show Graphics Content", checked: state.settings.tagDisplay.graphicsContent, run: () => engine.setTagDisplay({ graphicsContent: !state.settings.tagDisplay.graphicsContent }) },
          { label: "Show Object References", checked: state.settings.tagDisplay.objectReferences, run: () => engine.setTagDisplay({ objectReferences: !state.settings.tagDisplay.objectReferences }) },
          { label: "Show MCID Values", checked: state.settings.tagDisplay.mcidValues, run: () => engine.setTagDisplay({ mcidValues: !state.settings.tagDisplay.mcidValues }) },
          { label: "Show Content Types", checked: state.settings.tagDisplay.contentTypes, run: () => engine.setTagDisplay({ contentTypes: !state.settings.tagDisplay.contentTypes }) },
          { label: "Expand All", run: () => engine.expandAll() },
          { label: "Collapse All", run: () => engine.collapseAll() },
          { label: "Expand Selected Branch", run: () => engine.expandBranch() },
          { label: "Collapse Selected Branch", run: () => engine.collapseBranch() },
        ]
      : []),
    { label: "Dock Left", run: () => commit(dock(layout, id, "left"), id) },
    { label: "Dock Right", run: () => commit(dock(layout, id, "right"), id) },
    { label: "Float", run: () => commit(floatTool(layout, id, (layout.left?.width ?? 0) + 32, 32), id) },
    ...docked.map((tool) => ({ label: `Place Below ${TOOL_LABEL[tool]}`, run: () => commit(placeBeside(layout, id, tool, "below"), id) })),
    ...others.map((tool) => ({ label: `Group as Tab With ${TOOL_LABEL[tool]}`, run: () => commit(groupWith(layout, id, tool), id) })),
    { label: "Close", run: () => { commit(closeTool(layout, id)); document.querySelector<HTMLElement>("[data-testid=pageview]")?.focus(); } },
  ];
  const [cursor, setCursor] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => refs.current[cursor]?.focus(), [cursor]);
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [close]);
  const choose = (index: number) => {
    const item = items[index];
    if (!item) return;
    if (item.checked !== undefined) {
      item.run();
      return;
    }
    close();
    item.run();
  };
  return (
    <div
      role="menu"
      aria-label={`${TOOL_LABEL[id]} panel options`}
      className="dock-menu"
      data-dock-chrome
      data-testid={`dock-menu-${id}`}
      ref={root}
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          close();
          document.querySelector<HTMLElement>(`[data-testid="dock-options-${id}"]`)?.focus();
          return;
        }
        if (e.key === "ArrowDown") return setCursor((c) => Math.min(items.length - 1, c + 1));
        if (e.key === "ArrowUp") return setCursor((c) => Math.max(0, c - 1));
        if (e.key === "Home") return setCursor(0);
        if (e.key === "End") return setCursor(items.length - 1);
        if (e.key === "Enter" || e.key === " ") choose(cursor);
      }}
    >
      {items.map((item, index) => (
        <button
          type="button"
          key={item.label}
          role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
          aria-checked={item.checked}
          ref={(el) => {
            refs.current[index] = el;
          }}
          className={index === cursor ? "on" : ""}
          tabIndex={-1}
          onMouseEnter={() => setCursor(index)}
          onClick={() => choose(index)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function ToolBody({ id, engine, state }: { id: ToolId; engine: Engine; state: EngineState }) {
  if (!state.connected) return <div className="empty-state">Starting…</div>;
  if (!state.doc.open) return <div className="empty-state">Open a PDF (Ctrl+O) to use {TOOL_LABEL[id]}.</div>;
  if (id === "tags" && !state.doc.tagged)
    return (
      <div className="empty-state" data-testid="untagged-doc">
        <p>This document has no tags yet.</p>
        <p>
          <button className="primary" data-testid="init-tags" onClick={() => void engine.initTags()}>
            Create tag tree
          </button>
        </p>
        <p>Then tag the page content from Untagged Content: select items and press a tag key, or mark them as artifacts.</p>
      </div>
    );
  switch (id) {
    case "tags":
      return <TagsView engine={engine} state={state} embedSearch={false} showProperties={false} />;
    case "properties":
      return <Properties engine={engine} state={state} />;
    case "bookmarks":
      return <BookmarksSection engine={engine} state={state} />;
    case "content":
      return <ContentView engine={engine} state={state} />;
    case "results":
      return <ReportView engine={engine} state={state} />;
    case "search":
      return (
        <div className="view">
          <SearchBar engine={engine} state={state} />
        </div>
      );
    case "table":
      return <TableEditor engine={engine} state={state} />;
    case "verapdf":
      return <VeraPdfView engine={engine} state={state} />;
    case "document":
      return <DocumentView engine={engine} state={state} bookmarks={false} />;
    case "bulk":
      return <BulkView engine={engine} state={state} />;
    default:
      return null;
  }
}

function resizeByKey(e: React.KeyboardEvent, layout: WorkspaceLayout, side: "left" | "right", commit: (next: WorkspaceLayout) => void) {
  const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (!dir) return;
  e.preventDefault();
  e.stopPropagation();
  const sign = side === "left" ? 1 : -1;
  commit(resizeSide(layout, side, (layout[side]?.width ?? 360) + dir * sign * 24));
}

function resizeStackKey(e: React.KeyboardEvent, layout: WorkspaceLayout, side: "left" | "right", index: number, commit: (next: WorkspaceLayout) => void) {
  const dir = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (!dir) return;
  e.preventDefault();
  e.stopPropagation();
  const height = (e.currentTarget.parentElement?.parentElement?.clientHeight ?? 400);
  commit(resizeStack(layout, side, index, dir * 24, height));
}

function resizeFloatKey(e: React.KeyboardEvent, layout: WorkspaceLayout, id: ToolId, commit: (next: WorkspaceLayout) => void) {
  const f = layout.floats.find((item) => item.id === id);
  if (!f) return;
  const step = e.shiftKey ? 24 : 0;
  const grow = e.shiftKey ? 0 : 24;
  let next = layout;
  if (e.key === "ArrowRight") next = step ? moveFloatBy(layout, id, step, 0) : resizeFloat(layout, id, f.w + grow, f.h);
  else if (e.key === "ArrowLeft") next = step ? moveFloatBy(layout, id, -step, 0) : resizeFloat(layout, id, f.w - grow, f.h);
  else if (e.key === "ArrowDown") next = step ? moveFloatBy(layout, id, 0, step) : resizeFloat(layout, id, f.w, f.h + grow);
  else if (e.key === "ArrowUp") next = step ? moveFloatBy(layout, id, 0, -step) : resizeFloat(layout, id, f.w, f.h - grow);
  else return;
  e.preventDefault();
  e.stopPropagation();
  commit(next);
}

function moveFloatBy(layout: WorkspaceLayout, id: ToolId, dx: number, dy: number): WorkspaceLayout {
  const f = layout.floats.find((item) => item.id === id);
  if (!f) return layout;
  return {
    ...layout,
    floats: layout.floats.map((item) => (item.id === id ? { ...item, x: item.x + dx, y: item.y + dy } : item)),
  };
}

function dragBottom(e: React.PointerEvent, layoutRef: React.MutableRefObject<WorkspaceLayout>, commit: (next: WorkspaceLayout) => void) {
  e.preventDefault();
  const startY = e.clientY;
  const startH = layoutRef.current.bottom?.height ?? 340;
  const move = (ev: PointerEvent) => commit(resizeBottom(layoutRef.current, startH + (startY - ev.clientY)));
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function dragSplit(e: React.PointerEvent, side: "left" | "right", layoutRef: React.MutableRefObject<WorkspaceLayout>, commit: (next: WorkspaceLayout) => void) {
  e.preventDefault();
  const startX = e.clientX;
  const startW = layoutRef.current[side]?.width ?? 360;
  const move = (ev: PointerEvent) => {
    const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
    commit(resizeSide(layoutRef.current, side, startW + delta));
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function dragStack(e: React.PointerEvent, side: "left" | "right", index: number, layout: WorkspaceLayout, commit: (next: WorkspaceLayout) => void) {
  e.preventDefault();
  const height = (e.currentTarget.parentElement?.parentElement?.clientHeight ?? 400);
  let current = layout;
  let lastY = e.clientY;
  const move = (ev: PointerEvent) => {
    current = resizeStack(current, side, index, ev.clientY - lastY, height);
    lastY = ev.clientY;
    commit(current);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function previewRect(drop: Drop, root: HTMLElement | null): { left: number; top: number; width: number; height: number } | null {
  if (!root) return null;
  const box = root.getBoundingClientRect();
  if (drop.type === "left" || drop.type === "right") {
    return { left: drop.type === "left" ? 0 : box.width - 80, top: 0, width: 80, height: box.height - 28 };
  }
  if (drop.type === "float") return { left: drop.x, top: drop.y, width: 220, height: 140 };
  const el = root.querySelector<HTMLElement>(`[data-group="${drop.tool}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (drop.type === "tab") return { left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height };
  const band = Math.max(28, r.height * 0.22);
  return {
    left: r.left - box.left,
    top: (drop.type === "above" ? r.top : r.bottom - band) - box.top,
    width: r.width,
    height: band,
  };
}

function PromptDialog({ engine, prompt }: { engine: Engine; prompt: UserPrompt }) {
  const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries((prompt.fields ?? []).map((field) => [field.id, field.value])));
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="move-dialog" role="dialog" aria-modal="true" aria-label={prompt.title} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); engine.resolvePrompt(false); } }}>
        <h2>{prompt.title}</h2>
        <p>{prompt.message}</p>
        {prompt.fields?.map((field) => (
          <label key={field.id}>{field.label}
            <textarea rows={3} value={fields[field.id] ?? ""} onChange={(event) => setFields((current) => ({ ...current, [field.id]: event.target.value }))} onKeyDown={(event) => event.stopPropagation()} />
          </label>
        ))}
        <div className="dialog-actions">
          <button type="button" onClick={() => engine.resolvePrompt(true, fields)}>{prompt.confirmLabel}</button>
          <button type="button" onClick={() => engine.resolvePrompt(false)}>{prompt.cancelLabel}</button>
        </div>
      </div>
    </div>
  );
}

export function resetWorkspace(host: PdfHost, apply: (layout: WorkspaceLayout) => void) {
  const layout = defaultLayout();
  apply(layout);
  void host.saveWorkspace(layout);
}
