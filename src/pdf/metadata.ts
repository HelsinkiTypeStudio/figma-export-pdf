// The XMP metadata packet Adobe's apps look for, matching the document information.
import { PDFDocument, PDFRawStream } from "pdf-lib";
import { fromLatin1 } from "./objects";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function utf8Latin1(s: string): string {
  let out = "";
  for (const b of new TextEncoder().encode(s)) out += String.fromCharCode(b);
  return out;
}

export function xmp(doc: PDFDocument, m: { title: string; creator: string; producer: string; date: Date }): PDFRawStream {
  const d = m.date.toISOString().replace(/\.\d+Z$/, "Z");
  const body = `<?xpacket begin="ï»¿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about=""
 xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:xmp="http://ns.adobe.com/xap/1.0/"
 xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
<dc:format>application/pdf</dc:format>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${utf8Latin1(esc(m.title))}</rdf:li></rdf:Alt></dc:title>
<xmp:CreatorTool>${esc(m.creator)}</xmp:CreatorTool>
<xmp:CreateDate>${d}</xmp:CreateDate>
<xmp:ModifyDate>${d}</xmp:ModifyDate>
<xmp:MetadataDate>${d}</xmp:MetadataDate>
<pdf:Producer>${esc(m.producer)}</pdf:Producer>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  // Left uncompressed, as XMP readers expect.
  return doc.context.stream(fromLatin1(body), { Type: "Metadata", Subtype: "XML" });
}
