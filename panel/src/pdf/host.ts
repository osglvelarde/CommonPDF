import type { Host, HostMessage } from "../bridge";
import type { ContentInfo, UntaggedItem } from "../model";
import { baseName, joinPath, type NativeApi } from "../native";
import type { BBox } from "./interp";
import { ModelError, PdfModel, viewSize, type PageInfo, type Snapshot } from "./model";

export const APP_VERSION = "0.3.2";

/** A rectangle as fractions of the displayed page, y from the top. */
export interface ViewRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function toView(p: PageInfo, b: BBox): ViewRect {
  const [x0, y0, x1, y1] = p.box;
  const W = x1 - x0 || 1;
  const H = y1 - y0 || 1;
  const map = (x: number, y: number): [number, number] => {
    switch (p.rotate) {
      case 90: return [(y - y0) / H, (x - x0) / W];
      case 180: return [(x1 - x) / W, (y - y0) / H];
      case 270: return [(y1 - y) / H, (x1 - x) / W];
      default: return [(x - x0) / W, (y1 - y) / H];
    }
  };
  const pts = [map(b[0], b[1]), map(b[2], b[3]), map(b[0], b[3]), map(b[2], b[1])];
  const us = pts.map((q) => q[0]);
  const vs = pts.map((q) => q[1]);
  const u = Math.min(...us);
  const v = Math.min(...vs);
  return { x: u, y: v, w: Math.max(...us) - u, h: Math.max(...vs) - v };
}

/** Inverse of `toView` for a point. */
export function fromView(p: PageInfo, u: number, v: number): [number, number] {
  const [x0, y0, x1, y1] = p.box;
  const W = x1 - x0;
  const H = y1 - y0;
  switch (p.rotate) {
    case 90: return [x0 + v * W, y0 + u * H];
    case 180: return [x1 - u * W, y0 + v * H];
    case 270: return [x1 - v * W, y1 - u * H];
    default: return [x0 + u * W, y1 - v * H];
  }
}

export interface ViewState {
  selected: number;
  /** Highlighted untagged content, per page. */
  contentHl: { page: number; rects: ViewRect[] } | null;
  /** Reading-order numbers: tag id -> number. */
  marks: Map<number, number>;
  /** Untagged items currently shown on the page view, per page. */
  untagged: Map<number, UntaggedItem[]>;
  /** Bumped whenever the tree or page content changes. */
  version: number;
}

export interface OpenDoc {
  path: string;
  name: string;
  model: PdfModel;
  /** Bytes the page view renders; edits never change appearance. */
  renderBytes: Uint8Array;
  dirty: boolean;
}

interface Settings {
  sharedFolder: string;
  recent: string[];
  /** Docking arrangement only. Not document content. */
  workspace?: unknown;
}

type Listener = () => void;

const SNAP_LIMIT = 40;

/** Runs the remediation protocol against a PDF opened in this app. */
export class PdfHost implements Host {
  kind = "app" as const;
  doc: OpenDoc | null = null;
  view: ViewState = { selected: 0, contentHl: null, marks: new Map(), untagged: new Map(), version: 0 };
  chords = new Set<string>();
  settings: Settings = { sharedFolder: "", recent: [] };
  dataDir = "";
  version = APP_VERSION;
  focusPageHandler: (() => void) | null = null;
  focusPanelHandler: (() => void) | null = null;
  /** Replaces the docking arrangement with the default. Set by the workspace. */
  arrangeReset: (() => void) | null = null;
  private cb: ((m: HostMessage) => void) | null = null;
  private listeners = new Set<Listener>();
  private snaps = new Map<number, Snapshot>();
  private nextSnap = 1;
  private lazyAfter = new Map<number, number>();
  private batchCancel = false;
  private batchReq = 0;

  constructor(readonly native: NativeApi) {}

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed() {
    this.view = { ...this.view };
    this.listeners.forEach((l) => l());
    this.updateTitle();
  }

  onMessage(cb: (m: HostMessage) => void) {
    this.cb = cb;
  }

  private emit(m: HostMessage) {
    queueMicrotask(() => this.cb?.(m));
  }

  // ---------- lifecycle ----------

  async init() {
    const s = await this.native.startup();
    this.dataDir = s.dataDir;
    this.version = s.version || APP_VERSION;
    const text = await this.native.readText(joinPath(this.dataDir, "settings.json"));
    if (text)
      try {
        const v = JSON.parse(text) as Partial<Settings>;
        this.settings = {
          sharedFolder: v.sharedFolder ?? "",
          recent: Array.isArray(v.recent) ? v.recent.slice(0, 12) : [],
          workspace: v.workspace,
        };
      } catch {
        /* defaults */
      }
    return s;
  }

  /** Persists the docking arrangement in the local settings file. */
  async saveWorkspace(layout: unknown) {
    this.settings.workspace = layout;
    await this.saveSettings();
  }

  private async saveSettings() {
    await this.native.writeText(joinPath(this.dataDir, "settings.json"), JSON.stringify(this.settings, null, 2));
  }

  private updateTitle() {
    const d = this.doc;
    this.native.setTitle(d ? `${d.dirty ? "• " : ""}${d.name} — CommonPDF` : "CommonPDF");
    (globalThis as { __dirty?: boolean }).__dirty = !!d?.dirty;
  }

  async open(path: string): Promise<void> {
    const bytes = await this.native.readFile(path);
    const model = await PdfModel.load(bytes);
    this.doc = { path, name: baseName(path), model, renderBytes: bytes, dirty: false };
    this.snaps.clear();
    this.lazyAfter.clear();
    this.view = { selected: 0, contentHl: null, marks: new Map(), untagged: new Map(), version: this.view.version + 1 };
    this.settings.recent = [path, ...this.settings.recent.filter((p) => p !== path)].slice(0, 12);
    void this.saveSettings();
    this.changed();
    this.emit(this.docMessage());
  }

  close() {
    this.doc = null;
    this.snaps.clear();
    this.view = { selected: 0, contentHl: null, marks: new Map(), untagged: new Map(), version: this.view.version + 1 };
    this.changed();
    this.emit(this.docMessage());
  }

  /** Writes the document. The first save over the original keeps a backup copy in the data folder. */
  async save(path = this.doc?.path): Promise<string> {
    const d = this.doc;
    if (!d || !path) throw new ModelError("No document is open");
    const t0 = performance.now();
    const bytes = await d.model.save();
    if (path === d.path) {
      const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
      try {
        await this.native.copyFile(path, joinPath(joinPath(this.dataDir, "backups"), `${stamp} ${d.name}`));
      } catch {
        /* backups are best effort */
      }
    }
    await this.native.writeFile(path, bytes);
    if (path !== d.path) {
      d.path = path;
      d.name = baseName(path);
      this.settings.recent = [path, ...this.settings.recent.filter((p) => p !== path)].slice(0, 12);
      void this.saveSettings();
    }
    d.dirty = false;
    this.changed();
    this.native.log(`saved ${path} (${bytes.length} bytes, ${Math.round(performance.now() - t0)} ms)`);
    return path;
  }

  docMessage(): HostMessage {
    const d = this.doc;
    if (!d) return { type: "doc", open: false };
    return { type: "doc", open: true, name: d.name, pages: d.model.pages.length, tagged: d.model.tagged, tree: d.model.tree() };
  }

  private takeSnap(): number {
    const id = this.nextSnap++;
    this.snaps.set(id, this.doc!.model.snapshot());
    if (this.snaps.size > SNAP_LIMIT) this.snaps.delete(this.snaps.keys().next().value!);
    return id;
  }

  private touch() {
    if (this.doc) this.doc.dirty = true;
    this.view.version++;
    this.view.untagged = new Map();
    this.changed();
  }

  // ---------- protocol ----------

  send(msg: Record<string, unknown>) {
    void this.handle(msg);
  }

  private async handle(msg: Record<string, unknown>) {
    const cmd = String(msg.cmd);
    const req = msg.req as number | undefined;
    const t0 = performance.now();
    const reply = (ok: boolean, extra: Record<string, unknown> = {}, error?: string) =>
      this.emit({ type: "done", req, ok, error, nodes: [], ms: Math.round((performance.now() - t0) * 10) / 10, ...extra });
    try {
      const out = await this.run(cmd, msg);
      if (out !== undefined && req !== undefined) reply(true, out);
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      if (!(e instanceof ModelError)) this.native.log(`${cmd} failed: ${e instanceof Error ? e.stack : text}`);
      if (req !== undefined) reply(false, {}, text);
    }
  }

  private model(): PdfModel {
    if (!this.doc) throw new ModelError("No document is open");
    return this.doc.model;
  }

  private nodes(ids: number[]) {
    const m = this.model();
    return { nodes: ids.map((id) => m.nodeAttrs(id)).filter(Boolean) };
  }

  private withTree(data?: unknown) {
    return { data, doc: this.docMessage() };
  }

  /**
   * Runs an edit that the engine undoes by restoring snapshots. The "after" snapshot is
   * taken when the edit is undone: undo is last-in first-out, so the state then is the state right after the edit.
   */
  private snapped(fn: () => unknown): { before: number; after: number; result: unknown } {
    const before = this.takeSnap();
    const result = fn();
    this.touch();
    const after = this.nextSnap++;
    this.lazyAfter.set(before, after);
    return { before, after, result };
  }

  private untaggedView(page: number): UntaggedItem[] {
    const m = this.model();
    const p = m.pages[page];
    if (!p) throw new ModelError("Page not found");
    return m.untagged(page).map((it) => ({ path: it.path, kind: it.kind, text: it.text || undefined, ...toView(p, it.bbox) }));
  }

  /** Returns reply fields, or undefined for commands without a reply. */
  private async run(cmd: string, msg: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    switch (cmd) {
      case "ready":
        this.emit({ type: "hello", version: this.version, host: "app", tagMode: true, keymap: null, settings: { sharedFolder: this.settings.sharedFolder } });
        this.emit(this.docMessage());
        return undefined;
      case "keys":
        this.chords = new Set((msg.chords as string[]) ?? []);
        return undefined;
      case "select":
        this.view.selected = Number(msg.id) || 0;
        this.changed();
        return undefined;
      case "tagMode":
        this.emit({ type: "mode", tagMode: true });
        return undefined;
      case "focusPage":
        this.focusPageHandler?.();
        return undefined;
      case "focusPanel":
        this.focusPanelHandler?.();
        return undefined;
      case "refresh":
        this.emit(this.docMessage());
        return undefined;
      case "log":
        this.native.log(String(msg.text ?? ""));
        return undefined;
      case "highlight": {
        const page = Number(msg.page);
        const items = this.view.untagged.get(page) ?? this.untaggedView(page);
        const want = new Set(((msg.paths as number[][]) ?? []).map((p) => p.join(",")));
        const rects = items.filter((i) => want.has(i.path.join(","))).map((i) => ({ x: i.x!, y: i.y!, w: i.w!, h: i.h! }));
        this.view.contentHl = rects.length ? { page, rects } : null;
        this.changed();
        return undefined;
      }
      case "overlay":
        this.view.marks = new Map(((msg.items as Array<{ id: number; n: number }>) ?? []).map((i) => [i.id, i.n]));
        this.changed();
        return undefined;

      // ----- tag edits -----
      case "setType": {
        const ids = msg.ids as number[];
        this.model().setType(ids, String(msg.value));
        this.touch();
        return this.nodes(ids);
      }
      case "setText": {
        const id = Number(msg.id);
        this.model().setText(id, msg.field as "alt", String(msg.value ?? ""));
        this.touch();
        return this.nodes([id]);
      }
      case "setAttr": {
        const id = Number(msg.id);
        this.model().setAttr(id, String(msg.key), String(msg.value ?? ""));
        this.touch();
        return this.nodes([id]);
      }
      case "move":
        this.model().move(Number(msg.id), Number(msg.parent ?? 0), Number(msg.before ?? 0));
        this.touch();
        return {};
      case "artifact": {
        const s = this.snapped(() => this.model().artifact(msg.ids as number[], String(msg.subtype ?? "")));
        if (msg.ids && (msg.ids as number[]).includes(this.view.selected)) this.view.selected = 0;
        return this.withTree({ token: s.before, snap: { before: s.before, after: s.after } });
      }
      case "undoArtifact":
      case "restore": {
        const token = Number(msg.token ?? msg.snap);
        const snap = this.snaps.get(token);
        if (!snap) throw new ModelError("That change is too old to undo");
        const after = this.lazyAfter.get(token);
        if (after !== undefined) {
          this.snaps.set(after, this.model().snapshot());
          this.lazyAfter.delete(token);
        }
        this.model().restore(snap);
        this.touch();
        return this.withTree();
      }
      case "create": {
        const id = this.model().create(String(msg.type), Number(msg.parent ?? 0), Number(msg.before ?? 0), (msg.ids as number[]) ?? []);
        this.touch();
        return this.withTree({ id });
      }
      case "unwrap": {
        const s = this.snapped(() => this.model().unwrap(Number(msg.id)));
        return this.withTree({ snap: { before: s.before, after: s.after } });
      }
      case "remove":
        this.model().remove(Number(msg.id));
        this.touch();
        return this.withTree();
      case "merge": {
        const s = this.snapped(() => this.model().merge(msg.ids as number[]));
        return this.withTree({ snap: { before: s.before, after: s.after } });
      }
      case "initTags": {
        const s = this.snapped(() => this.model().initTree());
        return this.withTree({ snap: { before: s.before, after: s.after } });
      }

      // ----- document -----
      case "getMeta":
        return { data: this.model().meta() };
      case "setMeta": {
        const m = this.model();
        const patch = msg as Parameters<PdfModel["setMeta"]>[0];
        if (patch.fixTabs || patch.pdfua) {
          const s = this.snapped(() => m.setMeta(patch));
          return { data: { ...m.meta(), snap: { before: s.before, after: s.after } } };
        }
        m.setMeta(patch);
        this.touch();
        return { data: m.meta() };
      }
      case "fonts":
        return { data: this.model().fonts() };
      case "setRole":
        this.model().setRole(String(msg.from), String(msg.to ?? ""));
        this.touch();
        return this.withTree();
      case "setTooltip":
        this.model().setTooltip(String(msg.name), String(msg.value ?? ""));
        this.touch();
        return {};
      case "bookmarks": {
        const s = this.snapped(() => this.model().setBookmarks((msg.items as never) ?? []));
        return { data: { snap: { before: s.before, after: s.after } } };
      }

      // ----- page content -----
      case "untagged": {
        const page = Number(msg.page);
        const items = this.untaggedView(page);
        this.view.untagged = new Map(this.view.untagged).set(page, items);
        this.changed();
        return { data: items };
      }
      case "tagContent": {
        const page = Number(msg.page);
        const s = this.snapped(() =>
          this.model().tagContent(page, (msg.paths as number[][]) ?? [], String(msg.type), Number(msg.parent ?? 0), Number(msg.before ?? 0)),
        );
        this.view.contentHl = null;
        this.view.selected = Number(s.result);
        return this.withTree({ id: s.result, snap: { before: s.before, after: s.after } });
      }
      case "artifactContent": {
        const s = this.snapped(() => this.model().artifactContent(Number(msg.page), (msg.paths as number[][]) ?? [], String(msg.subtype ?? "")));
        this.view.contentHl = null;
        return { data: { snap: { before: s.before, after: s.after } } };
      }
      case "contentInfo": {
        const m = this.model();
        const order = m.order();
        const info: ContentInfo[] = m
          .contentInfo(Number(msg.first ?? 0), Number(msg.last ?? m.pages.length - 1))
          .map((c) => ({ id: c.id, pg: c.pg, tx: c.tx, fs: Math.round(c.fs * 10) / 10, ...toView(m.pages[c.pg], c.bbox) }));
        info.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
        return { data: info };
      }

      // ----- files and settings -----
      case "saveFile": {
        const folder = this.kindFolder(String(msg.kind), !!msg.shared);
        const path = joinPath(folder, String(msg.name));
        await this.native.writeText(path, String(msg.content ?? ""));
        if (msg.open) await this.native.openPath(path);
        return { data: { path } };
      }
      case "loadFile": {
        const text = await this.native.readText(joinPath(this.kindFolder(String(msg.kind), !!msg.shared), String(msg.name)));
        if (text === null) throw new ModelError("File not found");
        return { data: { content: text } };
      }
      case "listFiles": {
        const folder = this.kindFolder(String(msg.kind), !!msg.shared);
        const files = (await this.native.listDir(folder)).filter((f) => f.toLowerCase().endsWith(".json")).sort();
        return { data: { folder, files } };
      }
      case "openFolder":
        await this.native.openPath(this.kindFolder(String(msg.kind ?? "reports"), !!msg.shared));
        return {};
      case "pickFolder": {
        const folder = await this.native.pickFolder(String(msg.title ?? "Choose a folder"));
        return { data: { folder: folder ?? "" } };
      }
      case "setSettings":
        this.settings.sharedFolder = String(msg.sharedFolder ?? "");
        await this.saveSettings();
        return {};
      case "batch":
        return this.startBatch(String(msg.folder), !!msg.recursive, Number(msg.req));
      case "batchCancel":
        this.batchCancel = true;
        return undefined;
      default:
        throw new ModelError(`Unknown command ${cmd}`);
    }
  }

  private kindFolder(kind: string, shared: boolean): string {
    if (shared) {
      if (!this.settings.sharedFolder) throw new ModelError("No shared folder is set (Settings)");
      return joinPath(this.settings.sharedFolder, kind);
    }
    return joinPath(this.dataDir, kind);
  }

  private async startBatch(folder: string, recursive: boolean, req: number) {
    const files = await this.native.findPdfs(folder, recursive);
    this.batchReq = req;
    this.batchCancel = false;
    void this.runBatch(files, req);
    return { data: { total: files.length } };
  }

  private async runBatch(files: string[], req: number) {
    await new Promise((r) => setTimeout(r, 0));
    for (let index = 0; index < files.length; index++) {
      if (this.batchCancel || req !== this.batchReq) {
        this.emit({ type: "batchDone", req, count: index, reason: "cancelled" });
        return;
      }
      const file = files[index];
      const t0 = performance.now();
      try {
        const m = await PdfModel.load(await this.native.readFile(file));
        const doc = { type: "doc", open: true, name: baseName(file), pages: m.pages.length, tagged: m.tagged, tree: m.tree() };
        this.emit({ type: "batchItem", req, index, total: files.length, ok: true, ms: Math.round(performance.now() - t0), file, doc, meta: m.meta(), fonts: m.fonts() });
      } catch (e) {
        this.emit({ type: "batchItem", req, index, total: files.length, ok: false, ms: Math.round(performance.now() - t0), file, error: e instanceof Error ? e.message : String(e) });
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    this.emit({ type: "batchDone", req, count: files.length, reason: "finished" });
  }

  // ---------- page view helpers ----------

  /** Boxes to outline for a tag, as page fractions. */
  boxesFor(id: number): Array<{ pg: number; rect: ViewRect }> {
    const m = this.doc?.model;
    if (!m || !m.elem(id)) return [];
    return m.boxesOf(id).map((b) => ({ pg: b.pg, rect: toView(m.pages[b.pg], b.bbox) }));
  }

  /** Tag under a point given as page fractions. */
  hit(page: number, u: number, v: number): number | undefined {
    const m = this.doc?.model;
    if (!m || !m.pages[page]) return undefined;
    const [x, y] = fromView(m.pages[page], u, v);
    return m.hit(page, x, y);
  }

  /** Called by the page view when the user clicks a tag. */
  pageSelect(id: number) {
    this.view.selected = id;
    this.changed();
    this.emit({ type: "select", id });
  }

  /** Called by the page view for a key press; true when the panel handles it. */
  pageKey(chord: string): boolean {
    if (!this.chords.has(chord)) return false;
    this.emit({ type: "key", chord });
    return true;
  }

  command(name: string) {
    this.emit({ type: "command", name });
  }

  pageSize(page: number): { w: number; h: number } {
    const p = this.doc?.model.pages[page];
    return p ? viewSize(p) : { w: 612, h: 792 };
  }
}
