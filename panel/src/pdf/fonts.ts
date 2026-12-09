import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFContext, type PDFObject } from "pdf-lib";
import { latin1 } from "./content";

export interface FontModel {
  name: string;
  subtype: string;
  embedded: boolean;
  /** Splits a show-string into character codes. */
  codes(b: Uint8Array): number[];
  /** Glyph width in 1/1000 text space units. */
  width(code: number): number;
  unicode(code: number): string;
  ascent: number;
  descent: number;
  /** True when code 32 is a single-byte space (word spacing applies). */
  singleByte: boolean;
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
  /** Byte lengths allowed by the codespace ranges. */
  lengths: Set<number>;
}

export function parseCMap(text: string): CMapInfo {
  const map = new Map<number, string>();
  const lengths = new Set<number>();
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g))
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) lengths.add(Math.ceil(m[1].length / 2));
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
  return { map, lengths };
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
    width: () => 500,
    unicode: winAnsi,
    ascent: 800,
    descent: -200,
    singleByte: true,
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
    if (encCMap) {
      const info = parseCMap(latin1(encCMap));
      if (info.lengths.size) lengths = info.lengths;
    } else if (!(enc instanceof PDFName && /^Identity-/.test(enc.decodeText())) && cmap?.lengths.size) lengths = cmap.lengths;
    const single = lengths.size === 1 && lengths.has(1);
    return {
      name: baseFont,
      subtype,
      embedded: isEmbedded(ctx, fd),
      codes: (b) => {
        if (single) return Array.from(b);
        const out: number[] = [];
        if (lengths.size === 1) {
          const n = [...lengths][0];
          for (let k = 0; k + n - 1 < b.length; k += n) {
            let c = 0;
            for (let j = 0; j < n; j++) c = c * 256 + b[k + j];
            out.push(c);
          }
          return out;
        }
        for (let k = 0; k < b.length; ) {
          const n = b[k] < 0x80 && lengths.has(1) ? 1 : 2;
          let c = 0;
          for (let j = 0; j < n && k + j < b.length; j++) c = c * 256 + b[k + j];
          out.push(c);
          k += n;
        }
        return out;
      },
      width: (c) => widths.get(c) ?? dw,
      unicode: (c) => cmap?.map.get(c) ?? "",
      ascent: num(fd?.get(PDFName.of("Ascent")), 800) || 800,
      descent: num(fd?.get(PDFName.of("Descent")), -200) || -200,
      singleByte: single,
    };
  }

  const fd = dictOf(ctx, font.get(PDFName.of("FontDescriptor")));
  const first = num(font.get(PDFName.of("FirstChar")), 0);
  const widthsArr = arrOf(ctx, font.get(PDFName.of("Widths")));
  const widths = widthsArr ? widthsArr.asArray().map((x) => num(x instanceof PDFRef ? ctx.lookup(x) : x)) : null;
  const missing = num(fd?.get(PDFName.of("MissingWidth")), 0);
  const std = Object.entries(STD_WIDTH).find(([k]) => baseFont.includes(k))?.[1] ?? 500;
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
  return {
    name: baseFont,
    subtype,
    embedded: subtype === "Type3" || isEmbedded(ctx, fd),
    codes: (b) => Array.from(b),
    width: (c) => {
      const w = widths?.[c - first];
      return (w !== undefined && w > 0 ? w : missing || (widths ? missing || std : std)) * scale;
    },
    unicode: (c) => cmap?.map.get(c) ?? diffs.get(c) ?? winAnsi(c),
    ascent: num(fd?.get(PDFName.of("Ascent")), 800) || 800,
    descent: num(fd?.get(PDFName.of("Descent")), -200) || -200,
    singleByte: true,
  };
}
