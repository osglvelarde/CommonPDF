import type { Host, HostMessage } from "./bridge";
import { findRepeats, matchTemplate, sizeTable, type FixTemplate, type RepeatGroup, type SizeRow, type TemplateHit } from "./bulk";
import { runChecks, type Issue, type ManualStatus, type ProfileId } from "./checks";
import { actionInfo, chordsFor, mergeKeymap, pageChords, type ActionId, type Keymap } from "./keymap";
import {
  applyMove,
  ancestors,
  currentPlace,
  effectiveType,
  indexTree,
  isDescendant,
  moveTargetFor,
  patchNodes,
  ROOT,
  topLevel,
  type ContentInfo,
  type DocInfo,
  type DocMeta,
  type FontInfo,
  type MoveTarget,
  type TagNode,
  type TextField,
  type TreeIndex,
  type UntaggedItem,
} from "./model";
import { buildBatchReport, buildCheatSheet, buildReport, type BatchRow, type ManualResult } from "./report";

export type Origin = "panel" | "page";
export type ViewId = "tags" | "content" | "document" | "table" | "report" | "bulk";
export const VIEWS: Array<{ id: ViewId; label: string; key: string }> = [
  { id: "tags", label: "Tags", key: "Alt+1" },
  { id: "content", label: "Content", key: "Alt+2" },
  { id: "document", label: "Document", key: "Alt+3" },
  { id: "table", label: "Table", key: "Alt+4" },
  { id: "report", label: "Check", key: "Alt+5" },
  { id: "bulk", label: "Bulk", key: "Alt+6" },
];

export type MetaPatch = Partial<Pick<DocMeta, "title" | "lang" | "displayDocTitle" | "marked">>;

type UndoEntry =
  | { kind: "type"; items: Array<{ id: number; before: string; after: string }> }
  | { kind: "text"; id: number; field: TextField; before: string; after: string }
  | { kind: "move"; id: number; from: MoveTarget; to: MoveTarget }
  | { kind: "artifact"; ids: number[]; subtype: string; token: number }
  | { kind: "wrap"; id: number; type: string; parent: number; before: number; ids: number[] }
  | { kind: "attr"; id: number; key: string; before: string; after: string }
  | { kind: "meta"; before: MetaPatch; after: MetaPatch }
  | { kind: "tooltip"; name: string; before: string; after: string }
  | { kind: "role"; from: string; before: string; after: string }
  | { kind: "snap"; label: string; before: number; after: number };

export interface Status {
  text: string;
  kind: "info" | "error";
  ms?: number;
}

export interface BatchState {
  running: boolean;
  folder: string;
  total: number;
  rows: BatchRow[];
  recursive: boolean;
}

export interface EngineState {
  connected: boolean;
  hostKind: Host["kind"];
  version: string;
  doc: DocInfo;
  tree: TagNode[];
  idx: TreeIndex;
  issues: Issue[];
  issuesById: Map<number, Issue[]>;
  expanded: Set<number>;
  selection: number[];
  focus: number | null;
  anchor: number | null;
  tagMode: boolean;
  keymap: Keymap;
  editing: { id: number; field: TextField; origin: Origin } | null;
  overlay: { kind: "palette" | "help"; origin: Origin; mode?: "wrap" } | null;
  status: Status | null;
  lastRepeat: ActionId | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Bumped whenever the tree view should scroll the focused row into view. */
  scrollTick: number;
  view: ViewId;
  meta: DocMeta | null;
  fonts: FontInfo[] | null;
  profile: ProfileId;
  manual: Record<string, ManualResult>;
  untagged: Map<number, UntaggedItem[]>;
  orderOverlay: boolean;
  searchOpen: boolean;
  /** Bumped to move keyboard focus into the search box. */
  searchTick: number;
  /** Untagged content the Content view is targeting. Insert Tag uses this only while that view is active. */
  contentPick: { page: number; paths: number[][] } | null;
  /** Section the Windows ribbon asked the current view to show. */
  toolSection: string | null;
  /** data-testid of the control to focus after opening a tool. */
  toolFocus: string | null;
  settings: { sharedFolder: string };
  batch: BatchState;
  fullChecked: boolean;
  /** Tag the Table editor works on. */
  tableId: number | null;
}

interface Pending {
  resolve: (m: HostMessage) => void;
  sentAt: number;
}

const FOCUS_PANEL_ACTIONS = new Set([
  "editAlt", "editActual", "editLang", "editTitle", "editExpansion", "palette", "help", "wrap", "search",
  "view:tags", "view:content", "view:document", "view:table", "view:report", "view:bulk",
]);

const NOT_UNDOABLE = "can't be undone with Ctrl+Z (File › Revert restores the saved file)";

const ATTR_FIELDS: Record<string, "sc" | "rs" | "cs" | "sum" | undefined> = { Scope: "sc", RowSpan: "rs", ColSpan: "cs", Summary: "sum" };

export class Engine {
  private host: Host;
  private listeners = new Set<() => void>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private pending = new Map<number, Pending>();
  private nextReq = 1;
  private manualByDoc = new Map<string, Record<string, ManualResult>>();
  private batchReq = 0;
  readonly timings: Array<{ label: string; ms: number; at: number }> = [];
  state: EngineState;

  constructor(host: Host) {
    this.host = host;
    const keymap = mergeKeymap(null);
    const idx = indexTree([]);
    this.state = {
      connected: false,
      hostKind: host.kind,
      version: "",
      doc: { open: false },
      tree: [],
      idx,
      issues: [],
      issuesById: new Map(),
      expanded: new Set(),
      selection: [],
      focus: null,
      anchor: null,
      tagMode: false,
      keymap,
      editing: null,
      overlay: null,
      status: null,
      lastRepeat: null,
      canUndo: false,
      canRedo: false,
      scrollTick: 0,
      view: "tags",
      meta: null,
      fonts: null,
      profile: "pdfua",
      manual: {},
      untagged: new Map(),
      orderOverlay: false,
      searchOpen: false,
      searchTick: 0,
      contentPick: null,
      toolSection: null,
      toolFocus: null,
      settings: { sharedFolder: "" },
      batch: { running: false, folder: "", total: 0, rows: [], recursive: false },
      fullChecked: false,
      tableId: null,
    };
    host.onMessage((m) => this.onHostMessage(m));
  }

  start() {
    this.host.send({ cmd: "ready" });
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getState = () => this.state;

  private set(patch: Partial<EngineState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  private computeIssues(idx: TreeIndex, s: EngineState = this.state) {
    const counts = new Map<number, number>();
    for (const [pg, items] of s.untagged) counts.set(pg, items.length);
    const issues = runChecks(idx, {
      meta: s.meta,
      fonts: s.fonts,
      name: s.doc.name,
      tagged: s.doc.open ? s.doc.tagged : undefined,
      untagged: counts,
    });
    const issuesById = new Map<number, Issue[]>();
    for (const i of issues) issuesById.set(i.id, [...(issuesById.get(i.id) ?? []), i]);
    return { issues, issuesById };
  }

  private setTree(tree: TagNode[], extra: Partial<EngineState> = {}) {
    const idx = indexTree(tree);
    const selection = this.state.selection.filter((id) => idx.byId.has(id));
    const focus = this.state.focus !== null && idx.byId.has(this.state.focus) ? this.state.focus : null;
    const next = { ...this.state, ...extra };
    this.set({ tree, idx, ...this.computeIssues(idx, next), selection, focus, ...extra });
    if (this.state.orderOverlay) this.sendOrderOverlay();
  }

  private recheck(extra: Partial<EngineState> = {}) {
    const next = { ...this.state, ...extra };
    this.set({ ...extra, ...this.computeIssues(this.state.idx, next) });
  }

  private request(msg: Record<string, unknown>): Promise<HostMessage> {
    const req = this.nextReq++;
    return new Promise((resolve) => {
      this.pending.set(req, { resolve, sentAt: performance.now() });
      this.host.send({ ...msg, req });
    });
  }

  /** Sends a command to the host and waits for its reply. */
  call(cmd: string, args: Record<string, unknown> = {}): Promise<HostMessage> {
    return this.request({ cmd, ...args });
  }

  private onHostMessage(m: HostMessage) {
    switch (m.type) {
      case "hello": {
        const keymap = mergeKeymap(m.keymap ?? null);
        const settings = (m.settings as EngineState["settings"]) ?? { sharedFolder: "" };
        this.set({ connected: true, version: String(m.version ?? ""), tagMode: !!m.tagMode, keymap, settings });
        this.host.send({ cmd: "keys", chords: pageChords(keymap) });
        break;
      }
      case "doc": {
        const doc = m as unknown as DocInfo;
        const tree = doc.tree ?? [];
        const sameDoc = this.state.doc.name === doc.name;
        const expanded = new Set<number>();
        for (const top of tree) {
          expanded.add(top.id);
          for (const k of top.k ?? []) if ((k.k?.length ?? 0) > 0 && (k.k?.length ?? 0) <= 12) expanded.add(k.id);
        }
        this.undoStack = [];
        this.redoStack = [];
        if (this.state.doc.name) this.manualByDoc.set(this.state.doc.name, this.state.manual);
        const keepFocus = sameDoc ? this.state.focus : null;
        this.setTree(tree, {
          doc: { open: doc.open, name: doc.name, pages: doc.pages, tagged: doc.tagged },
          expanded: sameDoc ? this.state.expanded : expanded,
          canUndo: false,
          canRedo: false,
          editing: null,
          focus: keepFocus,
          selection: keepFocus ? [keepFocus] : [],
          status: doc.open ? (sameDoc ? this.state.status : null) : { text: "No document is open", kind: "info" },
          meta: sameDoc ? this.state.meta : null,
          fonts: sameDoc ? this.state.fonts : null,
          untagged: sameDoc ? this.state.untagged : new Map(),
          manual: sameDoc ? this.state.manual : this.manualByDoc.get(doc.name ?? "") ?? {},
          fullChecked: sameDoc ? this.state.fullChecked : false,
          tableId: sameDoc ? this.state.tableId : null,
        });
        if (doc.open) void this.loadMeta();
        break;
      }
      case "select": {
        const id = Number(m.id);
        if (this.state.idx.byId.has(id)) this.selectOnly(id, { notifyHost: false });
        break;
      }
      case "mode":
        this.set({ tagMode: !!m.tagMode, status: { text: m.tagMode ? "Tag Mode on" : "Tag Mode off", kind: "info" } });
        break;
      case "key": {
        const action = this.state.keymap.bindings[String(m.chord)];
        if (action) this.run(action, "page");
        break;
      }
      case "command":
        this.run(String(m.name), "page");
        break;
      case "done": {
        const p = this.pending.get(Number(m.req));
        if (p) {
          this.pending.delete(Number(m.req));
          p.resolve(m);
        }
        break;
      }
      case "batchItem":
        this.onBatchItem(m);
        break;
      case "batchDone":
        this.set({
          batch: { ...this.state.batch, running: false },
          status: { text: m.reason === "cancelled" ? "Batch cancelled" : `Batch finished: ${this.state.batch.rows.length} files`, kind: "info" },
        });
        break;
    }
  }

  // ---------- selection ----------

  private ensureVisible(id: number, expanded: Set<number>) {
    for (const a of ancestors(this.state.idx, id)) expanded.add(a);
  }

  selectOnly(id: number, opts: { notifyHost?: boolean; scrollPage?: boolean } = {}) {
    const expanded = new Set(this.state.expanded);
    this.ensureVisible(id, expanded);
    this.set({ selection: [id], focus: id, anchor: id, expanded, scrollTick: this.state.scrollTick + 1 });
    if (opts.notifyHost !== false) this.host.send({ cmd: "select", id, scroll: opts.scrollPage !== false });
  }

  /** Replaces the selection (e.g. "select all matches" in search). */
  selectMany(ids: number[]) {
    if (!ids.length) return;
    const expanded = new Set(this.state.expanded);
    for (const id of ids) this.ensureVisible(id, expanded);
    this.set({ selection: ids, focus: ids[0], anchor: ids[0], expanded, scrollTick: this.state.scrollTick + 1 });
    this.host.send({ cmd: "select", id: ids[0], scroll: true });
  }

  private extendTo(id: number) {
    const { idx } = this.state;
    const anchor = this.state.anchor ?? id;
    const a = idx.position.get(anchor) ?? 0;
    const b = idx.position.get(id) ?? 0;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const anchorDepth = idx.depth.get(anchor);
    const selection = idx.order.slice(lo, hi + 1).filter((x) => idx.depth.get(x) === anchorDepth);
    const expanded = new Set(this.state.expanded);
    this.ensureVisible(id, expanded);
    this.set({ selection, focus: id, expanded, scrollTick: this.state.scrollTick + 1 });
    this.host.send({ cmd: "select", id, scroll: true });
  }

  visibleRows(): Array<{ id: number; depth: number }> {
    const rows: Array<{ id: number; depth: number }> = [];
    const walk = (nodes: TagNode[], depth: number) => {
      for (const n of nodes) {
        rows.push({ id: n.id, depth });
        if (n.k?.length && this.state.expanded.has(n.id)) walk(n.k, depth + 1);
      }
    };
    walk(this.state.tree, 0);
    return rows;
  }

  private step(delta: number, extend = false) {
    const { idx, focus } = this.state;
    if (!idx.order.length) return;
    let pos = focus === null ? (delta > 0 ? -1 : idx.order.length) : idx.position.get(focus) ?? 0;
    if (extend && this.state.anchor !== null) {
      const depth = idx.depth.get(this.state.anchor);
      do pos += delta;
      while (pos >= 0 && pos < idx.order.length && idx.depth.get(idx.order[pos]) !== depth);
    } else {
      pos += delta;
    }
    if (pos < 0 || pos >= idx.order.length) return;
    const id = idx.order[pos];
    if (extend) this.extendTo(id);
    else this.selectOnly(id);
  }

  /** Moves to the next tag at the same depth in reading order (used by repeat). */
  private stepSameLevel(): boolean {
    const { idx, focus } = this.state;
    if (focus === null) return false;
    const depth = idx.depth.get(focus);
    for (let pos = (idx.position.get(focus) ?? 0) + 1; pos < idx.order.length; pos++) {
      const id = idx.order[pos];
      if (idx.depth.get(id) === depth) {
        this.selectOnly(id);
        return true;
      }
    }
    return false;
  }

  private stepRow(delta: number) {
    const rows = this.visibleRows();
    if (!rows.length) return;
    const i = rows.findIndex((r) => r.id === this.state.focus);
    const j = Math.max(0, Math.min(rows.length - 1, i < 0 ? 0 : i + delta));
    this.selectOnly(rows[j].id);
  }

  toggleExpanded(id: number, open?: boolean) {
    const expanded = new Set(this.state.expanded);
    const willOpen = open ?? !expanded.has(id);
    if (willOpen) expanded.add(id);
    else expanded.delete(id);
    this.set({ expanded });
  }

  // ---------- actions ----------

  run(action: ActionId, origin: Origin = "panel") {
    if (FOCUS_PANEL_ACTIONS.has(action) && origin === "page") this.host.send({ cmd: "focusPanel" });
    const focus = this.state.focus;
    const node = focus !== null ? this.state.idx.byId.get(focus) : undefined;

    if (action.startsWith("tag:")) {
      void this.retag(action.slice(4));
      this.set({ lastRepeat: action });
      return;
    }
    if (action.startsWith("view:")) return this.setView(action.slice(5) as ViewId);

    switch (action) {
      case "next": return this.step(1);
      case "prev": return this.step(-1);
      case "extendNext": return this.step(1, true);
      case "extendPrev": return this.step(-1, true);
      case "rowDown": return this.stepRow(1);
      case "rowUp": return this.stepRow(-1);
      case "first": return this.state.idx.order.length ? this.selectOnly(this.state.idx.order[0]) : undefined;
      case "last": {
        const rows = this.visibleRows();
        return rows.length ? this.selectOnly(rows[rows.length - 1].id) : undefined;
      }
      case "parent": {
        const p = focus !== null ? this.state.idx.parent.get(focus) : undefined;
        if (p !== undefined && p !== ROOT) this.selectOnly(p);
        return;
      }
      case "collapse": {
        if (focus === null) return;
        if (node?.k?.length && this.state.expanded.has(focus)) return this.toggleExpanded(focus, false);
        const p = this.state.idx.parent.get(focus);
        if (p !== undefined && p !== ROOT) this.selectOnly(p);
        return;
      }
      case "expand": {
        if (focus === null || !node?.k?.length) return;
        if (!this.state.expanded.has(focus)) return this.toggleExpanded(focus, true);
        return this.selectOnly(node.k[0].id);
      }
      case "toggleExpand":
        if (focus !== null && node?.k?.length) this.toggleExpanded(focus);
        return;
      case "editAlt": return this.beginEdit("alt", origin);
      case "editActual": return this.beginEdit("act", origin);
      case "editLang": return this.beginEdit("lang", origin);
      case "editTitle": return this.beginEdit("ttl", origin);
      case "editExpansion": return this.beginEdit("e", origin);
      case "artifact":
        this.set({ lastRepeat: action });
        void this.artifact("");
        return;
      case "artifactPagination":
        this.set({ lastRepeat: action });
        void this.artifact("Pagination");
        return;
      case "wrap":
        if (!this.state.selection.length) return this.info("Select the tags to wrap first (J / K, Shift+J)");
        return this.set({ overlay: { kind: "palette", origin, mode: "wrap" } });
      case "unwrap": void this.unwrap(); return;
      case "deleteTag": void this.deleteTag(); return;
      case "merge": void this.merge(); return;
      case "readingOrder": return this.toggleOrderOverlay();
      case "search":
        this.setView("tags", false);
        this.set({ searchOpen: true, searchTick: this.state.searchTick + 1, toolSection: "search" });
        this.onArrange?.("tags", "search");
        return;
      case "fullCheck": void this.fullCheck(); return;
      case "saveReport": void this.saveReport(); return;
      case "cheatSheet": void this.cheatSheet(); return;
      case "repeat": {
        const last = this.state.lastRepeat;
        if (!last) return this.info("Nothing to repeat yet");
        if (last === "artifact" || last === "artifactPagination") {
          this.run(last, origin);
          return;
        }
        if (!this.stepSameLevel()) return this.info("No more tags at this level");
        this.run(last, origin);
        return;
      }
      case "undo": void this.undo(); return;
      case "redo": void this.redo(); return;
      case "moveUp": void this.move("up"); return;
      case "moveDown": void this.move("down"); return;
      case "moveOut": void this.move("out"); return;
      case "moveIn": void this.move("in"); return;
      case "nextIssue": return this.stepIssue(1);
      case "prevIssue": return this.stepIssue(-1);
      case "palette": return this.set({ overlay: { kind: "palette", origin } });
      case "help": return this.set({ overlay: { kind: "help", origin } });
      case "focusPage": this.host.send({ cmd: "focusPage" }); return;
      case "refresh": this.host.send({ cmd: "refresh" }); return;
      case "toggleTagMode": this.host.send({ cmd: "tagMode", on: !this.state.tagMode }); return;
      default:
        this.set({ status: { text: `Unknown action "${action}"`, kind: "error" } });
    }
  }

  info(text: string) {
    this.set({ status: { text, kind: "info" } });
  }

  private fail(text: string) {
    this.set({ status: { text, kind: "error" } });
  }

  /** The standalone workspace listens so a view command opens that dockable tool. */
  onArrange: ((view: ViewId, section: string | null) => void) | null = null;

  setView(view: ViewId, notify = true) {
    const patch: Partial<EngineState> = { view, overlay: null, editing: null, toolSection: null, toolFocus: null, searchOpen: false };
    if (view === "table") {
      const t = this.tableFor(this.state.focus);
      if (t !== null) patch.tableId = t;
    }
    this.set(patch);
    if (view === "report" && !this.state.fullChecked) void this.fullCheck();
    if (view === "document" && !this.state.meta) void this.loadMeta();
    if (notify) this.onArrange?.(view, null);
  }

  /** Records which tool has keyboard focus without opening, closing, or clearing search. */
  noteFocus(view: ViewId, section: string | null) {
    if (this.state.view === view && this.state.toolSection === section) return;
    this.set({ view, toolSection: section });
  }

  /** Opens an existing view and, when asked, scrolls to one of its sections. */
  openTool(view: ViewId, section: string | null = null, focusId: string | null = null) {
    this.setView(view, false);
    if (section || focusId) this.set({ toolSection: section, toolFocus: focusId });
    this.onArrange?.(view, section);
  }

  /** Remembers the untagged items the Content view is targeting. An empty list clears it. */
  setContentPick(page: number, paths: number[][]) {
    const next = paths.length ? { page, paths: paths.map((p) => [...p]) } : null;
    const prev = this.state.contentPick;
    if (!next && !prev) return;
    if (next && prev && prev.page === next.page && JSON.stringify(prev.paths) === JSON.stringify(next.paths)) return;
    this.set({ contentPick: next });
  }

  /**
   * Inserts a tag for the untagged content targeted in the Content view.
   * Uses the same tagContent operation as the Content view's tag keys.
   */
  async insertRole(type: string) {
    if (!this.state.doc.open) return this.info("Open a PDF first");
    const pick = this.state.view === "content" ? this.state.contentPick : null;
    if (!pick?.paths.length) return this.info("Select untagged content to insert a tag. Use Convert Tag to change an existing tag.");
    if (!this.state.doc.tagged) {
      await this.initTags();
      if (!this.state.doc.tagged) return;
    }
    await this.tagContent(pick.page, pick.paths, type);
  }

  closeSearch() {
    this.set({ searchOpen: false, toolSection: this.state.toolSection === "search" ? null : this.state.toolSection });
  }

  setTable(id: number | null) {
    this.set({ tableId: id });
  }

  /** The Table that contains (or is) the tag. */
  tableFor(id: number | null): number | null {
    if (id === null) return null;
    const chain = [id, ...ancestors(this.state.idx, id)];
    return chain.find((x) => effectiveType(this.state.idx.byId.get(x)!) === "Table") ?? null;
  }

  closeOverlay(runAction?: ActionId) {
    const overlay = this.state.overlay;
    const origin = overlay?.origin ?? "panel";
    this.set({ overlay: null });
    if (runAction && overlay?.mode === "wrap") {
      if (runAction.startsWith("tag:")) void this.wrap(runAction.slice(4));
    } else if (runAction) this.run(runAction, "panel");
    if (origin === "page" && !this.state.editing) this.host.send({ cmd: "focusPage" });
  }

  private stepIssue(delta: number) {
    const { idx, focus } = this.state;
    const issues = this.state.issues.filter((i) => i.id !== 0);
    if (!issues.length) {
      const docLevel = this.state.issues.find((i) => i.id === 0);
      return this.info(docLevel ? `No tag issues. Document: ${docLevel.message} (Alt+3)` : "No issues found by the automatic checks");
    }
    const ids = [...new Set(issues.map((i) => i.id))].sort((a, b) => (idx.position.get(a) ?? 0) - (idx.position.get(b) ?? 0));
    const pos = focus === null ? -1 : idx.position.get(focus) ?? -1;
    let target: number | undefined;
    if (delta > 0) target = ids.find((id) => (idx.position.get(id) ?? 0) > pos) ?? ids[0];
    else target = [...ids].reverse().find((id) => (idx.position.get(id) ?? 0) < pos) ?? ids[ids.length - 1];
    this.selectOnly(target);
    const first = issues.find((i) => i.id === target);
    if (first) this.set({ status: { text: first.message, kind: first.severity === "error" ? "error" : "info" } });
  }

  private beginEdit(field: TextField, origin: Origin) {
    if (this.state.focus === null) return this.info("Select a tag first (J / K)");
    this.set({ view: "tags", editing: { id: this.state.focus, field, origin } });
  }

  async commitEdit(value: string) {
    const editing = this.state.editing;
    if (!editing) return;
    this.set({ editing: null });
    const node = this.state.idx.byId.get(editing.id);
    if (node) {
      const before = node[editing.field] ?? "";
      const after = editing.field === "lang" ? value.trim() : value;
      if (before !== after) {
        this.pushUndo({ kind: "text", id: editing.id, field: editing.field, before, after });
        await this.applyText(editing.id, editing.field, after);
      }
    }
    if (editing.origin === "page") this.host.send({ cmd: "focusPage" });
  }

  cancelEdit() {
    const editing = this.state.editing;
    this.set({ editing: null });
    if (editing?.origin === "page") this.host.send({ cmd: "focusPage" });
  }

  private pushUndo(e: UndoEntry) {
    this.undoStack.push(e);
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.redoStack = [];
    this.set({ canUndo: true, canRedo: false });
  }

  /** Hosts that keep document snapshots return `data.snap`; such edits become undoable. */
  private snapOf(reply: HostMessage): { before: number; after: number } | null {
    const snap = (reply.data as { snap?: { before: number; after: number } } | undefined)?.snap;
    return reply.ok && snap ? snap : null;
  }

  private snapLabel(label: string, reply: HostMessage): string {
    const snap = this.snapOf(reply);
    if (!snap) return `${label} · ${NOT_UNDOABLE}`;
    this.pushUndo({ kind: "snap", label, ...snap });
    return label;
  }

  private timing(label: string, ms: number) {
    this.timings.push({ label, ms, at: Date.now() });
    if (this.timings.length > 300) this.timings.shift();
    if (ms > 250) this.host.send({ cmd: "log", text: `slow: ${label} took ${Math.round(ms)} ms` });
  }

  private report(label: string, reply: HostMessage, t0: number) {
    const total = performance.now() - t0;
    this.timing(label, total);
    if (!reply.ok) {
      this.fail(`${label} failed: ${reply.error ?? "unknown error"}`);
      if (!reply.doc) this.host.send({ cmd: "refresh" });
      return false;
    }
    const doc = reply.doc as DocInfo | undefined;
    if (doc?.tree) this.setTree(doc.tree, doc.tagged !== undefined && doc.tagged !== this.state.doc.tagged ? { doc: { ...this.state.doc, tagged: doc.tagged } } : {});
    else if (Array.isArray(reply.nodes) && reply.nodes.length) this.setTree(patchNodes(this.state.tree, reply.nodes as TagNode[]));
    this.set({ status: { text: label, kind: "info", ms: Math.round(total * 10) / 10 } });
    return true;
  }

  private localPatch(id: number, patch: Partial<TagNode>) {
    const node = this.state.idx.byId.get(id);
    if (!node) return;
    const merged = { ...node, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === "" || v === undefined) delete (merged as Record<string, unknown>)[k];
    this.setTree(patchNodes(this.state.tree, [merged]));
  }

  async retag(type: string, ids = this.state.selection) {
    if (!ids.length) return this.info("Select a tag first (J / K)");
    const items = ids
      .map((id) => ({ id, before: this.state.idx.byId.get(id)?.t ?? "", after: type }))
      .filter((i) => i.before !== type);
    if (!items.length) return this.info(`Already ${type}`);
    this.pushUndo({ kind: "type", items });
    await this.applyTypes(items.map((i) => i.id), type);
  }

  private async applyTypes(ids: number[], type: string) {
    for (const id of ids) {
      const n = this.state.idx.byId.get(id);
      if (n) this.localPatch(id, { t: type, s: this.state.meta?.roleMap[type] });
    }
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setType", ids, value: type });
    this.report(ids.length > 1 ? `Tagged ${ids.length} tags as ${type}` : `Tagged as ${type}`, reply, t0);
  }

  async setText(id: number, field: TextField, value: string) {
    const before = this.state.idx.byId.get(id)?.[field] ?? "";
    if (before === value) return;
    this.pushUndo({ kind: "text", id, field, before, after: value });
    await this.applyText(id, field, value);
  }

  private async applyText(id: number, field: TextField, value: string) {
    this.localPatch(id, { [field]: value });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setText", id, field, value });
    const names: Record<TextField, string> = { alt: "Alternate text", act: "Actual text", lang: "Language", ttl: "Title", e: "Expansion text" };
    this.report(value ? `${names[field]} saved` : `${names[field]} removed`, reply, t0);
  }

  private async applyMove(id: number, target: MoveTarget) {
    const before = this.state.tree;
    this.setTree(applyMove(before, id, target), { scrollTick: this.state.scrollTick + 1 });
    const expanded = new Set(this.state.expanded);
    this.ensureVisible(id, expanded);
    if (target.parent !== ROOT) expanded.add(target.parent);
    this.set({ expanded });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "move", id, parent: target.parent, before: target.before });
    return this.report("Moved", reply, t0);
  }

  private async move(dir: "up" | "down" | "out" | "in") {
    const id = this.state.focus;
    if (id === null) return;
    const target = moveTargetFor(this.state.tree, this.state.idx, id, dir);
    if (!target) return this.info("Can't move further in that direction");
    if (target.parent !== ROOT && (target.parent === id || isDescendant(this.state.idx, target.parent, id))) return;
    const from = currentPlace(this.state.tree, this.state.idx, id);
    this.pushUndo({ kind: "move", id, from, to: target });
    await this.applyMove(id, target);
    this.selectOnly(id, { scrollPage: false });
  }

  // ---------- structure ----------

  /** Tag that should get focus after `ids` disappear. */
  private nextAfter(ids: number[]): number | null {
    const { idx } = this.state;
    const gone = new Set<number>();
    for (const id of ids) {
      const n = idx.byId.get(id);
      const walk = (x: TagNode) => {
        gone.add(x.id);
        x.k?.forEach(walk);
      };
      if (n) walk(n);
    }
    const last = Math.max(...ids.map((id) => idx.position.get(id) ?? -1));
    for (let pos = last + 1; pos < idx.order.length; pos++) if (!gone.has(idx.order[pos])) return idx.order[pos];
    for (let pos = last - 1; pos >= 0; pos--) if (!gone.has(idx.order[pos])) return idx.order[pos];
    return null;
  }

  private async artifact(subtype: string, ids = topLevel(this.state.idx, this.state.selection)) {
    if (!ids.length) return this.info("Select a tag first (J / K)");
    const next = this.nextAfter(ids);
    const t0 = performance.now();
    const reply = await this.request({ cmd: "artifact", ids, subtype });
    const label = `${ids.length > 1 ? `${ids.length} tags` : "Tag"} marked as artifact${subtype ? ` (${subtype})` : ""}`;
    if (!this.report(label, reply, t0)) return;
    const token = Number((reply.data as { token?: number })?.token ?? 0);
    this.pushUndo({ kind: "artifact", ids, subtype, token });
    if (next !== null && this.state.idx.byId.has(next)) this.selectOnly(next, { scrollPage: true });
  }

  async wrap(type: string, ids = topLevel(this.state.idx, this.state.selection)) {
    if (!ids.length) return this.info("Select the tags to wrap first");
    const { idx } = this.state;
    const parent = idx.parent.get(ids[0]) ?? ROOT;
    if (ids.some((id) => (idx.parent.get(id) ?? ROOT) !== parent)) return this.fail("Tags to wrap must have the same parent");
    const ordered = [...ids].sort((a, b) => (idx.position.get(a) ?? 0) - (idx.position.get(b) ?? 0));
    const t0 = performance.now();
    const reply = await this.request({ cmd: "create", type, parent, before: ordered[0], ids: ordered });
    if (!this.report(`Wrapped in ${type}`, reply, t0)) return;
    const id = Number((reply.data as { id?: number })?.id ?? 0);
    this.pushUndo({ kind: "wrap", id, type, parent, before: ordered[0], ids: ordered });
    if (this.state.idx.byId.has(id)) {
      this.toggleExpanded(id, true);
      this.selectOnly(id);
    }
  }

  private async unwrap(id = this.state.focus) {
    if (id === null) return this.info("Select a tag first (J / K)");
    const node = this.state.idx.byId.get(id);
    const firstKid = node?.k?.[0]?.id ?? this.state.idx.parent.get(id) ?? null;
    const t0 = performance.now();
    const reply = await this.request({ cmd: "unwrap", id });
    if (!this.report(this.snapLabel(`Unwrapped ${node?.t ?? "tag"}`, reply), reply, t0)) return;
    if (firstKid && this.state.idx.byId.has(firstKid)) this.selectOnly(firstKid);
  }

  private async deleteTag(id = this.state.focus) {
    if (id === null) return this.info("Select a tag first (J / K)");
    const node = this.state.idx.byId.get(id);
    if (node && (node.k?.length || node.mc || node.ob))
      return this.info(`${node.t} has content: press Shift+U to unwrap it or A to mark it as an artifact`);
    const next = this.nextAfter([id]);
    const t0 = performance.now();
    const reply = await this.request({ cmd: "remove", id });
    if (!this.report(`Deleted empty ${node?.t ?? "tag"}`, reply, t0)) return;
    if (next !== null && this.state.idx.byId.has(next)) this.selectOnly(next);
  }

  private async merge(ids = this.state.selection) {
    if (ids.length < 2) return this.info("Select two or more tags to merge (Shift+J)");
    const ordered = [...ids].sort((a, b) => (this.state.idx.position.get(a) ?? 0) - (this.state.idx.position.get(b) ?? 0));
    const t0 = performance.now();
    const reply = await this.request({ cmd: "merge", ids: ordered });
    if (!this.report(this.snapLabel(`Merged ${ordered.length} tags`, reply), reply, t0)) return;
    this.selectOnly(ordered[0]);
  }

  async setAttr(id: number, key: string, value: string, record = true) {
    const field = ATTR_FIELDS[key];
    const node = this.state.idx.byId.get(id);
    if (!field || !node) return;
    const before = String(node[field] ?? "");
    if (before === value) return;
    if (record) this.pushUndo({ kind: "attr", id, key, before, after: value });
    const patch: Partial<TagNode> = {};
    if (field === "rs" || field === "cs") (patch as Record<string, unknown>)[field] = Number(value) > 1 ? Number(value) : undefined;
    else (patch as Record<string, unknown>)[field] = value || undefined;
    this.localPatch(id, patch);
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setAttr", id, key, value });
    this.report(`${key} ${value ? `set to ${value}` : "removed"}`, reply, t0);
  }

  // ---------- reading order ----------

  toggleOrderOverlay(on = !this.state.orderOverlay) {
    this.set({ orderOverlay: on });
    if (on) {
      this.sendOrderOverlay();
      this.info("Reading-order numbers shown on the page (O to hide)");
    } else {
      this.host.send({ cmd: "overlay", items: [] });
      this.info("Reading-order numbers hidden");
    }
  }

  private sendOrderOverlay() {
    const items: Array<{ id: number; n: number }> = [];
    for (const id of this.state.idx.order) {
      const n = this.state.idx.byId.get(id)!;
      if (n.mc || n.ob) items.push({ id, n: items.length + 1 });
      if (items.length >= 3000) break;
    }
    this.host.send({ cmd: "overlay", items });
  }

  // ---------- document ----------

  /** Adds an empty Document tag to an untagged file (standalone app). */
  async initTags() {
    const t0 = performance.now();
    const reply = await this.request({ cmd: "initTags" });
    if (!this.report(this.snapLabel("Tag tree created", reply), reply, t0)) return;
    this.set({ doc: { ...this.state.doc, tagged: true }, expanded: new Set([...this.state.expanded, ...this.state.tree.map((n) => n.id)]) });
    await this.loadMeta();
    this.setView("content");
  }

  async loadMeta() {
    const reply = await this.request({ cmd: "getMeta" });
    if (reply.ok && reply.data) this.recheck({ meta: reply.data as DocMeta });
  }

  async setMeta(patch: MetaPatch & { pdfua?: string; fixTabs?: boolean }, record = true) {
    const meta = this.state.meta;
    if (!meta) return;
    const { pdfua, fixTabs, ...undoable } = patch;
    const before: MetaPatch = {};
    for (const k of Object.keys(undoable) as Array<keyof MetaPatch>) (before as Record<string, unknown>)[k] = meta[k];
    if (record && Object.keys(undoable).length) this.pushUndo({ kind: "meta", before, after: undoable });
    this.recheck({ meta: { ...meta, ...undoable, ...(pdfua ? { pdfua } : {}), ...(fixTabs ? { tabsMissing: [] } : {}) } });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setMeta", ...patch });
    const label = fixTabs ? this.snapLabel("Tab order set to structure", reply) : pdfua ? this.snapLabel(`PDF/UA-${pdfua} identifier added`, reply) : "Document settings saved";
    if (this.report(label, reply, t0) && reply.data) this.recheck({ meta: reply.data as DocMeta });
  }

  async setTooltip(name: string, value: string, record = true) {
    const meta = this.state.meta;
    const f = meta?.fields.find((x) => x.name === name);
    if (!meta || !f || f.tu === value) return;
    if (record) this.pushUndo({ kind: "tooltip", name, before: f.tu, after: value });
    this.recheck({ meta: { ...meta, fields: meta.fields.map((x) => (x.name === name ? { ...x, tu: value } : x)) } });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setTooltip", name, value });
    this.report(value ? `Tooltip saved for ${name}` : `Tooltip removed from ${name}`, reply, t0);
  }

  async setRole(from: string, to: string, record = true) {
    const meta = this.state.meta;
    if (!meta || !from) return;
    const before = meta.roleMap[from] ?? "";
    if (before === to) return;
    if (record) this.pushUndo({ kind: "role", from, before, after: to });
    const roleMap = { ...meta.roleMap };
    if (to) roleMap[from] = to;
    else delete roleMap[from];
    this.recheck({ meta: { ...meta, roleMap } });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setRole", from, to });
    this.report(to ? `${from} role-mapped to ${to}` : `Role mapping for ${from} removed`, reply, t0);
  }

  /** Bookmarks from H1–H6 in reading order. */
  headingOutline(): Array<{ id: number; level: number; title: string; pg: number }> {
    const out: Array<{ id: number; level: number; title: string; pg: number }> = [];
    for (const id of this.state.idx.order) {
      const n = this.state.idx.byId.get(id)!;
      const m = /^H([1-6])$/.exec(effectiveType(n));
      if (m) out.push({ id, level: Number(m[1]), title: (n.act || n.alt || n.ttl || "").trim(), pg: n.pg ?? 0 });
    }
    return out;
  }

  async buildBookmarks() {
    const outline = this.headingOutline();
    if (!outline.length) return this.info("No H1–H6 headings to build bookmarks from");
    const info = await this.contentInfo();
    const text = new Map<number, string>();
    for (const c of info) text.set(c.id, text.has(c.id) ? `${text.get(c.id)} ${c.tx}` : c.tx);
    const items = outline.map((o) => ({ ...o, title: o.title || text.get(o.id)?.trim() || `Heading ${o.level}` }));
    const t0 = performance.now();
    const reply = await this.request({ cmd: "bookmarks", items });
    if (this.report(this.snapLabel(`${items.length} bookmarks built from headings`, reply), reply, t0) && this.state.meta)
      this.recheck({ meta: { ...this.state.meta, bookmarks: items.length } });
  }

  // ---------- untagged content ----------

  async scanUntagged(page: number): Promise<UntaggedItem[]> {
    const reply = await this.request({ cmd: "untagged", page });
    const items = (reply.ok ? (reply.data as UntaggedItem[]) : []) ?? [];
    const untagged = new Map(this.state.untagged);
    untagged.set(page, items);
    this.recheck({ untagged });
    return items;
  }

  highlightContent(page: number, paths: number[][]) {
    this.host.send({ cmd: "highlight", page, paths });
  }

  async tagContent(page: number, paths: number[][], type: string) {
    if (!paths.length) return;
    const parent = this.contentParent(page);
    if (!parent) return this.fail("The document has no top-level tag to add content to");
    const before = this.insertBeforeFor(parent, page);
    const t0 = performance.now();
    const reply = await this.request({ cmd: "tagContent", page, paths, type, parent, before });
    if (!this.report(this.snapLabel(`Tagged ${paths.length} item(s) as ${type}`, reply), reply, t0)) return;
    await this.scanUntagged(page);
    const id = Number((reply.data as { id?: number } | undefined)?.id ?? 0);
    if (id && this.state.idx.byId.has(id)) this.selectOnly(id);
  }

  async artifactContent(page: number, paths: number[][], subtype = "") {
    if (!paths.length) return;
    const t0 = performance.now();
    const reply = await this.request({ cmd: "artifactContent", page, paths, subtype });
    if (!this.report(this.snapLabel(`${paths.length} item(s) marked as artifact`, reply), reply, t0)) return;
    await this.scanUntagged(page);
  }

  /** New content goes into the focused container when it is on the same page, otherwise the top-level tag. */
  private contentParent(page: number): number {
    const { idx, focus } = this.state;
    const containers = new Set(["Document", "Part", "Art", "Sect", "Div", "BlockQuote", "TD", "TH", "LBody", "Caption", "Note"]);
    if (focus !== null && idx.byId.get(focus)?.pg === page) {
      const chain = [focus, ...ancestors(idx, focus)];
      const c = chain.find((x) => containers.has(effectiveType(idx.byId.get(x)!)));
      if (c) return c;
    }
    return this.state.tree[0]?.id ?? 0;
  }

  /** Keeps new tags in page order: before the first top-level child that starts on a later page. */
  private insertBeforeFor(parent: number, page: number): number {
    const kids = this.state.idx.byId.get(parent)?.k ?? [];
    return kids.find((k) => (k.pg ?? -1) > page)?.id ?? 0;
  }

  // ---------- checking and reports ----------

  async fullCheck() {
    const t0 = performance.now();
    const [meta, fonts] = await Promise.all([this.request({ cmd: "getMeta" }), this.request({ cmd: "fonts" })]);
    this.recheck({
      meta: meta.ok ? (meta.data as DocMeta) : this.state.meta,
      fonts: fonts.ok ? (fonts.data as FontInfo[]) : this.state.fonts,
      fullChecked: true,
    });
    const errors = this.state.issues.filter((i) => i.severity === "error").length;
    this.set({ status: { text: `Full check: ${errors} errors, ${this.state.issues.length - errors} warnings`, kind: "info", ms: Math.round(performance.now() - t0) } });
  }

  setProfile(profile: ProfileId) {
    this.set({ profile });
  }

  setManual(id: string, status: ManualStatus, note?: string) {
    const prev = this.state.manual[id] ?? { status: "untested", note: "" };
    this.set({ manual: { ...this.state.manual, [id]: { status, note: note ?? prev.note } } });
  }

  async saveReport(reviewer = "") {
    if (!this.state.fullChecked) await this.fullCheck();
    const html = buildReport({
      docName: this.state.doc.name ?? "document.pdf",
      profile: this.state.profile,
      issues: this.state.issues,
      idx: this.state.idx,
      meta: this.state.meta,
      manual: this.state.manual,
      version: this.state.version,
      reviewer,
    });
    const base = (this.state.doc.name ?? "document").replace(/\.pdf$/i, "");
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const reply = await this.request({ cmd: "saveFile", kind: "reports", name: `${base}-${this.state.profile}-${stamp}.html`, content: html, open: true });
    if (reply.ok) this.info(`Report saved: ${(reply.data as { path?: string })?.path ?? ""}`);
    else this.fail(`Report not saved: ${reply.error}`);
    return reply;
  }

  async cheatSheet() {
    const reply = await this.request({ cmd: "saveFile", kind: "reports", name: "keyboard-cheat-sheet.html", content: buildCheatSheet(this.state.keymap, this.state.version), open: true });
    if (reply.ok) this.info("Cheat sheet opened in your browser; print it with Ctrl+P");
    else this.fail(`Cheat sheet not saved: ${reply.error}`);
  }

  // ---------- bulk ----------

  async contentInfo(first = 0, last = (this.state.doc.pages ?? 1) - 1): Promise<ContentInfo[]> {
    const reply = await this.request({ cmd: "contentInfo", first, last });
    return reply.ok ? ((reply.data as ContentInfo[]) ?? []) : [];
  }

  async findHeaderFooters(scanPages = 50): Promise<RepeatGroup[]> {
    const pages = this.state.doc.pages ?? 1;
    const last = Math.min(pages, scanPages) - 1;
    const info = await this.contentInfo(0, last);
    const untagged = new Map<number, UntaggedItem[]>();
    for (let pg = 0; pg <= last; pg++) untagged.set(pg, await this.scanUntagged(pg));
    return findRepeats(info, untagged, last + 1);
  }

  async artifactGroups(groups: RepeatGroup[]) {
    const ids = groups.flatMap((g) => g.ids).filter((id) => this.state.idx.byId.has(id));
    if (ids.length) await this.artifact("Pagination", topLevel(this.state.idx, ids));
    const pages = new Map<number, number[][]>();
    for (const g of groups) for (const [pg, paths] of g.untagged) pages.set(pg, [...(pages.get(pg) ?? []), ...paths]);
    for (const [pg, paths] of pages) await this.artifactContent(pg, paths, "Pagination");
    this.info(`Marked ${ids.length} tags and ${[...pages.values()].reduce((a, p) => a + p.length, 0)} untagged items as header/footer artifacts`);
  }

  async sizeRows(): Promise<SizeRow[]> {
    return sizeTable(await this.contentInfo(), this.state.idx);
  }

  async applySizes(rows: Array<{ ids: number[]; type: string }>) {
    const items: Array<{ id: number; before: string; after: string }> = [];
    for (const r of rows) {
      if (!r.type) continue;
      for (const id of r.ids) {
        const n = this.state.idx.byId.get(id);
        if (n && n.t !== r.type) items.push({ id, before: n.t, after: r.type });
      }
    }
    if (!items.length) return this.info("Nothing to retag");
    this.pushUndo({ kind: "type", items });
    const groups = new Map<string, number[]>();
    for (const i of items) groups.set(i.after, [...(groups.get(i.after) ?? []), i.id]);
    for (const [t, ids] of groups) await this.applyTypes(ids, t);
    this.info(`Retagged ${items.length} tags by font size (Ctrl+Z undoes)`);
  }

  async previewTemplate(tpl: FixTemplate): Promise<TemplateHit[]> {
    return matchTemplate(tpl, await this.contentInfo());
  }

  async applyTemplate(hits: TemplateHit[]) {
    const art = hits.filter((h) => h.rule.artifact).map((h) => h.id);
    const byType = new Map<string, number[]>();
    for (const h of hits) if (!h.rule.artifact && h.rule.type) byType.set(h.rule.type, [...(byType.get(h.rule.type) ?? []), h.id]);
    const items: Array<{ id: number; before: string; after: string }> = [];
    for (const [type, ids] of byType)
      for (const id of ids) {
        const n = this.state.idx.byId.get(id);
        if (n && n.t !== type) items.push({ id, before: n.t, after: type });
      }
    if (items.length) {
      this.pushUndo({ kind: "type", items });
      for (const [type, ids] of byType) await this.applyTypes(ids.filter((id) => items.some((i) => i.id === id)), type);
    }
    for (const h of hits) {
      if (h.rule.artifact) continue;
      if (h.rule.alt) await this.setText(h.id, "alt", h.rule.alt);
      if (h.rule.lang) await this.setText(h.id, "lang", h.rule.lang);
    }
    if (art.length) await this.artifact("", topLevel(this.state.idx, art.filter((id) => this.state.idx.byId.has(id))));
    this.info(`Template applied to ${hits.length} tags`);
  }

  async listFiles(kind: "templates" | "profiles" | "reports", shared = false): Promise<{ folder: string; files: string[] }> {
    const reply = await this.request({ cmd: "listFiles", kind, shared });
    return (reply.data as { folder: string; files: string[] }) ?? { folder: "", files: [] };
  }

  async saveJson(kind: "templates" | "profiles", name: string, value: unknown, shared = false) {
    const file = name.toLowerCase().endsWith(".json") ? name : `${name}.json`;
    const reply = await this.request({ cmd: "saveFile", kind, name: file, content: JSON.stringify(value, null, 2), shared });
    if (reply.ok) this.info(`Saved ${file}${shared ? " to the shared folder" : ""}`);
    else this.fail(`Not saved: ${reply.error}`);
    return reply.ok;
  }

  async loadText(kind: "templates" | "profiles", name: string, shared = false): Promise<string | null> {
    const reply = await this.request({ cmd: "loadFile", kind, name, shared });
    return reply.ok ? String((reply.data as { content?: string })?.content ?? "") : null;
  }

  /** A profile file bundles the checker profile and manual-check defaults for the team. */
  async saveProfileFile(name: string, shared: boolean) {
    return this.saveJson("profiles", name, { profile: this.state.profile, keymap: this.state.keymap.bindings }, shared);
  }

  async loadProfileFile(name: string, shared: boolean) {
    const text = await this.loadText("profiles", name, shared);
    if (text === null) return this.fail("Profile not found");
    try {
      const v = JSON.parse(text) as { profile?: ProfileId; keymap?: Record<string, string | null> };
      const keymap = v.keymap ? mergeKeymap({ bindings: v.keymap }) : this.state.keymap;
      this.set({ profile: v.profile ?? this.state.profile, keymap });
      this.host.send({ cmd: "keys", chords: pageChords(keymap) });
      this.info(`Profile ${name} loaded`);
    } catch (e) {
      this.fail(`Profile ${name} is not valid JSON: ${(e as Error).message}`);
    }
  }

  async pickFolder(title: string): Promise<string | null> {
    const reply = await this.request({ cmd: "pickFolder", title });
    return reply.ok ? String((reply.data as { folder?: string })?.folder ?? "") || null : null;
  }

  async setSharedFolder(folder: string) {
    const reply = await this.request({ cmd: "setSettings", sharedFolder: folder });
    if (reply.ok) {
      this.set({ settings: { sharedFolder: folder } });
      this.info(folder ? `Shared folder set to ${folder}` : "Shared folder cleared");
    } else this.fail(`Settings not saved: ${reply.error}`);
  }

  // ---------- batch ----------

  async startBatch(folder: string, recursive: boolean) {
    this.set({ batch: { running: true, folder, total: 0, rows: [], recursive } });
    const req = this.nextReq++;
    this.batchReq = req;
    const reply = await new Promise<HostMessage>((resolve) => {
      this.pending.set(req, { resolve, sentAt: performance.now() });
      this.host.send({ cmd: "batch", folder, recursive, req });
    });
    if (!reply.ok) {
      this.set({ batch: { ...this.state.batch, running: false } });
      return this.fail(`Batch not started: ${reply.error}`);
    }
    const total = Number((reply.data as { total?: number })?.total ?? 0);
    this.set({ batch: { ...this.state.batch, total }, status: { text: `Checking ${total} files…`, kind: "info" } });
  }

  cancelBatch() {
    this.host.send({ cmd: "batchCancel" });
  }

  private onBatchItem(m: HostMessage) {
    if (Number(m.req) !== this.batchReq) return;
    const file = String(m.file ?? "");
    const short = file.split(/[\\/]/).pop() ?? file;
    let row: BatchRow;
    if (!m.ok) row = { file: short, ok: false, error: String(m.error ?? "Could not open"), issues: [] };
    else {
      const doc = m.doc as DocInfo;
      const idx = indexTree(doc.tree ?? []);
      const issues = runChecks(idx, { meta: m.meta as DocMeta, fonts: m.fonts as FontInfo[], name: short, tagged: doc.tagged });
      row = { file: short, ok: true, pages: doc.pages, tagged: doc.tagged, issues };
    }
    this.set({ batch: { ...this.state.batch, rows: [...this.state.batch.rows, row], total: Number(m.total ?? this.state.batch.total) } });
  }

  async saveBatchReport() {
    const b = this.state.batch;
    const html = buildBatchReport(b.rows, this.state.profile, b.folder, this.state.version);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const reply = await this.request({ cmd: "saveFile", kind: "reports", name: `batch-${this.state.profile}-${stamp}.html`, content: html, open: true });
    if (reply.ok) this.info(`Batch report saved: ${(reply.data as { path?: string })?.path ?? ""}`);
    else this.fail(`Batch report not saved: ${reply.error}`);
  }

  // ---------- undo ----------

  private async replay(e: UndoEntry, reverse: boolean) {
    switch (e.kind) {
      case "type": {
        const groups = new Map<string, number[]>();
        for (const i of e.items) {
          const t = reverse ? i.before : i.after;
          groups.set(t, [...(groups.get(t) ?? []), i.id]);
        }
        for (const [t, ids] of groups) await this.applyTypes(ids, t);
        const first = e.items[0].id;
        if (this.state.idx.byId.has(first)) this.selectOnly(first);
        return;
      }
      case "text":
        await this.applyText(e.id, e.field, reverse ? e.before : e.after);
        this.selectOnly(e.id);
        return;
      case "move":
        await this.applyMove(e.id, reverse ? e.from : e.to);
        this.selectOnly(e.id, { scrollPage: false });
        return;
      case "artifact": {
        const t0 = performance.now();
        if (reverse) {
          const reply = await this.request({ cmd: "undoArtifact", token: e.token });
          if (this.report("Artifact undone; tags restored", reply, t0) && this.state.idx.byId.has(e.ids[0])) this.selectOnly(e.ids[0]);
        } else {
          const reply = await this.request({ cmd: "artifact", ids: e.ids, subtype: e.subtype });
          if (this.report("Marked as artifact again", reply, t0)) e.token = Number((reply.data as { token?: number })?.token ?? 0);
        }
        return;
      }
      case "wrap": {
        const t0 = performance.now();
        if (reverse) {
          const reply = await this.request({ cmd: "unwrap", id: e.id });
          if (this.report(`${e.type} wrapper removed`, reply, t0) && this.state.idx.byId.has(e.ids[0])) this.selectOnly(e.ids[0]);
        } else {
          const reply = await this.request({ cmd: "create", type: e.type, parent: e.parent, before: e.before, ids: e.ids });
          if (this.report(`Wrapped in ${e.type} again`, reply, t0)) e.id = Number((reply.data as { id?: number })?.id ?? 0);
        }
        return;
      }
      case "attr":
        await this.setAttr(e.id, e.key, reverse ? e.before : e.after, false);
        return;
      case "meta":
        await this.setMeta(reverse ? e.before : e.after, false);
        return;
      case "tooltip":
        await this.setTooltip(e.name, reverse ? e.before : e.after, false);
        return;
      case "role":
        await this.setRole(e.from, reverse ? e.before : e.after, false);
        return;
      case "snap": {
        const t0 = performance.now();
        const reply = await this.request({ cmd: "restore", snap: reverse ? e.before : e.after });
        if (this.report(reverse ? `Undone: ${e.label}` : `Redone: ${e.label}`, reply, t0)) {
          const pages = [...this.state.untagged.keys()];
          await Promise.all([this.loadMeta(), ...pages.map((p) => this.scanUntagged(p))]);
        }
        return;
      }
    }
  }

  private async undo() {
    const e = this.undoStack.pop();
    if (!e) return this.info("Nothing to undo");
    this.redoStack.push(e);
    this.set({ canUndo: this.undoStack.length > 0, canRedo: true });
    await this.replay(e, true);
  }

  private async redo() {
    const e = this.redoStack.pop();
    if (!e) return this.info("Nothing to redo");
    this.undoStack.push(e);
    this.set({ canUndo: true, canRedo: this.redoStack.length > 0 });
    await this.replay(e, false);
  }

  shortcutFor(action: ActionId): string | undefined {
    return chordsFor(this.state.keymap, action)[0];
  }

  label(action: ActionId): string {
    return actionInfo(action)?.label ?? action;
  }
}
