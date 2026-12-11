import type { Host, HostMessage } from "../bridge";
import type { ContentInfo, UntaggedItem } from "../model";
import { baseName, joinPath, type NativeApi } from "../native";
import type { BBox } from "./interp";
import { ModelError, PdfModel, viewSize, type PageInfo, type Snapshot } from "./model";
import { refKey } from "./cos";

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
  /** Compact Tags panel display choices. They never change document content. */
  tagDisplay?: Record<string, boolean>;
  theme?: "light" | "dark" | "system";
  keymap?: Record<string, string | null>;
  selectionMode?: string;
  selectionFilters?: Record<string, boolean>;
  rectangleBehavior?: "intersecting" | "contained";
  selectionBehavior?: Record<string, boolean>;
  highlight?: Record<string, unknown>;
  emptyTagPolicy?: "keep" | "remove" | "ask";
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
          recent: Array.isArray(v.recent) ? v.recent.filter((p) => typeof p === "string" && p.toLowerCase().endsWith(".pdf")).slice(0, 5) : [],
          workspace: v.workspace,
          tagDisplay: v.tagDisplay,
          theme: v.theme,
          keymap: v.keymap,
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
    this.native.setTitle(d ? `${d.dirty ? "• " : ""}${d.name} — iAccessiblePDF` : "iAccessiblePDF");
    (globalThis as { __dirty?: boolean }).__dirty = !!d?.dirty;
  }

  async open(path: string): Promise<void> {
    const bytes = await this.native.readFile(path);
    const model = await PdfModel.load(bytes);
    this.doc = { path, name: baseName(path), model, renderBytes: bytes, dirty: false };
    this.snaps.clear();
    this.lazyAfter.clear();
    this.view = { selected: 0, contentHl: null, marks: new Map(), untagged: new Map(), version: this.view.version + 1 };
    this.settings.recent = [path, ...this.settings.recent.filter((p) => p !== path && p.toLowerCase().endsWith(".pdf"))].slice(0, 5);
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
      this.settings.recent = [path, ...this.settings.recent.filter((p) => p !== path && p.toLowerCase().endsWith(".pdf"))].slice(0, 5);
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
    const emptyCandidates = this.lastEmpty;
    this.lastEmpty = [];
    const payload = data && typeof data === "object" ? { ...(data as Record<string, unknown>), emptyCandidates } : data;
    return { data: payload, doc: this.docMessage() };
  }

  /**
   * Runs an edit that the engine undoes by restoring snapshots. The "after" snapshot is
   * taken when the edit is undone: undo is last-in first-out, so the state then is the state right after the edit.
   */
  private lastEmpty: number[] = [];

  private snapped(fn: () => unknown): { before: number; after: number; result: unknown } {
    const beforeEmpty = new Set(this.model().emptyTagIds());
    const before = this.takeSnap();
    const result = fn();
    const code = (result as { code?: string } | null)?.code;
    const success = !code || code === "Success";
    this.lastEmpty = [];
    if (success && this.settings.emptyTagPolicy === "remove") {
      for (;;) {
        const fresh = this.model().emptyTagIds().filter((id) => !beforeEmpty.has(id));
        if (!fresh.length) break;
        for (const id of this.model().removeEmptyTags(fresh)) beforeEmpty.add(id);
      }
    } else if (success && this.settings.emptyTagPolicy === "ask") this.lastEmpty = this.model().emptyTagIds().filter((id) => !beforeEmpty.has(id));
    this.touch();
    const after = this.nextSnap++;
    this.lazyAfter.set(before, after);
    return { before, after, result };
  }

  private untaggedView(page: number): UntaggedItem[] {
    const m = this.model();
    const p = m.pages[page];
    if (!p) throw new ModelError("Page not found");
    const items: UntaggedItem[] = m.untagged(page).map((it) => ({ path: it.path, kind: it.kind, status: "untagged", text: it.text || undefined, ...toView(p, it.bbox) }));
    items.push(...m.artifacts(page).map((it) => ({ path: it.path, kind: it.kind, status: "artifact" as const, artifactType: "Artifact", text: it.text || undefined, ...toView(p, it.bbox) })));
    return items;
  }

  /** Returns reply fields, or undefined for commands without a reply. */
  private async run(cmd: string, msg: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    switch (cmd) {
      case "ready":
        this.emit({ type: "hello", version: this.version, host: "app", tagMode: true, keymap: null, settings: { sharedFolder: this.settings.sharedFolder, tagDisplay: this.settings.tagDisplay, theme: this.settings.theme, keymap: this.settings.keymap, selectionMode: this.settings.selectionMode, selectionFilters: this.settings.selectionFilters, selectionBehavior: this.settings.selectionBehavior, highlight: this.settings.highlight, emptyTagPolicy: this.settings.emptyTagPolicy, rectangleBehavior: this.settings.rectangleBehavior } });
        this.emit(this.docMessage());
        return undefined;
      case "keys":
        this.chords = new Set((msg.chords as string[]) ?? []);
        return undefined;
      case "select":
        this.view.selected = Number(msg.id) || 0;
        this.changed();
        return {};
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
        const want = new Set(((msg.paths as number[][]) ?? []).map((p) => p.join(",")));
        let items = this.view.untagged.get(page) ?? [];
        let rects = items.filter((i) => want.has(i.path.join(","))).map((i) => ({ x: i.x!, y: i.y!, w: i.w!, h: i.h! }));
        if (want.size && rects.length < want.size) {
          items = this.untaggedView(page);
          this.view.untagged = new Map(this.view.untagged).set(page, items);
          rects = items.filter((i) => want.has(i.path.join(","))).map((i) => ({ x: i.x!, y: i.y!, w: i.w!, h: i.h! }));
        }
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
      case "moveContent": {
        const s = this.snapped(() => this.model().moveMultipleContent((msg.contentIds as string[]) ?? [], msg.destination as { parentId: number; index?: number; beforeContentId?: string; beforeElementId?: number }));
        const result = s.result as { code?: string; message?: string };
        if (result.code !== "Success") return { data: result };
        return this.withTree({ result: s.result, token: s.before, snap: { before: s.before, after: s.after } });
      }
      case "createTagFromContent": {
        const s = this.snapped(() => this.model().createTagFromContent(String(msg.tagType), (msg.contentIds as string[]) ?? []));
        const result = s.result as { code?: string; message?: string };
        if (result.code !== "Success") return { data: result };
        return this.withTree({ result: s.result, token: s.before, snap: { before: s.before, after: s.after } });
      }
      case "artifactReferences": {
        const s = this.snapped(() => this.model().artifactReferences((msg.contentIds as string[]) ?? [], String(msg.subtype ?? "")));
        const result = s.result as { code?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "reclassifyArtifact": {
        const s = this.snapped(() => this.model().reclassifyArtifact(Number(msg.page), Number(msg.at), String(msg.subtype ?? "")));
        const result = s.result as { code?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "untagArtifact": {
        const s = this.snapped(() => this.model().untagArtifact(Number(msg.page), Number(msg.at)));
        const result = s.result as { code?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "tagArtifact": {
        const s = this.snapped(() => this.model().tagArtifact(Number(msg.page), Number(msg.at), String(msg.type), Number(msg.parent ?? 0)));
        const result = s.result as { code?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "addBookmark": {
        const s = this.snapped(() => this.model().addBookmark(String(msg.title ?? "Bookmark"), Number(msg.page ?? 0), Number(msg.id ?? 0)));
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "createStructureTag": {
        const s = this.snapped(() => {
          const id = this.model().create(String(msg.type), Number(msg.parent ?? 0), Number(msg.before ?? 0), (msg.ids as number[]) ?? []);
          return { code: "Success" as const, message: `${String(msg.type)} created`, createdTagId: id };
        });
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "viewRect": {
        const page = Number(msg.page);
        const p = this.model().pages[page];
        const box = msg.bbox as [number, number, number, number];
        if (!p || !box) return { data: {} };
        return { data: { rect: toView(p, box), page } };
      }
      case "isolateFormInvocation": {
        const s = this.snapped(() => this.model().isolateFormInvocation(Number(msg.page), Number(msg.operation)));
        const result = s.result as { code?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "splitContent": {
        const analysis = this.model().canSplitContent(String(msg.contentId), String(msg.occurrenceId));
        if (analysis.code !== "Success") return { data: { result: analysis } };
        const s = this.snapped(() => this.model().splitContent(String(msg.contentId), String(msg.occurrenceId)));
        const result = s.result as { code?: string; message?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, token: s.before, snap: { before: s.before, after: s.after } });
      }
      case "splitCreateTagFromContent": {
        const contentId = String(msg.contentId);
        const occurrenceId = String(msg.occurrenceId);
        const analysis = this.model().canSplitContent(contentId, occurrenceId);
        if (analysis.code !== "Success") return { data: { result: analysis } };
        const s = this.snapped(() => {
          const split = this.model().splitContent(contentId, occurrenceId);
          const isolated = split.moved?.[0];
          return isolated ? this.model().createTagFromContent(String(msg.tagType), [isolated]) : split;
        });
        const result = s.result as { code?: string; message?: string };
        if (result.code !== "Success") return { data: { result } };
        return this.withTree({ result: s.result, token: s.before, snap: { before: s.before, after: s.after } });
      }
      case "splitTextRange": {
        const contentId = String(msg.contentId);
        const occurrenceId = String(msg.occurrenceId);
        const start = Number(msg.start);
        const end = Number(msg.end);
        const analysis = this.model().canSplitTextRange(contentId, occurrenceId, start, end);
        if (analysis.code !== "Success") return { data: { result: analysis } };
        const s = this.snapped(() => this.model().splitTextRange(contentId, occurrenceId, start, end));
        return this.withTree({ result: s.result, token: s.before, snap: { before: s.before, after: s.after } });
      }
      case "splitTextRangeAndCreateTag": {
        const model = this.model();
        const ranges = (Array.isArray(msg.ranges) ? msg.ranges : [msg]) as Array<{ contentId: string; occurrenceId: string; start: number; end: number; page: number; pageRef: string; mcid: number; operation: number; selectedText: string }>;
        for (const r of ranges) {
          const occurrence = model.resolveContent(r.contentId).find((o) => o.occurrenceId === r.occurrenceId);
          if (!occurrence || occurrence.page !== r.page || occurrence.pageRef.toString() !== r.pageRef || occurrence.mcid !== r.mcid || occurrence.operations?.start !== r.operation || [...(occurrence.text ?? "")].slice(r.start, r.end).join("") !== r.selectedText)
            return { data: { result: { code: "AmbiguousOwnership", message: "The selected text no longer matches its source operation; select it again" } } };
          const analysis = model.analyzeTextRangeSplit(r.contentId, r.occurrenceId, r.start, r.end, msg.actualSelected !== undefined || msg.actualRemainder !== undefined);
          if (analysis.code !== "Success") return { data: { result: analysis } };
        }
        const previous = model.snapshot();
        const assignment = msg.actualSelected !== undefined || msg.actualRemainder !== undefined ? { selected: String(msg.actualSelected ?? ""), remainder: String(msg.actualRemainder ?? "") } : undefined;
        const s = this.snapped(() => {
          try {
            const result = model.splitTextRangesAndCreateTag(ranges, String(msg.tagType), assignment);
            if (result.code !== "Success") { model.restore(previous); throw new ModelError(result.message); }
            return result;
          } catch (error) { model.restore(previous); throw error; }
        });
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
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
      case "remove": {
        const s = this.snapped(() => this.model().remove(Number(msg.id)));
        return this.withTree({ snap: { before: s.before, after: s.after } });
      }
      case "releaseContent": {
        const specs = (msg.specs as Array<{ parentId: number; page: number; mcid: number }>) ?? [];
        const s = this.snapped(() => this.model().releaseContent(specs));
        return this.withTree({ snap: { before: s.before, after: s.after } });
      }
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
      case "veraPdf": {
        const d = this.doc;
        if (!d) throw new ModelError("No document is open");
        const temp = joinPath(joinPath(this.dataDir, "validation"), `current-${Date.now()}.pdf`);
        await this.native.writeFile(temp, await d.model.save());
        const profiles = ((msg.profiles as string[]) ?? ["ua1", "ua2"]).filter((profile) => profile === "ua1" || profile === "ua2");
        return { data: await this.native.runVeraPdf(temp, profiles) };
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
      case "removeEmptyTags": {
        const s = this.snapped(() => ({ code: "Success", message: "Empty tags removed", removed: this.model().removeEmptyTags((msg.ids as number[]) ?? undefined) }));
        return this.withTree({ result: s.result, snap: { before: s.before, after: s.after } });
      }
      case "setTagDisplay":
        this.settings.tagDisplay = {
          mappedRoles: !!(msg.tagDisplay as { mappedRoles?: boolean } | undefined)?.mappedRoles,
          pageNumbers: !!(msg.tagDisplay as { pageNumbers?: boolean } | undefined)?.pageNumbers,
          inlineDescriptions: !!(msg.tagDisplay as { inlineDescriptions?: boolean } | undefined)?.inlineDescriptions,
          contentNodes: !!(msg.tagDisplay as { contentNodes?: boolean } | undefined)?.contentNodes,
          textContent: !!(msg.tagDisplay as { textContent?: boolean } | undefined)?.textContent,
          graphicsContent: !!(msg.tagDisplay as { graphicsContent?: boolean } | undefined)?.graphicsContent,
          objectReferences: !!(msg.tagDisplay as { objectReferences?: boolean } | undefined)?.objectReferences,
          mcidValues: !!(msg.tagDisplay as { mcidValues?: boolean } | undefined)?.mcidValues,
          contentTypes: !!(msg.tagDisplay as { contentTypes?: boolean } | undefined)?.contentTypes,
        };
        await this.saveSettings();
        return {};
      case "setSelectionMode":
        this.settings.selectionMode = String(msg.mode);
        await this.saveSettings();
        return {};
      case "setSelectionFilters":
        this.settings.selectionFilters = (msg.selectionFilters as Record<string, boolean>) ?? {};
        await this.saveSettings();
        return {};
      case "setRectangleBehavior":
        this.settings.rectangleBehavior = msg.rectangleBehavior === "contained" ? "contained" : "intersecting";
        await this.saveSettings();
        return {};
      case "setSelectionBehavior":
        this.settings.selectionBehavior = (msg.selectionBehavior as Record<string, boolean>) ?? {};
        await this.saveSettings();
        return {};
      case "setHighlightSettings":
        this.settings.highlight = (msg.highlight as Record<string, unknown>) ?? {};
        await this.saveSettings();
        return {};
      case "setEmptyTagPolicy":
        this.settings.emptyTagPolicy = msg.policy === "remove" || msg.policy === "ask" ? msg.policy : "keep";
        await this.saveSettings();
        return {};
      case "resolveOrderedChildren": {
        const rows: Array<Record<string, unknown>> = [];
        for (const item of this.model().resolveOrderedChildren(Number(msg.id))) {
          if (item.child.kind === "element") continue;
          for (const occurrence of item.occurrences) {
            rows.push({
              contentId: occurrence.contentId,
              occurrenceId: occurrence.occurrenceId,
              parentId: occurrence.parentId,
              position: occurrence.position,
              page: occurrence.page,
              type: occurrence.type,
              status: occurrence.status,
              text: occurrence.text,
              fontSize: occurrence.fontSize,
              fontName: occurrence.fontName,
              encoding: occurrence.encoding,
              vertical: occurrence.vertical,
              characterCount: occurrence.characterCount,
              glyphCount: occurrence.glyphCount,
              actualText: occurrence.actualText,
              markedContentDepth: occurrence.markedContentDepth,
              sharedOccurrences: occurrence.sharedOccurrences,
              mcid: occurrence.mcid,
              objectRef: occurrence.objectRef ? refKey(occurrence.objectRef) : undefined,
              streamRef: occurrence.streamRef ? refKey(occurrence.streamRef) : undefined,
              bbox: occurrence.bbox,
              operations: occurrence.operations,
              capabilities: occurrence.capabilities,
            });
          }
        }
        return { data: { rows } };
      }
      case "setTheme":
        this.settings.theme = msg.theme === "dark" || msg.theme === "system" ? msg.theme : "light";
        await this.saveSettings();
        return {};
      case "setKeymap":
        this.settings.keymap = (msg.keymap as Record<string, string | null>) ?? {};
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

  hitContent(page: number, u: number, v: number) {
    const m = this.doc?.model;
    if (!m || !m.pages[page]) return [];
    const [x, y] = fromView(m.pages[page], u, v);
    return m.hitContent(page, x, y).map((c) => ({
      page: c.page,
      rects: [toView(m.pages[page], c.bbox)],
      type: c.type,
      owner: c.owner,
      status: c.status,
      text: c.text,
      operation: c.start,
      artifactAt: c.artifactAt,
      artifactClass: c.artifactClass,
    }));
  }

  hitContentRect(page: number, left: number, top: number, right: number, bottom: number) {
    const m = this.doc?.model;
    if (!m || !m.pages[page]) return [];
    const p = m.pages[page];
    const a = fromView(p, left, bottom);
    const b = fromView(p, right, top);
    const x0 = Math.min(a[0], b[0]);
    const x1 = Math.max(a[0], b[0]);
    const y0 = Math.min(a[1], b[1]);
    const y1 = Math.max(a[1], b[1]);
    return m.hitContentRect(page, x0, y0, x1, y1).map((c) => ({ page, rects: [toView(p, c.bbox)], type: c.type, owner: c.owner, status: c.status, text: c.text, operation: c.start, artifactAt: c.artifactAt, artifactClass: c.artifactClass }));
  }

  textAtRect(page: number, left: number, top: number, right: number, bottom: number) {
    const m = this.doc?.model;
    if (!m || !m.pages[page]) return [];
    const p = m.pages[page];
    const a = fromView(p, left, bottom);
    const b = fromView(p, right, top);
    const x0 = Math.min(a[0], b[0]);
    const x1 = Math.max(a[0], b[0]);
    const y0 = Math.min(a[1], b[1]);
    const y1 = Math.max(a[1], b[1]);
    const chars = m.textAtRect(page, x0, y0, x1, y1);
    const groups = new Map<number, typeof chars>();
    for (const c of chars) groups.set(c.start, [...(groups.get(c.start) ?? []), c]);
    return [...groups.values()].map((group) => {
      const first = group[0], last = group[group.length - 1];
      return { page, rects: group.map((c) => toView(p, c.bbox)), type: "text", owner: first.owner, status: first.status, text: group.map((c) => c.text).join(""), selectedText: group.map((c) => c.text).join(""), charRange: { start: first.charStart, end: last.charEnd }, requiresSplitting: true, contentId: first.contentId, occurrenceId: first.occurrenceId, pageRef: first.pageRef, mcid: first.mcid, operation: first.operation, operandStart: first.operandStart, operandEnd: last.operandEnd, operandStartElement: first.operandElement, operandEndElement: last.operandElement, artifactAt: first.artifactAt, artifactClass: first.artifactClass };
    });
  }

  textAtPoint(page: number, x: number, y: number, block = false, ownerBlock = true) {
    const m = this.doc?.model, p = m?.pages[page];
    if (!m || !p) return [];
    const [px, py] = fromView(p, x, y);
    const hit = m.textAtRect(page, px, py, px, py)[0];
    const unit = hit && m.pageUnits(page).find((u) => u.start === hit.start && u.kind === "text");
    if (!hit || !unit?.chars?.length) return [];
    let start = hit.charStart, end = hit.charEnd;
    if (block) { start = 0; end = unit.chars.length; }
    else {
      const word = (c: string) => /[\p{L}\p{N}\p{M}_'’@.+:/%#?=&~\-]/u.test(c);
      if (word(unit.chars[start].char)) {
        while (start > 0 && word(unit.chars[start - 1].char)) start--;
        while (end < unit.chars.length && word(unit.chars[end].char)) end++;
        while (end > start + 1 && /[.,:;!?]/u.test(unit.chars[end - 1].char)) end--;
        while (start + 1 < end && /[.,:;!?]/u.test(unit.chars[start].char)) start++;
      }
    }
    const chars = unit.chars.slice(start, end), first = chars[0], last = chars[chars.length - 1];
    const text = chars.map((c) => c.char).join("");
    if (block && ownerBlock && hit.owner !== undefined) return this.textAtRect(page, 0, 0, 1, 1).filter((item) => item.owner === hit.owner);
    return [{ page, rects: chars.map((c) => toView(p, c.bbox)), type: "text", owner: hit.owner, status: hit.status, text, selectedText: text, charRange: { start, end }, requiresSplitting: true, contentId: hit.contentId, occurrenceId: hit.occurrenceId, pageRef: hit.pageRef, mcid: hit.mcid, operation: hit.operation, operandStart: first.byteStart, operandEnd: last.byteEnd, operandStartElement: first.element, operandEndElement: last.element, artifactAt: hit.artifactAt, artifactClass: hit.artifactClass }];
  }

  textBetween(page: number, ax: number, ay: number, bx: number, by: number) {
    const m = this.doc?.model, p = m?.pages[page];
    if (!m || !p) return [];
    const [x0, y0] = fromView(p, ax, ay), [x1, y1] = fromView(p, bx, by);
    const a = m.textAtRect(page, x0, y0, x0, y0)[0], b = m.textAtRect(page, x1, y1, x1, y1)[0];
    if (!a || !b) return [];
    const all = m.textAtRect(page, p.box[0], p.box[1], p.box[2], p.box[3]);
    const ia = all.findIndex((c) => c.start === a.start && c.charStart === a.charStart), ib = all.findIndex((c) => c.start === b.start && c.charStart === b.charStart);
    if (ia < 0 || ib < 0) return [];
    const selected = all.slice(Math.min(ia, ib), Math.max(ia, ib) + 1);
    const groups = new Map<number, typeof selected>();
    for (const c of selected) groups.set(c.start, [...(groups.get(c.start) ?? []), c]);
    return [...groups.values()].map((group) => {
      const first = group[0], last = group[group.length - 1], text = group.map((c) => c.text).join("");
      return { page, rects: group.map((c) => toView(p, c.bbox)), type: "text", owner: first.owner, status: first.status, text, selectedText: text, charRange: { start: first.charStart, end: last.charEnd }, requiresSplitting: true, contentId: first.contentId, occurrenceId: first.occurrenceId, pageRef: first.pageRef, mcid: first.mcid, operation: first.operation, operandStart: first.operandStart, operandEnd: last.operandEnd, operandStartElement: first.operandElement, operandEndElement: last.operandElement, artifactAt: first.artifactAt, artifactClass: first.artifactClass };
    });
  }

  /** Whole scanner-issued units intersecting a page-view drag rectangle. */
  pickUntagged(page: number, left: number, top: number, right: number, bottom: number): number[][] {
    const items = this.untaggedView(page);
    return items.filter((item) => {
      const x = item.x ?? 0, y = item.y ?? 0, w = item.w ?? 0, h = item.h ?? 0;
      return x < right && x + w > left && y < bottom && y + h > top;
    }).map((item) => item.path);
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
