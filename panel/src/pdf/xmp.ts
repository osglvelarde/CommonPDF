const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const unesc = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

export function xmpTitle(xml: string): string | undefined {
  return blockText(xml, "dc:title");
}

export function xmpCreator(xml: string): string | undefined {
  return xmpItems(xml, "dc:creator").join(", ") || blockText(xml, "dc:creator");
}

export function xmpDescription(xml: string): string | undefined {
  return blockText(xml, "dc:description");
}

export function xmpKeywords(xml: string): string | undefined {
  return blockText(xml, "pdf:Keywords") || xmpItems(xml, "dc:subject").join(", ") || undefined;
}

export function xmpPdfUa(xml: string): string {
  const el = /<pdfuaid:part>\s*(\d+)\s*<\/pdfuaid:part>/.exec(xml);
  if (el) return el[1];
  const attr = /pdfuaid:part\s*=\s*["'](\d+)["']/.exec(xml);
  return attr ? attr[1] : "";
}

const NS = {
  dc: "http://purl.org/dc/elements/1.1/",
  pdf: "http://ns.adobe.com/pdf/1.3/",
  pdfuaid: "http://www.aiim.org/pdfua/ns/id/",
  xmp: "http://ns.adobe.com/xap/1.0/",
};

export interface XmpFields {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  pdfua: string;
}

function alt(name: string, value: string) {
  return `<${name}><rdf:Alt><rdf:li xml:lang="x-default">${esc(value)}</rdf:li></rdf:Alt></${name}>`;
}
function seq(name: string, value: string) {
  return `<${name}><rdf:Seq><rdf:li>${esc(value)}</rdf:li></rdf:Seq></${name}>`;
}
function bag(name: string, values: string[]) {
  return `<${name}><rdf:Bag>${values.map((value) => `<rdf:li>${esc(value)}</rdf:li>`).join("")}</rdf:Bag></${name}>`;
}

export function keywordList(keywords: string): string[] {
  return keywords.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
}

function blockText(xml: string, tag: string): string | undefined {
  const block = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(xml);
  if (!block) return undefined;
  const li = /<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/.exec(block[1]);
  const text = unesc((li ? li[1] : block[1]).trim());
  return text || undefined;
}

export function xmpItems(xml: string, tag: string): string[] {
  const block = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(xml);
  if (!block) return [];
  return [...block[1].matchAll(/<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/g)].map((match) => unesc(match[1].trim())).filter(Boolean);
}

export function newXmp(fields: XmpFields, date: string): string {
  const keywords = keywordList(fields.keywords);
  const parts = [
    "<dc:format>application/pdf</dc:format>",
    alt("dc:title", fields.title),
    fields.author ? seq("dc:creator", fields.author) : "",
    fields.subject ? alt("dc:description", fields.subject) : "",
    keywords.length ? bag("dc:subject", keywords) : "",
    fields.keywords ? `<pdf:Keywords>${esc(fields.keywords)}</pdf:Keywords>` : "",
    `<xmp:ModifyDate>${date}</xmp:ModifyDate>`,
    `<xmp:MetadataDate>${date}</xmp:MetadataDate>`,
    fields.pdfua ? `<pdfuaid:part>${fields.pdfua}</pdfuaid:part>` : "",
  ].filter(Boolean);
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="${NS.dc}" xmlns:pdf="${NS.pdf}" xmlns:xmp="${NS.xmp}"${fields.pdfua ? ` xmlns:pdfuaid="${NS.pdfuaid}"` : ""}>
   ${parts.join("\n   ")}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Updates document metadata in an existing XMP packet, keeping everything else. */
export function updateXmp(xml: string, fields: XmpFields, date: string): string {
  let out = xml;
  out = setElement(out, "dc", "dc:title", alt("dc:title", fields.title));
  out = setElement(out, "dc", "dc:creator", fields.author ? seq("dc:creator", fields.author) : null);
  out = setElement(out, "dc", "dc:description", fields.subject ? alt("dc:description", fields.subject) : null);
  const keywords = keywordList(fields.keywords);
  out = setElement(out, "dc", "dc:subject", keywords.length ? bag("dc:subject", keywords) : null);
  out = setElement(out, "pdf", "pdf:Keywords", fields.keywords ? `<pdf:Keywords>${esc(fields.keywords)}</pdf:Keywords>` : null);
  if (fields.pdfua) {
    if (/<pdfuaid:part>[\s\S]*?<\/pdfuaid:part>/.test(out)) out = out.replace(/<pdfuaid:part>[\s\S]*?<\/pdfuaid:part>/, `<pdfuaid:part>${fields.pdfua}</pdfuaid:part>`);
    else if (/pdfuaid:part\s*=\s*["']\d+["']/.test(out)) out = out.replace(/pdfuaid:part\s*=\s*["']\d+["']/, `pdfuaid:part="${fields.pdfua}"`);
    else
      out = out.replace(
        /<\/rdf:RDF>/,
        `  <rdf:Description rdf:about="" xmlns:pdfuaid="${NS.pdfuaid}">\n   <pdfuaid:part>${fields.pdfua}</pdfuaid:part>\n  </rdf:Description>\n </rdf:RDF>`,
      );
  }
  for (const key of ["xmp:ModifyDate", "xmp:MetadataDate"]) {
    const re = new RegExp(`<${key}>[^<]*</${key}>`);
    if (re.test(out)) out = out.replace(re, `<${key}>${date}</${key}>`);
    const attr = new RegExp(`${key}\\s*=\\s*"[^"]*"`);
    if (attr.test(out)) out = out.replace(attr, `${key}="${date}"`);
  }
  return out;
}

function setElement(xml: string, prefix: string, tag: string, element: string | null): string {
  const re = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`);
  if (element) return re.test(xml) ? xml.replace(re, element) : insertProperty(xml, prefix, element);
  return xml.replace(re, "");
}

function insertProperty(xml: string, prefix: string, element: string): string {
  const ns = (NS as Record<string, string>)[prefix];
  const open = /<rdf:Description\b([^>]*?)(\/?)>/.exec(xml);
  if (!open) return xml.replace(/<\/rdf:RDF>/, `<rdf:Description rdf:about="" xmlns:${prefix}="${ns}">${element}</rdf:Description></rdf:RDF>`);
  let attrs = open[1];
  if (!new RegExp(`xmlns:${prefix}\\s*=`).test(xml)) attrs += ` xmlns:${prefix}="${ns}"`;
  const head = `<rdf:Description${attrs}>`;
  const replacement = open[2] ? `${head}${element}</rdf:Description>` : `${head}${element}`;
  return xml.slice(0, open.index) + replacement + xml.slice(open.index + open[0].length);
}

export function xmpDate(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
