import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFContext, type PDFObject } from "pdf-lib";

export const N = (s: string) => PDFName.of(s);

export function look(ctx: PDFContext, o: PDFObject | undefined): PDFObject | undefined {
  let v = o;
  for (let k = 0; k < 8 && v instanceof PDFRef; k++) v = ctx.lookup(v);
  return v;
}

export function asDict(ctx: PDFContext, o: PDFObject | undefined): PDFDict | undefined {
  const v = look(ctx, o);
  return v instanceof PDFDict ? v : undefined;
}

export function asArray(ctx: PDFContext, o: PDFObject | undefined): PDFArray | undefined {
  const v = look(ctx, o);
  return v instanceof PDFArray ? v : undefined;
}

export function get(ctx: PDFContext, d: PDFDict | undefined, key: string): PDFObject | undefined {
  return d ? look(ctx, d.get(N(key))) : undefined;
}

export function getDict(ctx: PDFContext, d: PDFDict | undefined, key: string): PDFDict | undefined {
  return asDict(ctx, d?.get(N(key)));
}

export function getArray(ctx: PDFContext, d: PDFDict | undefined, key: string): PDFArray | undefined {
  return asArray(ctx, d?.get(N(key)));
}

export function nameOf(ctx: PDFContext, o: PDFObject | undefined): string {
  const v = look(ctx, o);
  return v instanceof PDFName ? v.decodeText() : "";
}

export function numOf(ctx: PDFContext, o: PDFObject | undefined, fallback = 0): number {
  const v = look(ctx, o);
  return v instanceof PDFNumber ? v.asNumber() : fallback;
}

export function boolOf(ctx: PDFContext, o: PDFObject | undefined): boolean | undefined {
  const v = look(ctx, o);
  return v instanceof PDFBool ? v.asBoolean() : undefined;
}

export function textOf(ctx: PDFContext, o: PDFObject | undefined): string | undefined {
  const v = look(ctx, o);
  if (v instanceof PDFString || v instanceof PDFHexString) {
    try {
      return v.decodeText();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** A PDF text string: plain ASCII as a literal string, anything else as UTF-16BE hex. */
export function pdfText(s: string): PDFString | PDFHexString {
  if (/^[\x20-\x7e]*$/.test(s)) return PDFString.of(s.replace(/[\\()]/g, (c) => "\\" + c));
  return PDFHexString.fromText(s);
}

/** Inheritable page attribute (Resources, MediaBox, CropBox, Rotate). */
export function inherit(ctx: PDFContext, node: PDFDict, key: string): PDFObject | undefined {
  let cur: PDFDict | undefined = node;
  for (let k = 0; cur && k < 64; k++) {
    const v = cur.get(N(key));
    if (v !== undefined) return look(ctx, v);
    cur = asDict(ctx, cur.get(N("Parent")));
  }
  return undefined;
}

export function rectOf(ctx: PDFContext, o: PDFObject | undefined): [number, number, number, number] | null {
  const a = asArray(ctx, o);
  if (!a || a.size() < 4) return null;
  const v = a.asArray().slice(0, 4).map((x) => numOf(ctx, x));
  return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
}

export function refKey(r: PDFRef): string {
  return `${r.objectNumber} ${r.generationNumber}`;
}

/** Deletes indirect objects that can no longer be reached from the trailer. */
/** Deletes objects unreachable from the trailer and returns them, so they can be put back if an undo needs them. */
export function collectGarbage(ctx: PDFContext): Array<[PDFRef, PDFObject]> {
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  const t = ctx.trailerInfo;
  for (const o of [t.Root, t.Info, t.Encrypt, t.ID]) if (o) stack.push(o);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const k = refKey(o);
      if (seen.has(k)) continue;
      seen.add(k);
      const v = ctx.lookup(o);
      if (v) stack.push(v);
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) stack.push(v);
    } else {
      const dict = (o as { dict?: PDFDict }).dict;
      if (dict instanceof PDFDict) stack.push(dict);
    }
  }
  const removed: Array<[PDFRef, PDFObject]> = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(refKey(ref))) {
      ctx.delete(ref);
      removed.push([ref, obj]);
    }
  }
  return removed;
}
