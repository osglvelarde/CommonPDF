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
  const block = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/.exec(xml);
  if (!block) return undefined;
  const li = /<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/.exec(block[1]);
  return unesc((li ? li[1] : block[1]).trim());
}

export function xmpPdfUa(xml: string): string {
  const el = /<pdfuaid:part>\s*(\d+)\s*<\/pdfuaid:part>/.exec(xml);
  if (el) return el[1];
  const attr = /pdfuaid:part\s*=\s*["'](\d+)["']/.exec(xml);
  return attr ? attr[1] : "";
}

const NS = {
  dc: "http://purl.org/dc/elements/1.1/",
  pdfuaid: "http://www.aiim.org/pdfua/ns/id/",
  xmp: "http://ns.adobe.com/xap/1.0/",
};

export function newXmp(title: string, pdfua: string, date: string): string {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="${NS.dc}" xmlns:xmp="${NS.xmp}"${pdfua ? ` xmlns:pdfuaid="${NS.pdfuaid}"` : ""}>
   <dc:format>application/pdf</dc:format>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${esc(title)}</rdf:li></rdf:Alt></dc:title>
   <xmp:ModifyDate>${date}</xmp:ModifyDate>
   <xmp:MetadataDate>${date}</xmp:MetadataDate>${pdfua ? `\n   <pdfuaid:part>${pdfua}</pdfuaid:part>` : ""}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Sets dc:title and pdfuaid:part in an existing XMP packet, keeping everything else. */
export function updateXmp(xml: string, title: string, pdfua: string, date: string): string {
  let out = xml;
  const titleXml = `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${esc(title)}</rdf:li></rdf:Alt></dc:title>`;
  if (/<dc:title\b[\s\S]*?<\/dc:title>/.test(out)) out = out.replace(/<dc:title\b[\s\S]*?<\/dc:title>/, titleXml);
  else if (title) out = insertProperty(out, "dc", titleXml);
  if (pdfua) {
    if (/<pdfuaid:part>[\s\S]*?<\/pdfuaid:part>/.test(out)) out = out.replace(/<pdfuaid:part>[\s\S]*?<\/pdfuaid:part>/, `<pdfuaid:part>${pdfua}</pdfuaid:part>`);
    else if (/pdfuaid:part\s*=\s*["']\d+["']/.test(out)) out = out.replace(/pdfuaid:part\s*=\s*["']\d+["']/, `pdfuaid:part="${pdfua}"`);
    else
      out = out.replace(
        /<\/rdf:RDF>/,
        `  <rdf:Description rdf:about="" xmlns:pdfuaid="${NS.pdfuaid}">\n   <pdfuaid:part>${pdfua}</pdfuaid:part>\n  </rdf:Description>\n </rdf:RDF>`,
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
