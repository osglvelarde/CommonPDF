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
import { artifactOp, balanced, bdcMcid, EMC, latin1, parseContent, serializeContent, utf16Operand, type Op, type Operand } from "./content";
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
import { newXmp, updateXmp, xmpCreator, xmpDate, xmpDescription, xmpKeywords, xmpPdfUa, xmpTitle } from "./xmp";

/** Authoritative, ordered representation of a structure element's /K entries. */
export type Kid =
  | { k: "e"; id: number }
  | { k: "mc"; pg: number; mcid: number; stm?: PDFRef; /** True when read from an MCR dictionary rather than an integer MCID. */ mcr?: boolean }
  | { k: "obj"; pg: number; ref: PDFRef; /** True when read from an OBJR dictionary. */ objr?: true };

/** Public, read-only projection of one ordered /K entry. Ids are stable for a loaded model and snapshots. */
export type OrderedStructureChild =
  | { kind: "element"; contentId: string; parentId: number; position: number; elementId: number }
  | { kind: "mcid" | "mcr"; contentId: string; parentId: number; position: number; page: number; pageRef: PDFRef; mcid: number; streamRef?: PDFRef }
  | { kind: "objr"; contentId: string; parentId: number; position: number; page: number; pageRef: PDFRef; objectRef: PDFRef };

export type ResolvedContentType = "text" | "path" | "image" | "form" | "shading" | "annotation" | "formField" | "object" | "unknown";
export type ContentResolutionStatus = "resolved" | "partiallyResolved" | "unmappedMcid" | "missingObject" | "unsupported";
export interface ContentCapabilities {
  inspect: boolean; highlight: boolean; select: boolean; copyText: boolean;
  independentlyReassign: boolean; independentlyArtifact: boolean; requiresSplitting: boolean; sharedXObject: boolean;
  canSplitAtOperationBoundary?: boolean; requiresCharacterSplit?: boolean; unsupportedNestedContent?: boolean;
}
export interface ResolvedContentOccurrence {
  occurrenceId: string;
  contentId: string;
  parentId: number;
  position: number;
  page: number;
  pageRef: PDFRef;
  type: ResolvedContentType;
  status: ContentResolutionStatus;
  mcid?: number;
  streamRef?: PDFRef;
  objectRef?: PDFRef;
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
  bbox?: BBox;
  operations?: { start: number; end: number };
  capabilities: ContentCapabilities;
}

export type ContentMutationCode = "Success" | "RequiresContentSplit" | "RequiresStructureSplit" | "InvalidDestination" | "AmbiguousOwnership" | "UnsupportedReference" | "SharedObjectRestriction" | "NoChange";
export interface ContentMutationResult {
  code: ContentMutationCode;
  message: string;
  moved?: string[];
  remap?: Record<string, string>;
  createdTagId?: number;
}
export interface ContentSplitAnalysis extends ContentMutationResult {
  occurrenceId?: string;
  operationRange?: { start: number; end: number };
  allocatedMcid?: number;
  requiresCharacterSplit?: boolean;
}
export interface TextRangeSplit extends ContentSplitAnalysis {
  start?: number;
  end?: number;
  suggestedStart?: number;
  suggestedEnd?: number;
  requiresActualText?: boolean;
  actualText?: string;
}
export interface ContentInsertion {
  parentId: number;
  /** Mixed /K index. If omitted, appends. */
  index?: number;
  /** Insert immediately before this mixed child. */
  beforeContentId?: string;
  beforeElementId?: number;
}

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
  listNumbering?: string;
  /** The element's own /Pg. */
  pg?: number;
  ref?: PDFRef;
  /** Entries written back unchanged (ID, C, R and any unknown keys). */
  keep: Array<[PDFName, PDFObject]>;
  /** Attribute objects of owners other than Table. */
  attrs: PDFObject[];
  /** Other keys of the Table attribute object (Headers, ...). */
  tableKeep: Array<[PDFName, PDFObject]>;
  listKeep: Array<[PDFName, PDFObject]>;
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
  author: string;
  subject: string;
  keywords: string;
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
  pageResources: Map<number, { direct?: PDFObject; effective?: PDFDict }>;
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
    pageResources: new Map(s.pageResources),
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
  /** Read-only, lazy resolver cache. Invalidated whenever content streams change. */
  private resolvedContent = new Map<string, ResolvedContentOccurrence[]>();
  private formCounts: Map<string, number> | null = null;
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
      pageResources: new Map(this.pages.map((page) => [page.index, { direct: page.node.get(N("Resources")), effective: page.resources }])),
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
        return { k: "mc", pg: p, mcid: numOf(ctx, v.get(N("MCID"))), stm: stm instanceof PDFRef ? stm : undefined, mcr: true };
      }
      if (type === "OBJR") {
        const obj = v.get(N("Obj"));
        if (!(obj instanceof PDFRef)) return null;
        const p = this.pageOf(v.get(N("Pg"))) ?? this.annotPage.get(refKey(obj)) ?? this.pageOf(asDict(ctx, obj)?.get(N("P"))) ?? pg;
        return p === undefined ? null : { k: "obj", pg: p, ref: obj, objr: true };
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
      const e: SElem = { id, type: s, parent, kids: [], pg: ownPg, ref: o instanceof PDFRef ? o : undefined, keep: [], attrs: [], tableKeep: [], listKeep: [] };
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
      const owner = nameOf(ctx, d.get(N("O")));
      if (owner === "List") {
        for (const [k, val] of d.entries()) {
          const key = k.decodeText();
          if (key === "O") continue;
          if (key === "ListNumbering") e.listNumbering = nameOf(ctx, val) || textOf(ctx, val) || undefined;
          else e.listKeep.push([k, val]);
        }
        continue;
      }
      if (owner !== "Table") {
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
    const author = (xml && xmpCreator(xml)) || textOf(ctx, info?.get(N("Author"))) || "";
    const subject = (xml && xmpDescription(xml)) || textOf(ctx, info?.get(N("Subject"))) || "";
    const keywords = (xml && xmpKeywords(xml)) || textOf(ctx, info?.get(N("Keywords"))) || "";
    const vp = getDict(ctx, cat, "ViewerPreferences");
    const mi = getDict(ctx, cat, "MarkInfo");
    return {
      title,
      author,
      subject,
      keywords,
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
    for (const page of this.pages) {
      const resources = this.s.pageResources.get(page.index);
      if (resources?.direct) page.node.set(N("Resources"), resources.direct); else page.node.delete(N("Resources"));
      page.resources = resources?.effective;
    }
    this.ownerCache = null;
    this.resolvedContent.clear();
    this.formCounts = null;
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
    this.resolvedContent.clear();
    this.formCounts = null;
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
    if (e.listNumbering) n.ln = e.listNumbering;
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

  /**
   * Returns the complete ordered /K sequence for a structure element. This is
   * the Phase 1 content-association API; existing tree consumers can continue
   * using tree()/node() for their structure-only projection.
   */
  orderedChildren(id: number): OrderedStructureChild[] {
    const e = this.need(id);
    return e.kids.map((kid, position): OrderedStructureChild => {
      const prefix = `${id}:${position}`;
      if (kid.k === "e") return { kind: "element", contentId: `${prefix}:e:${kid.id}`, parentId: id, position, elementId: kid.id };
      if (kid.k === "obj") return {
        kind: "objr", contentId: `${prefix}:obj:${refKey(kid.ref)}`, parentId: id, position,
        page: kid.pg, pageRef: this.pages[kid.pg].ref, objectRef: kid.ref,
      };
      return {
        kind: kid.mcr ? "mcr" : "mcid",
        contentId: `${prefix}:${kid.mcr ? "mcr" : "mc"}:${kid.pg}:${kid.mcid}:${kid.stm ? refKey(kid.stm) : "page"}`,
        parentId: id, position, page: kid.pg, pageRef: this.pages[kid.pg].ref, mcid: kid.mcid, streamRef: kid.stm,
      };
    });
  }

  /** Resolves one Phase 1 ordered child lazily without modifying PDF content. */
  resolveContent(contentId: string): ResolvedContentOccurrence[] {
    const cached = this.resolvedContent.get(contentId);
    if (cached) return cached;
    for (const e of this.s.elems.values()) {
      const child = this.orderedChildren(e.id).find((x) => x.contentId === contentId);
      if (!child) continue;
      const result: ResolvedContentOccurrence[] = [];
      if (child.kind === "element") return result;
      if (child.kind === "objr") {
        const dict = asDict(this.ctx, child.objectRef);
        const subtype = nameOf(this.ctx, dict?.get(N("Subtype")));
        const field = textOf(this.ctx, dict?.get(N("T")));
        const rect = rectOf(this.ctx, dict?.get(N("Rect")));
        result.push({ occurrenceId: `${contentId}:0`, contentId, parentId: child.parentId, position: child.position, page: child.page, pageRef: child.pageRef,
          type: field ? "formField" : subtype ? "annotation" : "object", status: dict ? "resolved" : "missingObject", objectRef: child.objectRef,
          text: field, bbox: rect ?? undefined, capabilities: { inspect: true, highlight: !!rect, select: true, copyText: !!field, independentlyReassign: false, independentlyArtifact: false, requiresSplitting: false, sharedXObject: false } });
      } else {
        const units = this.scan(child.page).units.filter((u) => !u.artifact && (u.mcid === child.mcid || (!child.streamRef && u.inner?.includes(child.mcid))));
        for (const [n, u] of units.entries()) {
          const type: ResolvedContentType = u.kind === "inline" ? "image" : u.kind;
          const sharedOccurrences = u.objectRef ? this.formPlacementCount(u.objectRef) : undefined;
          const refParts = u.objectRef?.match(/^(\d+)\s+(\d+)/);
          const objectRef = refParts ? PDFRef.of(Number(refParts[1]), Number(refParts[2])) : undefined;
          result.push({ occurrenceId: `${contentId}:${n}`, contentId, parentId: child.parentId, position: child.position, page: child.page, pageRef: child.pageRef,
            type, status: "resolved", mcid: child.mcid, streamRef: child.streamRef, text: u.text || undefined, fontSize: u.fs || undefined, bbox: [...u.bbox] as BBox,
             objectRef,
             fontName: u.textSource?.font, encoding: u.textSource?.encoding, vertical: u.textSource?.vertical, characterCount: u.chars?.length, glyphCount: u.chars ? new Set(u.chars.map((c) => `${c.element}:${c.byteStart}:${c.byteEnd}`)).size : undefined,
             actualText: [...(u.markedContent ?? [])].reverse().find((m) => m.actualText)?.actualText, markedContentDepth: u.markedContent?.length, sharedOccurrences,
             operations: { start: u.start, end: u.end }, capabilities: { inspect: true, highlight: true, select: true, copyText: !!u.text, independentlyReassign: false, independentlyArtifact: false, requiresSplitting: true, sharedXObject: !!child.streamRef || !!u.shared || (sharedOccurrences ?? 0) > 1, canSplitAtOperationBoundary: true, requiresCharacterSplit: false, unsupportedNestedContent: (u.markedContent?.filter((m) => m.mcid !== undefined).length ?? 0) > 1 } });
        }
        if (!result.length) result.push({ occurrenceId: `${contentId}:unmapped`, contentId, parentId: child.parentId, position: child.position, page: child.page, pageRef: child.pageRef,
          type: "unknown", status: "unmappedMcid", mcid: child.mcid, streamRef: child.streamRef,
          capabilities: { inspect: true, highlight: false, select: true, copyText: false, independentlyReassign: false, independentlyArtifact: false, requiresSplitting: false, sharedXObject: !!child.streamRef } });
      }
      this.resolvedContent.set(contentId, result);
      return result;
    }
    return [];
  }

  resolveOrderedChildren(id: number): Array<{ child: OrderedStructureChild; occurrences: ResolvedContentOccurrence[] }> {
    return this.orderedChildren(id).map((child) => ({ child, occurrences: child.kind === "element" ? [] : this.resolveContent(child.contentId) }));
  }

  /** Counts page-level Form and image invocations of one XObject across the document. */
  private formPlacementCount(objectRef: string): number {
    if (!this.formCounts) {
      const counts = new Map<string, number>();
      for (let pg = 0; pg < this.pages.length; pg++) {
        for (const unit of this.scan(pg).units) {
          if ((unit.kind === "form" || unit.kind === "image") && unit.objectRef) counts.set(unit.objectRef, (counts.get(unit.objectRef) ?? 0) + 1);
        }
      }
      this.formCounts = counts;
    }
    return this.formCounts.get(objectRef) ?? 1;
  }

  allocateMCID(page: number, stream?: PDFRef): number {
    const scan = this.scan(page);
    let next = scan.maxMcid + 1;
    const used = new Set<number>();
    for (const e of this.s.elems.values()) for (const k of e.kids) {
      if (k.k === "mc" && k.pg === page && (!stream || (k.stm ? refKey(k.stm) === refKey(stream) : false))) used.add(k.mcid);
    }
    while (used.has(next)) next++;
    return next;
  }

  analyzeContentSplit(contentId: string, occurrenceId?: string): ContentSplitAnalysis {
    const found = this.contentRef(contentId);
    if (!found) return { code: "UnsupportedReference", message: "Content reference was not found" };
    if (found.kid.k !== "mc") return { code: "UnsupportedReference", message: "Object and element references do not contain splittable drawing operations" };
    if (found.kid.stm) return { code: "SharedObjectRestriction", message: "Content inside a shared Form XObject cannot be split here" };
    const occurrences = this.resolveContent(contentId);
    const occurrence = occurrenceId ? occurrences.find((o) => o.occurrenceId === occurrenceId) : occurrences.length === 1 ? occurrences[0] : undefined;
    if (!occurrence) return { code: "AmbiguousOwnership", message: "Choose one rendered occurrence before splitting" };
    if (!occurrence.operations) return { code: "UnsupportedReference", message: "The occurrence has no operation boundary" };
    if (occurrence.type === "text" && occurrence.text && [...occurrence.text].length > 1) {
      return { code: "Success", message: "The text occurrence can be split at its complete text-show operation", occurrenceId: occurrence.occurrenceId, operationRange: occurrence.operations };
    }
    const op = this.content(found.kid.pg).ops[occurrence.operations.start];
    if (!op || ["BDC", "BMC", "EMC"].includes(op.op)) return { code: "UnsupportedReference", message: "The marked-content boundary is not a safe drawing-operation boundary" };
    if (!["Tj", "TJ", "Do", "S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "sh"].includes(op.op)) return { code: "UnsupportedReference", message: `Operator ${op.op} cannot be isolated safely` };
    return { code: "Success", message: "Occurrence can be isolated at an operation boundary", occurrenceId: occurrence.occurrenceId, operationRange: occurrence.operations };
  }

  canSplitContent(contentId: string, occurrenceId?: string): ContentSplitAnalysis {
    return this.analyzeContentSplit(contentId, occurrenceId);
  }

  isolateContentOccurrence(contentId: string, occurrenceId: string): ContentSplitAnalysis {
    const analysis = this.analyzeContentSplit(contentId, occurrenceId);
    if (analysis.code !== "Success" || !analysis.operationRange) return analysis;
    const found = this.contentRef(contentId)!;
    if (found.kid.k !== "mc") return { code: "UnsupportedReference", message: "The content reference is not an MCID reference" };
    const mcid = this.allocateMCID(found.kid.pg);
    const page = this.content(found.kid.pg);
    const at = analysis.operationRange.start;
    const originalTag = this.resolveRole(this.need(found.parent.id).type) ?? this.need(found.parent.id).type;
    const ops = [...page.ops];
    ops.splice(at, 0, EMC, bdcMcid(originalTag, mcid));
    ops.splice(at + 3, 0, EMC, bdcMcid(originalTag, found.kid.mcid));
    this.setOps(found.kid.pg, ops);
    const newKid: Kid = { k: "mc", pg: found.kid.pg, mcid };
    found.parent.kids.splice(found.index + 1, 0, newKid);
    this.changedTree();
    const newId = this.childIdForKid(newKid);
    return { code: "Success", message: "Content occurrence isolated", occurrenceId, allocatedMcid: mcid, moved: newId ? [newId] : [] };
  }

  splitContent(contentId: string, occurrenceId: string): ContentSplitAnalysis {
    return this.isolateContentOccurrence(contentId, occurrenceId);
  }

  splitMultipleContent(items: Array<{ contentId: string; occurrenceId: string }>): ContentSplitAnalysis[] {
    const analyses = items.map((item) => this.analyzeContentSplit(item.contentId, item.occurrenceId));
    if (analyses.some((a) => a.code !== "Success")) return analyses;
    return items.map((item) => this.isolateContentOccurrence(item.contentId, item.occurrenceId));
  }

  analyzeTextRangeSplit(contentId: string, occurrenceId: string, start: number, end: number, acceptActual = false): TextRangeSplit {
    const base = this.analyzeContentSplit(contentId, occurrenceId);
    if (base.code !== "Success" || !base.operationRange) return base;
    const found = this.contentRef(contentId);
    if (!found || found.kid.k !== "mc") return { code: "UnsupportedReference", message: "The content reference is not an MCID reference" };
    const unit = this.scan(found.kid.pg).units.find((u) => u.start === base.operationRange!.start && u.end === base.operationRange!.end);
    const op = this.content(found.kid.pg).ops[base.operationRange.start];
    const operand = op?.op === '"' ? op.args[2] : op?.args[0];
    const strings = ["Tj", "'", '"'].includes(op?.op ?? "") && operand?.t === "str" ? [operand] : op?.op === "TJ" && operand?.t === "arr" && operand.v.every((x) => x.t === "str" || x.t === "num") ? operand.v.filter((x): x is Extract<typeof x, { t: "str" }> => x.t === "str") : [];
    if (!unit?.chars?.length || !strings.length) return { code: "RequiresContentSplit", message: "The text operator does not expose safe encoded character boundaries", requiresCharacterSplit: true };
    const length = [...unit.text].length;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > length || start >= end) return { code: "InvalidDestination", message: "The selected character range is outside the text operation" };
    const chars = unit.chars;
    const bounds = editableBounds(chars.map((c) => c.char).join(""), chars.map((c) => c.encodedStart ?? -1));
    const suggestedStart = snapToBound(start, bounds, false);
    const suggestedEnd = snapToBound(end, bounds, true);
    if (suggestedStart !== start || suggestedEnd !== end) return { code: "RequiresContentSplit", message: "The selection falls inside a ligature, combining mark, or other indivisible glyph cluster. Expand it to the nearest safe boundary.", requiresCharacterSplit: true, suggestedStart, suggestedEnd };
    const actual = [...(unit.markedContent ?? [])].reverse().find((m) => m.actualText)?.actualText || found.parent.act;
    if (!acceptActual && (start > 0 || end < length) && actual) return { code: "RequiresStructureSplit", message: "This content has replacement text. Assign the ActualText for the selected part and for the text that stays behind before splitting.", requiresActualText: true, actualText: actual, suggestedStart: start, suggestedEnd: end };
    return { code: "Success", message: "Text range can be separated", occurrenceId, operationRange: base.operationRange, start, end };
  }

  canSplitTextRange(contentId: string, occurrenceId: string, start: number, end: number): TextRangeSplit {
    return this.analyzeTextRangeSplit(contentId, occurrenceId, start, end);
  }

  splitTextRange(contentId: string, occurrenceId: string, start: number, end: number, assignment?: { selected?: string; remainder?: string }): TextRangeSplit {
    const analysis = this.analyzeTextRangeSplit(contentId, occurrenceId, start, end, assignment !== undefined);
    if (analysis.code !== "Success" || analysis.start === undefined || analysis.end === undefined || !analysis.operationRange) return analysis;
    const found = this.contentRef(contentId)!;
    if (found.kid.k !== "mc") return { code: "UnsupportedReference", message: "The content reference is not an MCID reference" };
    const page = this.content(found.kid.pg);
    const sourceOp = page.ops[analysis.operationRange.start];
    const operand = sourceOp?.op === '"' ? sourceOp.args[2] : sourceOp?.args[0];
    if (!sourceOp || !operand || (operand.t !== "str" && operand.t !== "arr")) return { code: "UnsupportedReference", message: "Text operand was not available" };
    const mcid = this.allocateMCID(found.kid.pg);
    const tag = this.resolveRole(found.parent.type) ?? found.parent.type;
    const parts: Operand[][] = [[], [], []];
    const unit = this.scan(found.kid.pg).units.find((u) => u.start === analysis.operationRange!.start && u.end === analysis.operationRange!.end)!;
    const byteStart = unit.chars![analysis.start].encodedStart!;
    const byteEnd = unit.chars![analysis.end - 1].encodedEnd!;
    let cursor = 0;
    const elements = operand.t === "str" ? [operand] : operand.v;
    for (const element of elements) {
      if (element.t === "num") { parts[cursor < byteStart ? 0 : cursor <= byteEnd ? 1 : 2].push(element); continue; }
      if (element.t !== "str") return { code: "UnsupportedReference", message: "Unsupported TJ array element" };
      for (let group = 0; group < 3; group++) {
        const lo = group === 0 ? 0 : group === 1 ? byteStart : byteEnd;
        const hi = group === 0 ? byteStart : group === 1 ? byteEnd : Infinity;
        const from = Math.max(0, lo - cursor), to = Math.min(element.b.length, hi - cursor);
        if (to > from) parts[group].push({ t: "str", b: element.b.slice(from, to), hex: element.hex });
      }
      cursor += element.b.length;
    }
    const makeShow = (items: Operand[]): Op => sourceOp.op === "TJ" ? { op: "TJ", args: [{ t: "arr", v: items }] } : { op: "Tj", args: items };
    const selectedText = assignment?.selected ? [["ActualText", utf16Operand(assignment.selected)] as [string, Operand]] : [];
    const remainderText = assignment?.remainder ? [["ActualText", utf16Operand(assignment.remainder)] as [string, Operand]] : [];
    const replacement: Op[] = [];
    if (sourceOp.op === "'") replacement.push({ op: "T*", args: [] });
    if (sourceOp.op === '"') replacement.push({ op: "Tw", args: [sourceOp.args[0]] }, { op: "Tc", args: [sourceOp.args[1]] }, { op: "T*", args: [] });
    if (parts[0].length) replacement.push(makeShow(parts[0]));
    replacement.push(EMC, bdcMcid(tag, mcid, selectedText), makeShow(parts[1]), EMC, bdcMcid(tag, found.kid.mcid, remainderText));
    if (parts[2].length) replacement.push(makeShow(parts[2]));
    const ops = [...page.ops];
    ops.splice(analysis.operationRange.start, 1, ...replacement);
    this.setOps(found.kid.pg, ops);
    const newKid: Kid = { k: "mc", pg: found.kid.pg, mcid };
    found.parent.kids.splice(found.index + 1, 0, newKid);
    this.changedTree();
    const newId = this.childIdForKid(newKid);
    return { code: "Success", message: "Selected text separated", occurrenceId, start, end, allocatedMcid: mcid, moved: newId ? [newId] : [] };
  }

  splitTextRangeAndCreateTag(contentId: string, occurrenceId: string, start: number, end: number, type: string, assignment?: { selected?: string; remainder?: string }): ContentMutationResult {
    const analysis = this.analyzeTextRangeSplit(contentId, occurrenceId, start, end);
    if (analysis.code !== "Success") return analysis;
    const found = this.contentRef(contentId)!;
    const occurrence = this.resolveContent(contentId).find((o) => o.occurrenceId === occurrenceId)!;
    const length = [...(occurrence.text ?? "")].length;
    const ordered = this.resolveOrderedChildren(found.parent.id);
    const all = ordered.flatMap((entry) => entry.child.kind === "element" ? [null] : entry.occurrences);
    const selectedIndex = all.findIndex((o) => o?.occurrenceId === occurrenceId);
    const hasOtherContent = all.length !== 1 || found.parent.kids.length !== 1;
    if (hasOtherContent && !((selectedIndex === 0 && start === 0) || (selectedIndex === all.length - 1 && end === length)))
      return { code: "RequiresStructureSplit", message: "Extracting an interior occurrence from a mixed tag requires a structure split" };
    const source = found.parent;
    const container = source.parent;
    const split = this.splitTextRange(contentId, occurrenceId, start, end, assignment);
    if (split.code !== "Success" || !split.moved?.[0]) return split;
    let trailingId: number | undefined;
    if (start > 0 && end < length) {
      const suffix = this.resolveContent(contentId).find((o) => o.text === [...(occurrence.text ?? "")].slice(end).join(""));
      if (!suffix) return { code: "AmbiguousOwnership", message: "Could not locate the remaining text" };
      const tail = this.splitTextRange(contentId, suffix.occurrenceId, 0, length - end);
      if (tail.code !== "Success" || !tail.moved?.[0]) return tail;
      const created = this.createTagFromContent(source.type, [tail.moved[0]]);
      if (created.code !== "Success" || !created.createdTagId) return created;
      trailingId = created.createdTagId;
      const trailing = this.need(trailingId);
      trailing.lang = source.lang;
      trailing.attrs = [...source.attrs];
      trailing.tableKeep = [...source.tableKeep];
      trailing.keep = source.keep.filter(([key]) => key.decodeText() !== "ID");
    }
    const isolated = this.orderedChildren(source.id).find((child) => (child.kind === "mcid" || child.kind === "mcr") && child.mcid === split.allocatedMcid);
    if (!isolated) return { code: "AmbiguousOwnership", message: "Could not locate the isolated text" };
    const created = this.createTagFromContent(type, [isolated.contentId]);
    if (created.code !== "Success" || !created.createdTagId) return created;
    const heading = created.createdTagId;
    this.detach(heading);
    if (start === 0 && (!hasOtherContent || selectedIndex === 0)) this.attach(heading, container, source.id);
    else {
      const siblings = container ? this.need(container).kids.filter((k): k is { k: "e"; id: number } => k.k === "e").map((k) => k.id) : this.s.roots;
      const before = siblings[siblings.indexOf(source.id) + 1] ?? 0;
      this.attach(heading, container, before);
      if (trailingId) { this.detach(trailingId); this.attach(trailingId, container, before); }
    }
    if (!hasOtherContent && start === 0 && end === length) { this.detach(source.id); this.dropElem(source.id); }
    if (assignment) {
      const createdElem = this.s.elems.get(heading);
      if (createdElem) { if (assignment.selected) createdElem.act = assignment.selected; else delete createdElem.act; }
      if (this.s.elems.has(source.id)) { if (assignment.remainder) source.act = assignment.remainder; else delete source.act; }
    }
    this.changedTree();
    return { ...created, message: `Created ${type} from selected text` };
  }

  splitTextRangesAndCreateTag(ranges: Array<{ contentId: string; occurrenceId: string; start: number; end: number }>, type: string, assignment?: { selected?: string; remainder?: string }): ContentMutationResult {
    if (ranges.length && ranges.some((r) => r.contentId !== ranges[0].contentId)) return this.splitReferencesAndCreateTag(ranges, type);
    if (ranges.length === 1 && (this.resolveContent(ranges[0].contentId).length <= 1 || this.contentRef(ranges[0].contentId)?.parent.kids.length !== 1)) { const r = ranges[0]; return this.splitTextRangeAndCreateTag(r.contentId, r.occurrenceId, r.start, r.end, type, assignment); }
    if (!ranges.length || ranges.some((r) => r.contentId !== ranges[0].contentId)) return { code: "RequiresStructureSplit", message: "Select consecutive operations within one content reference" };
    const contentId = ranges[0].contentId, found = this.contentRef(contentId);
    if (!found || found.parent.kids.length !== 1) return { code: "RequiresStructureSplit", message: "Multi-operation selection requires one source content reference" };
    const occurrences = this.resolveContent(contentId);
    const selected = ranges.map((r) => ({ range: r, index: occurrences.findIndex((o) => o.occurrenceId === r.occurrenceId) })).sort((a, b) => a.index - b.index);
    if (selected.some((s, i) => s.index < 0 || (i > 0 && s.index !== selected[i - 1].index + 1))) return { code: "AmbiguousOwnership", message: "Select consecutive text operations" };
    for (let i = 0; i < selected.length; i++) {
      const { range, index } = selected[i], occurrence = occurrences[index];
      const analysis = this.analyzeTextRangeSplit(contentId, range.occurrenceId, range.start, range.end);
      if (analysis.code !== "Success") return analysis;
      if ((i > 0 && range.start !== 0) || (i < selected.length - 1 && range.end !== [...(occurrence.text ?? "")].length)) return { code: "InvalidDestination", message: "The selected text operations must form a continuous range" };
    }
    const first = selected[0], last = selected[selected.length - 1];
    const atStart = first.index === 0 && first.range.start === 0;
    const atEnd = last.index === occurrences.length - 1 && last.range.end === [...(occurrences[last.index].text ?? "")].length;
    if (!atStart && !atEnd && occurrences.some((o) => o.type !== "text" || !o.operations)) return { code: "RequiresStructureSplit", message: "Interior extraction requires a text-only source reference" };
    const mcids: number[] = [];
    for (const item of [...selected].reverse()) {
      const operation = occurrences[item.index].operations!.start;
      const current = this.resolveContent(contentId).find((o) => o.operations?.start === operation);
      if (!current) return { code: "AmbiguousOwnership", message: "The selected operation changed" };
      const result = this.splitTextRange(contentId, current.occurrenceId, item.range.start, item.range.end);
      if (result.code !== "Success" || result.allocatedMcid === undefined) return result;
      mcids.unshift(result.allocatedMcid);
    }
    let trailingId: number | undefined;
    if (!atStart && !atEnd) {
      const pg = occurrences[0].page;
      const lastSelected = this.scan(pg).units.find((u) => u.mcid === mcids[mcids.length - 1]);
      if (!lastSelected) return { code: "AmbiguousOwnership", message: "Could not locate selected text" };
      const tail = this.resolveContent(contentId).filter((o) => o.operations && o.operations.start > lastSelected.start);
      const tailMcids: number[] = [];
      for (const item of [...tail].reverse()) {
        const current = this.resolveContent(contentId).find((o) => o.operations?.start === item.operations!.start);
        if (!current) return { code: "AmbiguousOwnership", message: "Could not locate trailing text" };
        const result = this.isolateContentOccurrence(contentId, current.occurrenceId);
        if (result.code !== "Success" || result.allocatedMcid === undefined) return result;
        tailMcids.unshift(result.allocatedMcid);
      }
      const tailIds = tailMcids.map((mcid) => this.orderedChildren(found.parent.id).find((child) => (child.kind === "mcid" || child.kind === "mcr") && child.mcid === mcid)?.contentId);
      if (!tailIds.length || tailIds.some((id) => !id)) return { code: "AmbiguousOwnership", message: "Could not isolate trailing text" };
      const created = this.createTagFromContent(found.parent.type, tailIds as string[]);
      if (created.code !== "Success" || !created.createdTagId) return created;
      trailingId = created.createdTagId;
      const trailing = this.need(trailingId), source = found.parent;
      trailing.lang = source.lang; trailing.attrs = [...source.attrs]; trailing.tableKeep = [...source.tableKeep];
      trailing.keep = source.keep.filter(([key]) => key.decodeText() !== "ID");
    }
    const ids = mcids.map((mcid) => this.orderedChildren(found.parent.id).find((child) => (child.kind === "mcid" || child.kind === "mcr") && child.mcid === mcid)?.contentId);
    if (ids.some((id) => !id)) return { code: "AmbiguousOwnership", message: "Could not locate isolated text" };
    const created = this.createTagFromContent(type, ids as string[]);
    if (created.code !== "Success" || !created.createdTagId) return created;
    const source = found.parent, container = source.parent, heading = created.createdTagId;
    this.detach(heading);
    if (atStart) this.attach(heading, container, source.id);
    else {
      const siblings = container ? this.need(container).kids.filter((k): k is { k: "e"; id: number } => k.k === "e").map((k) => k.id) : this.s.roots;
      const before = siblings[siblings.indexOf(source.id) + 1] ?? 0;
      this.attach(heading, container, before);
      if (trailingId) { this.detach(trailingId); this.attach(trailingId, container, before); }
    }
    if (atStart && atEnd) { this.detach(source.id); this.dropElem(source.id); }
    this.changedTree();
    return { ...created, message: `Created ${type} from selected text` };
  }

  private splitReferencesAndCreateTag(ranges: Array<{ contentId: string; occurrenceId: string; start: number; end: number }>, type: string): ContentMutationResult {
    const records = ranges.map((range) => ({ range, found: this.contentRef(range.contentId), occurrence: this.resolveContent(range.contentId).find((o) => o.occurrenceId === range.occurrenceId) }));
    if (records.some((r) => !r.found || !r.occurrence || this.resolveContent(r.range.contentId).length !== 1)) return { code: "AmbiguousOwnership", message: "Each selected reference must identify one text occurrence" };
    const source = records[0].found!.parent;
    if (records.some((r) => r.found!.parent.id !== source.id)) return this.combineSiblingTextTags(records.map((r) => ({ range: r.range, parent: r.found!.parent, kid: r.found!.kid, occurrence: r.occurrence! })), type);
    if (records.some((r) => r.found!.parent.id !== source.id || r.found!.kid.k !== "mc" || r.found!.kid.stm)) return { code: "RequiresStructureSplit", message: "Selected references must belong to the same text tag" };
    records.sort((a, b) => a.found!.index - b.found!.index);
    if (records.some((r, i) => i > 0 && r.found!.index !== records[i - 1].found!.index + 1)) return { code: "InvalidDestination", message: "Select consecutive references to preserve reading order" };
    for (const [i, record] of records.entries()) {
      const { range, occurrence } = record;
      const analysis = this.analyzeTextRangeSplit(range.contentId, range.occurrenceId, range.start, range.end);
      if (analysis.code !== "Success") return analysis;
      if (i > 0 && range.start !== 0 || i < records.length - 1 && range.end !== [...(occurrence!.text ?? "")].length) return { code: "InvalidDestination", message: "The selected ranges must be continuous" };
    }
    const originalKids = [...source.kids];
    const chosen: Kid[] = [];
    for (const record of [...records].reverse()) {
      const { range, found, occurrence } = record;
      const length = [...(occurrence!.text ?? "")].length;
      if (range.start === 0 && range.end === length) { chosen.unshift(found!.kid); continue; }
      const currentId = this.childIdForKid(found!.kid);
      const current = currentId && this.resolveContent(currentId).find((o) => o.operations?.start === occurrence!.operations?.start);
      if (!currentId || !current) return { code: "AmbiguousOwnership", message: "The content reference changed" };
      const result = this.splitTextRange(currentId, current.occurrenceId, range.start, range.end);
      if (result.code !== "Success" || result.allocatedMcid === undefined) return result;
      const isolated = source.kids.find((kid) => kid.k === "mc" && kid.pg === occurrence!.page && kid.mcid === result.allocatedMcid);
      if (!isolated) return { code: "AmbiguousOwnership", message: "Could not isolate selected text" };
      chosen.unshift(isolated);
    }
    const first = records[0], last = records[records.length - 1];
    const firstIndex = first.found!.index, lastIndex = last.found!.index;
    const before = originalKids.slice(0, firstIndex);
    const after = originalKids.slice(lastIndex + 1);
    if (first.range.start > 0) before.push(first.found!.kid);
    if (last.range.end < [...(last.occurrence!.text ?? "")].length) after.unshift(last.found!.kid);
    const container = source.parent;
    const siblingIds = container ? this.need(container).kids.filter((k): k is { k: "e"; id: number } => k.k === "e").map((k) => k.id) : this.s.roots;
    const next = siblingIds[siblingIds.indexOf(source.id) + 1] ?? 0;
    source.kids = before;
    const heading = this.newElem(type, container, next);
    heading.kids = chosen;
    if (after.length) {
      if (!before.length) source.kids = after;
      else {
        const trailing = this.newElem(source.type, container, next);
        trailing.kids = after; trailing.lang = source.lang; trailing.attrs = [...source.attrs]; trailing.tableKeep = [...source.tableKeep];
        trailing.keep = source.keep.filter(([key]) => key.decodeText() !== "ID");
      }
    }
    if (!before.length && after.length) { this.detach(heading.id); this.attach(heading.id, container, source.id); }
    if (!before.length && !after.length) { this.detach(source.id); this.dropElem(source.id); }
    this.changedTree();
    return { code: "Success", message: `Created ${type} from selected content`, createdTagId: heading.id };
  }

  private combineSiblingTextTags(records: Array<{ range: { contentId: string; occurrenceId: string; start: number; end: number }; parent: SElem; kid: Kid; occurrence: ResolvedContentOccurrence }>, type: string): ContentMutationResult {
    const parents = [...new Map(records.map((r) => [r.parent.id, r.parent])).values()];
    const container = parents[0].parent;
    if (parents.some((p) => p.parent !== container || p.kids.some((k) => k.k !== "mc" || !!k.stm))) return { code: "RequiresStructureSplit", message: "Selected tags must be simple siblings" };
    if (parents.some((p) => p.alt || p.act || p.ttl || p.e || p.lang !== parents[0].lang || p.attrs.length || p.keep.length)) return { code: "RequiresStructureSplit", message: "Selected tags have structure properties that require separate handling" };
    const siblings = container ? this.need(container).kids.filter((k): k is { k: "e"; id: number } => k.k === "e").map((k) => k.id) : this.s.roots;
    parents.sort((a, b) => siblings.indexOf(a.id) - siblings.indexOf(b.id));
    if (parents.some((p, i) => siblings.indexOf(p.id) < 0 || i > 0 && siblings.indexOf(p.id) !== siblings.indexOf(parents[i - 1].id) + 1)) return { code: "InvalidDestination", message: "Selected tags must be consecutive to preserve reading order" };
    for (const p of parents) {
      const selected = records.filter((r) => r.parent.id === p.id);
      if (selected.length !== p.kids.length || p.kids.some((kid) => !selected.some((r) => r.kid === kid))) return { code: "RequiresStructureSplit", message: "Partial selection across tags requires a structure split" };
      if (selected.some((r) => r.range.start !== 0 || r.range.end !== [...(r.occurrence.text ?? "")].length)) return { code: "RequiresStructureSplit", message: "Partial selection across tags requires a structure split" };
    }
    const heading = this.newElem(type, container, parents[0].id);
    heading.lang = parents[0].lang;
    for (const parent of parents) { heading.kids.push(...parent.kids); parent.kids = []; this.detach(parent.id); this.dropElem(parent.id); }
    this.changedTree();
    return { code: "Success", message: `Created ${type} from selected tags`, createdTagId: heading.id };
  }

  private contentRef(contentId: string): { parent: SElem; index: number; kid: Kid; child: OrderedStructureChild } | null {
    for (const parent of this.s.elems.values()) {
      const ordered = this.orderedChildren(parent.id);
      const index = ordered.findIndex((child) => child.kind !== "element" && child.contentId === contentId);
      if (index >= 0) return { parent, index, kid: parent.kids[index], child: ordered[index] };
    }
    return null;
  }

  private sameContentKid(a: Kid, b: Kid): boolean {
    if (a.k !== b.k) return false;
    if (a.k === "mc" && b.k === "mc") return a.pg === b.pg && a.mcid === b.mcid && (a.stm ? refKey(a.stm) : "") === (b.stm ? refKey(b.stm) : "");
    return a.k === "obj" && b.k === "obj" && refKey(a.ref) === refKey(b.ref);
  }

  private childIdForKid(kid: Kid): string | undefined {
    for (const e of this.s.elems.values()) {
      const ordered = this.orderedChildren(e.id);
      const index = e.kids.findIndex((candidate) => this.sameContentKid(candidate, kid));
      if (index >= 0 && ordered[index]?.kind !== "element") return ordered[index].contentId;
    }
    return undefined;
  }

  private validateContentReference(contentId: string) {
    const found = this.contentRef(contentId);
    if (!found) return { code: "UnsupportedReference" as const, message: `Content reference ${contentId} was not found` };
    if (found.child.kind === "objr") return { found };
    const occurrences = this.resolveContent(contentId);
    if (occurrences.some((o) => o.capabilities.sharedXObject)) return { code: "SharedObjectRestriction" as const, message: "Shared Form XObject content cannot be reassigned without splitting" };
    if (occurrences.length > 1) return { code: "RequiresContentSplit" as const, message: "The selected reference resolves to multiple drawing occurrences; content splitting is required" };
    return { found };
  }

  canMoveContent(contentId: string, destination: ContentInsertion): ContentMutationResult {
    const checked = this.validateContentReference(contentId);
    if ("code" in checked && checked.code !== undefined) return { code: checked.code, message: checked.message };
    if (!this.s.elems.has(destination.parentId)) return { code: "InvalidDestination", message: "Destination tag was not found" };
    if (destination.index !== undefined && (destination.index < 0 || destination.index > this.need(destination.parentId).kids.length)) return { code: "InvalidDestination", message: "Destination index is outside the mixed child sequence" };
    if (checked.found.parent.id === destination.parentId && (destination.index === undefined || destination.index === checked.found.index || destination.index === checked.found.index + 1)) return { code: "NoChange", message: "Content is already at the requested position" };
    return { code: "Success", message: "Content reference can be moved" };
  }

  moveContent(contentId: string, destination: ContentInsertion): ContentMutationResult {
    return this.moveMultipleContent([contentId], destination);
  }

  moveMultipleContent(contentIds: string[], destination: ContentInsertion): ContentMutationResult {
    if (!contentIds.length) return { code: "NoChange", message: "No content references were selected" };
    const refs = contentIds.map((id) => this.validateContentReference(id));
    const failure = refs.find((r) => "code" in r);
    if (failure && "code" in failure && failure.code !== undefined) return { code: failure.code, message: failure.message };
    const dest = this.s.elems.get(destination.parentId);
    if (!dest) return { code: "InvalidDestination", message: "Destination tag was not found" };
    const records = refs.map((r, i) => ({ ...(r as { found: { parent: SElem; index: number; kid: Kid; child: OrderedStructureChild } }).found, oldId: contentIds[i] }));
    const unique = new Set(records.map((r) => `${r.parent.id}:${r.index}`));
    if (unique.size !== records.length) return { code: "AmbiguousOwnership", message: "The selection contains duplicate content references" };
    const targetIndex = destination.beforeElementId !== undefined ? dest.kids.findIndex((kid) => kid.k === "e" && kid.id === destination.beforeElementId) : destination.beforeContentId ? dest.kids.findIndex((_k, i) => this.orderedChildren(dest.id)[i]?.contentId === destination.beforeContentId) : destination.index ?? dest.kids.length;
    if ((destination.beforeContentId || destination.beforeElementId !== undefined) && targetIndex < 0) return { code: "InvalidDestination", message: "Insertion reference was not found in the destination" };
    const insertAt = Math.max(0, Math.min(dest.kids.length, targetIndex));
    const removedBefore = records.filter((r) => r.parent.id === dest.id && r.index < insertAt).length;
    for (const r of [...records].sort((a, b) => b.index - a.index)) r.parent.kids.splice(r.index, 1);
    let at = insertAt - removedBefore;
    if (dest.kids === records[0].parent.kids && at < 0) at = 0;
    for (const r of records.sort((a, b) => a.index - b.index)) dest.kids.splice(at++, 0, r.kid);
    this.changedTree();
    const remap: Record<string, string> = {};
    for (const record of records) {
      const now = this.childIdForKid(record.kid);
      if (now) remap[record.oldId] = now;
    }
    return { code: "Success", message: "Content references moved", moved: contentIds, remap };
  }

  reorderContent(contentIds: string[], destination: ContentInsertion): ContentMutationResult {
    return this.moveMultipleContent(contentIds, destination);
  }

  createTagFromContent(type: string, contentIds: string[]): ContentMutationResult {
    if (!contentIds.length) return { code: "NoChange", message: "No content references were selected" };
    const refs = contentIds.map((id) => this.validateContentReference(id));
    const failure = refs.find((r) => "code" in r);
    if (failure && "code" in failure && failure.code !== undefined) return { code: failure.code, message: failure.message };
    const records = refs.map((r) => (r as { found: { parent: SElem; index: number; kid: Kid } }).found);
    const parent = records[0].parent;
    if (records.some((r) => r.parent.id !== parent.id)) return { code: "RequiresStructureSplit", message: "Selected content belongs to different structure parents" };
    const at = Math.min(...records.map((r) => r.index));
    for (const r of [...records].sort((a, b) => b.index - a.index)) parent.kids.splice(r.index, 1);
    const e = this.newElem(type, 0, 0);
    this.detach(e.id);
    e.parent = parent.id;
    e.kids.push(...records.sort((a, b) => a.index - b.index).map((r) => r.kid));
    parent.kids.splice(Math.min(at, parent.kids.length), 0, { k: "e", id: e.id });
    this.changedTree();
    return { code: "Success", message: `Created ${type} from content`, createdTagId: e.id, moved: contentIds };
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
    const e: SElem = { id: this.s.nextId++, type, parent, kids: [], keep: [], attrs: [], tableKeep: [], listKeep: [] };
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
      case "ListNumbering": e.listNumbering = value || undefined; break;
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

  /** Removes the tag and every nested tag. Page content stays and becomes untagged. */
  remove(id: number) {
    this.need(id);
    this.detach(id);
    this.dropElem(id);
    this.changedTree();
  }

  /** Drops structure references so the marked content shows up as untagged. */
  releaseContent(specs: Array<{ parentId: number; page: number; mcid: number }>) {
    for (const spec of specs) {
      const e = this.s.elems.get(spec.parentId);
      if (!e) continue;
      e.kids = e.kids.filter((k) => !(k.k === "mc" && !k.stm && k.pg === spec.page && k.mcid === spec.mcid));
    }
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
    this.resolvedContent.clear();
    this.formCounts = null;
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

  artifacts(pg: number): ContentItem[] {
    return this.scan(pg).units.filter((unit) => unit.artifact).map((unit) => ({ path: [0, unit.start, unit.end], kind: unit.kind === "inline" ? "image" : unit.kind, bbox: [...unit.bbox] as BBox, text: unit.text.trim() }));
  }

  artifactReferences(contentIds: string[], subtype: string): ContentMutationResult {
    const found = contentIds.map((id) => ({ id, ref: this.contentRef(id) }));
    if (found.some((item) => !item.ref || item.ref.kid.k !== "mc" || !!item.ref.kid.stm)) return { code: "SharedObjectRestriction", message: "Only page marked-content references can become artifacts directly" };
    const byPage = new Map<number, number[]>();
    for (const item of found) { const kid = item.ref!.kid as Extract<Kid, { k: "mc" }>; byPage.set(kid.pg, [...(byPage.get(kid.pg) ?? []), kid.mcid]); }
    for (const [pg, mcids] of byPage) { const scan = this.scan(pg), ops = [...this.content(pg).ops]; for (const mcid of mcids) for (const at of scan.mcids.get(mcid)?.ops ?? []) ops[at] = artifactOp(subtype); this.setOps(pg, ops); }
    for (const item of [...found].sort((a, b) => b.ref!.index - a.ref!.index)) item.ref!.parent.kids.splice(item.ref!.index, 1);
    this.changedTree();
    return { code: "Success", message: `${contentIds.length} content reference${contentIds.length === 1 ? "" : "s"} marked as artifact`, moved: contentIds };
  }

  isolateFormInvocation(pg: number, operation: number): ContentMutationResult {
    const page = this.pages[pg], content = this.content(pg), op = content.ops[operation];
    if (!page || op?.op !== "Do" || op.args[0]?.t !== "name") return { code: "UnsupportedReference", message: "The selected occurrence is not a page Form invocation" };
    const resources = page.resources;
    const xobjects = resources ? asDict(this.ctx, resources.get(N("XObject"))) : undefined;
    const source = xobjects?.get(N(op.args[0].v));
    const sourceRef = source instanceof PDFRef ? source : undefined;
    const raw = sourceRef ? this.ctx.lookup(sourceRef) : source;
    if (!(raw instanceof PDFRawStream) || nameOf(this.ctx, raw.dict.get(N("Subtype"))) !== "Form") return { code: "UnsupportedReference", message: "The selected XObject is not an editable Form stream" };
    const data = streamData(this.ctx, raw);
    if (!data) return { code: "UnsupportedReference", message: "The Form stream could not be decoded safely" };
    const streamEntries: Record<string, PDFObject> = {};
    for (const [key, value] of raw.dict.entries()) if (!["Length", "Filter", "DecodeParms", "StructParents"].includes(key.decodeText())) streamEntries[key.decodeText()] = value;
    const formResources = asDict(this.ctx, raw.dict.get(N("Resources")));
    if (formResources) {
      const resourceEntries: Record<string, PDFObject> = {};
      for (const [key, value] of formResources.entries()) resourceEntries[key.decodeText()] = value;
      streamEntries.Resources = this.ctx.register(this.ctx.obj(resourceEntries));
    }
    const cloneRef = this.ctx.register(this.ctx.stream(data, streamEntries));
    const xEntries: Record<string, PDFObject> = {};
    for (const [key, value] of xobjects!.entries()) xEntries[key.decodeText()] = value;
    let resourceName = `${op.args[0].v}_CommonPDF`;
    for (let suffix = 2; xEntries[resourceName]; suffix++) resourceName = `${op.args[0].v}_CommonPDF${suffix}`;
    xEntries[resourceName] = cloneRef;
    const resourceEntries: Record<string, PDFObject> = {};
    for (const [key, value] of resources!.entries()) resourceEntries[key.decodeText()] = key.decodeText() === "XObject" ? this.ctx.obj(xEntries) : value;
    const independent = this.ctx.obj(resourceEntries);
    page.node.set(N("Resources"), independent);
    page.resources = independent;
    this.s.pageResources.set(pg, { direct: independent, effective: independent });
    const ops = [...content.ops]; ops[operation] = { op: "Do", args: [{ t: "name", v: resourceName }] };
    this.setOps(pg, ops);
    return { code: "Success", message: "This placement now uses its own copy. Other placements are unchanged.", moved: [cloneRef.toString()] };
  }

  private artifactMarker(page: number, at: number): { emc: number } | ContentMutationResult {
    const ops = this.content(page).ops;
    const marker = ops[at];
    if (!marker || !((marker.op === "BMC" || marker.op === "BDC") && marker.args[0]?.t === "name" && marker.args[0].v === "Artifact"))
      return { code: "UnsupportedReference", message: "The selected content is not an artifact marker that can be edited on this page" };
    let depth = 0;
    for (let i = at; i < ops.length; i++) {
      if (ops[i].op === "BMC" || ops[i].op === "BDC") depth++;
      else if (ops[i].op === "EMC" && --depth === 0) return { emc: i };
    }
    return { code: "UnsupportedReference", message: "The artifact marked-content sequence is not balanced" };
  }

  reclassifyArtifact(page: number, at: number, subtype: string): ContentMutationResult {
    const marker = this.artifactMarker(page, at);
    if (!("emc" in marker)) return marker;
    const ops = [...this.content(page).ops];
    ops[at] = artifactOp(subtype);
    this.setOps(page, ops);
    return { code: "Success", message: subtype && subtype !== "Artifact" ? `Artifact classification changed to ${subtype}` : "Artifact classification changed" };
  }

  /** Removes an artifact wrapper and leaves its drawing instructions as untagged content. */
  untagArtifact(page: number, at: number): ContentMutationResult {
    const marker = this.artifactMarker(page, at);
    if (!("emc" in marker)) return marker;
    const ops = [...this.content(page).ops];
    ops.splice(marker.emc, 1);
    ops.splice(at, 1);
    this.setOps(page, ops);
    return { code: "Success", message: "Artifact returned to untagged content" };
  }

  tagArtifact(page: number, at: number, type: string, parent: number): ContentMutationResult {
    const marker = this.artifactMarker(page, at);
    if (!("emc" in marker)) return marker;
    if (parent && !this.s.elems.has(parent)) return { code: "InvalidDestination", message: "The destination tag no longer exists" };
    const mcid = this.allocateMCID(page);
    const role = this.resolveRole(type) ?? type;
    const ops = [...this.content(page).ops];
    ops[at] = bdcMcid(role, mcid);
    this.setOps(page, ops);
    if (!this.s.hasTree) this.initTree();
    const container = parent || this.s.roots[0] || 0;
    const created = this.newElem(type, container, 0);
    created.kids.push({ k: "mc", pg: page, mcid });
    created.pg = page;
    this.changedTree();
    return { code: "Success", message: `${type} created from artifact content`, createdTagId: created.id };
  }

  addBookmark(title: string, page: number, id = 0): ContentMutationResult {
    const items = this.s.meta.bookmarks ? this.s.meta.bookmarks.map((item) => ({ ...item })) : this.readOutlines();
    items.push({ id, level: 1, title: title.trim() || "Bookmark", pg: page });
    this.s.meta.bookmarks = items;
    return { code: "Success", message: "Bookmark created", createdTagId: items.length };
  }

  private readOutlines(): BookmarkItem[] {
    const out: BookmarkItem[] = [];
    const outlines = asDict(this.ctx, this.doc.catalog.get(N("Outlines")));
    const seen = new Set<string>();
    const walk = (node: PDFObject | undefined, level: number) => {
      let cur = node;
      while (cur instanceof PDFRef && !seen.has(refKey(cur)) && out.length < 100000) {
        seen.add(refKey(cur));
        const dict = asDict(this.ctx, cur);
        if (!dict) break;
        out.push({ id: 0, level, title: textOf(this.ctx, dict.get(N("Title"))) || "Bookmark", pg: this.outlinePage(dict.get(N("Dest"))) });
        walk(dict.get(N("First")), level + 1);
        cur = dict.get(N("Next"));
      }
    };
    walk(outlines?.get(N("First")), 1);
    return out;
  }

  private outlinePage(dest: PDFObject | undefined): number {
    const value = dest instanceof PDFRef ? this.ctx.lookup(dest) : dest;
    const page = value instanceof PDFArray ? value.get(0) : value instanceof PDFRef ? value : undefined;
    const ref = page instanceof PDFRef ? page : undefined;
    if (!ref) return 0;
    return Math.max(0, this.pages.findIndex((item) => refKey(item.ref) === refKey(ref)));
  }

  emptyTagIds(ids?: number[]): number[] {
    const candidates = ids ? ids.map((id) => this.s.elems.get(id)).filter((e): e is SElem => !!e) : [...this.s.elems.values()];
    return candidates.filter((e) => e.type !== "Document" && e.kids.length === 0 && !e.alt && !e.act && !e.ttl && !e.lang && !e.e && !e.summary && !e.attrs.length && !e.keep.length && !e.tableKeep.length).map((e) => e.id);
  }

  removeEmptyTags(ids?: number[]): number[] {
    const removed: number[] = [];
    for (;;) {
      const empty = this.emptyTagIds(ids).filter((id) => this.s.elems.has(id));
      if (!empty.length) break;
      for (const id of empty) { this.detach(id); this.s.elems.delete(id); removed.push(id); }
      if (ids) break;
    }
    if (removed.length) this.changedTree();
    return removed;
  }

  /** Smallest eligible painted content candidates under a page point. */
  hitContent(pg: number, x: number, y: number) {
    const out: Array<{ page: number; bbox: BBox; type: string; owner?: number; status: "tagged" | "untagged" | "artifact"; text?: string; start: number; artifactAt?: number; artifactClass?: string }> = [];
    for (const u of this.scan(pg).units) {
      if (x < u.bbox[0] - 1 || x > u.bbox[2] + 1 || y < u.bbox[1] - 1 || y > u.bbox[3] + 1) continue;
      const owner = u.artifact ? undefined : this.unitOwner(pg, u);
      out.push({ page: pg, bbox: u.bbox, type: u.kind === "inline" ? "image" : u.kind, owner, status: u.artifact ? "artifact" as const : owner ? "tagged" as const : "untagged" as const, text: u.text || undefined, start: u.start, artifactAt: u.artifactAt, artifactClass: u.artifactClass });
    }
    return out.sort((a, b) => {
      const aa = Math.max(1, (a.bbox[2] - a.bbox[0]) * (a.bbox[3] - a.bbox[1]));
      const bb = Math.max(1, (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]));
      return aa - bb || b.start - a.start;
    });
  }

  hitContentRect(pg: number, x0: number, y0: number, x1: number, y1: number) {
    return this.scan(pg).units
      .filter((u) => u.bbox[2] >= x0 && u.bbox[0] <= x1 && u.bbox[3] >= y0 && u.bbox[1] <= y1)
      .map((u) => {
        const owner = u.artifact ? undefined : this.unitOwner(pg, u);
        return { page: pg, bbox: u.bbox, type: u.kind === "inline" ? "image" : u.kind, owner, status: u.artifact ? "artifact" as const : owner ? "tagged" as const : "untagged" as const, text: u.text || undefined, start: u.start, artifactAt: u.artifactAt, artifactClass: u.artifactClass };
      });
  }

  textAtRect(pg: number, x0: number, y0: number, x1: number, y1: number) {
    const out: Array<{ page: number; bbox: BBox; text: string; owner?: number; status: "tagged" | "untagged" | "artifact"; start: number; charStart: number; charEnd: number; contentId?: string; occurrenceId?: string; mcid?: number; pageRef?: string; operation?: number; operandStart?: number; operandEnd?: number; operandElement?: number; artifactAt?: number; artifactClass?: string }> = [];
    for (const u of this.scan(pg).units) {
      if (u.kind !== "text" || !u.chars?.length) continue;
      const chars = u.chars.filter((c) => c.bbox[2] >= x0 && c.bbox[0] <= x1 && c.bbox[3] >= y0 && c.bbox[1] <= y1);
      if (!chars.length) continue;
      const owner = u.artifact ? undefined : this.unitOwner(pg, u);
      const matches = owner === undefined ? [] : this.resolveOrderedChildren(owner).flatMap((x) => x.occurrences).filter((x) => x.page === pg && x.operations?.start === u.start && x.operations?.end === u.end && x.mcid === u.mcid && !x.streamRef);
      const match = matches.length === 1 ? matches[0] : undefined;
      for (const c of chars) out.push({ page: pg, bbox: c.bbox, text: c.char, owner, status: u.artifact ? "artifact" as const : owner ? "tagged" as const : "untagged" as const, start: u.start, charStart: c.index, charEnd: c.index + 1, contentId: match?.contentId, occurrenceId: match?.occurrenceId, mcid: u.mcid, pageRef: this.pages[pg].ref.toString(), operation: u.start, operandStart: c.byteStart, operandEnd: c.byteEnd, operandElement: c.element, artifactAt: u.artifactAt, artifactClass: u.artifactClass });
    }
    return out;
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
      author: m.author,
      subject: m.subject,
      keywords: m.keywords,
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

  setMeta(patch: { title?: string; author?: string; subject?: string; keywords?: string; lang?: string; displayDocTitle?: boolean; marked?: boolean; pdfua?: string; fixTabs?: boolean }) {
    const m = this.s.meta;
    if (typeof patch.title === "string") {
      m.title = patch.title;
      m.titleChanged = true;
    }
    if (typeof patch.author === "string") {
      m.author = patch.author;
      m.titleChanged = true;
    }
    if (typeof patch.subject === "string") {
      m.subject = patch.subject;
      m.titleChanged = true;
    }
    if (typeof patch.keywords === "string") {
      m.keywords = patch.keywords;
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
            kids.push(k.mcr || k.pg !== pg ? ctx.obj({ Type: "MCR", Pg: this.pages[k.pg].ref, MCID: k.mcid }) : PDFNumber.of(k.mcid));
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
      if (e.listNumbering || e.listKeep.length) {
        const l = ctx.obj({ O: "List" }) as PDFDict;
        for (const [k, v] of e.listKeep) l.set(k, v);
        if (e.listNumbering) l.set(N("ListNumbering"), N(e.listNumbering));
        attrs.push(l);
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
      let key = stmKeys.get(skey);
      if (key === undefined) {
        key = alloc();
        const [objectNumber, generation] = skey.split(" ").map(Number);
        const stream = look(ctx, PDFRef.of(objectNumber, generation || 0));
        const dict = (stream as { dict?: PDFDict } | undefined)?.dict;
        dict?.set(N("StructParents"), PDFNumber.of(key));
        stmKeys.set(skey, key);
      }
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
      const setInfo = (key: string, value: string) => {
        if (value) info.set(N(key), pdfText(value));
        else info.delete(N(key));
      };
      setInfo("Title", m.title);
      setInfo("Author", m.author);
      setInfo("Subject", m.subject);
      setInfo("Keywords", m.keywords);
      const date = xmpDate();
      const fields = { title: m.title, author: m.author, subject: m.subject, keywords: m.keywords, pdfua: m.pdfua };
      const old = this.metadataXml();
      const xml = old && /<rdf:RDF/.test(old) ? updateXmp(old, fields, date) : newXmp(fields, date);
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

/** A caret is safe only where both the Unicode grapheme and the encoded glyph allow a break. */
function editableBounds(text: string, encodedStart: number[]): Array<{ start: number; end: number }> {
  const Segmenter = (Intl as unknown as { Segmenter?: new (locales: undefined, options: { granularity: "grapheme" }) => { segment(input: string): Iterable<{ index: number; segment: string }> } }).Segmenter;
  const graphemes = Segmenter
    ? [...new Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((part) => ({ start: part.index, end: part.index + part.segment.length }))
    : [...text].map((_, index) => ({ start: index, end: index + 1 }));
  const glyphs: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < encodedStart.length; ) {
    let j = i + 1;
    while (j < encodedStart.length && encodedStart[j] === encodedStart[i]) j++;
    glyphs.push({ start: i, end: j });
    i = j;
  }
  const graphemePoints = new Set<number>([0, text.length]);
  const glyphPoints = new Set<number>([0, text.length]);
  for (const bound of graphemes) { graphemePoints.add(bound.start); graphemePoints.add(bound.end); }
  for (const bound of glyphs) { glyphPoints.add(bound.start); glyphPoints.add(bound.end); }
  const safe = [...graphemePoints].filter((point) => glyphPoints.has(point)).sort((a, b) => a - b);
  const bounds: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < safe.length - 1; i++) bounds.push({ start: safe[i], end: safe[i + 1] });
  return bounds.length ? bounds : [{ start: 0, end: text.length }];
}

function snapToBound(index: number, bounds: Array<{ start: number; end: number }>, towardEnd: boolean): number {
  if (bounds.some((bound) => bound.start === index || bound.end === index)) return index;
  const hit = bounds.find((bound) => index > bound.start && index < bound.end);
  if (!hit) return index;
  return towardEnd ? hit.end : hit.start;
}
