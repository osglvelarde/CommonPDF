import type { Host, HostMessage } from "./bridge";
import { runChecks, type Issue } from "./checks";
import { actionInfo, chordsFor, mergeKeymap, pageChords, type ActionId, type Keymap } from "./keymap";
import {
  applyMove,
  ancestors,
  currentPlace,
  indexTree,
  isDescendant,
  moveTargetFor,
  patchNodes,
  ROOT,
  type DocInfo,
  type MoveTarget,
  type TagNode,
  type TextField,
  type TreeIndex,
} from "./model";

export type Origin = "panel" | "page";

type UndoEntry =
  | { kind: "type"; items: Array<{ id: number; before: string; after: string }> }
  | { kind: "text"; id: number; field: TextField; before: string; after: string }
  | { kind: "move"; id: number; from: MoveTarget; to: MoveTarget };

export interface Status {
  text: string;
  kind: "info" | "error";
  ms?: number;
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
  overlay: { kind: "palette" | "help"; origin: Origin } | null;
  status: Status | null;
  lastRepeat: ActionId | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Bumped whenever the tree view should scroll the focused row into view. */
  scrollTick: number;
}

interface Pending {
  resolve: (m: HostMessage) => void;
  sentAt: number;
}

const FOCUS_PANEL_ACTIONS = new Set(["editAlt", "editActual", "editLang", "editTitle", "palette", "help"]);

export class Engine {
  private host: Host;
  private listeners = new Set<() => void>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private pending = new Map<number, Pending>();
  private nextReq = 1;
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

  private setTree(tree: TagNode[], extra: Partial<EngineState> = {}) {
    const idx = indexTree(tree);
    const issues = runChecks(idx);
    const issuesById = new Map<number, Issue[]>();
    for (const i of issues) issuesById.set(i.id, [...(issuesById.get(i.id) ?? []), i]);
    const selection = this.state.selection.filter((id) => idx.byId.has(id));
    const focus = this.state.focus !== null && idx.byId.has(this.state.focus) ? this.state.focus : null;
    this.set({ tree, idx, issues, issuesById, selection, focus, ...extra });
  }

  private request(msg: Record<string, unknown>): Promise<HostMessage> {
    const req = this.nextReq++;
    return new Promise((resolve) => {
      this.pending.set(req, { resolve, sentAt: performance.now() });
      this.host.send({ ...msg, req });
    });
  }

  private onHostMessage(m: HostMessage) {
    switch (m.type) {
      case "hello": {
        const keymap = mergeKeymap(m.keymap ?? null);
        this.set({ connected: true, version: String(m.version ?? ""), tagMode: !!m.tagMode, keymap });
        this.host.send({ cmd: "keys", chords: pageChords(keymap) });
        break;
      }
      case "doc": {
        const doc = m as unknown as DocInfo;
        const tree = doc.tree ?? [];
        const expanded = new Set<number>();
        for (const top of tree) {
          expanded.add(top.id);
          for (const k of top.k ?? []) if ((k.k?.length ?? 0) > 0 && (k.k?.length ?? 0) <= 12) expanded.add(k.id);
        }
        this.undoStack = [];
        this.redoStack = [];
        const keepFocus = this.state.doc.name === doc.name ? this.state.focus : null;
        this.setTree(tree, {
          doc: { open: doc.open, name: doc.name, pages: doc.pages, tagged: doc.tagged },
          expanded: this.state.doc.name === doc.name ? this.state.expanded : expanded,
          canUndo: false,
          canRedo: false,
          editing: null,
          focus: keepFocus,
          selection: keepFocus ? [keepFocus] : [],
          status: doc.open ? null : { text: "No document is open", kind: "info" },
        });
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
      case "artifact":
        return this.set({ status: { text: "Marking content as an artifact arrives in Phase 1", kind: "info" } });
      case "repeat": {
        const last = this.state.lastRepeat;
        if (!last) return this.set({ status: { text: "Nothing to repeat yet", kind: "info" } });
        if (!this.stepSameLevel()) return this.set({ status: { text: "No more tags at this level", kind: "info" } });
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

  closeOverlay(runAction?: ActionId) {
    const origin = this.state.overlay?.origin ?? "panel";
    this.set({ overlay: null });
    if (runAction) this.run(runAction, "panel");
    if (origin === "page" && !this.state.editing) this.host.send({ cmd: "focusPage" });
  }

  private stepIssue(delta: number) {
    const { issues, idx, focus } = this.state;
    if (!issues.length) return this.set({ status: { text: "No issues found by the quick checks", kind: "info" } });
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
    if (this.state.focus === null) return this.set({ status: { text: "Select a tag first (J / K)", kind: "info" } });
    this.set({ editing: { id: this.state.focus, field, origin } });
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

  private report(label: string, reply: HostMessage, t0: number) {
    const total = performance.now() - t0;
    if (!reply.ok) {
      this.set({ status: { text: `${label} failed: ${reply.error ?? "unknown error"}`, kind: "error" } });
      this.host.send({ cmd: "refresh" });
      return false;
    }
    if (Array.isArray(reply.nodes) && reply.nodes.length) this.setTree(patchNodes(this.state.tree, reply.nodes as TagNode[]));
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

  private async retag(type: string, ids = this.state.selection) {
    if (!ids.length) return this.set({ status: { text: "Select a tag first (J / K)", kind: "info" } });
    const items = ids
      .map((id) => ({ id, before: this.state.idx.byId.get(id)?.t ?? "", after: type }))
      .filter((i) => i.before !== type);
    if (!items.length) return this.set({ status: { text: `Already ${type}`, kind: "info" } });
    this.pushUndo({ kind: "type", items });
    await this.applyTypes(items.map((i) => i.id), type);
  }

  private async applyTypes(ids: number[], type: string) {
    for (const id of ids) {
      const n = this.state.idx.byId.get(id);
      if (n) this.localPatch(id, { t: type, s: undefined });
    }
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setType", ids, value: type });
    this.report(ids.length > 1 ? `Tagged ${ids.length} tags as ${type}` : `Tagged as ${type}`, reply, t0);
  }

  private async applyText(id: number, field: TextField, value: string) {
    this.localPatch(id, { [field]: value });
    const t0 = performance.now();
    const reply = await this.request({ cmd: "setText", id, field, value });
    const names: Record<TextField, string> = { alt: "Alternate text", act: "Actual text", lang: "Language", ttl: "Title" };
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
    if (!target) return this.set({ status: { text: "Can't move further in that direction", kind: "info" } });
    if (target.parent !== ROOT && (target.parent === id || isDescendant(this.state.idx, target.parent, id))) return;
    const from = currentPlace(this.state.tree, this.state.idx, id);
    this.pushUndo({ kind: "move", id, from, to: target });
    await this.applyMove(id, target);
    this.selectOnly(id, { scrollPage: false });
  }

  private async replay(e: UndoEntry, reverse: boolean) {
    if (e.kind === "type") {
      const groups = new Map<string, number[]>();
      for (const i of e.items) {
        const t = reverse ? i.before : i.after;
        groups.set(t, [...(groups.get(t) ?? []), i.id]);
      }
      for (const [t, ids] of groups) await this.applyTypes(ids, t);
      const first = e.items[0].id;
      if (this.state.idx.byId.has(first)) this.selectOnly(first);
    } else if (e.kind === "text") {
      await this.applyText(e.id, e.field, reverse ? e.before : e.after);
      this.selectOnly(e.id);
    } else {
      await this.applyMove(e.id, reverse ? e.from : e.to);
      this.selectOnly(e.id, { scrollPage: false });
    }
  }

  private async undo() {
    const e = this.undoStack.pop();
    if (!e) return this.set({ status: { text: "Nothing to undo", kind: "info" } });
    this.redoStack.push(e);
    this.set({ canUndo: this.undoStack.length > 0, canRedo: true });
    await this.replay(e, true);
  }

  private async redo() {
    const e = this.redoStack.pop();
    if (!e) return this.set({ status: { text: "Nothing to redo", kind: "info" } });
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
