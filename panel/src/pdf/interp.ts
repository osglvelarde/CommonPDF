import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream, type PDFContext, type PDFObject } from "pdf-lib";
import { artifactClass, dictGet, parseContent, type Op, type Operand } from "./content";
import { loadFont, type FontModel } from "./fonts";

export type Matrix = [number, number, number, number, number, number];
export type BBox = [number, number, number, number];

export type UnitKind = "text" | "path" | "image" | "form" | "shading" | "inline";

/** One painting operation (or a path and its paint operator) on a page. */
export interface Unit {
  start: number;
  end: number;
  kind: UnitKind;
  /** User space, x0 y0 x1 y1. */
  bbox: BBox;
  /** MCID of the innermost marked-content sequence that has one. */
  mcid?: number;
  artifact: boolean;
  text: string;
  /** Font size in user space (text only). */
  fs: number;
  /** Index of the enclosing text object, -1 outside BT/ET. */
  bt: number;
  /** MCIDs found inside a form XObject painted by this unit. */
  inner?: number[];
  /** Form XObject whose content is untagged inside (no MCIDs, not an artifact). */
  innerUntagged?: boolean;
  chars?: Array<{ char: string; index: number; bbox: BBox; element?: number; byteStart?: number; byteEnd?: number; encodedStart?: number; encodedEnd?: number; code?: number; cid?: number; glyphId?: number; cluster?: number; advance?: number }>;
  textSource?: { operator: string; source?: [number, number]; font: string; encoding: string; vertical: boolean; matrix: Matrix; fontSize: number; charSpacing: number; wordSpacing: number; horizontalScale: number; rise: number; elements: Array<{ index: number; source?: [number, number]; bytes?: Uint8Array; adjustment?: number }> };
  markedContent?: Array<{ tag: string; mcid?: number; artifact: boolean; actualText?: string; alt?: string; classification?: string }>;
  /** Page-stream index of the artifact marker that owns this unit, when it can be edited there. */
  artifactAt?: number;
  artifactClass?: string;
  objectRef?: string;
  invocation?: string;
  shared?: boolean;
  /** The source show string is one byte per decoded code. */
  singleByte?: boolean;
}

export interface McInfo {
  /** Indexes of the BDC operators that carry this MCID (more than one in malformed files). */
  ops: number[];
  tag: string;
}

export interface PageScan {
  units: Unit[];
  /** MCID -> its BDC operator. */
  mcids: Map<number, McInfo>;
  maxMcid: number;
}

const ID: Matrix = [1, 0, 0, 1, 0, 0];

export function mul(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

export function rectBox(m: Matrix, x0: number, y0: number, x1: number, y1: number): BBox {
  const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  return [
    Math.min(...pts.map((p) => p[0])),
    Math.min(...pts.map((p) => p[1])),
    Math.max(...pts.map((p) => p[0])),
    Math.max(...pts.map((p) => p[1])),
  ];
}

export function union(a: BBox | null, b: BBox): BBox {
  if (!a) return [...b] as BBox;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

const n = (o: Operand | undefined, d = 0) => (o && o.t === "num" ? o.v : d);

function lookup(ctx: PDFContext, o: PDFObject | undefined): PDFObject | undefined {
  return o instanceof PDFRef ? ctx.lookup(o) : o;
}

function dict(ctx: PDFContext, o: PDFObject | undefined): PDFDict | undefined {
  const v = lookup(ctx, o);
  return v instanceof PDFDict ? v : undefined;
}

export function streamData(ctx: PDFContext, o: PDFObject | undefined): Uint8Array | null {
  const s = lookup(ctx, o);
  if (s instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(s).decode();
    } catch {
      return null;
    }
  }
  const any = s as { getUnencodedContents?: () => Uint8Array } | undefined;
  return any?.getUnencodedContents ? any.getUnencodedContents() : null;
}

function matrixOf(ctx: PDFContext, o: PDFObject | undefined): Matrix {
  const a = lookup(ctx, o);
  if (!(a instanceof PDFArray) || a.size() < 6) return ID;
  const v = a.asArray().map((x) => {
    const y = lookup(ctx, x);
    return y instanceof PDFNumber ? y.asNumber() : 0;
  });
  return v.slice(0, 6) as Matrix;
}

export interface ScanContext {
  ctx: PDFContext;
  fonts: Map<string, FontModel>;
  forms: Map<string, FormSummary>;
}

interface FormSummary {
  /** Union of painted content, in form space. */
  bbox: BBox | null;
  text: string;
  fs: number;
  mcids: number[];
  untagged: boolean;
  occurrences: number;
  units: Unit[];
}

function bytesText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) { let out = ""; for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] * 256 + bytes[i + 1]); return out; }
  return String.fromCharCode(...bytes);
}

function propertyText(operand: Operand | undefined, key: string): string | undefined {
  if (operand?.t === "dict") { const value = dictGet(operand, key); return value?.t === "str" ? bytesText(value.b) : undefined; }
  if (operand?.t !== "name") return undefined;
  return undefined;
}

function pdfText(value: PDFObject | undefined): string | undefined {
  return value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : undefined;
}

interface GState {
  ctm: Matrix;
  font: FontModel | null;
  fs: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  rise: number;
}

function fontFor(sc: ScanContext, resources: PDFDict | undefined, name: string): FontModel {
  const fonts = dict(sc.ctx, resources?.get(PDFName.of("Font")));
  const raw = fonts?.get(PDFName.of(name));
  const key = raw instanceof PDFRef ? raw.toString() : `${name}@${resources ? sc.ctx.getObjectRef(resources)?.toString() ?? "inline" : "none"}`;
  let f = sc.fonts.get(key);
  if (!f) {
    f = loadFont(sc.ctx, raw);
    sc.fonts.set(key, f);
  }
  return f;
}

/**
 * Walks the operators of a page (or form) and records every painting operation
 * with its bounding box, marked-content id and artifact state.
 */
export function scanOps(ops: Op[], resources: PDFDict | undefined, sc: ScanContext, base: Matrix = ID, depth = 0): PageScan {
  const units: Unit[] = [];
  const mcids = new Map<number, McInfo>();
  let maxMcid = -1;
  const stack: GState[] = [];
  let gs: GState = { ctm: base, font: null, fs: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 };
  let tm: Matrix = ID;
  let tlm: Matrix = ID;
  let bt = -1;
  let btCount = 0;
  const mc: Array<{ tag: string; mcid?: number; artifact: boolean; actualText?: string; alt?: string; classification?: string; at: number }> = [];
  let pathStart = -1;
  let pathBox: BBox | null = null;
  let cx = 0;
  let cy = 0;
  const xobjects = dict(sc.ctx, resources?.get(PDFName.of("XObject")));
  const properties = dict(sc.ctx, resources?.get(PDFName.of("Properties")));

  const current = () => {
    let mcid: number | undefined;
    let artifact = false;
    let artifactAt: number | undefined;
    let artifactName: string | undefined;
    for (let k = mc.length - 1; k >= 0; k--) {
      if (mcid === undefined && mc[k].mcid !== undefined) mcid = mc[k].mcid;
      if (mc[k].artifact) {
        artifact = true;
        if (artifactAt === undefined) { artifactAt = mc[k].at; artifactName = mc[k].classification; }
      }
    }
    return { mcid, artifact, artifactAt: depth === 0 ? artifactAt : undefined, artifactClass: artifactName, markedContent: mc.map(({ at: _at, ...x }) => x) };
  };

  const point = (x: number, y: number) => {
    const [px, py] = apply(gs.ctm, x, y);
    pathBox = union(pathBox, [px, py, px, py]);
    cx = x;
    cy = y;
  };

  const show = (i: number, parts: Array<Uint8Array | number>) => {
    const font = gs.font;
    let adv = 0;
    let encoded = 0;
    let text = "";
    const asc = ((font?.ascent ?? 800) / 1000) * gs.fs + gs.rise;
    const desc = ((font?.descent ?? -200) / 1000) * gs.fs + gs.rise;
    const m = mul(tm, gs.ctm);
    const chars: NonNullable<Unit["chars"]> = [];
    const sourceElements = ops[i].op === "TJ" && ops[i].args[0]?.t === "arr" ? ops[i].args[0].v : ops[i].args.filter((a) => a.t === "str");
    for (const [element, p] of parts.entries()) {
      if (typeof p === "number") {
        const d = (-p / 1000) * gs.fs * gs.th;
        adv += d;
        continue;
      }
      const glyphs = font ? font.glyphs(p) : Array.from(p, (code, byteStart) => ({ code, cid: code, glyphId: undefined as number | undefined, unicode: String.fromCharCode(code), byteStart, byteEnd: byteStart + 1, width: 500 }));
      for (const [cluster, glyph] of glyphs.entries()) {
        const c = glyph.code, w = glyph.width;
        const ws = font?.singleByte && c === 32 ? gs.tw : 0;
        const vertical = !!font?.vertical;
        const advance = vertical ? ((font?.vwidth?.(glyph.cid) ?? w) / 1000) * gs.fs : ((w / 1000) * gs.fs + gs.tc + ws) * gs.th;
        const box = vertical
          ? rectBox(m, -gs.fs / 2, Math.min(adv, adv - advance), gs.fs / 2, Math.max(adv, adv - advance))
          : rectBox(m, Math.min(adv, adv + advance), Math.min(desc, asc), Math.max(adv, adv + advance), Math.max(desc, asc));
        for (const char of glyph.unicode) { chars.push({ char, index: chars.length, bbox: box, element, byteStart: glyph.byteStart, byteEnd: glyph.byteEnd, encodedStart: encoded + glyph.byteStart, encodedEnd: encoded + glyph.byteEnd, code: glyph.code, cid: glyph.cid, glyphId: glyph.glyphId, cluster, advance }); text += char; }
        adv += advance;
      }
      encoded += p.length;
    }
    const vertical = !!font?.vertical;
    const bbox = vertical ? rectBox(m, -gs.fs / 2, Math.min(0, -adv), gs.fs / 2, Math.max(0, -adv)) : rectBox(m, Math.min(0, adv), Math.min(desc, asc), Math.max(0, adv), Math.max(desc, asc));
    const size = Math.abs(gs.fs) * Math.hypot(vertical ? m[0] : m[2], vertical ? m[1] : m[3]);
    const owner = current();
    units.push({ start: i, end: i, kind: "text", bbox, mcid: owner.mcid, artifact: owner.artifact, artifactAt: owner.artifactAt, artifactClass: owner.artifactClass, markedContent: owner.markedContent, text, fs: Math.round(size * 10) / 10, bt, chars, singleByte: !!font?.singleByte, textSource: { operator: ops[i].op, source: ops[i].src, font: font?.name ?? "", encoding: font?.encoding ?? "Unknown", vertical, matrix: [...m], fontSize: gs.fs, charSpacing: gs.tc, wordSpacing: gs.tw, horizontalScale: gs.th, rise: gs.rise, elements: sourceElements.map((x, index) => ({ index, source: x.src, bytes: x.t === "str" ? x.b : undefined, adjustment: x.t === "num" ? x.v : undefined })) } });
    tm = mul(vertical ? [1, 0, 0, 1, 0, -adv] : [1, 0, 0, 1, adv, 0], tm);
  };

  const paint = (i: number, kind: UnitKind, bbox: BBox, extra: Partial<Unit> = {}) => {
    const owner = current();
    units.push({ start: i, end: i, kind, bbox, mcid: owner.mcid, artifact: owner.artifact, artifactAt: owner.artifactAt, artifactClass: owner.artifactClass, markedContent: owner.markedContent, text: "", fs: 0, bt, ...extra });
  };

  for (let i = 0; i < ops.length; i++) {
    const { op, args } = ops[i];
    switch (op) {
      case "q":
        stack.push({ ...gs });
        break;
      case "Q":
        if (stack.length) gs = stack.pop()!;
        break;
      case "cm":
        gs.ctm = mul([n(args[0]), n(args[1]), n(args[2]), n(args[3]), n(args[4]), n(args[5])], gs.ctm);
        break;
      case "BT":
        tm = ID;
        tlm = ID;
        bt = btCount++;
        break;
      case "ET":
        bt = -1;
        break;
      case "Tf": {
        const nm = args[0];
        gs.font = nm?.t === "name" ? fontFor(sc, resources, nm.v) : null;
        gs.fs = n(args[1]);
        break;
      }
      case "Tc": gs.tc = n(args[0]); break;
      case "Tw": gs.tw = n(args[0]); break;
      case "Tz": gs.th = n(args[0], 100) / 100; break;
      case "TL": gs.tl = n(args[0]); break;
      case "Ts": gs.rise = n(args[0]); break;
      case "Td":
        tlm = mul([1, 0, 0, 1, n(args[0]), n(args[1])], tlm);
        tm = tlm;
        break;
      case "TD":
        gs.tl = -n(args[1]);
        tlm = mul([1, 0, 0, 1, n(args[0]), n(args[1])], tlm);
        tm = tlm;
        break;
      case "Tm":
        tlm = [n(args[0]), n(args[1]), n(args[2]), n(args[3]), n(args[4]), n(args[5])];
        tm = tlm;
        break;
      case "T*":
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
        tm = tlm;
        break;
      case "Tj":
        if (args[0]?.t === "str") show(i, [args[0].b]);
        break;
      case "'":
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
        tm = tlm;
        if (args[0]?.t === "str") show(i, [args[0].b]);
        break;
      case '"':
        gs.tw = n(args[0]);
        gs.tc = n(args[1]);
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
        tm = tlm;
        if (args[2]?.t === "str") show(i, [args[2].b]);
        break;
      case "TJ": {
        const a = args[0];
        if (a?.t === "arr") show(i, a.v.flatMap((x): Array<Uint8Array | number> => (x.t === "str" ? [x.b] : x.t === "num" ? [x.v] : [])));
        break;
      }
      case "m":
      case "l":
        if (pathStart < 0) pathStart = i;
        point(n(args[0]), n(args[1]));
        break;
      case "c":
        if (pathStart < 0) pathStart = i;
        point(n(args[0]), n(args[1]));
        point(n(args[2]), n(args[3]));
        point(n(args[4]), n(args[5]));
        break;
      case "v":
      case "y":
        if (pathStart < 0) pathStart = i;
        point(n(args[0]), n(args[1]));
        point(n(args[2]), n(args[3]));
        break;
      case "re": {
        if (pathStart < 0) pathStart = i;
        const x = n(args[0]);
        const y = n(args[1]);
        point(x, y);
        point(x + n(args[2]), y + n(args[3]));
        point(x, y);
        break;
      }
      case "h":
        if (pathStart < 0) pathStart = i;
        point(cx, cy);
        break;
      case "S": case "s": case "f": case "F": case "f*": case "B": case "B*": case "b": case "b*": {
        if (pathBox && pathStart >= 0) {
          const b: BBox = pathBox;
          const box: BBox = [b[0] - 0.25, b[1] - 0.25, b[2] + 0.25, b[3] + 0.25];
          const owner = current();
          units.push({ start: pathStart, end: i, kind: "path", bbox: box, mcid: owner.mcid, artifact: owner.artifact, artifactAt: owner.artifactAt, artifactClass: owner.artifactClass, markedContent: owner.markedContent, text: "", fs: 0, bt });
        }
        pathStart = -1;
        pathBox = null;
        break;
      }
      case "n":
        pathStart = -1;
        pathBox = null;
        break;
      case "sh":
        paint(i, "shading", rectBox(gs.ctm, 0, 0, 1, 1));
        break;
      case "BI":
        paint(i, "inline", rectBox(gs.ctm, 0, 0, 1, 1));
        break;
      case "Do": {
        const nm = args[0];
        if (nm?.t !== "name") break;
        const raw = xobjects?.get(PDFName.of(nm.v));
        const xo = lookup(sc.ctx, raw);
        const xd = xo instanceof PDFRawStream ? xo.dict : (xo as { dict?: PDFDict } | undefined)?.dict;
        const sub = xd?.get(PDFName.of("Subtype"));
        const subName = sub instanceof PDFName ? sub.decodeText() : "";
        if (subName === "Image") {
          paint(i, "image", rectBox(gs.ctm, 0, 0, 1, 1));
        } else if (subName === "Form" && xd) {
          const key = raw instanceof PDFRef ? raw.toString() : `form${i}`;
          let summary = sc.forms.get(key);
          if (!summary && depth < 8) {
            summary = { bbox: null, text: "", fs: 0, mcids: [], untagged: false, occurrences: 0, units: [] };
            sc.forms.set(key, summary);
            const data = streamData(sc.ctx, raw);
            if (data) {
              const inner = scanOps(parseContent(data).ops, dict(sc.ctx, xd.get(PDFName.of("Resources"))) ?? resources, sc, ID, depth + 1);
              let box: BBox | null = null;
              for (const u of inner.units) if (!u.artifact) box = union(box, u.bbox);
              summary.bbox = box;
              summary.text = inner.units.filter((u) => u.text && !u.artifact).map((u) => u.text).join(" ").trim();
              summary.fs = Math.max(0, ...inner.units.map((u) => u.fs));
              summary.mcids = [...inner.mcids.keys()];
              summary.untagged = inner.units.some((u) => !u.artifact && u.mcid === undefined && !u.inner?.length);
              summary.units = inner.units;
            }
          }
          if (!summary) break;
          summary.occurrences++;
          const fm = mul(matrixOf(sc.ctx, xd.get(PDFName.of("Matrix"))), gs.ctm);
          const bb = lookup(sc.ctx, xd.get(PDFName.of("BBox")));
          let box: BBox;
          if (summary.bbox) box = rectBox(fm, summary.bbox[0], summary.bbox[1], summary.bbox[2], summary.bbox[3]);
          else if (bb instanceof PDFArray && bb.size() >= 4) {
            const v = bb.asArray().map((x) => (lookup(sc.ctx, x) as PDFNumber | undefined)?.asNumber?.() ?? 0);
            box = rectBox(fm, v[0], v[1], v[2], v[3]);
          } else break;
          if (!summary.bbox && !summary.mcids.length) break;
          paint(i, "form", box, {
            text: summary.text,
            fs: Math.round(summary.fs * Math.hypot(fm[2], fm[3]) * 10) / 10,
            inner: summary.mcids.length ? summary.mcids : undefined,
            innerUntagged: summary.untagged,
            objectRef: raw instanceof PDFRef ? raw.toString() : key,
            invocation: `${key}@${i}`,
          });
          const outer = current();
          for (const inner of summary.units) {
            const transform = (bbox: BBox) => rectBox(fm, bbox[0], bbox[1], bbox[2], bbox[3]);
            units.push({ ...inner, start: i, end: i, bbox: transform(inner.bbox), fs: Math.round(inner.fs * Math.hypot(fm[2], fm[3]) * 10) / 10,
              mcid: inner.mcid ?? outer.mcid, artifact: inner.artifact || outer.artifact, artifactAt: inner.artifact ? undefined : outer.artifactAt, artifactClass: inner.artifactClass ?? outer.artifactClass,
              markedContent: [...(outer.markedContent ?? []), ...(inner.markedContent ?? [])], objectRef: raw instanceof PDFRef ? raw.toString() : key,
              invocation: `${key}@${i}`,
              chars: inner.chars?.map((char) => ({ ...char, bbox: transform(char.bbox) })),
              textSource: inner.textSource ? { ...inner.textSource, matrix: mul(inner.textSource.matrix, fm) } : undefined });
          }
        }
        break;
      }
      case "BMC":
        mc.push({ tag: args[0]?.t === "name" ? args[0].v : "", artifact: args[0]?.t === "name" && args[0].v === "Artifact", classification: "Artifact", at: i });
        break;
      case "BDC": {
        const tag = args[0]?.t === "name" ? args[0].v : "";
        let mcid: number | undefined;
        let actualText: string | undefined;
        let alt: string | undefined;
        const props = args[1];
        let propOperand: Operand | undefined;
        if (props?.t === "dict") {
          const v = dictGet(props, "MCID");
          if (v?.t === "num") mcid = v.v;
          actualText = propertyText(props, "ActualText");
          alt = propertyText(props, "Alt");
          propOperand = props;
        } else if (props?.t === "name") {
          const pd = dict(sc.ctx, properties?.get(PDFName.of(props.v)));
          const v = pd?.get(PDFName.of("MCID"));
          if (v instanceof PDFNumber) mcid = v.asNumber();
          actualText = pdfText(pd?.get(PDFName.of("ActualText")));
          alt = pdfText(pd?.get(PDFName.of("Alt")));
          const typeName = pd?.get(PDFName.of("Type"));
          const subtypeName = pd?.get(PDFName.of("Subtype"));
          const entries: Array<[string, Operand]> = [];
          if (typeName instanceof PDFName) entries.push(["Type", { t: "name", v: typeName.decodeText() }]);
          if (subtypeName instanceof PDFName) entries.push(["Subtype", { t: "name", v: subtypeName.decodeText() }]);
          if (entries.length) propOperand = { t: "dict", v: entries };
        }
        const artifact = tag === "Artifact";
        if (artifact) mcid = undefined;
        mc.push({ tag, mcid, artifact, actualText, alt, classification: artifact ? artifactClass(propOperand) : undefined, at: i });
        if (mcid !== undefined) {
          const info = mcids.get(mcid);
          if (info) info.ops.push(i);
          else mcids.set(mcid, { ops: [i], tag });
          maxMcid = Math.max(maxMcid, mcid);
        }
        break;
      }
      case "EMC":
        mc.pop();
        break;
    }
  }
  const placements = new Map<string, number>();
  for (const unit of units) if (unit.kind === "form" && unit.objectRef) placements.set(unit.objectRef, (placements.get(unit.objectRef) ?? 0) + 1);
  for (const unit of units) if (unit.objectRef && (placements.get(unit.objectRef) ?? 0) > 1) unit.shared = true;
  return { units, mcids, maxMcid };
}
