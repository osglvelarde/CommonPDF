import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFContext, type PDFObject } from "pdf-lib";
import { latin1 } from "./content";
import { Encodings, Font, FontNames } from "@pdf-lib/standard-fonts";

export interface FontModel {
  name: string;
  subtype: string;
  embedded: boolean;
  /** Splits a show-string into character codes. */
  codes(b: Uint8Array): number[];
  glyphs(b: Uint8Array): Array<{ code: number; cid: number; glyphId?: number; unicode: string; byteStart: number; byteEnd: number; width: number }>;
  /** Glyph width in 1/1000 text space units. For CID fonts this is addressed by CID. */
  width(code: number): number;
  /** Vertical advance in 1/1000 text space units, addressed by CID. */
  vwidth?(cid: number): number;
  unicode(code: number): string;
  ascent: number;
  descent: number;
  /** True when code 32 is a single-byte space (word spacing applies). */
  singleByte: boolean;
  vertical: boolean;
  encoding: string;
}

/** WinAnsiEncoding code points 0x80–0x9F; the rest of the range is Latin-1. */
const WIN_80 = [
  0x20ac, 0, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017d, 0,
  0, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0, 0x017e, 0x0178,
];

function winAnsi(code: number): string {
  if (code >= 0x80 && code < 0xa0) return WIN_80[code - 0x80] ? String.fromCharCode(WIN_80[code - 0x80]) : "";
  if (code < 0x20) return "";
  return String.fromCharCode(code);
}

const GLYPHS: Record<string, string> = {
  space: " ", exclam: "!", quotedbl: '"', numbersign: "#", dollar: "$", percent: "%", ampersand: "&", quotesingle: "'",
  parenleft: "(", parenright: ")", asterisk: "*", plus: "+", comma: ",", hyphen: "-", period: ".", slash: "/",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">", question: "?", at: "@", bracketleft: "[",
  backslash: "\\", bracketright: "]", asciicircum: "^", underscore: "_", grave: "`", braceleft: "{", bar: "|",
  braceright: "}", asciitilde: "~", quoteleft: "\u2018", quoteright: "\u2019", quotedblleft: "\u201c",
  quotedblright: "\u201d", quotesinglbase: "\u201a", quotedblbase: "\u201e", endash: "\u2013", emdash: "\u2014",
  bullet: "\u2022", ellipsis: "\u2026", fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", copyright: "\u00a9",
  registered: "\u00ae", trademark: "\u2122", degree: "\u00b0", section: "\u00a7", paragraph: "\u00b6",
  dagger: "\u2020", daggerdbl: "\u2021", nbspace: "\u00a0", minus: "\u2212", multiply: "\u00d7", divide: "\u00f7",
  periodcentered: "\u00b7", middot: "\u00b7", cent: "\u00a2", sterling: "\u00a3", yen: "\u00a5", Euro: "\u20ac",
  guillemotleft: "\u00ab", guillemotright: "\u00bb", plusminus: "\u00b1", onehalf: "\u00bd", onequarter: "\u00bc",
  threequarters: "\u00be", germandbls: "\u00df", checkmark: "\u2713", square: "\u25a1", circle: "\u25cb",
};

const ACCENTS: Record<string, string> = {
  acute: "\u0301", grave: "\u0300", circumflex: "\u0302", dieresis: "\u0308", tilde: "\u0303", ring: "\u030a", cedilla: "\u0327", caron: "\u030c",
};

export function glyphToUnicode(name: string): string {
  if (GLYPHS[name] !== undefined) return GLYPHS[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  let m = /^uni([0-9A-Fa-f]{4,})/.exec(name);
  if (m) return String.fromCharCode(...(m[1].match(/.{4}/g) ?? []).map((h) => parseInt(h, 16)));
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|ring|cedilla|caron)$/.exec(name);
  if (m) return (m[1] + ACCENTS[m[2]]).normalize("NFC");
  const base = name.split(/[._]/)[0];
  if (base && base !== name) return glyphToUnicode(base);
  return "";
}

function num(o: PDFObject | undefined, fallback = 0): number {
  return o instanceof PDFNumber ? o.asNumber() : fallback;
}

function streamBytes(ctx: PDFContext, o: PDFObject | undefined): Uint8Array | null {
  const s = o instanceof PDFRef ? ctx.lookup(o) : o;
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

function hexToNum(h: string): number {
  return h.length ? parseInt(h, 16) : 0;
}

function hexToUtf16(h: string): string {
  let out = "";
  for (let k = 0; k + 3 < h.length + 0; k += 4) out += String.fromCharCode(parseInt(h.slice(k, k + 4), 16));
  if (h.length === 2) out = String.fromCharCode(parseInt(h, 16));
  return out;
}

export interface CMapInfo {
  map: Map<number, string>;
  /** Character code to CID, from cidchar and cidrange. */
  cids: Map<number, number>;
  /** Byte lengths allowed by the codespace ranges. */
  lengths: Set<number>;
  ranges: Array<{ length: number; low: number; high: number }>;
}

export function parseCMap(text: string): CMapInfo {
  const map = new Map<number, string>();
  const cids = new Map<number, number>();
  const lengths = new Set<number>();
  const ranges: CMapInfo["ranges"] = [];
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g))
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) { const length = Math.ceil(m[1].length / 2); lengths.add(length); ranges.push({ length, low: hexToNum(m[1]), high: hexToNum(m[2]) }); }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) map.set(hexToNum(m[1]), hexToUtf16(m[2]));
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g)) {
      const lo = hexToNum(m[1]);
      const hi = Math.min(hexToNum(m[2]), lo + 65535);
      if (m[3].startsWith("[")) {
        const items = [...m[3].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => hexToUtf16(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      } else {
        const dst = m[3].slice(1, -1);
        const head = dst.slice(0, -4);
        const tail = hexToNum(dst.slice(-4));
        for (let c = lo; c <= hi; c++) map.set(c, hexToUtf16(head) + String.fromCharCode((tail + c - lo) & 0xffff));
      }
    }
  }
  for (const block of text.matchAll(/begincidchar([\s\S]*?)endcidchar/g))
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s+(\d+)/g)) cids.set(hexToNum(m[1]), Number(m[2]));
  for (const block of text.matchAll(/begincidrange([\s\S]*?)endcidrange/g))
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s+(\d+)/g)) {
      const lo = hexToNum(m[1]);
      const hi = Math.min(hexToNum(m[2]), lo + 65535);
      const dst = Number(m[3]);
      for (let c = lo; c <= hi; c++) cids.set(c, dst + (c - lo));
    }
  return { map, cids, lengths, ranges };
}

function decodeCodes(bytes: Uint8Array, lengths: Set<number>, ranges: CMapInfo["ranges"]): Array<{ code: number; start: number; end: number }> {
  const choices = [...lengths].sort((a, b) => a - b);
  const out: Array<{ code: number; start: number; end: number }> = [];
  for (let start = 0; start < bytes.length; ) {
    let chosen: { code: number; start: number; end: number } | undefined;
    for (const length of choices) {
      if (start + length > bytes.length) continue;
      let code = 0; for (let j = 0; j < length; j++) code = code * 256 + bytes[start + j];
      if (!ranges.length || ranges.some((r) => r.length === length && code >= r.low && code <= r.high)) { chosen = { code, start, end: start + length }; break; }
    }
    chosen ??= { code: bytes[start], start, end: start + 1 };
    out.push(chosen); start = chosen.end;
  }
  return out;
}

function dictOf(ctx: PDFContext, o: PDFObject | undefined): PDFDict | undefined {
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  return v instanceof PDFDict ? v : undefined;
}

function arrOf(ctx: PDFContext, o: PDFObject | undefined): PDFArray | undefined {
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  return v instanceof PDFArray ? v : undefined;
}

function nameOf(ctx: PDFContext, o: PDFObject | undefined): string {
  const v = o instanceof PDFRef ? ctx.lookup(o) : o;
  return v instanceof PDFName ? v.decodeText() : "";
}

const STD_WIDTH: Record<string, number> = { Courier: 600, Helvetica: 556, Times: 500, Symbol: 500, ZapfDingbats: 700 };

function isEmbedded(_ctx: PDFContext, desc: PDFDict | undefined): boolean {
  if (!desc) return false;
  return ["FontFile", "FontFile2", "FontFile3"].some((k) => desc.get(PDFName.of(k)) !== undefined);
}

export function loadFont(ctx: PDFContext, fontObj: PDFObject | undefined): FontModel {
  const font = dictOf(ctx, fontObj);
  const fallback: FontModel = {
    name: "",
    subtype: "",
    embedded: false,
    codes: (b) => Array.from(b),
    glyphs: (b) => Array.from(b, (code, byteStart) => ({ code, cid: code, unicode: winAnsi(code), byteStart, byteEnd: byteStart + 1, width: 500 })),
    width: () => 500,
    unicode: winAnsi,
    ascent: 800,
    descent: -200,
    singleByte: true,
    vertical: false,
    encoding: "WinAnsi",
  };
  if (!font) return fallback;
  const subtype = nameOf(ctx, font.get(PDFName.of("Subtype")));
  const baseFont = nameOf(ctx, font.get(PDFName.of("BaseFont")));
  const toUni = streamBytes(ctx, font.get(PDFName.of("ToUnicode")));
  const cmap = toUni ? parseCMap(latin1(toUni)) : null;

  if (subtype === "Type0") {
    const desc = dictOf(ctx, arrOf(ctx, font.get(PDFName.of("DescendantFonts")))?.get(0));
    const fd = dictOf(ctx, desc?.get(PDFName.of("FontDescriptor")));
    const dw = num(desc?.get(PDFName.of("DW")), 1000);
    const widths = new Map<number, number>();
    const w = arrOf(ctx, desc?.get(PDFName.of("W")));
    if (w) {
      const items = w.asArray().map((x) => (x instanceof PDFRef ? ctx.lookup(x) : x));
      for (let k = 0; k < items.length; ) {
        const first = num(items[k]);
        const next = items[k + 1];
        if (next instanceof PDFArray) {
          next.asArray().forEach((x, j) => widths.set(first + j, num(x instanceof PDFRef ? ctx.lookup(x) : x)));
          k += 2;
        } else {
          const last = num(next);
          const width = num(items[k + 2]);
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, width);
          k += 3;
        }
      }
    }
    const enc = font.get(PDFName.of("Encoding"));
    let lengths = new Set<number>([2]);
    const encCMap = enc instanceof PDFName ? null : streamBytes(ctx, enc);
    const encInfo = encCMap ? parseCMap(latin1(encCMap)) : null;
    if (encInfo?.lengths.size) lengths = encInfo.lengths;
    else if (!(enc instanceof PDFName && /^Identity-/.test(enc.decodeText())) && cmap?.lengths.size) lengths = cmap.lengths;
    const single = lengths.size === 1 && lengths.has(1);
    const ranges = encInfo?.ranges.length ? encInfo.ranges : cmap?.ranges ?? [];
    const decode = (b: Uint8Array) => decodeCodes(b, lengths, ranges);
    const unicode = (c: number) => cmap?.map.get(c) ?? "";
    const cidOf = (code: number) => encInfo?.cids.get(code) ?? code;
    const gidSrc = desc?.get(PDFName.of("CIDToGIDMap"));
    const gidBytes = gidSrc instanceof PDFName ? null : streamBytes(ctx, gidSrc);
    const gid = (cid: number) => {
      if (gidSrc instanceof PDFName && gidSrc.decodeText() === "Identity") return cid;
      if (!gidBytes || cid < 0 || cid * 2 + 1 >= gidBytes.length) return undefined;
      return gidBytes[cid * 2] * 256 + gidBytes[cid * 2 + 1];
    };
    const vwidths = new Map<number, number>();
    const w2 = arrOf(ctx, desc?.get(PDFName.of("W2")));
    if (w2) {
      const items = w2.asArray().map((x) => (x instanceof PDFRef ? ctx.lookup(x) : x));
      for (let k = 0; k < items.length; ) {
        const first = num(items[k]);
        const next = items[k + 1];
        if (next instanceof PDFArray) {
          const values = next.asArray();
          for (let j = 0; j + 2 < values.length; j += 3) vwidths.set(first + j / 3, num(values[j] instanceof PDFRef ? ctx.lookup(values[j]) : values[j]));
          k += 2;
        } else {
          const last = num(next);
          const width = num(items[k + 2]);
          for (let c = first; c <= last && c - first < 65536; c++) vwidths.set(c, width);
          k += 5;
        }
      }
    }
    return {
      name: baseFont,
      subtype,
      embedded: isEmbedded(ctx, fd),
      codes: (b) => decode(b).map((x) => x.code),
      glyphs: (b) => decode(b).map((x) => {
        const cid = cidOf(x.code);
        return { code: x.code, cid, glyphId: gid(cid), unicode: unicode(x.code), byteStart: x.start, byteEnd: x.end, width: widths.get(cid) ?? dw };
      }),
      width: (c) => widths.get(c) ?? dw,
      vwidth: (c) => vwidths.get(c) ?? widths.get(c) ?? dw,
      unicode,
      ascent: num(fd?.get(PDFName.of("Ascent")), 800) || 800,
      descent: num(fd?.get(PDFName.of("Descent")), -200) || -200,
      singleByte: single,
      vertical: (enc instanceof PDFName && /-V$/.test(enc.decodeText())) || vwidths.size > 0,
      encoding: `${enc instanceof PDFName ? enc.decodeText() : "Custom CMap"}${nameOf(ctx, desc?.get(PDFName.of("Subtype"))) ? ` / ${nameOf(ctx, desc?.get(PDFName.of("Subtype")))}` : ""}`,
    };
  }

  const fd = dictOf(ctx, font.get(PDFName.of("FontDescriptor")));
  const first = num(font.get(PDFName.of("FirstChar")), 0);
  const widthsArr = arrOf(ctx, font.get(PDFName.of("Widths")));
  const widths = widthsArr ? widthsArr.asArray().map((x) => num(x instanceof PDFRef ? ctx.lookup(x) : x)) : null;
  const missing = num(fd?.get(PDFName.of("MissingWidth")), 0);
  const std = Object.entries(STD_WIDTH).find(([k]) => baseFont.includes(k))?.[1] ?? 500;
  const standardFont = Object.values(FontNames).includes(baseFont as FontNames) ? Font.load(baseFont as FontNames) : null;
  let scale = 1;
  if (subtype === "Type3") {
    const fm = arrOf(ctx, font.get(PDFName.of("FontMatrix")));
    scale = fm ? num(fm.get(0), 0.001) * 1000 : 1;
  }
  const diffs = new Map<number, string>();
  const encObj = font.get(PDFName.of("Encoding"));
  const encDict = dictOf(ctx, encObj);
  const diffArr = arrOf(ctx, encDict?.get(PDFName.of("Differences")));
  if (diffArr) {
    let code = 0;
    for (const x of diffArr.asArray()) {
      const v = x instanceof PDFRef ? ctx.lookup(x) : x;
      if (v instanceof PDFNumber) code = v.asNumber();
      else if (v instanceof PDFName) diffs.set(code++, glyphToUnicode(v.decodeText()));
    }
  }
  const unicode = (c: number) => cmap?.map.get(c) ?? diffs.get(c) ?? winAnsi(c);
  const width = (c: number) => {
    const w = widths?.[c - first];
    const cp = unicode(c).codePointAt(0);
    const glyph = cp !== undefined && Encodings.WinAnsi.canEncodeUnicodeCodePoint(cp) ? Encodings.WinAnsi.encodeUnicodeCodePoint(cp).name : "";
    const standardWidth = standardFont?.getWidthOfGlyph(glyph);
    return (w !== undefined ? w : missing || standardWidth || std) * scale;
  };
  return {
    name: baseFont,
    subtype,
    embedded: subtype === "Type3" || isEmbedded(ctx, fd),
    codes: (b) => Array.from(b),
    glyphs: (b) => Array.from(b, (code, byteStart) => ({ code, cid: code, unicode: unicode(code), byteStart, byteEnd: byteStart + 1, width: width(code) })),
    width,
    unicode,
    ascent: num(fd?.get(PDFName.of("Ascent")), 800) || 800,
    descent: num(fd?.get(PDFName.of("Descent")), -200) || -200,
    singleByte: true,
    vertical: false,
    encoding: nameOf(ctx, encObj) || (encDict ? "Custom" : "WinAnsi"),
  };
}
