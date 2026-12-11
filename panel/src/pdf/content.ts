/**
 * Content stream lexer, parser and writer. Parsed operators keep the byte
 * range they came from, so untouched operators are written back byte for byte.
 */

export type Operand = (
  | { t: "num"; v: number }
  | { t: "name"; v: string }
  | { t: "str"; b: Uint8Array; hex?: boolean }
  | { t: "arr"; v: Operand[] }
  | { t: "dict"; v: Array<[string, Operand]> }
  | { t: "kw"; v: string }) & { src?: [number, number] };

export interface Op {
  op: string;
  args: Operand[];
  /** Byte range in the parsed buffer. Absent for operators created by the editor. */
  src?: [number, number];
}

export interface ParsedContent {
  ops: Op[];
  source: Uint8Array;
}

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of "()<>[]{}/%") DELIM[c.charCodeAt(0)] = 1;

const isRegular = (c: number) => !WS[c] && !DELIM[c];

class Lexer {
  i = 0;
  constructor(readonly s: Uint8Array) {}

  skipSpace() {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && WS[s[this.i]]) this.i++;
      if (s[this.i] === 0x25) {
        while (this.i < s.length && s[this.i] !== 10 && s[this.i] !== 13) this.i++;
        continue;
      }
      return;
    }
  }

  word(): string {
    const s = this.s;
    const start = this.i;
    while (this.i < s.length && isRegular(s[this.i])) this.i++;
    return latin1(s, start, this.i);
  }

  name(): string {
    const s = this.s;
    this.i++;
    let out = "";
    while (this.i < s.length && isRegular(s[this.i])) {
      const c = s[this.i];
      if (c === 0x23 && this.i + 2 < s.length) {
        const h = parseInt(String.fromCharCode(s[this.i + 1], s[this.i + 2]), 16);
        if (!Number.isNaN(h)) {
          out += String.fromCharCode(h);
          this.i += 3;
          continue;
        }
      }
      out += String.fromCharCode(c);
      this.i++;
    }
    return out;
  }

  literal(): Uint8Array {
    const s = this.s;
    this.i++;
    const out: number[] = [];
    let depth = 1;
    while (this.i < s.length) {
      const c = s[this.i++];
      if (c === 0x5c) {
        const n = s[this.i++];
        switch (n) {
          case 0x6e: out.push(10); break;
          case 0x72: out.push(13); break;
          case 0x74: out.push(9); break;
          case 0x62: out.push(8); break;
          case 0x66: out.push(12); break;
          case 0x0d:
            if (s[this.i] === 0x0a) this.i++;
            break;
          case 0x0a:
            break;
          default:
            if (n >= 0x30 && n <= 0x37) {
              let v = n - 0x30;
              for (let k = 0; k < 2 && s[this.i] >= 0x30 && s[this.i] <= 0x37; k++) v = v * 8 + (s[this.i++] - 0x30);
              out.push(v & 0xff);
            } else if (n !== undefined) out.push(n);
        }
        continue;
      }
      if (c === 0x28) depth++;
      else if (c === 0x29 && --depth === 0) break;
      out.push(c);
    }
    return Uint8Array.from(out);
  }

  hex(): Uint8Array {
    const s = this.s;
    this.i++;
    const digits: number[] = [];
    while (this.i < s.length && s[this.i] !== 0x3e) {
      const c = s[this.i++];
      const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 55 : c >= 0x61 && c <= 0x66 ? c - 87 : -1;
      if (v >= 0) digits.push(v);
    }
    this.i++;
    if (digits.length % 2) digits.push(0);
    const out = new Uint8Array(digits.length / 2);
    for (let k = 0; k < out.length; k++) out[k] = digits[2 * k] * 16 + digits[2 * k + 1];
    return out;
  }

  /** Reads one operand, or returns a keyword string when the next token is an operator. */
  value(depth = 0): Operand | string | null {
    this.skipSpace();
    const s = this.s;
    if (this.i >= s.length) return null;
    const c = s[this.i];
    if (c === 0x2f) return { t: "name", v: this.name() };
    if (c === 0x28) return { t: "str", b: this.literal() };
    if (c === 0x3c) {
      if (s[this.i + 1] === 0x3c) {
        this.i += 2;
        const entries: Array<[string, Operand]> = [];
        for (;;) {
          this.skipSpace();
          if (this.i >= s.length) break;
          if (s[this.i] === 0x3e && s[this.i + 1] === 0x3e) {
            this.i += 2;
            break;
          }
          if (s[this.i] !== 0x2f) {
            const junk = this.value(depth + 1);
            if (junk === null) break;
            continue;
          }
          const key = this.name();
          const v = this.value(depth + 1);
          if (v === null) break;
          entries.push([key, typeof v === "string" ? { t: "kw", v } : v]);
        }
        return { t: "dict", v: entries };
      }
      return { t: "str", b: this.hex(), hex: true };
    }
    if (c === 0x5b) {
      this.i++;
      const items: Operand[] = [];
      for (;;) {
        this.skipSpace();
        if (this.i >= s.length) break;
        if (s[this.i] === 0x5d) {
          this.i++;
          break;
        }
        const start = this.i;
        const v = this.value(depth + 1);
        if (v === null) break;
        items.push(typeof v === "string" ? { t: "kw", v, src: [start, this.i] } : { ...v, src: [start, this.i] });
      }
      return { t: "arr", v: items };
    }
    if (c === 0x5d || c === 0x29 || c === 0x7b || c === 0x7d || c === 0x3e) {
      this.i++;
      return depth > 0 ? { t: "kw", v: String.fromCharCode(c) } : this.value(depth);
    }
    const w = this.word();
    if (!w) {
      this.i++;
      return this.value(depth);
    }
    const ch = w.charCodeAt(0);
    if ((ch >= 0x30 && ch <= 0x39) || ch === 0x2b || ch === 0x2d || ch === 0x2e) {
      const v = parseFloat(w.replace(/^--+/, "-"));
      if (!Number.isNaN(v)) return { t: "num", v };
    }
    if (w === "true" || w === "false" || w === "null") return { t: "kw", v: w };
    return w;
  }

  /** Skips an inline image's dictionary and data; returns the offset after EI. */
  inlineImage(): void {
    const s = this.s;
    for (;;) {
      const v = this.value();
      if (v === null) return;
      if (v === "ID") break;
    }
    this.i++;
    for (let p = this.i; p + 1 < s.length; p++) {
      if (s[p] !== 0x45 || s[p + 1] !== 0x49) continue;
      const before = p === 0 || WS[s[p - 1]];
      const after = p + 2 >= s.length || WS[s[p + 2]] || DELIM[s[p + 2]];
      if (!before || !after) continue;
      let printable = true;
      for (let q = p + 2; q < Math.min(s.length, p + 40); q++) {
        const b = s[q];
        if (b > 0x7e || (b < 0x20 && !WS[b])) {
          printable = false;
          break;
        }
      }
      if (!printable) continue;
      this.i = p + 2;
      return;
    }
    this.i = s.length;
  }
}

export function latin1(s: Uint8Array, start = 0, end = s.length): string {
  let out = "";
  for (let k = start; k < end; k += 8192) out += String.fromCharCode(...s.subarray(k, Math.min(end, k + 8192)));
  return out;
}

export function parseContent(source: Uint8Array): ParsedContent {
  const lx = new Lexer(source);
  const ops: Op[] = [];
  let args: Operand[] = [];
  let start = -1;
  for (;;) {
    lx.skipSpace();
    if (lx.i >= source.length) break;
    if (start < 0) start = lx.i;
    const v = lx.value();
    if (v === null) break;
    if (typeof v !== "string") {
      args.push(v);
      continue;
    }
    if (v === "BI") lx.inlineImage();
    ops.push({ op: v, args, src: [start, lx.i] });
    args = [];
    start = -1;
  }
  return { ops, source };
}

const HEXD = "0123456789ABCDEF";

function encodeName(n: string): string {
  let out = "/";
  for (let k = 0; k < n.length; k++) {
    const c = n.charCodeAt(k);
    if (c > 0x20 && c < 0x7f && c !== 0x23 && !DELIM[c]) out += n[k];
    else out += "#" + HEXD[(c >> 4) & 15] + HEXD[c & 15];
  }
  return out;
}

function encodeNumber(v: number): string {
  if (Number.isInteger(v)) return String(v);
  const s = v.toFixed(5).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}

function encodeString(b: Uint8Array, hex?: boolean): string {
  if (hex) {
    let out = "<";
    for (const c of b) out += HEXD[c >> 4] + HEXD[c & 15];
    return out + ">";
  }
  let out = "(";
  for (const c of b) {
    if (c === 0x28 || c === 0x29 || c === 0x5c) out += "\\" + String.fromCharCode(c);
    else if (c < 0x20 || c > 0x7e) out += "\\" + c.toString(8).padStart(3, "0");
    else out += String.fromCharCode(c);
  }
  return out + ")";
}

export function encodeOperand(o: Operand): string {
  switch (o.t) {
    case "num": return encodeNumber(o.v);
    case "name": return encodeName(o.v);
    case "str": return encodeString(o.b, o.hex);
    case "kw": return o.v;
    case "arr": return "[" + o.v.map(encodeOperand).join(" ") + "]";
    case "dict": return "<<" + o.v.map(([k, v]) => `${encodeName(k)} ${encodeOperand(v)}`).join(" ") + ">>";
  }
}

export function encodeOp(op: Op): string {
  return op.args.length ? `${op.args.map(encodeOperand).join(" ")} ${op.op}` : op.op;
}

const NL = 10;

/** Writes operators back; operators that still carry `src` are copied from `source`. */
export function serializeContent(ops: Op[], source: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const op of ops) {
    let bytes: Uint8Array;
    if (op.src) bytes = source.subarray(op.src[0], op.src[1]);
    else {
      const text = encodeOp(op);
      bytes = new Uint8Array(text.length);
      for (let k = 0; k < text.length; k++) bytes[k] = text.charCodeAt(k) & 0xff;
    }
    parts.push(bytes);
    total += bytes.length + 1;
  }
  const out = new Uint8Array(total);
  let p = 0;
  for (const b of parts) {
    out.set(b, p);
    p += b.length;
    out[p++] = NL;
  }
  return out;
}

export const num = (v: number): Operand => ({ t: "num", v });
export const nameOp = (v: string): Operand => ({ t: "name", v });

/** PDF text string, UTF-16BE with a BOM, for ActualText and other Unicode properties. */
export function utf16Operand(text: string): Operand {
  const units = [0xfe, 0xff];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    units.push(c >> 8, c & 0xff);
  }
  return { t: "str", b: Uint8Array.from(units), hex: true };
}

/** `/Tag <</MCID n>> BDC` */
export function bdcMcid(tag: string, mcid: number, extra: Array<[string, Operand]> = []): Op {
  return { op: "BDC", args: [nameOp(tag), { t: "dict", v: [["MCID", num(mcid)], ...extra] }] };
}

const ARTIFACT_CLASS: Record<string, { type?: string; subtype?: string }> = {
  Layout: { type: "Layout" },
  Background: { type: "Background" },
  Pagination: { type: "Pagination" },
  Header: { type: "Pagination", subtype: "Header" },
  Footer: { type: "Pagination", subtype: "Footer" },
  Watermark: { type: "Pagination", subtype: "Watermark" },
  "Page Number": { type: "Pagination", subtype: "PageNum" },
  Page: { type: "Page" },
};

/** `/Artifact BMC`, or `/Artifact << /Type ... /Subtype ... >> BDC`. */
export function artifactOp(subtype: string): Op {
  const mapped = ARTIFACT_CLASS[subtype];
  if (!mapped?.type) return { op: "BMC", args: [nameOp("Artifact")] };
  const entries: Array<[string, Operand]> = [["Type", nameOp(mapped.type)]];
  if (mapped.subtype) entries.push(["Subtype", nameOp(mapped.subtype)]);
  return { op: "BDC", args: [nameOp("Artifact"), { t: "dict", v: entries }] };
}

/** User-facing classification for an artifact property dictionary. */
export function artifactClass(operand: Operand | undefined): string {
  if (!operand || operand.t !== "dict") return "Artifact";
  const type = dictGet(operand, "Type");
  const subtype = dictGet(operand, "Subtype");
  const typeName = type?.t === "name" ? type.v : "";
  const subtypeName = subtype?.t === "name" ? subtype.v : "";
  if (typeName === "Pagination" && subtypeName === "Header") return "Header";
  if (typeName === "Pagination" && subtypeName === "Footer") return "Footer";
  if (typeName === "Pagination" && subtypeName === "Watermark") return "Watermark";
  if (typeName === "Pagination" && (subtypeName === "PageNum" || subtypeName === "PageNumber")) return "Page Number";
  if (typeName === "Pagination" && !subtypeName) return "Pagination";
  return typeName || "Artifact";
}

export const EMC: Op = { op: "EMC", args: [] };

export function dictGet(o: Operand | undefined, key: string): Operand | undefined {
  if (!o || o.t !== "dict") return undefined;
  for (const [k, v] of o.v) if (k === key) return v;
  return undefined;
}

/** Whether ops[a..b] can be wrapped in one marked-content sequence without breaking q/Q or BT/ET nesting. */
export function balanced(ops: Op[], a: number, b: number): boolean {
  let q = 0;
  let bt = 0;
  let mc = 0;
  for (let k = a; k <= b; k++) {
    switch (ops[k].op) {
      case "q": q++; break;
      case "Q": if (--q < 0) return false; break;
      case "BT": bt++; break;
      case "ET": if (--bt < 0) return false; break;
      case "BDC": case "BMC": mc++; break;
      case "EMC": if (--mc < 0) return false; break;
    }
  }
  return q === 0 && bt === 0 && mc === 0;
}
