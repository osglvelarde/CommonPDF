import type { Host, HostMessage } from "./bridge";
import { findRepeats, matchTemplate, sizeTable, type FixTemplate, type RepeatGroup, type SizeRow, type TemplateHit } from "./bulk";
import { runChecks, type Issue, type ManualStatus, type ProfileId } from "./checks";
import { actionInfo, chordsFor, mergeKeymap, normalizeChord, pageChords, type ActionId, type Keymap } from "./keymap";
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
import { parseVeraPdfXml, type VeraRun } from "./verapdf";

export type Origin = "panel" | "page";
export type ViewId = "tags" | "content" | "document" | "table" | "report" | "bulk" | "verapdf";
export const VIEWS: Array<{ id: ViewId; label: string; key: string }> = [
  { id: "tags", label: "Tags", key: "Alt+1" },
  { id: "content", label: "Content", key: "Alt+2" },
  { id: "document", label: "Document", key: "Alt+3" },
  { id: "table", label: "Table", key: "Alt+4" },
  { id: "report", label: "Check", key: "Alt+5" },
  { id: "bulk", label: "Bulk", key: "Alt+6" },
  { id: "verapdf", label: "veraPDF", key: "Alt+7" },
];

export type MetaPatch = Partial<Pick<DocMeta, "title" | "author" | "subject" | "keywords" | "lang" | "displayDocTitle" | "marked">>;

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

export interface TagDisplayOptions {
  mappedRoles: boolean;
  pageNumbers: boolean;
  inlineDescriptions: boolean;
  contentNodes: boolean;
  textContent: boolean;
  graphicsContent: boolean;
  objectReferences: boolean;
  mcidValues: boolean;
  contentTypes: boolean;
}

export type ThemePreference = "light" | "dark" | "system";
export type SelectionMode = "content" | "text" | "character" | "word" | "line" | "paragraph" | "rectangle" | "structure";
export type FormEditScope = "current" | "all";
export interface UserPrompt {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  fields?: Array<{ id: string; label: string; value: string }>;
}
export type EmptyTagPolicy = "keep" | "remove" | "ask";

export interface SelectionFilters {
  text: boolean;
  images: boolean;
  paths: boolean;
  forms: boolean;
  annotations: boolean;
  formFields: boolean;
  tagged: boolean;
  untagged: boolean;
  artifacts: boolean;
}

export interface HighlightSettings {
  color: string;
  outlineWidth: number;
  fillOpacity: number;
  showOutline: boolean;
  showFill: boolean;
  autoScroll: boolean;
}
export interface SelectionBehavior { revealTags: boolean; revealUntagged: boolean; navigate: boolean; expandParents: boolean; parentBoundaries: boolean; autoScroll: boolean; overlapCycling: boolean; preserveBetweenPanels: boolean; }

export interface PageContentSelection {
  page: number;
  rects: Array<{ x: number; y: number; w: number; h: number }>;
  type: string;
  owner?: number;
  status: "tagged" | "untagged" | "artifact";
  text?: string;
  approximate?: boolean;
  selectedText?: string;
  charRange?: { start: number; end: number };
  requiresSplitting?: boolean;
  contentId?: string;
  occurrenceId?: string;
  pageRef?: string;
  mcid?: number;
  operation?: number;
  artifactAt?: number;
  artifactClass?: string;
  operandStart?: number;
  operandEnd?: number;
  operandStartElement?: number;
  operandEndElement?: number;
}

export const DEFAULT_TAG_DISPLAY: TagDisplayOptions = {
  mappedRoles: false,
  pageNumbers: false,
  inlineDescriptions: false,
  contentNodes: true,
  textContent: true,
  graphicsContent: true,
  objectReferences: true,
  mcidValues: false,
  contentTypes: false,
};

export const DEFAULT_SELECTION_FILTERS: SelectionFilters = {
  text: true, images: true, paths: true, forms: true, annotations: true, formFields: true,
  tagged: true, untagged: true, artifacts: false,
};

export const DEFAULT_HIGHLIGHT_SETTINGS: HighlightSettings = {
  color: "#d81b60", outlineWidth: 2, fillOpacity: 0.2, showOutline: true, showFill: true, autoScroll: true,
};
export const DEFAULT_SELECTION_BEHAVIOR: SelectionBehavior = { revealTags: true, revealUntagged: true, navigate: true, expandParents: true, parentBoundaries: false, autoScroll: true, overlapCycling: true, preserveBetweenPanels: true };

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
  /** Which list the tag panel is showing. */
  tagPane: "tags" | "untagged";
  view: ViewId;
  meta: DocMeta | null;
  fonts: FontInfo[] | null;
  profile: ProfileId;
  manual: Record<string, ManualResult>;
  untagged: Map<number, UntaggedItem[]>;
  orderOverlay: boolean;
  orderTrace: boolean;
  vera: VeraRun | null;
  veraBusy: boolean;
  searchOpen: boolean;
  /** Bumped to move keyboard focus into the search box. */
  searchTick: number;
  /** Untagged content the Content view is targeting. Insert Tag uses this only while that view is active. */
  contentPick: { page: number; paths: number[][] } | null;
  /** Section the Windows ribbon asked the current view to show. */
  toolSection: string | null;
  /** data-testid of the control to focus after opening a tool. */
  toolFocus: string | null;
  settings: { sharedFolder: string; tagDisplay: TagDisplayOptions; theme: ThemePreference; keymap: Record<string, ActionId | null>; selectionMode?: SelectionMode; selectionFilters?: SelectionFilters; selectionBehavior?: SelectionBehavior; highlight?: HighlightSettings; emptyTagPolicy: EmptyTagPolicy; rectangleBehavior?: "intersecting" | "contained" };
  batch: BatchState;
  fullChecked: boolean;
  /** Tag the Table editor works on. */
  tableId: number | null;
  contentByTag: Map<number, ContentRow[]>;
  contentFocus: string | null;
  cutSelection: number[];
  contentSelection: string[];
  contentCutSelection: string[];
  pageSelection: PageContentSelection[];
  pageTarget: number | null;
  prompt: UserPrompt | null;
  moveDialog: boolean;
  formEditScope: FormEditScope;
  selectionMode: SelectionMode;
  selectionFilters: SelectionFilters;
  highlight: HighlightSettings;
}

export interface ContentRow {
  contentId: string;
  occurrenceId: string;
  parentId: number;
  position: number;
  page: number;
  type: string;
  status: string;
  text?: string;
  fontSize?: number;
  fontName?: string;
  encoding?: string;
  vertical?: boolean;
  characterCount?: number;
  glyphCount?: number;
  actualText?: string;
  markedContentDepth?: number;
  sharedOccurrences?: number;
  mcid?: number;
  objectRef?: string;
  streamRef?: string;
  bbox?: [number, number, number, number];
  operations?: { start: number; end: number };
      capabilities: Record<string, boolean>;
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

const ATTR_FIELDS: Record<string, "sc" | "rs" | "cs" | "sum" | "ln" | undefined> = { Scope: "sc", RowSpan: "rs", ColSpan: "cs", Summary: "sum", ListNumbering: "ln" };

export class Engine {
  private host: Host;
  private listeners = new Set<() => void>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private pending = new Map<number, Pending>();
  private nextReq = 1;
  private manualByDoc = new Map<string, Record<string, ManualResult>>();
  private batchReq = 0;
  private promptWait: ((value: { ok: boolean; fields: Record<string, string> } | null) => void) | null = null;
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
      tagPane: "tags",
      view: "tags",
      meta: null,
      fonts: null,
      profile: "pdfua",
      manual: {},
      untagged: new Map(),
      orderOverlay: false,
      orderTrace: false,
      vera: null,
      veraBusy: false,
      searchOpen: false,
      searchTick: 0,
      contentPick: null,
      toolSection: null,
      toolFocus: null,
      settings: { sharedFolder: "", tagDisplay: { ...DEFAULT_TAG_DISPLAY }, theme: "light", keymap: {}, emptyTagPolicy: "keep", selectionBehavior: { ...DEFAULT_SELECTION_BEHAVIOR } },
      batch: { running: false, folder: "", total: 0, rows: [], recursive: false },
      fullChecked: false,
      tableId: null,
      contentByTag: new Map(),
      contentFocus: null,
      cutSelection: [],
      contentSelection: [],
      contentCutSelection: [],
      pageSelection: [],
      pageTarget: null,
      prompt: null,
      moveDialog: false,
      formEditScope: "current",
      selectionMode: "content",
      selectionFilters: { ...DEFAULT_SELECTION_FILTERS },
      highlight: { ...DEFAULT_HIGHLIGHT_SETTINGS },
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
        const incoming = (m.settings as Partial<EngineState["settings"]>) ?? {};
        const savedKeymap = incoming.keymap && typeof incoming.keymap === "object" ? incoming.keymap : {};
        const keymap = mergeKeymap({ bindings: { ...(m.keymap as Record<string, ActionId | null> ?? {}), ...savedKeymap } });
        const theme: ThemePreference = incoming.theme === "dark" || incoming.theme === "system" ? incoming.theme : "light";
        const emptyTagPolicy: EmptyTagPolicy = incoming.emptyTagPolicy === "remove" || incoming.emptyTagPolicy === "ask" ? incoming.emptyTagPolicy : "keep";
        const settings = {
          sharedFolder: incoming.sharedFolder ?? "",
          tagDisplay: { ...DEFAULT_TAG_DISPLAY, ...incoming.tagDisplay },
          theme,
          keymap: savedKeymap,
          selectionMode: incoming.selectionMode ?? "content",
          selectionFilters: { ...DEFAULT_SELECTION_FILTERS, ...incoming.selectionFilters },
          selectionBehavior: { ...DEFAULT_SELECTION_BEHAVIOR, ...incoming.selectionBehavior },
          highlight: { ...DEFAULT_HIGHLIGHT_SETTINGS, ...incoming.highlight },
          emptyTagPolicy,
          rectangleBehavior: incoming.rectangleBehavior === "contained" ? "contained" as const : "intersecting" as const,
        };
        this.set({ connected: true, version: String(m.version ?? ""), tagMode: !!m.tagMode, keymap, settings,
          selectionMode: settings.selectionMode, selectionFilters: settings.selectionFilters, highlight: settings.highlight });
        this.host.send({ cmd: "keys", chords: pageChords(keymap) });
        break;
      }
      case "doc": {
        const doc = m as unknown as DocInfo;
        const tree = doc.tree ?? [];
        const sameDoc = this.state.doc.name === doc.name;
        const expanded = new Set<number>(tree.map((top) => top.id));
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
          tagPane: sameDoc ? this.state.tagPane : "tags",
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
    this.set({ selection: [id], focus: id, anchor: id, expanded, contentFocus: null, contentSelection: [], pageSelection: [], scrollTick: this.state.scrollTick + 1 });
    this.rowAnchor = { kind: "tag", id };
    if (opts.notifyHost !== false) this.host.send({ cmd: "select", id, scroll: opts.scrollPage !== false });
  }

  setSelectionMode(mode: SelectionMode) {
    this.set({ selectionMode: mode });
    this.host.send({ cmd: "setSelectionMode", mode });
  }

  setSelectionFilters(patch: Partial<SelectionFilters>) {
    const selectionFilters = { ...this.state.selectionFilters, ...patch };
    this.set({ selectionFilters });
    this.host.send({ cmd: "setSelectionFilters", selectionFilters });
  }

  setRectangleBehavior(rectangleBehavior: "intersecting" | "contained") {
    this.set({ settings: { ...this.state.settings, rectangleBehavior } });
    this.host.send({ cmd: "setRectangleBehavior", rectangleBehavior });
  }

  setSelectionBehavior(patch: Partial<SelectionBehavior>) {
    const selectionBehavior = { ...DEFAULT_SELECTION_BEHAVIOR, ...this.state.settings.selectionBehavior, ...patch };
    this.set({ settings: { ...this.state.settings, selectionBehavior } });
    this.host.send({ cmd: "setSelectionBehavior", selectionBehavior });
  }

  setHighlight(patch: Partial<HighlightSettings>) {
    const highlight = { ...this.state.highlight, ...patch };
    this.set({ highlight });
    this.host.send({ cmd: "setHighlightSettings", highlight });
  }

  setEmptyTagPolicy(policy: EmptyTagPolicy) {
    this.set({ settings: { ...this.state.settings, emptyTagPolicy: policy } });
    this.host.send({ cmd: "setEmptyTagPolicy", policy });
  }

  clearSelection() {
    this.set({ selection: [], focus: null, anchor: null, contentFocus: null, contentSelection: [], contentCutSelection: [], pageSelection: [], scrollTick: this.state.scrollTick + 1 });
    this.host.send({ cmd: "clearSelection" });
  }

  cutSelected() {
    if (!this.state.selection.length) return this.info("Select tags to cut first");
    this.set({ cutSelection: [...this.state.selection], contentCutSelection: [] });
    this.info(`${this.state.selection.length} tag${this.state.selection.length === 1 ? "" : "s"} cut. Select a tag and press Ctrl+V to paste underneath.`);
  }

  cancelClipboard() {
    if (!this.state.cutSelection.length && !this.state.contentCutSelection.length) return false;
    this.set({ cutSelection: [], contentCutSelection: [] });
    this.info("Cut cancelled");
    return true;
  }

  askUser(prompt: UserPrompt): Promise<{ ok: boolean; fields: Record<string, string> } | null> {
    this.promptWait?.({ ok: false, fields: {} });
    return new Promise((resolve) => {
      this.promptWait = resolve;
      this.set({ prompt });
    });
  }

  resolvePrompt(ok: boolean, fields: Record<string, string> = {}) {
    const wait = this.promptWait;
    this.promptWait = null;
    this.set({ prompt: null });
    wait?.({ ok, fields });
  }

  setTagPane(tagPane: "tags" | "untagged") {
    if (this.state.tagPane !== tagPane) this.set({ tagPane });
  }

  openMoveDialog() { this.set({ moveDialog: true }); }
  closeMoveDialog() { this.set({ moveDialog: false }); }
  setFormEditScope(formEditScope: FormEditScope) { this.set({ formEditScope }); }

  async pasteSelected(position: "before" | "after" | "inside" = "inside") {
    const ids = this.state.cutSelection;
    const target = this.state.focus;
    if (!ids.length || target === null) return this.info("Select a destination tag first");
    const parent = position === "inside" ? target : this.state.idx.parent.get(target) ?? 0;
    const siblings = parent === 0 ? this.state.tree : this.state.idx.byId.get(parent)?.k ?? [];
    const i = siblings.findIndex((x) => x.id === target);
    const before = position === "before" ? target : position === "after" ? siblings[i + 1]?.id ?? 0 : 0;
    const moved = await this.moveSelectionTo(ids, { parent, before });
    if (!moved) return;
    if (position === "inside") this.toggleExpanded(target, true);
    this.set({ cutSelection: [] });
    this.info(position === "inside" ? "Pasted under the selected tag" : "Pasted");
  }

  selectPageContent(candidate: PageContentSelection, opts: { additive?: boolean; structure?: boolean } = {}) {
    if (opts.additive && !opts.structure) return this.selectPageContents([candidate], { additive: true, toggle: true });
    const owner = candidate.owner;
    const structure = opts.structure || this.state.selectionMode === "structure";
    if (owner !== undefined) {
      const expanded = new Set(this.state.expanded);
      if (this.state.settings.selectionBehavior?.expandParents !== false) this.ensureVisible(owner, expanded);
      this.set({
        selection: structure ? [owner] : this.state.selection,
        focus: owner,
        anchor: owner,
        expanded,
        contentFocus: null,
        contentSelection: [],
        pageSelection: structure ? [] : [candidate],
        scrollTick: this.state.scrollTick + 1,
      });
      this.host.send({ cmd: "select", id: owner, scroll: false });
      if (this.state.settings.selectionBehavior?.revealTags !== false) this.openTool("tags");
    } else {
      this.set({ selection: [], focus: null, anchor: null, contentFocus: null, contentSelection: [], pageSelection: [candidate], scrollTick: this.state.scrollTick + 1 });
      if (this.state.settings.selectionBehavior?.revealUntagged !== false) this.openTool("content");
    }
  }

  selectPageContents(candidates: PageContentSelection[], opts: { structure?: boolean; additive?: boolean; toggle?: boolean } = {}) {
    if (!candidates.length) return;
    if (opts.additive) {
      const key = (c: PageContentSelection) => `${c.page}:${c.occurrenceId ?? c.operation ?? c.rects.map((r) => `${r.x},${r.y},${r.w},${r.h}`).join(";")}:${c.charRange?.start ?? ""}:${c.charRange?.end ?? ""}`;
      const merged = [...this.state.pageSelection];
      for (const c of candidates) { const i = merged.findIndex((x) => key(x) === key(c)); if (i >= 0 && opts.toggle) merged.splice(i, 1); else if (i < 0) merged.push(c); }
      if (!merged.length) return this.clearSelection();
      candidates = merged;
    }
    const owners = [...new Set(candidates.map((c) => c.owner).filter((id): id is number => id !== undefined))];
    const owner = owners[0];
    const expanded = new Set(this.state.expanded);
    if (owner !== undefined && this.state.settings.selectionBehavior?.expandParents !== false) this.ensureVisible(owner, expanded);
    this.set({ selection: opts.structure && owner !== undefined ? owners : [], focus: owner ?? null, anchor: owner ?? null, expanded, contentFocus: null, contentSelection: [], pageSelection: opts.structure ? [] : candidates, scrollTick: this.state.scrollTick + 1 });
    if (owner !== undefined) this.host.send({ cmd: "select", id: owner, scroll: false });
    this.openTool(owner !== undefined ? "tags" : "content");
  }

  selectTreeTag(id: number, opts: { additive?: boolean; range?: boolean } = {}) {
    if (!opts.additive && !opts.range) return this.selectOnly(id);
    const visible = this.visibleRows().map((r) => r.id);
    const anchor = this.state.anchor ?? id;
    let ids: number[];
    if (opts.range) {
      const a = visible.indexOf(anchor), b = visible.indexOf(id);
      ids = a < 0 || b < 0 ? [id] : visible.slice(Math.min(a, b), Math.max(a, b) + 1);
    } else ids = this.state.selection.includes(id) ? this.state.selection.filter((x) => x !== id) : [...this.state.selection, id];
    ids.sort((a, b) => (this.state.idx.position.get(a) ?? 0) - (this.state.idx.position.get(b) ?? 0));
    this.set({ selection: ids, focus: ids.includes(id) ? id : ids[0] ?? null, anchor: opts.range ? anchor : id, contentFocus: null, contentSelection: [], pageSelection: [], scrollTick: this.state.scrollTick + 1 });
    if (ids.length) this.host.send({ cmd: "select", id, scroll: false });
  }

  /** Changes only the local tree presentation; it never modifies the PDF. */
  setTagDisplay(patch: Partial<TagDisplayOptions>) {
    const tagDisplay = { ...this.state.settings.tagDisplay, ...patch };
    const contentByTag = new Map<number, ContentRow[]>();
    for (const [id, rows] of this.state.contentByTag) contentByTag.set(id, rows.filter((row) => this.contentVisibleFor(row, tagDisplay)));
    this.set({ settings: { ...this.state.settings, tagDisplay }, contentByTag });
    this.host.send({ cmd: "setTagDisplay", tagDisplay });
  }

  private contentVisibleFor(row: ContentRow, d: TagDisplayOptions) {
    if (!d.contentNodes) return false;
    if (row.type === "text") return d.textContent;
    if (["object", "annotation", "formField"].includes(row.type)) return d.objectReferences;
    return d.graphicsContent;
  }

  async loadContent(id: number) {
    if (this.state.contentByTag.has(id)) return;
    const reply = await this.request({ cmd: "resolveOrderedChildren", id });
    if (!reply.ok) return this.info(`Content could not be resolved: ${reply.error ?? "unknown error"}`);
    const rows = ((reply.data as { rows?: ContentRow[] } | undefined)?.rows ?? []).filter((row) => this.contentVisible(row));
    this.set({ contentByTag: new Map(this.state.contentByTag).set(id, rows) });
  }

  private contentVisible(row: ContentRow) {
    const d = this.state.settings.tagDisplay;
    if (!d.contentNodes) return false;
    if (row.type === "text") return d.textContent;
    if (["object", "annotation", "formField"].includes(row.type)) return d.objectReferences;
    return d.graphicsContent;
  }

  selectContent(row: ContentRow, opts: { additive?: boolean; range?: ContentRow[] } = {}) {
    const ids = opts.range?.map((r) => r.occurrenceId) ?? (opts.additive ? (this.state.contentSelection.includes(row.occurrenceId) ? this.state.contentSelection.filter((id) => id !== row.occurrenceId) : [...this.state.contentSelection, row.occurrenceId]) : [row.occurrenceId]);
    this.set({ contentFocus: ids.length ? row.occurrenceId : null, contentSelection: ids, selection: [], focus: row.parentId, pageSelection: [], scrollTick: this.state.scrollTick + 1 });
    if (!opts.additive && !opts.range) this.rowAnchor = { kind: "content", id: row.occurrenceId };
  }

  private selectedContentIds() { return this.state.contentSelection.length ? this.state.contentSelection : this.state.contentFocus ? [this.state.contentFocus] : []; }
  private contentReferences(ids: string[]) {
    const rows = [...this.state.contentByTag.values()].flat();
    return [...new Set(ids.map((id) => rows.find((row) => row.occurrenceId === id)?.contentId ?? id))];
  }
  selectContentIds(ids: string[]) { this.set({ contentSelection: ids, contentFocus: ids[0] ?? null }); }

  private async applyContentResult(reply: HostMessage, label: string) {
    const result = (reply.data as { result?: { code?: string; message?: string }; snap?: { before: number; after: number } } | undefined)?.result;
    if (!result || result.code !== "Success") {
      this.info(result?.message ?? String(reply.error ?? "Content operation failed"));
      return false;
    }
    const doc = reply.doc as DocInfo | undefined;
    if (doc?.tree) this.setTree(doc.tree, { contentByTag: new Map(), contentFocus: this.state.contentFocus });
    const snap = (reply.data as { snap?: { before: number; after: number } }).snap;
    if (snap) this.pushUndo({ kind: "snap", label, before: snap.before, after: snap.after });
    this.set({ status: { text: result.message ?? label, kind: "info" }, contentCutSelection: [] });
    const empty = (reply.data as { emptyCandidates?: number[] }).emptyCandidates ?? [];
    if (empty.length && this.state.settings.emptyTagPolicy === "ask") {
      const answer = await this.askUser({ title: "Empty tags", message: `${empty.length} tag${empty.length === 1 ? "" : "s"} no longer ${empty.length === 1 ? "has" : "have"} content, text, or accessibility properties. Remove ${empty.length === 1 ? "it" : "them"}?`, confirmLabel: "Remove empty tags", cancelLabel: "Keep empty tags" });
      if (answer?.ok) await this.removeEmptyTags(empty);
    }
    return true;
  }

  async moveSelectedContent(destination: { parentId: number; index?: number; beforeContentId?: string; beforeElementId?: number }) {
    const ids = this.selectedContentIds();
    if (!ids.length) return this.info("Select content first");
    const reply = await this.request({ cmd: "moveContent", contentIds: this.contentReferences(ids), destination });
    if (await this.applyContentResult(reply, "Move content")) {
      this.set({ contentSelection: ids, contentFocus: ids[0], scrollTick: this.state.scrollTick + 1 });
      return true;
    }
    return false;
  }

  async createTagFromSelectedContent(type: string) {
    const ids = this.selectedContentIds();
    if (!ids.length) return this.info("Select content first");
    const reply = await this.request({ cmd: "createTagFromContent", tagType: type, contentIds: this.contentReferences(ids) });
    const first = [...this.state.contentByTag.values()].flat().find((row) => row.occurrenceId === ids[0]);
    const code = (reply.data as { result?: { code?: string } } | undefined)?.result?.code;
    if (code === "RequiresContentSplit" && first && ids.length === 1) {
      const splitReply = await this.request({ cmd: "splitCreateTagFromContent", contentId: first.contentId, occurrenceId: first.occurrenceId, tagType: type });
      if (await this.applyContentResult(splitReply, `Created ${type} from split content`)) {
        const id = Number((splitReply.data as { result?: { createdTagId?: number } }).result?.createdTagId ?? 0);
        if (id) this.selectOnly(id);
      }
      return;
    }
    if (await this.applyContentResult(reply, `Created ${type}`)) {
      const id = Number((reply.data as { result?: { createdTagId?: number } }).result?.createdTagId ?? 0);
      if (id) this.selectOnly(id);
    }
  }

  async splitSelectedContent() {
    const rows = [...this.state.contentByTag.values()].flat().filter((row) => this.selectedContentIds().includes(row.occurrenceId));
    if (rows.length !== 1) return this.info("Select one complete content occurrence to split");
    const row = rows[0];
    const reply = await this.request({ cmd: "splitContent", contentId: row.contentId, occurrenceId: row.occurrenceId });
    if (await this.applyContentResult(reply, "Split content")) {
      this.set({ contentByTag: new Map(), contentFocus: null, contentSelection: [], scrollTick: this.state.scrollTick + 1 });
      this.info("Selected content separated successfully");
    }
  }

  cutSelectedContent() {
    const ids = this.selectedContentIds();
    if (!ids.length) return this.info("Select content first");
    this.set({ contentCutSelection: ids, cutSelection: [] });
    this.info(`${ids.length} content item${ids.length === 1 ? "" : "s"} cut. Select a tag and press Ctrl+V to paste underneath.`);
  }

  async artifactSelectedContent(subtype = "") {
    const ids = this.selectedContentIds();
    if (!ids.length) return this.info("Select content first");
    const reply = await this.request({ cmd: "artifactReferences", contentIds: this.contentReferences(ids), subtype });
    if (await this.applyContentResult(reply, "Content marked as artifact")) this.set({ contentSelection: [], contentFocus: null, pageSelection: [] });
  }

  async isolateSelectedForm() {
    const row = [...this.state.contentByTag.values()].flat().find((item) => item.occurrenceId === this.state.contentFocus);
    if (!row || row.type !== "form" || !row.operations) return this.info("Select one Form XObject occurrence first");
    const reply = await this.request({ cmd: "isolateFormInvocation", page: row.page, operation: row.operations.start });
    await this.applyContentResult(reply, "Shared Form occurrence isolated");
  }

  async pasteSelectedContent(destination: { parentId: number; index?: number; beforeContentId?: string; beforeElementId?: number }) {
    if (!this.state.contentCutSelection.length) return this.info("No content is pending paste");
    const reply = await this.request({ cmd: "moveContent", contentIds: this.contentReferences(this.state.contentCutSelection), destination });
    await this.applyContentResult(reply, "Paste content");
  }

  expandAll() {
    this.set({ expanded: new Set(this.state.idx.order) });
    for (const id of this.state.idx.order) void this.loadContent(id);
  }
  collapseAll() { this.set({ expanded: new Set(this.state.tree.map((node) => node.id)) }); }

  setTheme(theme: ThemePreference) {
    this.set({ settings: { ...this.state.settings, theme } });
    this.host.send({ cmd: "setTheme", theme });
  }

  setKeymapOverrides(keymap: Record<string, ActionId | null>) {
    const normalized = Object.fromEntries(Object.entries(keymap).map(([chord, action]) => [normalizeChord(chord), action]));
    const merged = mergeKeymap({ bindings: normalized });
    this.set({ keymap: merged, settings: { ...this.state.settings, keymap: normalized } });
    this.host.send({ cmd: "keys", chords: pageChords(merged) });
    this.host.send({ cmd: "setKeymap", keymap: normalized });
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

  /** Tags plus the content rows shown under expanded tags, in tree order. */
  private visibleItems(): Array<{ kind: "tag"; id: number } | { kind: "content"; row: ContentRow }> {
    const items: Array<{ kind: "tag"; id: number } | { kind: "content"; row: ContentRow }> = [];
    const walk = (nodes: TagNode[]) => {
      for (const n of nodes) {
        items.push({ kind: "tag", id: n.id });
        if (!this.state.expanded.has(n.id)) continue;
        for (const row of this.state.contentByTag.get(n.id) ?? []) items.push({ kind: "content", row });
        if (n.k?.length) walk(n.k);
      }
    };
    walk(this.state.tree);
    return items;
  }

  private tagCanOpen(id: number): boolean {
    const node = this.state.idx.byId.get(id);
    if (!node) return false;
    return !!node.k?.length || (node.mc ?? 0) > 0 || (node.ob ?? 0) > 0 || (this.state.contentByTag.get(id)?.length ?? 0) > 0;
  }

  private enterFirstChild(id: number) {
    const items = this.visibleItems();
    const i = items.findIndex((item) => item.kind === "tag" && item.id === id);
    const next = i >= 0 ? items[i + 1] : undefined;
    if (!next) return;
    const direct = next.kind === "content" ? next.row.parentId === id : this.state.idx.parent.get(next.id) === id;
    if (!direct) return;
    if (next.kind === "content") this.selectContent(next.row);
    else this.selectOnly(next.id);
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

  /** Where Shift+Up/Down started. Plain arrow movement and clicks move it; extending does not. */
  private rowAnchor: { kind: "tag"; id: number } | { kind: "content"; id: string } | null = null;

  private visibleIndex(items: Array<{ kind: "tag"; id: number } | { kind: "content"; row: ContentRow }>, anchor: { kind: "tag"; id: number } | { kind: "content"; id: string }) {
    return anchor.kind === "tag"
      ? items.findIndex((item) => item.kind === "tag" && item.id === anchor.id)
      : items.findIndex((item) => item.kind === "content" && item.row.occurrenceId === anchor.id);
  }

  private stepRow(delta: number, extend = false) {
    const items = this.visibleItems();
    if (!items.length) return;
    const i = this.state.contentFocus
      ? items.findIndex((item) => item.kind === "content" && item.row.occurrenceId === this.state.contentFocus)
      : items.findIndex((item) => item.kind === "tag" && item.id === this.state.focus);
    const j = Math.max(0, Math.min(items.length - 1, i < 0 ? 0 : i + delta));
    const next = items[j];
    if (!extend) {
      if (next.kind === "content") this.selectContent(next.row);
      else this.selectOnly(next.id);
      return;
    }
    if (!this.rowAnchor || this.visibleIndex(items, this.rowAnchor) < 0) {
      const current = items[i < 0 ? j : i];
      this.rowAnchor = current.kind === "tag" ? { kind: "tag", id: current.id } : { kind: "content", id: current.row.occurrenceId };
    }
    const anchorAt = this.visibleIndex(items, this.rowAnchor);
    const slice = items.slice(Math.min(anchorAt, j), Math.max(anchorAt, j) + 1);
    const tags = slice.flatMap((item) => item.kind === "tag" ? [item.id] : []);
    const contents = slice.flatMap((item) => item.kind === "content" ? [item.row] : []);
    if (tags.length) {
      const focus = next.kind === "tag" ? next.id : next.row.parentId;
      this.set({
        selection: tags,
        focus,
        contentFocus: next.kind === "content" ? next.row.occurrenceId : null,
        contentSelection: [],
        pageSelection: [],
        scrollTick: this.state.scrollTick + 1,
      });
      this.host.send({ cmd: "select", id: focus, scroll: false });
      return;
    }
    const end = next.kind === "content" ? next.row : contents[contents.length - 1];
    this.selectContent(end, { range: contents });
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

    if (action.startsWith("child:") || action.startsWith("sibling:")) {
      void this.createRelative(action.slice(action.indexOf(":") + 1), action.startsWith("child:") ? "child" : "sibling");
      return;
    }
    if (action.startsWith("artifactTag:")) {
      void this.tagSelectedArtifact(action.slice(12));
      return;
    }
    if (action.startsWith("reclassifyArtifact:")) {
      void this.reclassifySelectedArtifact(action.slice(20));
      return;
    }
    if (action.startsWith("artifact:") && !action.startsWith("artifactContent:") && !action.startsWith("artifactTag:")) {
      const subtype = action.slice(9);
      void this.artifact(subtype === "Artifact" ? "" : subtype);
      return;
    }
    if (action.startsWith("artifactContent:")) {
      void this.artifactSelectedContent(action.slice(16) === "Artifact" ? "" : action.slice(16));
      return;
    }
    if (action.startsWith("tag:") || action.startsWith("wrap:")) {
      const type = action.slice(action.indexOf(":") + 1);
      if (this.state.pageSelection.length || this.state.contentPick?.paths.length || this.state.contentSelection.length || this.state.contentFocus) {
        void this.insertRole(type);
        return;
      }
      if (action.startsWith("wrap:")) {
        void this.wrap(type);
        this.set({ lastRepeat: action });
        return;
      }
      void this.retag(type);
      this.set({ lastRepeat: action });
      return;
    }
    if (action.startsWith("convert:")) {
      void this.retag(action.slice(8));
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
      case "extendRowDown": return this.stepRow(1, true);
      case "extendRowUp": return this.stepRow(-1, true);
      case "first": return this.state.idx.order.length ? this.selectOnly(this.state.idx.order[0]) : undefined;
      case "last": {
        const rows = this.visibleRows();
        return rows.length ? this.selectOnly(rows[rows.length - 1].id) : undefined;
      }
      case "parent": {
        if (this.state.contentFocus) {
          const row = this.contentRow();
          if (row) this.selectOnly(row.parentId);
          else this.info("This content has no parent tag");
          return;
        }
        if (focus !== null) {
          const p = this.state.idx.parent.get(focus);
          if (p !== undefined && p !== ROOT) this.selectOnly(p);
          else this.info("This tag is already at the top level");
          return;
        }
        const owner = this.state.pageSelection.find((item) => item.owner !== undefined)?.owner;
        if (owner) this.selectOnly(owner);
        return;
      }
      case "collapse": {
        if (this.state.contentFocus) {
          const row = this.contentRow();
          if (row) this.selectOnly(row.parentId);
          return;
        }
        if (focus === null) return;
        if (this.state.expanded.has(focus) && this.tagCanOpen(focus)) {
          this.toggleExpanded(focus, false);
          return;
        }
        const p = this.state.idx.parent.get(focus);
        if (p !== undefined && p !== ROOT) this.selectOnly(p);
        return;
      }
      case "expand": {
        if (this.state.contentFocus || focus === null || !this.tagCanOpen(focus)) return;
        if (!this.state.expanded.has(focus)) {
          this.toggleExpanded(focus, true);
          void this.loadContent(focus);
          return;
        }
        return this.enterFirstChild(focus);
      }
      case "toggleExpand":
        if (focus !== null && this.tagCanOpen(focus)) {
          const open = !this.state.expanded.has(focus);
          this.toggleExpanded(focus);
          if (open) void this.loadContent(focus);
        }
        return;
      case "editAlt": return this.beginEdit("alt", origin);
      case "editActual": return this.beginEdit("act", origin);
      case "editLang": return this.beginEdit("lang", origin);
      case "editTitle": return this.beginEdit("ttl", origin);
      case "editExpansion": return this.beginEdit("e", origin);
      case "artifact":
        this.set({ lastRepeat: action });
        if (this.state.pageSelection.some((item) => item.status === "artifact" || item.artifactAt !== undefined) || this.state.contentSelection.length) void this.artifactSelectedContent("");
        else void this.artifact("");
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
      case "promote":
        if (this.state.contentFocus || this.state.contentSelection.length) void this.promoteContent();
        else void this.move("out");
        return;
      case "moveIn": void this.move("in"); return;
      case "moveBeginning": { const id = this.state.focus; if (id !== null) void this.moveSelectionTo([id], { parent: this.state.idx.parent.get(id) ?? 0, before: (this.state.idx.parent.get(id) ?? 0) === 0 ? this.state.tree[0]?.id ?? 0 : this.state.idx.byId.get(this.state.idx.parent.get(id)!)?.k?.[0]?.id ?? 0 }); return; }
      case "moveEnd": { const id = this.state.focus; if (id !== null) void this.moveSelectionTo([id], { parent: this.state.idx.parent.get(id) ?? 0, before: 0 }); return; }
      case "cut": return this.state.contentSelection.length ? this.cutSelectedContent() : this.cutSelected();
      case "pasteInside": {
        if (this.state.contentCutSelection.length && this.state.focus !== null) {
          this.toggleExpanded(this.state.focus, true);
          void this.pasteSelectedContent({ parentId: this.state.focus });
        }
        else void this.pasteSelected("inside");
        return;
      }
      case "pasteAfter": void this.pasteSelected("after"); return;
      case "pasteBefore": void this.pasteSelected("before"); return;
      case "cancelCut": this.cancelClipboard(); return;
      case "cutContent": return this.cutSelectedContent();
      case "pasteContent": {
        const parent = this.state.focus;
        if (parent !== null) void this.pasteSelectedContent({ parentId: parent });
        return;
      }
      case "nextIssue": return this.stepIssue(1);
      case "prevIssue": return this.stepIssue(-1);
      case "findEmptyTags": return this.findEmptyTags();
      case "removeEmptyTags": void this.removeEmptyTags(); return;
      case "expandAll": return this.expandAll();
      case "collapseAll": return this.collapseAll();
      case "expandBranch": return this.expandBranch();
      case "collapseBranch": return this.collapseBranch();
      case "moveContentUp": return void this.moveContentBy("up");
      case "moveContentDown": return void this.moveContentBy("down");
      case "moveContentBeginning": return void this.moveContentBy("beginning");
      case "moveContentEnd": return void this.moveContentBy("end");
      case "pasteContentBefore": return void this.pasteContentAt("before");
      case "pasteContentAfter": return void this.pasteContentAt("after");
      case "pasteContentInside": return void this.pasteContentAt("inside");
      case "locateOnPage": return void this.locateFocusedContent();
      case "selectParent": return this.selectParentTag();
      case "copyText": return void this.copySelectedText();
      case "clearSelection": return this.clearSelection();
      case "showProperties": return this.openTool("tags", "properties");
      case "moveToTag": return this.openMoveDialog();
      case "untagArtifact": return void this.untagSelectedArtifact();
      case "addBookmark": return void this.bookmarkSelection();
      case "isolateForm": return void this.isolateSelectedForm();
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
    if (this.state.pageSelection.length) {
      const selection = this.state.pageSelection;
      if (selection.some((s) => s.status === "artifact" && s.artifactAt !== undefined)) return this.tagSelectedArtifact(type);
      if (selection.some((s) => !s.contentId || !s.occurrenceId || !s.charRange)) return this.info("Select supported text, or use the Content panel for untagged graphics");
      const ranges = selection.map((s) => ({ contentId: s.contentId, occurrenceId: s.occurrenceId, start: s.charRange!.start, end: s.charRange!.end, page: s.page, pageRef: s.pageRef, mcid: s.mcid, operation: s.operation, selectedText: s.selectedText }));
      const reply = await this.requestTagRanges(type, ranges);
      if (await this.applyContentResult(reply, `Created ${type}`)) {
        const id = Number((reply.data as { result?: { createdTagId?: number } }).result?.createdTagId ?? 0);
        if (id) {
          this.selectOnly(id, { scrollPage: false });
          const expanded = new Set(this.state.expanded); expanded.add(id);
          this.set({ expanded, pageSelection: selection.map((s) => ({ ...s, owner: id, contentId: undefined, occurrenceId: undefined })), contentByTag: new Map() });
          void this.loadContent(id);
        }
      }
      return;
    }
    if (this.state.contentSelection.length || this.state.contentFocus) return this.createTagFromSelectedContent(type);
    const pick = this.state.contentPick;
    if (!pick?.paths.length) return this.info("Select untagged content to insert a tag. Use Convert Tag to change an existing tag.");
    if (!this.state.doc.tagged) {
      await this.initTags();
      if (!this.state.doc.tagged) return;
    }
    await this.tagContent(pick.page, pick.paths, type);
  }

  private async requestTagRanges(type: string, ranges: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Promise<HostMessage> {
    let reply = await this.request({ cmd: "splitTextRangeAndCreateTag", ...ranges[0], ranges, tagType: type, ...extra });
    let result = (reply.data as { result?: { code?: string; message?: string; suggestedStart?: number; suggestedEnd?: number; requiresActualText?: boolean; actualText?: string } }).result;
    if (result?.suggestedStart !== undefined && result.suggestedEnd !== undefined && result.code !== "Success" && !extra.expanded) {
      const answer = await this.askUser({ title: "Expand selection", message: result.message ?? "The selection stops inside a glyph cluster.", confirmLabel: "Expand to safe boundary", cancelLabel: "Keep selection" });
      if (!answer?.ok) return reply;
      const expanded = ranges.map((range, index) => index === 0 ? { ...range, start: result!.suggestedStart, end: result!.suggestedEnd, selectedText: undefined } : range);
      return this.requestTagRanges(type, expanded, { ...extra, expanded: true });
    }
    if (result?.requiresActualText && !extra.actualSelected && !extra.actualRemainder) {
      const answer = await this.askUser({
        title: "Assign replacement text",
        message: `${result.message ?? "ActualText cannot be divided automatically."} The current replacement text is shown so it is not duplicated.`,
        confirmLabel: "Apply split",
        cancelLabel: "Cancel",
        fields: [
          { id: "actualSelected", label: "ActualText for the selected text", value: "" },
          { id: "actualRemainder", label: "ActualText for the content that stays", value: result.actualText ?? "" },
        ],
      });
      if (!answer?.ok) return reply;
      return this.requestTagRanges(type, ranges, { ...extra, actualSelected: answer.fields.actualSelected ?? "", actualRemainder: answer.fields.actualRemainder ?? "" });
    }
    return reply;
  }

  private contentRow(id = this.state.contentFocus) {
    return id ? [...this.state.contentByTag.values()].flat().find((row) => row.occurrenceId === id) : undefined;
  }

  async createRelative(type: string, where: "child" | "sibling") {
    const id = this.state.focus;
    if (id === null) return this.info("Select a tag first");
    const parent = where === "child" ? id : this.state.idx.parent.get(id) ?? 0;
    const siblings = parent === 0 ? this.state.tree : this.state.idx.byId.get(parent)?.k ?? [];
    const at = siblings.findIndex((node) => node.id === id);
    const before = where === "sibling" ? siblings[at + 1]?.id ?? 0 : 0;
    const reply = await this.request({ cmd: "createStructureTag", type, parent, before, ids: [] });
    if (await this.applyContentResult(reply, `${type} created`)) {
      const created = Number((reply.data as { result?: { createdTagId?: number } }).result?.createdTagId ?? 0);
      if (created) {
        const expanded = new Set(this.state.expanded);
        if (where === "child") expanded.add(id);
        expanded.add(parent);
        this.set({ expanded });
        this.selectOnly(created);
      }
    }
  }

  expandBranch(id = this.state.focus) {
    if (id === null) return;
    const expanded = new Set(this.state.expanded);
    const opened: number[] = [];
    const walk = (nodeId: number) => {
      expanded.add(nodeId);
      opened.push(nodeId);
      this.state.idx.byId.get(nodeId)?.k?.forEach((child) => walk(child.id));
    };
    walk(id);
    this.set({ expanded });
    for (const nodeId of opened) void this.loadContent(nodeId);
  }

  collapseBranch(id = this.state.focus) {
    if (id === null) return;
    const expanded = new Set(this.state.expanded);
    const walk = (nodeId: number) => {
      expanded.delete(nodeId);
      this.state.idx.byId.get(nodeId)?.k?.forEach((child) => walk(child.id));
    };
    walk(id);
    this.set({ expanded });
  }

  selectParentTag() {
    const owner = this.state.pageSelection.find((item) => item.owner !== undefined)?.owner ?? this.contentRow()?.parentId ?? (this.state.focus !== null ? this.state.idx.parent.get(this.state.focus) : undefined);
    if (owner === undefined || owner === 0) return this.info("The selection has no parent tag");
    this.selectOnly(owner);
    this.openTool("tags");
  }

  async copySelectedText() {
    const text = this.state.pageSelection.map((item) => item.selectedText || item.text || "").filter(Boolean).join(" ")
      || this.state.contentSelection.map((id) => this.contentRow(id)?.text || "").filter(Boolean).join(" ")
      || this.contentRow()?.text
      || "";
    if (!text) return this.info("The selection has no text to copy");
    await navigator.clipboard?.writeText(text);
    this.info("Text copied");
  }

  async locateFocusedContent() {
    const row = this.contentRow(this.state.contentSelection[0] ?? this.state.contentFocus ?? undefined);
    if (!row?.bbox) return this.info("This content has no page location");
    const reply = await this.request({ cmd: "viewRect", page: row.page, bbox: row.bbox });
    const rect = (reply.data as { rect?: { x: number; y: number; w: number; h: number } }).rect;
    if (!rect) return this.info("The page location could not be calculated");
    this.set({ pageSelection: [{ page: row.page, rects: [rect], type: row.type, owner: row.parentId, status: row.status === "artifact" ? "artifact" : "tagged", text: row.text }], scrollTick: this.state.scrollTick + 1 });
    this.info(`Located on page ${row.page + 1}`);
  }

  async moveContentBy(direction: "up" | "down" | "beginning" | "end") {
    const id = this.state.contentSelection[0] ?? this.state.contentFocus;
    const row = this.contentRow(id);
    if (!row) return this.info("Select content first");
    const siblings = this.state.contentByTag.get(row.parentId) ?? [];
    const at = siblings.findIndex((item) => item.occurrenceId === row.occurrenceId);
    const index = direction === "beginning" ? 0 : direction === "end" ? siblings.length : direction === "up" ? Math.max(0, at - 1) : Math.min(siblings.length, at + 2);
    if (index === at || (direction === "down" && index === at + 1)) return this.info("Can't move further in that direction");
    await this.moveSelectedContent({ parentId: row.parentId, index: direction === "down" ? at + 2 : index });
  }

  async pasteContentAt(position: "before" | "after" | "inside") {
    if (!this.state.contentCutSelection.length) return this.pasteSelected(position === "inside" ? "inside" : position);
    const target = this.contentRow(this.state.contentFocus);
    if (!target && this.state.focus !== null && position === "inside") return this.pasteSelectedContent({ parentId: this.state.focus });
    if (!target) return this.info("Select a destination");
    const siblings = this.state.contentByTag.get(target.parentId) ?? [];
    const at = siblings.findIndex((item) => item.occurrenceId === target.occurrenceId);
    const index = position === "before" ? Math.max(0, at) : position === "after" ? at + 1 : siblings.length;
    await this.pasteSelectedContent({ parentId: target.parentId, index });
  }

  private selectedArtifact() {
    return this.state.pageSelection.find((item) => item.artifactAt !== undefined);
  }

  async reclassifySelectedArtifact(subtype: string) {
    const item = this.selectedArtifact();
    if (!item?.artifactAt && item?.artifactAt !== 0) return this.info("Select an artifact on the page first");
    const reply = await this.request({ cmd: "reclassifyArtifact", page: item.page, at: item.artifactAt, subtype: subtype === "Artifact" ? "" : subtype });
    await this.applyContentResult(reply, "Artifact classification changed");
  }

  async untagSelectedArtifact() {
    const item = this.selectedArtifact();
    if (!item || item.artifactAt === undefined) return this.info("Select an artifact on the page first");
    const reply = await this.request({ cmd: "untagArtifact", page: item.page, at: item.artifactAt });
    if (await this.applyContentResult(reply, "Artifact returned to untagged content")) this.set({ pageSelection: [] });
  }

  async tagSelectedArtifact(type: string) {
    const item = this.selectedArtifact();
    if (!item || item.artifactAt === undefined) return this.info("Select an artifact on the page first");
    const reply = await this.request({ cmd: "tagArtifact", page: item.page, at: item.artifactAt, type, parent: this.state.focus ?? 0 });
    if (await this.applyContentResult(reply, `${type} created`)) {
      const id = Number((reply.data as { result?: { createdTagId?: number } }).result?.createdTagId ?? 0);
      if (id) this.selectOnly(id);
    }
  }

  async bookmarkSelection() {
    const item = this.state.pageSelection[0];
    const node = this.state.focus !== null ? this.state.idx.byId.get(this.state.focus) : undefined;
    const title = item?.selectedText || item?.text || node?.act || node?.alt || node?.ttl || node?.t || "Bookmark";
    const page = item?.page ?? node?.pg ?? 0;
    const reply = await this.request({ cmd: "addBookmark", title, page, id: node?.id ?? 0 });
    if (await this.applyContentResult(reply, "Bookmark created") && this.state.meta) this.recheck({ meta: { ...this.state.meta, bookmarks: (this.state.meta.bookmarks ?? 0) + 1 } });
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

  private async promoteContent() {
    const row = this.contentRow(this.state.contentSelection[0] ?? this.state.contentFocus ?? undefined);
    if (!row) return this.info("Select a tag or content item first");
    const grandparent = this.state.idx.parent.get(row.parentId);
    if (grandparent === undefined || grandparent === ROOT) return this.info("This content is already at the top level");
    const siblings = this.state.idx.byId.get(grandparent)?.k ?? [];
    const at = siblings.findIndex((node) => node.id === row.parentId);
    const next = siblings[at + 1];
    const moved = await this.moveSelectedContent(next ? { parentId: grandparent, beforeElementId: next.id } : { parentId: grandparent });
    if (moved) await this.removeEmptyParent(row.parentId);
  }

  private async removeEmptyParent(id: number) {
    const node = this.state.idx.byId.get(id);
    if (!node || effectiveType(node) === "Document" || node.k?.length || node.mc || node.ob || node.alt || node.act || node.ttl || node.lang || node.e) return;
    await this.removeEmptyTags([id]);
  }

  private async move(dir: "up" | "down" | "out" | "in") {
    const id = this.state.focus;
    if (id === null) return;
    const target = moveTargetFor(this.state.tree, this.state.idx, id, dir);
    if (!target) return this.info("Can't move further in that direction");
    if (target.parent !== ROOT && (target.parent === id || isDescendant(this.state.idx, target.parent, id))) return;
    const from = currentPlace(this.state.tree, this.state.idx, id);
    this.pushUndo({ kind: "move", id, from, to: target });
    const moved = await this.applyMove(id, target);
    if (!moved) return;
    if (dir === "out") await this.removeEmptyParent(from.parent);
    this.selectOnly(id, { scrollPage: false });
  }

  findEmptyTags() {
    const ids = this.state.idx.order.filter((id) => { const n = this.state.idx.byId.get(id)!; return n.t !== "Document" && !n.k?.length && !n.mc && !n.ob && !n.alt && !n.act && !n.ttl && !n.lang && !n.e; });
    if (!ids.length) return this.info("No eligible empty tags found");
    this.selectMany(ids);
    this.info(`${ids.length} empty tag${ids.length === 1 ? "" : "s"} selected`);
  }

  async removeEmptyTags(ids = this.state.selection) {
    if (!ids.length) return this.info("Select empty tags first");
    const reply = await this.request({ cmd: "removeEmptyTags", ids });
    await this.applyContentResult(reply, "Empty tags removed");
  }

  markArtifact(subtype: string) { void this.artifact(subtype); }

  selectionSummary(): string {
    const page = this.state.pageSelection;
    if (page.length) {
      const text = page.map((s) => s.selectedText ?? "").join(" ");
      const chars = page.reduce((n, s) => n + (s.charRange ? s.charRange.end - s.charRange.start : 0), 0);
      const pages = [...new Set(page.map((s) => s.page + 1))];
      if (chars) return `${chars} characters selected | ${text.trim() ? text.trim().split(/\s+/u).length : 0} words | ${pages.length === 1 ? `Page ${pages[0]}` : `${pages.length} pages`}`;
      return `${page.length} content element${page.length === 1 ? "" : "s"} selected | ${new Set(page.map((s) => s.owner).filter((x) => x !== undefined)).size} tags`;
    }
    if (this.state.contentSelection.length) return `${this.state.contentSelection.length} content element${this.state.contentSelection.length === 1 ? "" : "s"} selected`;
    if (this.state.selection.length) return `${this.state.selection.length} tag${this.state.selection.length === 1 ? "" : "s"} selected`;
    return "";
  }

  async moveSelectionTo(ids: number[], target: MoveTarget): Promise<boolean> {
    const ordered = ids.filter((id) => this.state.idx.byId.has(id)).sort((a, b) => (this.state.idx.position.get(a) ?? 0) - (this.state.idx.position.get(b) ?? 0));
    if (!ordered.length || ordered.some((id) => target.parent === id || isDescendant(this.state.idx, target.parent, id))) {
      this.info("That destination would create an invalid structure");
      return false;
    }
    for (const id of ordered) {
      const from = currentPlace(this.state.tree, this.state.idx, id);
      this.pushUndo({ kind: "move", id, from, to: target });
      await this.applyMove(id, target);
    }
    if (target.parent !== ROOT) this.toggleExpanded(target.parent, true);
    this.selectOnly(ordered[0]);
    return true;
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

  private async deleteTag() {
    if (this.state.contentSelection.length) {
      const rows = [...this.state.contentByTag.values()].flat().filter((row) => this.state.contentSelection.includes(row.occurrenceId));
      const specs = rows.flatMap((row) => row.mcid === undefined ? [] : [{ parentId: row.parentId, page: row.page, mcid: row.mcid }]);
      if (rows.length && specs.length === rows.length) {
        const pages = [...new Set(specs.map((spec) => spec.page))];
        const t0 = performance.now();
        const reply = await this.request({ cmd: "releaseContent", specs });
        const label = this.snapLabel(specs.length === 1 ? "Content moved to untagged" : `${specs.length} content items moved to untagged`, reply);
        if (!this.report(label, reply, t0)) return;
        this.set({ contentSelection: [], contentFocus: null, contentByTag: new Map() });
        for (const page of pages) await this.scanUntagged(page);
        return;
      }
    }
    const ids = topLevel(this.state.idx, this.state.selection.length ? this.state.selection : this.state.focus !== null ? [this.state.focus] : []);
    if (!ids.length) return this.info("Select a tag first");
    const pages = new Set<number>();
    let hadContent = false;
    const walk = (id: number) => {
      const node = this.state.idx.byId.get(id);
      if (!node) return;
      if (node.pg !== undefined) pages.add(node.pg);
      if (node.k?.length || node.mc || node.ob) hadContent = true;
      node.k?.forEach((child) => walk(child.id));
    };
    ids.forEach(walk);
    const next = this.nextAfter(ids);
    const t0 = performance.now();
    const name = ids.length > 1 ? `${ids.length} tags` : this.state.idx.byId.get(ids[0])?.t ?? "tag";
    for (const id of ids) {
      if (!this.state.idx.byId.has(id)) continue;
      const reply = await this.request({ cmd: "remove", id });
      const label = hadContent ? `Deleted ${name}. Its content is now untagged.` : `Deleted ${name}`;
      if (!this.report(this.snapLabel(label, reply), reply, t0)) return;
    }
    this.set({ contentByTag: new Map(), contentFocus: null, contentSelection: [] });
    for (const page of pages) await this.scanUntagged(page);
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

  /** Selects structure tags without moving the page. The table editor uses this for one cell or a block of cells. */
  selectIds(ids: number[], focus: number) {
    const unique = [...new Set(ids)].filter((id) => this.state.idx.byId.has(id));
    if (!unique.includes(focus)) focus = unique[0] ?? focus;
    if (!unique.length || !this.state.idx.byId.has(focus)) return;
    this.set({ selection: unique, focus, anchor: focus, contentFocus: null, contentSelection: [], pageSelection: [] });
    this.rowAnchor = { kind: "tag", id: focus };
    this.host.send({ cmd: "select", id: focus, scroll: false });
  }

  /** Retags cells and sets Scope. An empty scope clears it. TD cells drop any scope. */
  async setCellRole(ids: number[], role: "TD" | "TH", scope?: string) {
    const targets = [...new Set(ids)].filter((id) => this.state.idx.byId.has(id));
    if (!targets.length) return this.info("Select a cell first");
    const toRetag = targets.filter((id) => this.state.idx.byId.get(id)?.t !== role);
    if (toRetag.length) await this.retag(role, toRetag);
    if (role === "TD") {
      for (const id of targets) await this.setAttr(id, "Scope", "");
    } else if (scope !== undefined) {
      for (const id of targets) await this.setAttr(id, "Scope", scope);
    }
  }

  /** Inserts an empty tag beside an existing tag. */
  async insertSibling(type: string, id: number, where: "before" | "after"): Promise<number | null> {
    if (!this.state.idx.byId.has(id)) return null;
    const parent = this.state.idx.parent.get(id) ?? 0;
    const siblings = parent === 0 ? this.state.tree : this.state.idx.byId.get(parent)?.k ?? [];
    const at = siblings.findIndex((node) => node.id === id);
    if (at < 0) return null;
    const before = where === "before" ? id : siblings[at + 1]?.id ?? 0;
    return this.createStructure(type, parent, before);
  }

  /** Appends an empty tag under a parent. */
  async appendStructure(type: string, parent: number): Promise<number | null> {
    if (parent && !this.state.idx.byId.has(parent)) return null;
    return this.createStructure(type, parent, 0);
  }

  private async createStructure(type: string, parent: number, before: number): Promise<number | null> {
    const reply = await this.request({ cmd: "createStructureTag", type, parent, before, ids: [] });
    if (!(await this.applyContentResult(reply, `${type} created`))) return null;
    const created = Number((reply.data as { result?: { createdTagId?: number } }).result?.createdTagId ?? 0);
    if (!created) return null;
    const expanded = new Set(this.state.expanded);
    if (parent) expanded.add(parent);
    this.set({ expanded });
    this.selectOnly(created, { scrollPage: false });
    return created;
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
    this.set({ orderOverlay: on, orderTrace: on ? this.state.orderTrace : false });
    if (on) {
      this.sendOrderOverlay();
      this.info("Reading order for this page, starting at 1. Scroll to another page to see its order (O to hide)");
    } else {
      this.host.send({ cmd: "overlay", items: [] });
      this.info("Reading-order numbers hidden");
    }
  }

  async setCellSpans(ids: number[], key: "ColSpan" | "RowSpan", delta: number) {
    const targets = [...new Set(ids)].filter((id) => this.state.idx.byId.has(id));
    if (!targets.length) return this.info("Select a cell first");
    for (const id of targets) {
      const current = Number(this.state.idx.byId.get(id)?.[key === "ColSpan" ? "cs" : "rs"] ?? 1);
      await this.setAttr(id, key, String(Math.max(1, current + delta)));
    }
  }

  toggleOrderTrace(on = !this.state.orderTrace) {
    this.set({ orderTrace: on, orderOverlay: on || this.state.orderOverlay });
    if (on) this.sendOrderOverlay();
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
    const label = fixTabs ? this.snapLabel("Tab order set to structure", reply) : pdfua ? this.snapLabel(`PDF/UA-${pdfua} identifier added`, reply) : "Metadata saved";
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

  async runVeraPdf() {
    if (this.state.veraBusy) return;
    this.set({ veraBusy: true });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "veraPdf", profiles: ["ua1", "ua2"] });
    if (!reply.ok) {
      const error = typeof reply.error === "string" ? reply.error : "veraPDF validation failed";
      this.set({ veraBusy: false, vera: { revision: this.state.idx.order.length, ranAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - t0), findings: [], raw: {}, error } });
      return this.fail(`veraPDF: ${error}`);
    }
    const raw = (reply.data as Partial<Record<"ua1" | "ua2", string>>) ?? {};
    const findings = (["ua1", "ua2"] as const).flatMap((profile) => raw[profile] ? parseVeraPdfXml(profile, raw[profile]!) : []);
    const failed = findings.filter((finding) => finding.status === "failed").length;
    this.set({ veraBusy: false, vera: { revision: this.state.idx.order.length, ranAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - t0), findings, raw } });
    this.info(`veraPDF: ${failed} failed assertion${failed === 1 ? "" : "s"} across PDF/UA-1 and PDF/UA-2`);
  }

  locateVeraFinding(finding: { location?: string; description: string }) {
    const pageMatch = finding.location?.match(/pages\[(\d+)\]/i);
    const page = pageMatch ? Number(pageMatch[1]) : undefined;
    if (page !== undefined) this.set({ pageTarget: page, scrollTick: this.state.scrollTick + 1 });
    const wanted = /link annotation|link tag/i.test(finding.description) ? new Set(["Link", "Annot"]) : /text annotation|annotation/i.test(finding.description) ? new Set(["Annot"]) : null;
    const pageNodes = page === undefined ? [] : this.state.idx.order.map((id) => this.state.idx.byId.get(id)!).filter((node) => node.pg === page);
    const candidate = wanted ? pageNodes.find((node) => wanted.has(effectiveType(node))) : undefined;
    const fallback = candidate ?? pageNodes.find((node) => effectiveType(node) !== "Document");
    if (fallback) {
      this.setView("tags");
      this.selectOnly(fallback.id);
      this.info(`Focused ${effectiveType(fallback)} on page ${(page ?? 0) + 1}`);
    } else if (page !== undefined) {
      this.setView("tags");
      this.info(`Scrolled to page ${page + 1}; select the affected structure element in the tag tree`);
    } else {
      this.info("This finding has no page location; use the guidance shown below");
    }
  }

  /** Applies only deterministic document-level repairs, then verifies both veraPDF profiles again. */
  async fixVeraSafe() {
    const rules = new Set(this.state.vera?.findings.filter((finding) => finding.status === "failed").map((finding) => `${finding.rule} ${finding.description}`.toLowerCase()) ?? []);
    const needsMarked = [...rules].some((rule) => /marked|markinfo/.test(rule));
    const needsTabs = [...rules].some((rule) => /tab.?order|tabs/.test(rule));
    if (!needsMarked && !needsTabs) return this.info("No supported automatic veraPDF fixes are available for these findings");
    if (needsMarked) await this.setMeta({ marked: true });
    if (needsTabs) await this.setMeta({ fixTabs: true });
    await this.runVeraPdf();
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
      vera: this.state.vera,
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
      this.set({ settings: { ...this.state.settings, sharedFolder: folder } });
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
          this.set({ contentByTag: new Map(), contentFocus: null, contentSelection: [], pageSelection: [] });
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
