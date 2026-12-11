import type { Host, HostMessage } from "./bridge";
import {
  applyMove,
  indexTree,
  isDescendant,
  ROOT,
  type ContentInfo,
  type DocMeta,
  type FontInfo,
  type TagNode,
  type UntaggedItem,
} from "./model";

export const DEMO_PAGE_W = 612;
export const DEMO_PAGE_H = 660;

export interface DemoBox {
  key: number;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  kind: "text" | "heading" | "image" | "cell" | "link" | "path";
  /** Tag that owns the content; 0 = untagged. */
  owner: number;
  artifact?: string;
  fs: number;
}

type BoxSeed = Omit<DemoBox, "key" | "owner" | "page" | "fs"> & { page?: number; fs?: number };

interface Seed {
  t: string;
  alt?: string;
  lang?: string;
  box?: BoxSeed;
  ob?: number;
  k?: Seed[];
}

const p = (t: string, text: string, y: number, extra: Partial<Seed> = {}, page = 0, h = 30, fs = 10.5): Seed => ({
  t,
  box: { page, x: 54, y, w: 504, h, text, kind: t.startsWith("H") ? "heading" : "text", fs },
  ...extra,
});

const li = (label: string, text: string, y: number, page = 0): Seed => ({
  t: "LI",
  k: [
    { t: "Lbl", box: { page, x: 66, y, w: 14, h: 18, text: label, kind: "text" } },
    { t: "LBody", box: { page, x: 84, y, w: 460, h: 18, text, kind: "text" } },
  ],
});

const cell = (t: string, text: string, x: number, y: number, page = 1): Seed => ({
  t,
  box: { page, x, y, w: 248, h: 26, text, kind: "cell", fs: 10 },
});

const header = (page: number): Seed => p("P", "eRA Commons Registration · Updated 2026", 12, {}, page, 14, 8);

const SEED: Seed[] = [
  {
    t: "Document",
    k: [
      header(0),
      { t: "Figure", box: { page: 0, x: 54, y: 40, w: 120, h: 44, text: "eRA logo", kind: "image" } },
      p("H1", "eRA Commons Registration Instructions for Individual Applicants", 100, {}, 0, 44, 22),
      p("P", "Individual applicants must register in eRA Commons before submitting an application to NIH.", 156, {}, 0, 36),
      p("P", "Before you begin", 206, {}, 0, 24, 14),
      p("P", "Have the following information ready:", 238, {}, 0, 20),
      {
        t: "L",
        k: [
          li("1.", "Your legal name and a valid e-mail address", 266),
          li("2.", "Your SAM.gov Unique Entity ID", 290),
          li("3.", "The funding opportunity number", 314),
        ],
      },
      p("H3", "Account types", 350, {}, 0, 24, 14),
      { t: "Figure", alt: "image1.png", box: { page: 0, x: 54, y: 384, w: 504, h: 180, text: "screenshot", kind: "image" } },
      p("Body Text", "Choose the 'Individual' account type when asked.", 580, {}, 0, 20),
      header(1),
      p("Title", "Registration steps", 40, {}, 1, 28, 16),
      {
        t: "Table",
        k: [
          { t: "TR", k: [cell("TD", "Step", 54, 84), cell("TD", "What to do", 302, 84)] },
          { t: "TR", k: [cell("TD", "1", 54, 110), cell("TD", "Open the registration form", 302, 110)] },
          { t: "TR", k: [cell("TD", "2", 54, 136), cell("TD", "Enter your SAM.gov UEI", 302, 136)] },
          { t: "TR", k: [cell("TD", "3", 54, 162), cell("TD", "Confirm by e-mail", 302, 162)] },
        ],
      },
      p("P", "Questions? Contact the eRA Service Desk.", 212, {}, 1, 20),
      { t: "Link", ob: 1, box: { page: 1, x: 300, y: 236, w: 200, h: 18, text: "grants.nih.gov/support", kind: "link" } },
    ],
  },
];

/** Content that Autotag missed: footers, a rule line, and one real paragraph. */
const UNTAGGED: BoxSeed[] = [
  { page: 0, x: 54, y: 92, w: 504, h: 2, text: "", kind: "path" },
  { page: 0, x: 270, y: 630, w: 72, h: 12, text: "Page 1 of 2", kind: "text", fs: 8 },
  { page: 1, x: 270, y: 630, w: 72, h: 12, text: "Page 2 of 2", kind: "text", fs: 8 },
  { page: 1, x: 54, y: 270, w: 504, h: 20, text: "Office hours: Monday to Friday, 7:00 a.m. to 8:00 p.m. ET.", kind: "text" },
];

const DEFAULT_ROLES: Record<string, string> = { Title: "H2" };

const DEMO_FONTS: FontInfo[] = [
  { name: "Calibri", subtype: "TrueType", embedded: true },
  { name: "Calibri-Bold", subtype: "TrueType", embedded: true },
];

export interface DemoState {
  tree: TagNode[];
  boxes: DemoBox[];
  selected: number;
  tagMode: boolean;
  chords: Set<string>;
  /** Untagged content keys highlighted from the Content view. */
  contentHl: number[];
  /** Reading-order labels: tag id -> number. */
  marks: Map<number, number>;
  meta: DocMeta;
  files: Map<string, string>;
  lastOpened: string | null;
}

function defaultFs(kind: DemoBox["kind"]): number {
  return kind === "heading" ? 16 : kind === "cell" ? 10 : 10.5;
}

export function buildDemoTree(): { tree: TagNode[]; boxes: DemoBox[] } {
  let next = 101;
  let key = 1;
  const boxes: DemoBox[] = [];
  const build = (s: Seed): TagNode => {
    const id = next++;
    const n: TagNode = { id, t: s.t };
    if (DEFAULT_ROLES[s.t]) n.s = DEFAULT_ROLES[s.t];
    if (s.alt) n.alt = s.alt;
    if (s.lang) n.lang = s.lang;
    if (s.box) {
      const b: DemoBox = { key: key++, page: s.box.page ?? 0, fs: s.box.fs ?? defaultFs(s.box.kind), owner: id, ...s.box } as DemoBox;
      b.page = s.box.page ?? 0;
      boxes.push(b);
      n.pg = b.page;
      if (s.t !== "Link") n.mc = 1;
    }
    if (s.ob) n.ob = s.ob;
    if (s.k) {
      n.k = s.k.map(build);
      if (n.pg === undefined) n.pg = n.k.find((c) => c.pg !== undefined)?.pg;
    }
    return n;
  };
  const tree = SEED.map(build);
  for (const u of UNTAGGED) boxes.push({ key: key++, owner: 0, fs: u.fs ?? 10.5, ...u, page: u.page ?? 0 });
  return { tree, boxes };
}

function demoMeta(): DocMeta {
  return {
    title: "",
    author: "",
    subject: "",
    keywords: "",
    lang: "",
    displayDocTitle: false,
    marked: true,
    suspects: false,
    pdfua: "",
    pages: 2,
    tabsMissing: [1],
    untaggedAnnots: [],
    fields: [
      { name: "applicant.name", type: "Tx", tu: "", pg: 1 },
      { name: "applicant.email", type: "Tx", tu: "Applicant e-mail address", pg: 1 },
    ],
    bookmarks: 0,
    roleMap: { ...DEFAULT_ROLES },
  };
}

type Listener = () => void;

interface ArtifactRecord {
  nodes: Array<{ node: TagNode; parent: number; before: number }>;
  keys: number[];
}

const DOC_NAME = "era_registration_instructions_for_individual_applicants.pdf";

/**
 * In-browser stand-in for the Acrobat plug-in. It speaks the same protocol and
 * also simulates the page view (focus, Tag Mode key capture, click-to-select).
 */
const ATTR_FIELDS: Record<string, "sc" | "rs" | "cs" | "sum" | undefined> = { Scope: "sc", RowSpan: "rs", ColSpan: "cs", Summary: "sum" };

export class DemoHost implements Host {
  kind = "demo" as const;
  state: DemoState;
  latencyMs = 1;
  private cb: ((m: HostMessage) => void) | null = null;
  private listeners = new Set<Listener>();
  log: Record<string, unknown>[] = [];
  focusPageHandler: (() => void) | null = null;
  focusPanelHandler: (() => void) | null = null;
  private nextId = 500;
  private nextToken = 1;
  private artifacts = new Map<number, ArtifactRecord>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  settings: { sharedFolder: string; tagDisplay: { mappedRoles: boolean; pageNumbers: boolean; inlineDescriptions: boolean }; theme: "light" | "dark" | "system" } = { sharedFolder: "", tagDisplay: { mappedRoles: false, pageNumbers: false, inlineDescriptions: false }, theme: "light" };

  constructor() {
    const { tree, boxes } = buildDemoTree();
    this.state = {
      tree,
      boxes,
      selected: 0,
      tagMode: false,
      chords: new Set(),
      contentHl: [],
      marks: new Map(),
      meta: demoMeta(),
      files: new Map(),
      lastOpened: null,
    };
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed() {
    this.state = { ...this.state };
    this.listeners.forEach((l) => l());
  }

  onMessage(cb: (m: HostMessage) => void) {
    this.cb = cb;
  }

  private emit(m: HostMessage) {
    const deliver = () => this.cb?.(m);
    if (this.latencyMs > 0) setTimeout(deliver, this.latencyMs);
    else deliver();
  }

  private docMessage(): HostMessage {
    return { type: "doc", open: true, name: DOC_NAME, pages: 2, tagged: true, tree: structuredClone(this.state.tree) };
  }

  private findNode(id: number): TagNode | undefined {
    return indexTree(this.state.tree).byId.get(id);
  }

  private nodeAttrs(id: number): TagNode | null {
    const n = this.findNode(id);
    if (!n) return null;
    const { k: _kids, ...attrs } = n;
    return structuredClone(attrs);
  }

  /** Recomputes mc/pg from the boxes each tag owns. */
  private recount(tree: TagNode[]): TagNode[] {
    const owned = new Map<number, DemoBox[]>();
    for (const b of this.state.boxes) if (b.owner && !b.artifact) owned.set(b.owner, [...(owned.get(b.owner) ?? []), b]);
    const walk = (nodes: TagNode[]): TagNode[] =>
      nodes.map((n) => {
        const kids = n.k ? walk(n.k) : undefined;
        const own = owned.get(n.id) ?? [];
        const out: TagNode = { ...n };
        if (kids && kids.length) out.k = kids;
        else delete out.k;
        if (own.length && n.t !== "Link") out.mc = own.length;
        else delete out.mc;
        const pg = own[0]?.page ?? kids?.find((c) => c.pg !== undefined)?.pg;
        if (pg !== undefined) out.pg = pg;
        else delete out.pg;
        return out;
      });
    return walk(tree);
  }

  private mapNodes(fn: (n: TagNode) => TagNode | TagNode[] | null): void {
    const walk = (nodes: TagNode[]): TagNode[] =>
      nodes.flatMap((n) => {
        const kids = n.k ? walk(n.k) : undefined;
        const res = fn(kids ? { ...n, k: kids } : { ...n });
        return res === null ? [] : Array.isArray(res) ? res : [res];
      });
    this.state.tree = walk(this.state.tree);
  }

  private insertAt(node: TagNode, parent: number, before: number) {
    const insert = (list: TagNode[]): TagNode[] => {
      const out = [...list];
      const at = before ? out.findIndex((n) => n.id === before) : -1;
      if (at >= 0) out.splice(at, 0, node);
      else out.push(node);
      return out;
    };
    if (parent === ROOT) {
      this.state.tree = insert(this.state.tree);
      return;
    }
    this.mapNodes((n) => (n.id === parent ? { ...n, k: insert(n.k ?? []) } : n));
  }

  private placeOf(id: number): { parent: number; before: number } {
    const idx = indexTree(this.state.tree);
    const parent = idx.parent.get(id) ?? ROOT;
    const sibs = parent === ROOT ? this.state.tree : idx.byId.get(parent)?.k ?? [];
    const i = sibs.findIndex((n) => n.id === id);
    return { parent, before: sibs[i + 1]?.id ?? 0 };
  }

  private subtree(id: number): number[] {
    const n = this.findNode(id);
    const out: number[] = [];
    const walk = (x: TagNode) => {
      out.push(x.id);
      x.k?.forEach(walk);
    };
    if (n) walk(n);
    return out;
  }

  private finish() {
    this.state.tree = this.recount(this.state.tree);
    this.changed();
  }

  send(msg: Record<string, unknown>) {
    this.log.push(msg);
    const cmd = msg.cmd as string;
    const req = msg.req as number | undefined;
    const done = (ok: boolean, nodes: number[] = [], error?: string, extra: Record<string, unknown> = {}) =>
      this.emit({ type: "done", req, ok, ms: 0.4, error, nodes: nodes.map((id) => this.nodeAttrs(id)).filter(Boolean), ...extra });
    const doneTree = (ok: boolean, error?: string, data?: unknown) =>
      done(ok, [], error, { data, doc: ok ? this.docMessage() : undefined });

    switch (cmd) {
      case "ready":
        this.emit({ type: "hello", version: "0.2.0", host: "demo", tagMode: this.state.tagMode, keymap: null, settings: this.settings });
        this.emit(this.docMessage());
        break;
      case "keys":
        this.state.chords = new Set((msg.chords as string[]) ?? []);
        break;
      case "select":
        this.state.selected = msg.id as number;
        this.changed();
        break;
      case "setType": {
        const ids = msg.ids as number[];
        const value = String(msg.value);
        this.mapNodes((n) => {
          if (!ids.includes(n.id)) return n;
          const updated: TagNode = { ...n, t: value };
          if (this.state.meta.roleMap[value]) updated.s = this.state.meta.roleMap[value];
          else delete updated.s;
          return updated;
        });
        this.changed();
        done(true, ids);
        break;
      }
      case "setText": {
        const id = msg.id as number;
        const field = msg.field as "alt" | "act" | "ttl" | "lang" | "e";
        const value = String(msg.value ?? "");
        this.mapNodes((n) => {
          if (n.id !== id) return n;
          const copy = { ...n };
          if (value) copy[field] = value;
          else delete copy[field];
          return copy;
        });
        this.changed();
        done(true, [id]);
        break;
      }
      case "setAttr": {
        const id = msg.id as number;
        const key = String(msg.key);
        const value = String(msg.value ?? "");
        const field = ATTR_FIELDS[key];
        if (!field) return done(false, [], `Unknown attribute ${key}`);
        this.mapNodes((n) => {
          if (n.id !== id) return n;
          const copy: TagNode = { ...n };
          if (!value || ((field === "rs" || field === "cs") && Number(value) <= 1)) delete copy[field];
          else if (field === "rs" || field === "cs") copy[field] = Number(value);
          else copy[field] = value;
          return copy;
        });
        this.changed();
        done(true, [id]);
        break;
      }
      case "move": {
        const id = msg.id as number;
        const parent = msg.parent as number;
        const idx = indexTree(this.state.tree);
        if (parent !== ROOT && (parent === id || isDescendant(idx, parent, id))) {
          done(false, [], "Cannot move a tag inside itself");
          break;
        }
        this.state.tree = applyMove(this.state.tree, id, { parent, before: msg.before as number });
        this.finish();
        done(true);
        break;
      }
      case "artifact": {
        const ids = msg.ids as number[];
        const subtype = String(msg.subtype ?? "");
        const idx = indexTree(this.state.tree);
        const top = ids.filter((id) => idx.byId.has(id) && !ids.some((o) => o !== id && isDescendant(idx, id, o)));
        if (top.some((id) => this.subtree(id).some((x) => idx.byId.get(x)?.ob)))
          return doneTree(false, "Tags with annotations (links, form fields) can't become artifacts");
        const rec: ArtifactRecord = { nodes: [], keys: [] };
        for (const id of top) {
          const sub = new Set(this.subtree(id));
          rec.nodes.push({ node: structuredClone(idx.byId.get(id)!), ...this.placeOf(id) });
          for (const b of this.state.boxes)
            if (sub.has(b.owner) && !b.artifact) {
              b.artifact = subtype || "Artifact";
              rec.keys.push(b.key);
            }
          this.mapNodes((n) => (n.id === id ? null : n));
        }
        const token = this.nextToken++;
        this.artifacts.set(token, rec);
        if (top.includes(this.state.selected)) this.state.selected = 0;
        this.finish();
        doneTree(true, undefined, { token });
        break;
      }
      case "undoArtifact": {
        const rec = this.artifacts.get(Number(msg.token));
        if (!rec) return doneTree(false, "Nothing to restore");
        for (const r of [...rec.nodes].reverse()) this.insertAt(r.node, r.parent, r.before);
        for (const b of this.state.boxes) if (rec.keys.includes(b.key)) delete b.artifact;
        this.artifacts.delete(Number(msg.token));
        this.finish();
        doneTree(true);
        break;
      }
      case "create": {
        const type = String(msg.type);
        const parent = Number(msg.parent ?? 0);
        const before = Number(msg.before ?? 0);
        const ids = (msg.ids as number[]) ?? [];
        const idx = indexTree(this.state.tree);
        if (parent !== ROOT && !idx.byId.has(parent)) return doneTree(false, "Parent tag not found");
        if (ids.some((id) => (idx.parent.get(id) ?? ROOT) !== parent)) return doneTree(false, "Tags to wrap must share a parent");
        if (before && (idx.parent.get(before) ?? ROOT) !== parent) return doneTree(false, "Sibling is not a child of the parent");
        const id = this.nextId++;
        const node: TagNode = { id, t: type };
        if (this.state.meta.roleMap[type]) node.s = this.state.meta.roleMap[type];
        this.insertAt(node, parent, before);
        for (const x of ids) this.state.tree = applyMove(this.state.tree, x, { parent: id, before: 0 });
        this.finish();
        doneTree(true, undefined, { id });
        break;
      }
      case "createStructureTag": {
        const type = String(msg.type);
        const parent = Number(msg.parent ?? 0);
        const before = Number(msg.before ?? 0);
        const ids = (msg.ids as number[]) ?? [];
        const idx = indexTree(this.state.tree);
        if (parent !== ROOT && !idx.byId.has(parent)) return doneTree(false, "Parent tag not found");
        if (ids.some((id) => (idx.parent.get(id) ?? ROOT) !== parent)) return doneTree(false, "Tags to wrap must share a parent");
        if (before && (idx.parent.get(before) ?? ROOT) !== parent) return doneTree(false, "Sibling is not a child of the parent");
        const id = this.nextId++;
        const node: TagNode = { id, t: type };
        if (this.state.meta.roleMap[type]) node.s = this.state.meta.roleMap[type];
        this.insertAt(node, parent, before);
        for (const x of ids) this.state.tree = applyMove(this.state.tree, x, { parent: id, before: 0 });
        this.finish();
        doneTree(true, undefined, { result: { code: "Success", message: `${type} created`, createdTagId: id } });
        break;
      }
      case "unwrap": {
        const id = Number(msg.id);
        const idx = indexTree(this.state.tree);
        const node = idx.byId.get(id);
        if (!node) return doneTree(false, "Tag not found");
        const parent = idx.parent.get(id) ?? ROOT;
        for (const b of this.state.boxes) if (b.owner === id) b.owner = parent;
        this.mapNodes((n) => (n.id === id ? n.k ?? [] : n));
        this.finish();
        doneTree(true);
        break;
      }
      case "remove": {
        const id = Number(msg.id);
        const node = this.findNode(id);
        if (!node) return doneTree(false, "Tag not found");
        const gone = new Set<number>();
        const walk = (n: TagNode) => { gone.add(n.id); n.k?.forEach(walk); };
        walk(node);
        for (const b of this.state.boxes) if (gone.has(b.owner)) b.owner = 0;
        this.mapNodes((n) => (n.id === id ? null : n));
        this.finish();
        doneTree(true);
        break;
      }
      case "merge": {
        const ids = msg.ids as number[];
        if (ids.length < 2) return doneTree(false, "Select two or more tags to merge");
        const [first, ...rest] = ids;
        const idx = indexTree(this.state.tree);
        const moved = rest.flatMap((id) => idx.byId.get(id)?.k ?? []);
        for (const b of this.state.boxes) if (rest.includes(b.owner)) b.owner = first;
        this.mapNodes((n) => (rest.includes(n.id) ? null : n.id === first ? { ...n, k: [...(n.k ?? []), ...moved] } : n));
        this.finish();
        doneTree(true);
        break;
      }
      case "getMeta":
        done(true, [], undefined, { data: structuredClone(this.state.meta) });
        break;
      case "setMeta": {
        const m = this.state.meta;
        if (typeof msg.title === "string") m.title = msg.title;
        if (typeof msg.author === "string") m.author = msg.author;
        if (typeof msg.subject === "string") m.subject = msg.subject;
        if (typeof msg.keywords === "string") m.keywords = msg.keywords;
        if (typeof msg.lang === "string") m.lang = msg.lang;
        if (typeof msg.displayDocTitle === "boolean") m.displayDocTitle = msg.displayDocTitle;
        if (typeof msg.marked === "boolean") m.marked = msg.marked;
        if (typeof msg.pdfua === "string" && msg.pdfua) m.pdfua = msg.pdfua;
        if (msg.fixTabs) m.tabsMissing = [];
        this.changed();
        done(true, [], undefined, { data: structuredClone(m) });
        break;
      }
      case "fonts":
        done(true, [], undefined, { data: structuredClone(DEMO_FONTS) });
        break;
      case "setRole": {
        const from = String(msg.from);
        const to = String(msg.to ?? "");
        if (to) this.state.meta.roleMap[from] = to;
        else delete this.state.meta.roleMap[from];
        this.mapNodes((n) => {
          if (n.t !== from) return n;
          const c = { ...n };
          if (to) c.s = to;
          else delete c.s;
          return c;
        });
        this.changed();
        doneTree(true);
        break;
      }
      case "setTooltip": {
        const f = this.state.meta.fields.find((x) => x.name === msg.name);
        if (!f) return done(false, [], "Form field not found");
        f.tu = String(msg.value ?? "");
        done(true);
        break;
      }
      case "bookmarks":
        this.state.meta.bookmarks = ((msg.items as unknown[]) ?? []).length;
        done(true);
        break;
      case "untagged": {
        const page = Number(msg.page);
        const items: UntaggedItem[] = this.state.boxes
          .filter((b) => b.page === page && !b.owner && !b.artifact)
          .map((b) => ({ path: [b.key], kind: b.kind === "path" ? "path" : b.kind === "image" ? "image" : "text", x: b.x / DEMO_PAGE_W, y: b.y / DEMO_PAGE_H, w: b.w / DEMO_PAGE_W, h: b.h / DEMO_PAGE_H, text: b.text || undefined }));
        done(true, [], undefined, { data: items });
        break;
      }
      case "tagContent": {
        const keys = ((msg.paths as number[][]) ?? []).map((pth) => pth[0]);
        const parent = Number(msg.parent ?? 0);
        if (!parent) return doneTree(false, "Choose a parent tag for the new content");
        const id = this.nextId++;
        const node: TagNode = { id, t: String(msg.type) };
        if (this.state.meta.roleMap[node.t]) node.s = this.state.meta.roleMap[node.t];
        this.insertAt(node, parent, Number(msg.before ?? 0));
        for (const b of this.state.boxes) if (keys.includes(b.key)) b.owner = id;
        this.state.contentHl = [];
        this.state.selected = id;
        this.finish();
        doneTree(true, undefined, { id });
        break;
      }
      case "artifactContent": {
        const keys = ((msg.paths as number[][]) ?? []).map((pth) => pth[0]);
        for (const b of this.state.boxes) if (keys.includes(b.key)) b.artifact = String(msg.subtype || "Artifact");
        this.state.contentHl = [];
        this.changed();
        done(true);
        break;
      }
      case "contentInfo": {
        const order = indexTree(this.state.tree).position;
        const first = Number(msg.first ?? 0);
        const last = Number(msg.last ?? 1e9);
        const info: ContentInfo[] = this.state.boxes
          .filter((b) => b.owner && !b.artifact && b.page >= first && b.page <= last && order.has(b.owner))
          .sort((a, b) => (order.get(a.owner) ?? 0) - (order.get(b.owner) ?? 0))
          .map((b) => ({ id: b.owner, pg: b.page, tx: b.text, fs: b.fs, x: b.x / DEMO_PAGE_W, y: b.y / DEMO_PAGE_H, w: b.w / DEMO_PAGE_W, h: b.h / DEMO_PAGE_H }));
        done(true, [], undefined, { data: info });
        break;
      }
      case "highlight":
        this.state.contentHl = ((msg.paths as number[][]) ?? []).map((pth) => pth[0]);
        this.changed();
        break;
      case "overlay":
        this.state.marks = new Map(((msg.items as Array<{ id: number; n: number }>) ?? []).map((i) => [i.id, i.n]));
        this.changed();
        break;
      case "saveFile": {
        const path = `C:\\Users\\you\\AppData\\Local\\AcroRemediate\\${msg.kind}\\${msg.name}`;
        this.state.files.set(`${msg.kind}/${msg.name}`, String(msg.content ?? ""));
        if (msg.open) this.state.lastOpened = path;
        this.changed();
        done(true, [], undefined, { data: { path } });
        break;
      }
      case "loadFile": {
        const content = this.state.files.get(`${msg.kind}/${msg.name}`);
        done(content !== undefined, [], content === undefined ? "File not found" : undefined, { data: content !== undefined ? { content } : undefined });
        break;
      }
      case "listFiles": {
        const prefix = `${msg.kind}/`;
        const files = [...this.state.files.keys()].filter((k) => k.startsWith(prefix) && k.endsWith(".json")).map((k) => k.slice(prefix.length));
        done(true, [], undefined, { data: { folder: `C:\\Users\\you\\AppData\\Local\\AcroRemediate\\${msg.kind}`, files } });
        break;
      }
      case "openFolder":
        done(true);
        break;
      case "pickFolder":
        done(true, [], undefined, { data: { folder: "C:\\Remediation\\Incoming" } });
        break;
      case "setSettings":
        this.settings = { ...this.settings, sharedFolder: String(msg.sharedFolder ?? "") };
        done(true);
        break;
      case "setTagDisplay":
        this.settings.tagDisplay = { ...this.settings.tagDisplay, ...(msg.tagDisplay as Partial<typeof this.settings.tagDisplay>) };
        break;
      case "setTheme":
        this.settings.theme = msg.theme === "dark" || msg.theme === "system" ? msg.theme : "light";
        break;
      case "batch":
        this.runBatch(Number(req));
        break;
      case "batchCancel":
        if (this.batchTimer) clearTimeout(this.batchTimer);
        this.batchTimer = null;
        this.emit({ type: "batchDone", req: this.batchReq, reason: "cancelled" });
        break;
      case "tagMode":
        this.state.tagMode = !!msg.on;
        this.emit({ type: "mode", tagMode: this.state.tagMode });
        this.changed();
        break;
      case "focusPage":
        this.focusPageHandler?.();
        break;
      case "focusPanel":
        this.focusPanelHandler?.();
        break;
      case "refresh":
        this.emit(this.docMessage());
        break;
      default:
        break;
    }
  }

  private batchReq = 0;

  private runBatch(req: number) {
    this.batchReq = req;
    const good = structuredClone(this.state.tree);
    const files = [
      { file: "C:\\Remediation\\Incoming\\annual_report_2026.pdf", doc: { type: "doc", open: true, name: "annual_report_2026.pdf", pages: 14, tagged: true, tree: good }, meta: { ...demoMeta(), title: "Annual Report 2026", lang: "en-US", displayDocTitle: true, pdfua: "1", tabsMissing: [], fields: [], pages: 14, bookmarks: 6 }, fonts: DEMO_FONTS },
      { file: "C:\\Remediation\\Incoming\\Flyer FINAL (2).pdf", doc: { type: "doc", open: true, name: "Flyer FINAL (2).pdf", pages: 1, tagged: false, tree: [] }, meta: { ...demoMeta(), marked: false, pages: 1, fields: [], tabsMissing: [], roleMap: {} }, fonts: [{ name: "Helvetica", subtype: "Type1", embedded: false }] },
      { file: "C:\\Remediation\\Incoming\\era_registration.pdf", doc: this.docMessage(), meta: structuredClone(this.state.meta), fonts: DEMO_FONTS },
      { file: "C:\\Remediation\\Incoming\\locked.pdf", error: "This file is password protected (3)" },
    ];
    this.emit({ type: "done", req, ok: true, ms: 1, nodes: [], data: { total: files.length } });
    let i = 0;
    const tick = () => {
      if (i >= files.length) {
        this.batchTimer = null;
        this.emit({ type: "batchDone", req, count: files.length, reason: "finished" });
        return;
      }
      const f = files[i];
      this.emit({ type: "batchItem", req, index: i, total: files.length, ok: !f.error, ms: 12, ...f });
      i++;
      this.batchTimer = setTimeout(tick, 60);
    };
    this.batchTimer = setTimeout(tick, 30);
  }

  /** Simulates the plug-in's page-view key handler. Returns true when consumed. */
  pageKey(chord: string): boolean {
    if (chord === "ctrl+alt+t") {
      this.send({ cmd: "tagMode", on: !this.state.tagMode });
      return true;
    }
    if (!this.state.tagMode) return false;
    if (chord === "escape") {
      this.send({ cmd: "tagMode", on: false });
      return true;
    }
    if (!this.state.chords.has(chord)) return false;
    this.emit({ type: "key", chord });
    return true;
  }

  /** Simulates a click on the page in Tag Mode. */
  pageClick(id: number): boolean {
    if (!this.state.tagMode || !id) return false;
    this.state.selected = id;
    this.changed();
    this.emit({ type: "select", id });
    return true;
  }
}
