import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  type PDFContext,
  type PDFObject,
} from "pdf-lib";
import { isStandard, type DocMeta, type FieldInfo, type FontInfo, type TagNode } from "../model";
import { artifactOp, balanced, bdcMcid, EMC, latin1, parseContent, serializeContent, type Op } from "./content";
import {
  asDict,
  boolOf,
  collectGarbage,
  getArray,
  getDict,
  inherit,
  look,
  N,
  nameOf,
  numOf,
  pdfText,
  rectOf,
  refKey,
  textOf,
} from "./cos";
import { scanOps, streamData, union, type BBox, type PageScan, type ScanContext, type Unit } from "./interp";
import { newXmp, updateXmp, xmpDate, xmpPdfUa, xmpTitle } from "./xmp";

export type Kid = { k: "e"; id: number } | { k: "mc"; pg: number; mcid: number; stm?: PDFRef } | { k: "obj"; pg: number; ref: PDFRef };

export interface SElem {
  id: number;
  type: string;
  parent: number;
  kids: Kid[];
  alt?: string;
  act?: string;
  ttl?: string;
  lang?: string;
  e?: string;
  scope?: string;
  rowSpan?: number;
  colSpan?: number;
  summary?: string;
  /** The element's own /Pg. */
  pg?: number;
  ref?: PDFRef;
  /** Entries written back unchanged (ID, C, R and any unknown keys). */
  keep: Array<[PDFName, PDFObject]>;
  /** Attribute objects of owners other than Table. */
  attrs: PDFObject[];
  /** Other keys of the Table attribute object (Headers, ...). */
  tableKeep: Array<[PDFName, PDFObject]>;
}

export interface PageInfo {
  index: number;
  ref: PDFRef;
  node: PDFDict;
  /** CropBox in user space. */
  box: BBox;
  rotate: number;
  resources?: PDFDict;
}

/** Width and height as displayed (after /Rotate), in points. */
export function viewSize(p: PageInfo): { w: number; h: number } {
  const w = p.box[2] - p.box[0];
  const h = p.box[3] - p.box[1];
  return p.rotate % 180 ? { w: h, h: w } : { w, h };
}

interface PageContent {
  source: Uint8Array;
  ops: Op[];
  dirty: boolean;
  scan?: PageScan;
}

export interface BookmarkItem {
  id: number;
  level: number;
  title: string;
  pg: number;
}

interface FieldRec extends FieldInfo {
  dict: PDFDict;
}

interface MetaState {
  title: string;
  lang: string;
  displayDocTitle: boolean;
  marked: boolean;
  suspects: boolean;
  pdfua: string;
  tabsFixed: boolean;
  tooltips: Map<string, string>;
  bookmarks: BookmarkItem[] | null;
  titleChanged: boolean;
}

interface State {
  elems: Map<number, SElem>;
  roots: number[];
  content: Map<number, PageContent>;
  roleMap: Record<string, string>;
  meta: MetaState;
  nextId: number;
  hasTree: boolean;
}

export type Snapshot = State;

/** Content that is neither tagged nor an artifact. Paths: [0, start, end] for an operator range, [1, mcid] for an orphan MCID. */
export interface ContentItem {
  path: number[];
  kind: string;
  bbox: BBox;
  text: string;
}

export class ModelError extends Error {}

const TEXT_KEYS: Array<[keyof SElem, string]> = [
  ["alt", "Alt"],
  ["act", "ActualText"],
  ["ttl", "T"],
  ["lang", "Lang"],
  ["e", "E"],
];

const HANDLED = new Set(["Type", "S", "P", "Pg", "K", "Alt", "ActualText", "T", "Lang", "E", "A"]);

function cloneElem(e: SElem): SElem {
  return { ...e, kids: e.kids.map((k) => ({ ...k })) };
}

function cloneState(s: State): State {
  const elems = new Map<number, SElem>();
  for (const [id, e] of s.elems) elems.set(id, cloneElem(e));
  return {
    elems,
    roots: [...s.roots],
    content: new Map(s.content),
    roleMap: { ...s.roleMap },
    meta: { ...s.meta, tooltips: new Map(s.meta.tooltips), bookmarks: s.meta.bookmarks ? [...s.meta.bookmarks] : null },
    nextId: s.nextId,
    hasTree: s.hasTree,
  };
}

export class PdfModel {
  readonly doc: PDFDocument;
  readonly ctx: PDFContext;
  readonly pages: PageInfo[] = [];
  private pageByRef = new Map<string, number>();
  private annotPage = new Map<string, number>();
  private s: State;
  private sc: ScanContext;
  private fields: FieldRec[] = [];
  private ownerCache: Map<string, number> | null = null;
  /** Objects removed by the last save; restored before the next one in case an undo brought back something that uses them. */
  private removed: Array<[PDFRef, PDFObject]> = [];
  /** Problems found while reading the structure tree. */
  readonly warnings: string[] = [];

  static async load(bytes: Uint8Array): Promise<PdfModel> {
    let doc: PDFDocument;
    try {
      doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/encrypt/i.test(msg)) throw new ModelError("This PDF is encrypted. Remove its security (password or permissions) and open it again.");
      throw new ModelError(`Not a readable PDF: ${msg}`);
    }
    return new PdfModel(doc);
  }

  private constructor(doc: PDFDocument) {
    this.doc = doc;
    this.ctx = doc.context;
    this.sc = { ctx: this.ctx, fonts: new Map(), forms: new Map() };
    doc.getPages().forEach((p, index) => {
      const node = p.node as unknown as PDFDict;
      const box = rectOf(this.ctx, inherit(this.ctx, node, "CropBox")) ?? rectOf(this.ctx, inherit(this.ctx, node, "MediaBox")) ?? [0, 0, 612, 792];
      const rot = ((numOf(this.ctx, inherit(this.ctx, node, "Rotate")) % 360) + 360) % 360;
      const resources = asDict(this.ctx, inherit(this.ctx, node, "Resources"));
      this.pages.push({ index, ref: p.ref, node, box, rotate: rot, resources });
      this.pageByRef.set(refKey(p.ref), index);
      for (const a of getArray(this.ctx, node, "Annots")?.asArray() ?? []) if (a instanceof PDFRef) this.annotPage.set(refKey(a), index);
    });
    this.s = {
      elems: new Map(),
      roots: [],
      content: new Map(),
      roleMap: {},
      meta: this.readMeta(),
      nextId: 1,
      hasTree: false,
    };
    this.readTree();
    this.readFields();
  }

  // ---------- reading ----------

  private pageOf(o: PDFObject | undefined): number | undefined {
    return o instanceof PDFRef ? this.pageByRef.get(refKey(o)) : undefined;
  }

  private readTree() {
    const ctx = this.ctx;
    const root = getDict(ctx, this.doc.catalog, "StructTreeRoot");
    if (!root) return;
    this.s.hasTree = true;
    const rm = getDict(ctx, root, "RoleMap");
    if (rm) for (const [k, v] of rm.entries()) {
      const to = nameOf(ctx, v);
      if (to) this.s.roleMap[k.decodeText()] = to;
    }
    const seen = new Set<string>();
    const kids = (o: PDFObject | undefined): PDFObject[] => {
      const v = look(ctx, o);
      if (v instanceof PDFArray) return v.asArray();
      return v === undefined ? [] : [o!];
    };
    const visit = (o: PDFObject, parent: number, pg: number | undefined): Kid | null => {
      const v = look(ctx, o);
      if (v instanceof PDFNumber) return pg === undefined ? null : { k: "mc", pg, mcid: v.asNumber() };
      if (!(v instanceof PDFDict)) return null;
      const type = nameOf(ctx, v.get(N("Type")));
      if (type === "MCR") {
        const p = this.pageOf(v.get(N("Pg"))) ?? pg;
        const stm = v.get(N("Stm"));
        if (p === undefined) return null;
        return { k: "mc", pg: p, mcid: numOf(ctx, v.get(N("MCID"))), stm: stm instanceof PDFRef ? stm : undefined };
      }
      if (type === "OBJR") {
        const obj = v.get(N("Obj"));
        if (!(obj instanceof PDFRef)) return null;
        const p = this.pageOf(v.get(N("Pg"))) ?? this.annotPage.get(refKey(obj)) ?? this.pageOf(asDict(ctx, obj)?.get(N("P"))) ?? pg;
        return p === undefined ? null : { k: "obj", pg: p, ref: obj };
      }
      const s = nameOf(ctx, v.get(N("S")));
      if (!s) return null;
      if (o instanceof PDFRef) {
        if (seen.has(refKey(o))) {
          this.warnings.push(`Structure element ${refKey(o)} is used twice; the second use was skipped`);
          return null;
        }
        seen.add(refKey(o));
      }
      const id = this.s.nextId++;
      const ownPg = this.pageOf(v.get(N("Pg")));
      const e: SElem = { id, type: s, parent, kids: [], pg: ownPg, ref: o instanceof PDFRef ? o : undefined, keep: [], attrs: [], tableKeep: [] };
      for (const [key, field] of TEXT_KEYS) {
        const t = textOf(ctx, v.get(N(field)));
        if (t !== undefined && t !== "") (e as unknown as Record<string, unknown>)[key] = t;
      }
      for (const [k, val] of v.entries()) if (!HANDLED.has(k.decodeText())) e.keep.push([k, val]);
      this.readAttrs(e, v.get(N("A")));
      this.s.elems.set(id, e);
      const inherited = ownPg ?? pg;
      for (const kid of kids(v.get(N("K")))) {
        const r = visit(kid, id, inherited);
        if (r) e.kids.push(r);
      }
      return { k: "e", id };
    };
    for (const kid of kids(root.get(N("K")))) {
      const r = visit(kid, 0, undefined);
      if (r?.k === "e") this.s.roots.push(r.id);
    }
  }

  private readAttrs(e: SElem, a: PDFObject | undefined) {
    const ctx = this.ctx;
    const v = look(ctx, a);
    const list = v instanceof PDFArray ? v.asArray() : v ? [a!] : [];
    for (const item of list) {
      const d = asDict(ctx, item);
      if (!d) continue;
      if (nameOf(ctx, d.get(N("O"))) !== "Table") {
        e.attrs.push(item);
        continue;
      }
      for (const [k, val] of d.entries()) {
        switch (k.decodeText()) {
          case "O": break;
          case "Scope": e.scope = nameOf(ctx, val) || undefined; break;
          case "RowSpan": e.rowSpan = numOf(ctx, val) || undefined; break;
          case "ColSpan": e.colSpan = numOf(ctx, val) || undefined; break;
          case "Summary": e.summary = textOf(ctx, val) || undefined; break;
          default: e.tableKeep.push([k, val]);
        }
      }
    }
  }

  private metadataXml(): string | null {
    const data = streamData(this.ctx, this.doc.catalog.get(N("Metadata")));
    if (!data) return null;
    let text = latin1(data);
    try {
      text = new TextDecoder("utf-8").decode(data);
    } catch {
      /* keep latin1 */
    }
    return text;
  }

  private readMeta(): MetaState {
    const ctx = this.ctx;
    const cat = this.doc.catalog;
    const xml = this.metadataXml();
    const info = asDict(ctx, ctx.trailerInfo.Info);
    const title = (xml && xmpTitle(xml)) || textOf(ctx, info?.get(N("Title"))) || "";
    const vp = getDict(ctx, cat, "ViewerPreferences");
    const mi = getDict(ctx, cat, "MarkInfo");
    return {
      title,
      lang: textOf(ctx, cat.get(N("Lang"))) ?? "",
      displayDocTitle: boolOf(ctx, vp?.get(N("DisplayDocTitle"))) ?? false,
      marked: boolOf(ctx, mi?.get(N("Marked"))) ?? false,
      suspects: boolOf(ctx, mi?.get(N("Suspects"))) ?? false,
      pdfua: xml ? xmpPdfUa(xml) : "",
      tabsFixed: false,
      tooltips: new Map(),
      bookmarks: null,
      titleChanged: false,
    };
  }

  private readFields() {
    const ctx = this.ctx;
    const form = getDict(ctx, this.doc.catalog, "AcroForm");
    const seen = new Set<string>();
    const walk = (o: PDFObject, prefix: string, ft: string) => {
      if (o instanceof PDFRef) {
        if (seen.has(refKey(o))) return;
        seen.add(refKey(o));
      }
      const d = asDict(ctx, o);
      if (!d) return;
      const t = textOf(ctx, d.get(N("T")));
      const name = t === undefined ? prefix : prefix ? `${prefix}.${t}` : t;
      const type = nameOf(ctx, d.get(N("FT"))) || ft;
      const kids = getArray(ctx, d, "Kids")?.asArray() ?? [];
      const fieldKids = kids.filter((k) => asDict(ctx, k)?.get(N("T")) !== undefined);
      if (fieldKids.length) {
        for (const k of fieldKids) walk(k, name, type);
        return;
      }
      const widgets = kids.length ? kids : [o];
      let pg: number | undefined;
      for (const w of widgets) {
        pg = w instanceof PDFRef ? this.annotPage.get(refKey(w)) : undefined;
        pg ??= this.pageOf(asDict(ctx, w)?.get(N("P")));
        if (pg !== undefined) break;
      }
      this.fields.push({ name, type, tu: textOf(ctx, d.get(N("TU"))) ?? "", pg, dict: d });
    };
    for (const f of getArray(ctx, form, "Fields")?.asArray() ?? []) walk(f, "", "");
  }

  // ---------- state ----------

  snapshot(): Snapshot {
    return cloneState(this.s);
  }

  restore(snap: Snapshot) {
    const next = this.s.nextId;
    this.s = cloneState(snap);
    this.s.nextId = Math.max(next, snap.nextId);
    this.ownerCache = null;
  }

  /** Pre-order position of every element. */
  order(): Map<number, number> {
    const pos = new Map<number, number>();
    const walk = (id: number) => {
      pos.set(id, pos.size);
      for (const k of this.need(id).kids) if (k.k === "e") walk(k.id);
    };
    for (const id of this.s.roots) walk(id);
    return pos;
  }

  get tagged(): boolean {
    return this.s.hasTree;
  }

  elem(id: number): SElem | undefined {
    return this.s.elems.get(id);
  }

  private need(id: number): SElem {
    const e = this.s.elems.get(id);
    if (!e) throw new ModelError("Tag not found");
    return e;
  }

  private changedTree() {
    this.ownerCache = null;
  }

  /** "pg/mcid" -> element id. */
  private owners(): Map<string, number> {
    if (this.ownerCache) return this.ownerCache;
    const m = new Map<string, number>();
    for (const e of this.s.elems.values()) for (const k of e.kids) if (k.k === "mc" && !k.stm) m.set(`${k.pg}/${k.mcid}`, e.id);
    this.ownerCache = m;
    return m;
  }

  ownerOf(pg: number, mcid: number): number | undefined {
    return this.owners().get(`${pg}/${mcid}`);
  }

  resolveRole(type: string): string | undefined {
    let t = type;
    for (let k = 0; k < 12; k++) {
      if (isStandard(t)) return t === type ? undefined : t;
      const next = this.s.roleMap[t];
      if (!next || next === t) return undefined;
      t = next;
    }
    return undefined;
  }

  firstPage(e: SElem): number | undefined {
    let best: number | undefined;
    for (const k of e.kids) {
      const p = k.k === "e" ? this.firstPage(this.need(k.id)) : k.pg;
      if (p !== undefined && (best === undefined || p < best)) best = p;
    }
    return best ?? e.pg;
  }

  node(e: SElem, deep = true): TagNode {
    const n: TagNode = { id: e.id, t: e.type };
    const s = this.resolveRole(e.type);
    if (s) n.s = s;
    if (e.alt) n.alt = e.alt;
    if (e.act) n.act = e.act;
    if (e.ttl) n.ttl = e.ttl;
    if (e.lang) n.lang = e.lang;
    if (e.e) n.e = e.e;
    if (e.scope) n.sc = e.scope;
    if (e.rowSpan && e.rowSpan > 1) n.rs = e.rowSpan;
    if (e.colSpan && e.colSpan > 1) n.cs = e.colSpan;
    if (e.summary) n.sum = e.summary;
    const pg = this.firstPage(e);
    if (pg !== undefined) n.pg = pg;
    const mc = e.kids.filter((k) => k.k === "mc").length;
    const ob = e.kids.filter((k) => k.k === "obj").length;
    if (mc) n.mc = mc;
    if (ob) n.ob = ob;
    if (deep) {
      const kids = e.kids.filter((k): k is { k: "e"; id: number } => k.k === "e").map((k) => this.node(this.need(k.id)));
      if (kids.length) n.k = kids;
    }
    return n;
  }

  tree(): TagNode[] {
    return this.s.roots.map((id) => this.node(this.need(id)));
  }

  nodeAttrs(id: number): TagNode | null {
    const e = this.s.elems.get(id);
    return e ? this.node(e, false) : null;
  }

  subtree(id: number): number[] {
    const out: number[] = [];
    const walk = (x: number) => {
      out.push(x);
      for (const k of this.need(x).kids) if (k.k === "e") walk(k.id);
    };
    walk(id);
    return out;
  }

  isAncestor(maybe: number, of: number): boolean {
    let cur = this.s.elems.get(of)?.parent ?? 0;
    for (let k = 0; cur && k < 10000; k++) {
      if (cur === maybe) return true;
      cur = this.s.elems.get(cur)?.parent ?? 0;
    }
    return false;
  }

  private detach(id: number) {
    const e = this.need(id);
    if (e.parent === 0) this.s.roots = this.s.roots.filter((x) => x !== id);
    else {
      const p = this.need(e.parent);
      p.kids = p.kids.filter((k) => !(k.k === "e" && k.id === id));
    }
  }

  private attach(id: number, parent: number, before: number) {
    const e = this.need(id);
    e.parent = parent;
    if (parent === 0) {
      const at = before ? this.s.roots.indexOf(before) : -1;
      if (at >= 0) this.s.roots.splice(at, 0, id);
      else this.s.roots.push(id);
      return;
    }
    const p = this.need(parent);
    const at = before ? p.kids.findIndex((k) => k.k === "e" && k.id === before) : -1;
    if (at >= 0) p.kids.splice(at, 0, { k: "e", id });
    else p.kids.push({ k: "e", id });
  }

  private newElem(type: string, parent: number, before: number): SElem {
    const e: SElem = { id: this.s.nextId++, type, parent, kids: [], keep: [], attrs: [], tableKeep: [] };
    this.s.elems.set(e.id, e);
    this.attach(e.id, parent, before);
    return e;
  }

  private dropElem(id: number) {
    for (const x of this.subtree(id).reverse()) this.s.elems.delete(x);
  }

  // ---------- tag edits ----------

  setType(ids: number[], type: string) {
    for (const id of ids) this.need(id).type = type;
  }

  setText(id: number, field: "alt" | "act" | "ttl" | "lang" | "e", value: string) {
    const e = this.need(id);
    if (value) e[field] = value;
    else delete e[field];
  }

  setAttr(id: number, key: string, value: string) {
    const e = this.need(id);
    switch (key) {
      case "Scope": e.scope = value || undefined; break;
      case "RowSpan": e.rowSpan = Number(value) > 1 ? Number(value) : undefined; break;
      case "ColSpan": e.colSpan = Number(value) > 1 ? Number(value) : undefined; break;
      case "Summary": e.summary = value || undefined; break;
      default: throw new ModelError(`Unknown attribute ${key}`);
    }
  }

  move(id: number, parent: number, before: number) {
    this.need(id);
    if (parent && (parent === id || this.isAncestor(id, parent))) throw new ModelError("Cannot move a tag inside itself");
    if (before === id) return;
    this.detach(id);
    this.attach(id, parent, before);
  }

  create(type: string, parent: number, before: number, ids: number[]): number {
    if (parent && !this.s.elems.has(parent)) throw new ModelError("Parent tag not found");
    for (const id of ids) if (this.need(id).parent !== parent) throw new ModelError("Tags to wrap must share a parent");
    if (before && this.need(before).parent !== parent) throw new ModelError("Sibling is not a child of the parent");
    if (!this.s.hasTree) this.s.hasTree = true;
    const e = this.newElem(type, parent, before);
    for (const id of ids) {
      this.detach(id);
      this.attach(id, e.id, 0);
    }
    this.changedTree();
    return e.id;
  }

  unwrap(id: number) {
    const e = this.need(id);
    if (e.parent === 0 && e.kids.some((k) => k.k !== "e")) throw new ModelError("A top-level tag with its own content can't be unwrapped");
    const kids = e.kids;
    const siblings = e.parent === 0 ? null : this.need(e.parent).kids;
    if (siblings) {
      const at = siblings.findIndex((k) => k.k === "e" && k.id === id);
      siblings.splice(at, 1, ...kids);
    } else {
      const at = this.s.roots.indexOf(id);
      this.s.roots.splice(at, 1, ...kids.map((k) => (k as { id: number }).id));
    }
    for (const k of kids) if (k.k === "e") this.need(k.id).parent = e.parent;
    this.s.elems.delete(id);
    this.changedTree();
  }

  remove(id: number) {
    const e = this.need(id);
    if (e.kids.length) throw new ModelError("Only empty tags can be deleted; unwrap (Shift+U) or artifact (A) instead");
    this.detach(id);
    this.s.elems.delete(id);
    this.changedTree();
  }

  merge(ids: number[]) {
    if (ids.length < 2) throw new ModelError("Select two or more tags to merge");
    const [first, ...rest] = ids;
    const target = this.need(first);
    for (const id of rest) if (this.isAncestor(id, first)) throw new ModelError("Can't merge a tag into one of its own children");
    for (const id of rest) {
      const e = this.need(id);
      this.detach(id);
      for (const k of e.kids) {
        target.kids.push(k);
        if (k.k === "e") this.need(k.id).parent = first;
      }
      this.s.elems.delete(id);
    }
    this.changedTree();
  }

  /** Turns the content of the given tags into artifacts and removes the tags. */
  artifact(ids: number[], subtype: string) {
    const top = ids.filter((id) => this.s.elems.has(id) && !ids.some((o) => o !== id && this.isAncestor(o, id)));
    const byPage = new Map<number, number[]>();
    for (const id of top) {
      for (const x of this.subtree(id)) {
        for (const k of this.need(x).kids) {
          if (k.k === "obj") throw new ModelError("Tags with annotations (links, form fields) can't become artifacts");
          if (k.k === "mc") {
            if (k.stm) throw new ModelError("Marked content inside a form XObject can't be made an artifact here");
            byPage.set(k.pg, [...(byPage.get(k.pg) ?? []), k.mcid]);
          }
        }
      }
    }
    for (const [pg, mcids] of byPage) {
      const scan = this.scan(pg);
      const ops = [...this.content(pg).ops];
      for (const mcid of mcids) for (const at of scan.mcids.get(mcid)?.ops ?? []) ops[at] = artifactOp(subtype);
      this.setOps(pg, ops);
    }
    for (const id of top) {
      this.detach(id);
      this.dropElem(id);
    }
    this.changedTree();
  }

  // ---------- page content ----------

  content(pg: number): PageContent {
    let c = this.s.content.get(pg);
    if (c) return c;
    const page = this.pages[pg];
    if (!page) throw new ModelError("Page not found");
    const raw = page.node.get(N("Contents"));
    const v = look(this.ctx, raw);
    const streams = v instanceof PDFArray ? v.asArray() : v ? [raw!] : [];
    const parts = streams.map((s) => streamData(this.ctx, s)).filter((b): b is Uint8Array => !!b);
    const total = parts.reduce((n, b) => n + b.length + 1, 0);
    const source = new Uint8Array(total);
    let p = 0;
    for (const b of parts) {
      source.set(b, p);
      p += b.length;
      source[p++] = 10;
    }
    c = { ...parseContent(source), source, dirty: false };
    this.s.content.set(pg, c);
    return c;
  }

  private setOps(pg: number, ops: Op[]) {
    const c = this.content(pg);
    this.s.content.set(pg, { source: c.source, ops, dirty: true });
  }

  scan(pg: number): PageScan {
    const c = this.content(pg);
    if (!c.scan) c.scan = scanOps(c.ops, this.pages[pg].resources, this.sc);
    return c.scan;
  }

  private nextMcid(pg: number): number {
    const scan = this.scan(pg);
    let max = scan.maxMcid;
    for (const u of scan.units) for (const m of u.inner ?? []) max = Math.max(max, m);
    for (const key of this.owners().keys()) {
      const [p, m] = key.split("/").map(Number);
      if (p === pg) max = Math.max(max, m);
    }
    return max + 1;
  }

  /** Whether a unit belongs to a structure element. */
  private unitOwner(pg: number, u: Unit): number | undefined {
    if (u.mcid !== undefined) return this.ownerOf(pg, u.mcid);
    for (const m of u.inner ?? []) {
      const o = this.ownerOf(pg, m);
      if (o) return o;
    }
    return undefined;
  }

  untagged(pg: number): ContentItem[] {
    const scan = this.scan(pg);
    const ops = this.content(pg).ops;
    const items: ContentItem[] = [];
    const orphans = new Map<number, ContentItem>();
    let group: { units: Unit[]; start: number; end: number; kind: string } | null = null;
    const flush = () => {
      if (!group) return;
      let bbox: BBox | null = null;
      for (const u of group.units) bbox = union(bbox, u.bbox);
      items.push({
        path: [0, group.start, group.end],
        kind: group.kind,
        bbox: bbox!,
        text: group.units.map((u) => u.text).join("").replace(/\s+/g, " ").trim(),
      });
      group = null;
    };
    for (const u of scan.units) {
      if (u.artifact) {
        flush();
        continue;
      }
      if (u.mcid !== undefined) {
        flush();
        if (this.ownerOf(pg, u.mcid) === undefined) {
          const o = orphans.get(u.mcid);
          if (o) {
            o.bbox = union(o.bbox, u.bbox);
            o.text = `${o.text} ${u.text}`.trim();
          } else {
            const item = { path: [1, u.mcid], kind: u.kind === "text" ? "text" : u.kind, bbox: [...u.bbox] as BBox, text: u.text.trim() };
            orphans.set(u.mcid, item);
            items.push(item);
          }
        }
        continue;
      }
      if (u.kind === "form" && (u.inner?.length || !u.innerUntagged)) {
        flush();
        continue;
      }
      const kind = u.kind === "inline" ? "image" : u.kind;
      if (group) {
        const last = group.units[group.units.length - 1];
        const fs = Math.max(last.fs, u.fs, 1);
        const sameKind = group.kind === kind && (kind === "text" || kind === "path");
        const sameText = kind !== "text" || (u.bt === last.bt && u.bt >= 0);
        const gap = Math.max(last.bbox[1] - u.bbox[3], u.bbox[1] - last.bbox[3]);
        const near = kind !== "text" || gap < fs * 1.2;
        if (sameKind && sameText && near && balanced(ops, group.start, u.end)) {
          group.units.push(u);
          group.end = u.end;
          continue;
        }
        flush();
      }
      if (!balanced(ops, u.start, u.end)) continue;
      group = { units: [u], start: u.start, end: u.end, kind };
    }
    flush();
    return items.map((it) => ({ ...it, text: it.text.slice(0, 200) }));
  }

  private checkPaths(pg: number, paths: number[][]): void {
    const ops = this.content(pg).ops;
    for (const p of paths) {
      if (p[0] === 0 && !(p[1] >= 0 && p[2] < ops.length && p[1] <= p[2] && balanced(ops, p[1], p[2])))
        throw new ModelError("The page content changed; scan the page again");
      if (p[0] === 1 && !this.scan(pg).mcids.has(p[1])) throw new ModelError("The page content changed; scan the page again");
    }
  }

  /** Wraps content in a new structure element. Returns its id. */
  tagContent(pg: number, paths: number[][], type: string, parent: number, before: number): number {
    if (!this.s.hasTree) this.initTree();
    if (!parent) parent = this.s.roots[0] ?? 0;
    if (!parent) throw new ModelError("Choose a parent tag for the new content");
    this.need(parent);
    this.checkPaths(pg, paths);
    const sorted = [...paths].sort((a, b) => this.pathStart(pg, a) - this.pathStart(pg, b));
    const e = this.newElem(type, parent, before);
    const inserts: Array<{ at: number; op: Op }> = [];
    let mcid = this.nextMcid(pg);
    const tag = /^[A-Za-z][A-Za-z0-9]*$/.test(type) ? type : "Span";
    for (const p of sorted) {
      if (p[0] === 1) {
        e.kids.push({ k: "mc", pg, mcid: p[1] });
        continue;
      }
      const id = mcid++;
      inserts.push({ at: p[1], op: bdcMcid(tag, id) }, { at: p[2] + 1, op: EMC });
      e.kids.push({ k: "mc", pg, mcid: id });
    }
    this.insertOps(pg, inserts);
    this.changedTree();
    return e.id;
  }

  private pathStart(pg: number, p: number[]): number {
    if (p[0] === 0) return p[1];
    return this.scan(pg).mcids.get(p[1])?.ops[0] ?? 0;
  }

  artifactContent(pg: number, paths: number[][], subtype: string) {
    this.checkPaths(pg, paths);
    const scan = this.scan(pg);
    const ops = [...this.content(pg).ops];
    for (const p of paths) if (p[0] === 1) for (const at of scan.mcids.get(p[1])?.ops ?? []) ops[at] = artifactOp(subtype);
    this.setOps(pg, ops);
    const inserts: Array<{ at: number; op: Op }> = [];
    for (const p of paths) if (p[0] === 0) inserts.push({ at: p[1], op: artifactOp(subtype) }, { at: p[2] + 1, op: EMC });
    this.insertOps(pg, inserts);
  }

  private insertOps(pg: number, inserts: Array<{ at: number; op: Op }>) {
    if (!inserts.length) return;
    const ops = [...this.content(pg).ops];
    const order = inserts.map((x, i) => ({ ...x, i })).sort((a, b) => b.at - a.at || b.i - a.i);
    for (const x of order) ops.splice(x.at, 0, x.op);
    this.setOps(pg, ops);
  }

  /** Bounding boxes of everything an element (and its children) paints, per page. */
  boxesOf(id: number): Array<{ pg: number; bbox: BBox }> {
    const out: Array<{ pg: number; bbox: BBox }> = [];
    const mcByPage = new Map<number, Set<number>>();
    for (const x of this.subtree(id)) {
      for (const k of this.need(x).kids) {
        if (k.k === "mc") {
          if (!mcByPage.has(k.pg)) mcByPage.set(k.pg, new Set());
          mcByPage.get(k.pg)!.add(k.mcid);
        } else if (k.k === "obj") {
          const r = rectOf(this.ctx, asDict(this.ctx, k.ref)?.get(N("Rect")));
          if (r) out.push({ pg: k.pg, bbox: r });
        }
      }
    }
    for (const [pg, set] of mcByPage) {
      for (const u of this.scan(pg).units) {
        if (u.artifact) continue;
        if ((u.mcid !== undefined && set.has(u.mcid)) || u.inner?.some((m) => set.has(m))) out.push({ pg, bbox: u.bbox });
      }
    }
    return out;
  }

  /** Text, largest font size and box of each marked-content sequence owned by a tag, in page order. */
  contentInfo(first: number, last: number): Array<{ id: number; pg: number; tx: string; fs: number; bbox: BBox }> {
    const out: Array<{ id: number; pg: number; tx: string; fs: number; bbox: BBox }> = [];
    for (let pg = Math.max(0, first); pg <= Math.min(last, this.pages.length - 1); pg++) {
      const seq = new Map<number, { id: number; pg: number; tx: string; fs: number; bbox: BBox }>();
      for (const u of this.scan(pg).units) {
        if (u.artifact) continue;
        const key = u.mcid ?? u.inner?.[0];
        if (key === undefined) continue;
        const owner = this.unitOwner(pg, u);
        if (!owner) continue;
        const cur = seq.get(key);
        if (cur) {
          cur.tx = joinText(cur.tx, u.text);
          cur.fs = Math.max(cur.fs, u.fs);
          cur.bbox = union(cur.bbox, u.bbox);
        } else {
          const rec = { id: owner, pg, tx: u.text, fs: u.fs, bbox: [...u.bbox] as BBox };
          seq.set(key, rec);
          out.push(rec);
        }
      }
    }
    for (const r of out) r.tx = r.tx.replace(/\s+/g, " ").trim();
    return out;
  }

  /** Element under a point (user space) on a page. */
  hit(pg: number, x: number, y: number): number | undefined {
    let best: { id: number; area: number } | undefined;
    const consider = (id: number | undefined, b: BBox) => {
      if (!id || x < b[0] - 1 || x > b[2] + 1 || y < b[1] - 1 || y > b[3] + 1) return;
      const area = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
      if (!best || area < best.area) best = { id, area };
    };
    for (const u of this.scan(pg).units) if (!u.artifact) consider(this.unitOwner(pg, u), u.bbox);
    for (const e of this.s.elems.values())
      for (const k of e.kids)
        if (k.k === "obj" && k.pg === pg) {
          const r = rectOf(this.ctx, asDict(this.ctx, k.ref)?.get(N("Rect")));
          if (r) consider(e.id, r);
        }
    return best?.id;
  }

  /** Units that are untagged or artifacts, for drawing on the page. */
  pageUnits(pg: number): Unit[] {
    return this.scan(pg).units;
  }

  // ---------- document ----------

  initTree() {
    if (this.s.hasTree && this.s.roots.length) return;
    this.s.hasTree = true;
    this.s.meta.marked = true;
    if (!this.s.roots.length) this.newElem("Document", 0, 0);
    this.changedTree();
  }

  meta(): DocMeta {
    const ctx = this.ctx;
    const m = this.s.meta;
    const tabsMissing: number[] = [];
    const untaggedAnnots: DocMeta["untaggedAnnots"] = [];
    const tagged = new Set<string>();
    for (const e of this.s.elems.values()) for (const k of e.kids) if (k.k === "obj") tagged.add(refKey(k.ref));
    for (const p of this.pages) {
      const annots = getArray(ctx, p.node, "Annots")?.asArray() ?? [];
      const visible = annots.filter((a) => {
        const st = nameOf(ctx, asDict(ctx, a)?.get(N("Subtype")));
        return st && st !== "Popup";
      });
      if (visible.length && nameOf(ctx, p.node.get(N("Tabs"))) !== "S" && !m.tabsFixed) tabsMissing.push(p.index);
      for (const a of visible) {
        const d = asDict(ctx, a);
        const st = nameOf(ctx, d?.get(N("Subtype")));
        if (["PrinterMark", "TrapNet"].includes(st)) continue;
        if (!(a instanceof PDFRef && tagged.has(refKey(a)))) untaggedAnnots.push({ pg: p.index, subtype: st });
      }
    }
    let bookmarks = m.bookmarks?.length ?? 0;
    if (!m.bookmarks) {
      const out = getDict(ctx, this.doc.catalog, "Outlines");
      const seen = new Set<string>();
      const count = (o: PDFObject | undefined): number => {
        let n = 0;
        let cur = o;
        while (cur instanceof PDFRef && !seen.has(refKey(cur)) && n < 100000) {
          seen.add(refKey(cur));
          const d = asDict(ctx, cur);
          n += 1 + count(d?.get(N("First")));
          cur = d?.get(N("Next"));
        }
        return n;
      };
      bookmarks = count(out?.get(N("First")));
    }
    return {
      title: m.title,
      lang: m.lang,
      displayDocTitle: m.displayDocTitle,
      marked: m.marked,
      suspects: m.suspects,
      pdfua: m.pdfua,
      pages: this.pages.length,
      tabsMissing,
      untaggedAnnots,
      fields: this.fields.map((f) => ({ name: f.name, type: f.type, tu: m.tooltips.get(f.name) ?? f.tu, pg: f.pg })),
      bookmarks,
      roleMap: { ...this.s.roleMap },
    };
  }

  setMeta(patch: { title?: string; lang?: string; displayDocTitle?: boolean; marked?: boolean; pdfua?: string; fixTabs?: boolean }) {
    const m = this.s.meta;
    if (typeof patch.title === "string") {
      m.title = patch.title;
      m.titleChanged = true;
    }
    if (typeof patch.lang === "string") m.lang = patch.lang;
    if (typeof patch.displayDocTitle === "boolean") m.displayDocTitle = patch.displayDocTitle;
    if (typeof patch.marked === "boolean") m.marked = patch.marked;
    if (patch.pdfua) {
      m.pdfua = patch.pdfua;
      m.titleChanged = true;
    }
    if (patch.fixTabs) m.tabsFixed = true;
  }

  setRole(from: string, to: string) {
    if (to) this.s.roleMap[from] = to;
    else delete this.s.roleMap[from];
  }

  setTooltip(name: string, value: string) {
    if (!this.fields.some((f) => f.name === name)) throw new ModelError("Form field not found");
    this.s.meta.tooltips.set(name, value);
  }

  setBookmarks(items: BookmarkItem[]) {
    this.s.meta.bookmarks = items;
  }

  fonts(): FontInfo[] {
    const ctx = this.ctx;
    const out = new Map<string, FontInfo>();
    const seen = new Set<string>();
    const visitRes = (res: PDFDict | undefined, depth: number) => {
      if (!res || depth > 6) return;
      const fonts = getDict(ctx, res, "Font");
      for (const [, f] of fonts?.entries() ?? []) {
        const key = f instanceof PDFRef ? refKey(f) : "";
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        const d = asDict(ctx, f);
        if (!d) continue;
        const subtype = nameOf(ctx, d.get(N("Subtype")));
        const name = nameOf(ctx, d.get(N("BaseFont"))) || (subtype === "Type3" ? "Type3 font" : "(unnamed)");
        let desc = getDict(ctx, d, "FontDescriptor");
        if (subtype === "Type0") desc = getDict(ctx, asDict(ctx, getArray(ctx, d, "DescendantFonts")?.get(0)), "FontDescriptor");
        const embedded = subtype === "Type3" || !!(desc && ["FontFile", "FontFile2", "FontFile3"].some((k) => desc!.get(N(k)) !== undefined));
        const k = `${name}|${subtype}`;
        const prev = out.get(k);
        out.set(k, { name, subtype, embedded: (prev?.embedded ?? true) && embedded });
      }
      const xobjs = getDict(ctx, res, "XObject");
      for (const [, x] of xobjs?.entries() ?? []) {
        const key = x instanceof PDFRef ? refKey(x) : "";
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        const s = look(ctx, x);
        const dict = s instanceof PDFRawStream ? s.dict : (s as { dict?: PDFDict } | undefined)?.dict;
        if (nameOf(ctx, dict?.get(N("Subtype"))) === "Form") visitRes(getDict(ctx, dict, "Resources"), depth + 1);
      }
    };
    for (const p of this.pages) visitRes(p.resources, 0);
    return [...out.values()];
  }

  // ---------- writing ----------

  async save(): Promise<Uint8Array> {
    const ctx = this.ctx;
    for (const [ref, obj] of this.removed) if (!ctx.lookup(ref)) ctx.assign(ref, obj);
    for (const [pg, c] of this.s.content) {
      if (!c.dirty) continue;
      const bytes = serializeContent(c.ops, c.source);
      const ref = ctx.register(ctx.flateStream(bytes));
      this.pages[pg].node.set(N("Contents"), ref);
    }
    if (this.s.hasTree) this.writeTree();
    this.writeMeta();
    this.removed = collectGarbage(ctx);
    return this.doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
  }

  private writeTree() {
    const ctx = this.ctx;
    const cat = this.doc.catalog;
    const oldRoot = cat.get(N("StructTreeRoot"));
    const rootRef = oldRoot instanceof PDFRef ? oldRoot : ctx.nextRef();
    const oldRootDict = asDict(ctx, oldRoot);
    const reachable: SElem[] = [];
    const walk = (id: number) => {
      const e = this.need(id);
      reachable.push(e);
      if (!e.ref) e.ref = ctx.nextRef();
      for (const k of e.kids) if (k.k === "e") walk(k.id);
    };
    for (const id of this.s.roots) walk(id);

    const usedKeys = new Set<number>();
    const pageKeys = new Map<number, number>();
    for (const p of this.pages) {
      const v = p.node.get(N("StructParents"));
      if (v instanceof PDFNumber && !usedKeys.has(v.asNumber())) {
        pageKeys.set(p.index, v.asNumber());
        usedKeys.add(v.asNumber());
      }
    }
    const annotKeys = new Map<string, number>();
    const stmKeys = new Map<string, number>();
    for (const e of reachable)
      for (const k of e.kids) {
        if (k.k === "obj") {
          const d = asDict(ctx, k.ref);
          const v = d?.get(N("StructParent"));
          if (v instanceof PDFNumber && !usedKeys.has(v.asNumber())) {
            annotKeys.set(refKey(k.ref), v.asNumber());
            usedKeys.add(v.asNumber());
          }
        } else if (k.k === "mc" && k.stm) {
          const s = look(ctx, k.stm);
          const v = (s as { dict?: PDFDict } | undefined)?.dict?.get(N("StructParents"));
          if (v instanceof PDFNumber && !stmKeys.has(refKey(k.stm))) {
            stmKeys.set(refKey(k.stm), v.asNumber());
            usedKeys.add(v.asNumber());
          }
        }
      }
    let next = usedKeys.size ? Math.max(...usedKeys) + 1 : 0;
    const alloc = () => {
      while (usedKeys.has(next)) next++;
      usedKeys.add(next);
      return next++;
    };

    const pageArrays = new Map<number, Array<PDFRef | undefined>>();
    const stmArrays = new Map<string, Array<PDFRef | undefined>>();
    const objEntries: Array<[number, PDFRef]> = [];

    for (const e of reachable) {
      const d = ctx.obj({}) as PDFDict;
      d.set(N("Type"), N("StructElem"));
      d.set(N("S"), N(e.type));
      d.set(N("P"), e.parent ? this.need(e.parent).ref! : rootRef);
      const mcPage = e.kids.find((k) => k.k === "mc" && !k.stm) as { pg: number } | undefined;
      const pg = mcPage?.pg ?? e.pg ?? (e.kids.find((k) => k.k === "obj") as { pg: number } | undefined)?.pg;
      if (pg !== undefined && this.pages[pg]) d.set(N("Pg"), this.pages[pg].ref);
      const kids: PDFObject[] = [];
      for (const k of e.kids) {
        if (k.k === "e") kids.push(this.need(k.id).ref!);
        else if (k.k === "mc") {
          if (k.stm) {
            const key = refKey(k.stm);
            if (!stmArrays.has(key)) stmArrays.set(key, []);
            stmArrays.get(key)![k.mcid] = e.ref;
            kids.push(ctx.obj({ Type: "MCR", Pg: this.pages[k.pg].ref, Stm: k.stm, MCID: k.mcid }));
          } else {
            if (!pageArrays.has(k.pg)) pageArrays.set(k.pg, []);
            pageArrays.get(k.pg)![k.mcid] = e.ref;
            kids.push(k.pg === pg ? PDFNumber.of(k.mcid) : ctx.obj({ Type: "MCR", Pg: this.pages[k.pg].ref, MCID: k.mcid }));
          }
        } else {
          const ad = asDict(ctx, k.ref);
          let key = annotKeys.get(refKey(k.ref));
          if (key === undefined) {
            key = alloc();
            annotKeys.set(refKey(k.ref), key);
          }
          ad?.set(N("StructParent"), PDFNumber.of(key));
          objEntries.push([key, e.ref!]);
          kids.push(ctx.obj({ Type: "OBJR", Pg: this.pages[k.pg].ref, Obj: k.ref }));
        }
      }
      if (kids.length === 1) d.set(N("K"), kids[0]);
      else if (kids.length) d.set(N("K"), ctx.obj(kids));
      for (const [key, field] of TEXT_KEYS) {
        const v = e[key] as string | undefined;
        if (v) d.set(N(field), pdfText(v));
      }
      const attrs = [...e.attrs];
      if (e.scope || e.rowSpan || e.colSpan || e.summary || e.tableKeep.length) {
        const t = ctx.obj({ O: "Table" }) as PDFDict;
        for (const [k, v] of e.tableKeep) t.set(k, v);
        if (e.scope) t.set(N("Scope"), N(e.scope));
        if (e.rowSpan && e.rowSpan > 1) t.set(N("RowSpan"), PDFNumber.of(e.rowSpan));
        if (e.colSpan && e.colSpan > 1) t.set(N("ColSpan"), PDFNumber.of(e.colSpan));
        if (e.summary) t.set(N("Summary"), pdfText(e.summary));
        attrs.push(t);
      }
      if (attrs.length === 1) d.set(N("A"), attrs[0]);
      else if (attrs.length) d.set(N("A"), ctx.obj(attrs));
      for (const [k, v] of e.keep) d.set(k, v);
      ctx.assign(e.ref!, d);
    }

    const nums: Array<[number, PDFObject]> = [];
    for (const p of this.pages) {
      const arr = pageArrays.get(p.index);
      if (!arr) {
        p.node.delete(N("StructParents"));
        continue;
      }
      let key = pageKeys.get(p.index);
      if (key === undefined) key = alloc();
      p.node.set(N("StructParents"), PDFNumber.of(key));
      const list: PDFObject[] = [];
      for (let i = 0; i < arr.length; i++) list.push(arr[i] ?? PDFNull);
      nums.push([key, ctx.register(ctx.obj(list))]);
    }
    for (const [skey, arr] of stmArrays) {
      const key = [...stmKeys.entries()].find(([k]) => k === skey)?.[1];
      if (key === undefined) continue;
      const list: PDFObject[] = [];
      for (let i = 0; i < arr.length; i++) list.push(arr[i] ?? PDFNull);
      nums.push([key, ctx.register(ctx.obj(list))]);
    }
    for (const [key, ref] of objEntries) nums.push([key, ref]);
    nums.sort((a, b) => a[0] - b[0]);
    const flat: PDFObject[] = [];
    for (const [k, v] of nums) flat.push(PDFNumber.of(k), v);
    const parentTree = ctx.register(ctx.obj({ Nums: ctx.obj(flat) }));

    const root = ctx.obj({}) as PDFDict;
    for (const [k, v] of oldRootDict?.entries() ?? []) {
      if (!["K", "ParentTree", "ParentTreeNextKey", "RoleMap", "Type"].includes(k.decodeText())) root.set(k, v);
    }
    root.set(N("Type"), N("StructTreeRoot"));
    const rootKids = this.s.roots.map((id) => this.need(id).ref!);
    if (rootKids.length === 1) root.set(N("K"), rootKids[0]);
    else if (rootKids.length) root.set(N("K"), ctx.obj(rootKids));
    root.set(N("ParentTree"), parentTree);
    root.set(N("ParentTreeNextKey"), PDFNumber.of(Math.max(next, ...[...usedKeys].map((k) => k + 1), 0)));
    if (Object.keys(this.s.roleMap).length) {
      const rm = ctx.obj({}) as PDFDict;
      for (const [from, to] of Object.entries(this.s.roleMap)) rm.set(N(from), N(to));
      root.set(N("RoleMap"), rm);
    }
    ctx.assign(rootRef, root);
    cat.set(N("StructTreeRoot"), rootRef);
  }

  private writeMeta() {
    const ctx = this.ctx;
    const cat = this.doc.catalog;
    const m = this.s.meta;
    if (m.lang) cat.set(N("Lang"), pdfText(m.lang));
    else cat.delete(N("Lang"));
    const vp = getDict(ctx, cat, "ViewerPreferences") ?? (ctx.obj({}) as PDFDict);
    if (m.displayDocTitle) vp.set(N("DisplayDocTitle"), PDFBool.True);
    else vp.delete(N("DisplayDocTitle"));
    if (vp.entries().length) cat.set(N("ViewerPreferences"), vp);
    else cat.delete(N("ViewerPreferences"));
    if (this.s.hasTree || m.marked) {
      const mi = getDict(ctx, cat, "MarkInfo") ?? (ctx.obj({}) as PDFDict);
      mi.set(N("Marked"), m.marked || this.s.hasTree ? PDFBool.True : PDFBool.False);
      if (mi.get(N("Suspects")) !== undefined) mi.set(N("Suspects"), PDFBool.False);
      m.suspects = false;
      cat.set(N("MarkInfo"), mi);
    }
    if (m.tabsFixed)
      for (const p of this.pages) if ((getArray(ctx, p.node, "Annots")?.size() ?? 0) > 0) p.node.set(N("Tabs"), N("S"));
    for (const f of this.fields) {
      const tu = m.tooltips.get(f.name);
      if (tu === undefined) continue;
      if (tu) f.dict.set(N("TU"), pdfText(tu));
      else f.dict.delete(N("TU"));
    }
    if (m.titleChanged) {
      let info = asDict(ctx, ctx.trailerInfo.Info);
      if (!info) {
        info = ctx.obj({}) as PDFDict;
        ctx.trailerInfo.Info = ctx.register(info);
      }
      if (m.title) info.set(N("Title"), pdfText(m.title));
      const date = xmpDate();
      const old = this.metadataXml();
      const xml = old && /<rdf:RDF/.test(old) ? updateXmp(old, m.title, m.pdfua, date) : newXmp(m.title, m.pdfua, date);
      const bytes = new TextEncoder().encode(xml);
      const stream = ctx.stream(bytes, { Type: "Metadata", Subtype: "XML" });
      const oldRef = cat.get(N("Metadata"));
      if (oldRef instanceof PDFRef) ctx.assign(oldRef, stream);
      else cat.set(N("Metadata"), ctx.register(stream));
    }
    if (m.bookmarks) this.writeOutlines(m.bookmarks);
  }

  private writeOutlines(items: BookmarkItem[]) {
    const ctx = this.ctx;
    const cat = this.doc.catalog;
    if (!items.length) {
      cat.delete(N("Outlines"));
      return;
    }
    const rootRef = ctx.nextRef();
    type Node = { item: BookmarkItem; ref: PDFRef; kids: Node[]; parent: Node | null };
    const top: Node[] = [];
    const stack: Node[] = [];
    for (const item of items) {
      const node: Node = { item, ref: ctx.nextRef(), kids: [], parent: null };
      while (stack.length && stack[stack.length - 1].item.level >= item.level) stack.pop();
      const parent = stack[stack.length - 1] ?? null;
      node.parent = parent;
      (parent ? parent.kids : top).push(node);
      stack.push(node);
    }
    const count = (n: Node): number => n.kids.reduce((s, k) => s + 1 + count(k), 0);
    const write = (list: Node[], parentRef: PDFRef) => {
      list.forEach((n, i) => {
        const e = this.s.elems.get(n.item.id);
        const page = this.pages[n.item.pg] ?? this.pages[0];
        let top: PDFObject = PDFNull;
        if (e) {
          const boxes = this.boxesOf(e.id).filter((b) => b.pg === page.index);
          if (boxes.length) top = PDFNumber.of(Math.round(Math.max(...boxes.map((b) => b.bbox[3])) + 4));
        }
        const d = ctx.obj({}) as PDFDict;
        d.set(N("Title"), pdfText(n.item.title));
        d.set(N("Parent"), parentRef);
        if (i > 0) d.set(N("Prev"), list[i - 1].ref);
        if (i < list.length - 1) d.set(N("Next"), list[i + 1].ref);
        d.set(N("Dest"), ctx.obj([page.ref, N("XYZ"), PDFNull, top, PDFNull]));
        if (e?.ref) d.set(N("SE"), e.ref);
        if (n.kids.length) {
          d.set(N("First"), n.kids[0].ref);
          d.set(N("Last"), n.kids[n.kids.length - 1].ref);
          d.set(N("Count"), PDFNumber.of(n.item.level <= 1 ? count(n) : -count(n)));
          write(n.kids, n.ref);
        }
        ctx.assign(n.ref, d);
      });
    };
    write(top, rootRef);
    ctx.assign(rootRef, ctx.obj({ Type: "Outlines", First: top[0].ref, Last: top[top.length - 1].ref, Count: top.length + top.reduce((s, n) => s + count(n), 0) }));
    cat.set(N("Outlines"), rootRef);
  }
}

function joinText(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return /\s$/.test(a) || /^\s/.test(b) ? a + b : a + " " + b;
}
