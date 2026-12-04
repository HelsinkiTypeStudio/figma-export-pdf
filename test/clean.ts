// Checks the tidy-up done before pages are joined (src/pdf/clean.ts) on a small page built
// the way Figma builds its exports: tagged content, a slide drawn through a form with a
// transparency group and an opaque rectangle mask, and an invisible Type 3 text layer.
// Writes before.pdf and after.pdf into the given folder, so they can be compared.
//
// node test/run.mjs --clean <output folder>
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, PDFName, PDFDict, PDFRawStream } from "pdf-lib";
import { cleanPage } from "../src/pdf/clean";
import { latin1, streamBytes, pageContent } from "../src/pdf/objects";

const outDir = process.argv[2] ?? "test/.build";
mkdirSync(outDir, { recursive: true });

async function figmaLikePage(): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([400, 300]);
  const enc = (s: string) => new TextEncoder().encode(s);
  const formContent =
    "/Span <</MCID 0>> BDC q Q EMC\n" +
    "/Artifact BMC 0.98 0.61 0.15 rg 0 0 400 300 re f* EMC\n" +
    "/Span <</MCID 1>> BDC 1 1 1 rg 0 0 400 300 re f EMC\n" +
    "/Span <</MCID 2>> BDC q 0 0 1 rg 50 100 m 150 100 l 150 200 l 50 200 l h f Q EMC\n";
  const form = ctx.stream(enc(formContent), {
    Type: "XObject", Subtype: "Form", BBox: [0, 0, 400, 300],
    Group: { S: "Transparency", CS: "DeviceRGB" }, Resources: {},
  });
  const mask = ctx.stream(enc("0 0 0 rg 0 0 400 300 re f"), { Type: "XObject", Subtype: "Form", BBox: [0, 0, 400, 300], Group: { S: "Transparency", CS: "DeviceGray" } });
  const gs = ctx.obj({ Type: "ExtGState", SMask: { Type: "Mask", S: "Alpha", G: ctx.register(mask) } });
  const proc = ctx.stream(enc("0.5 0 0 -0.014 0.48 0.7 d1"));
  const t3 = ctx.obj({
    Type: "Font", Subtype: "Type3", Name: "FigmaGlyphs", FontBBox: [0, 0, 1, 1], FontMatrix: [1, 0, 0, 1, 0, 0],
    CharProcs: { g1: ctx.register(proc) }, Encoding: { Type: "Encoding", Differences: [1, "g1"] },
    FirstChar: 1, LastChar: 1, Widths: [0.5], Resources: {},
  });
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: { Fm1: ctx.register(form) }, ExtGState: { Gs1: gs }, Font: { F1: ctx.register(t3) } }));
  page.node.set(PDFName.of("StructParents"), ctx.obj(0));
  page.node.set(PDFName.of("Tabs"), PDFName.of("S"));
  const content = "q /Gs1 gs /Fm1 Do Q\n/Span <</MCID 3>> BDC q 1 0 0 1 50 100 cm BT 3 Tr /F1 1 Tf /F1 1 Tf 20 0 0 20 0 0 Tm [(\\001)] TJ ET Q EMC\n";
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(enc(content))));
  return doc;
}

function check(cond: boolean, what: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${what}`);
  if (!cond) process.exitCode = 1;
}

async function main() {
  const src = await figmaLikePage();
  writeFileSync(join(outDir, "before.pdf"), await src.save());
  cleanPage(src);
  const out = await PDFDocument.create();
  const [p] = await out.copyPages(src, [0]);
  out.addPage(p);
  const bytes = await out.save({ useObjectStreams: true });
  writeFileSync(join(outDir, "after.pdf"), bytes);

  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(0);
  const content = pageContent(doc, page);
  check(!page.node.has(PDFName.of("StructParents")) && !page.node.has(PDFName.of("Tabs")), "page has no /StructParents or /Tabs");
  let forms = "";
  let groups = 0;
  let bbox = "";
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype"))?.toString() === "/Form") {
      forms += latin1(streamBytes(o));
      if (o.dict.has(PDFName.of("Group")) && !latin1(streamBytes(o)).startsWith("0 0 0 rg")) groups++;
    }
    if (o instanceof PDFDict && o.get(PDFName.of("Subtype"))?.toString() === "/Type3") bbox = o.get(PDFName.of("FontBBox"))!.toString();
  }
  const all = content + forms;
  check(!/BDC|BMC|EMC|MCID/.test(all), "no marked content left");
  check(!/\bq\s+Q\b/.test(all), "no empty q Q");
  check(!/\bgs\b/.test(content) && /0 0 400 300 re W n/.test(content), "opaque mask turned into a clip");
  check(groups === 0, "slide form has no transparency group");
  check(bbox.replace(/\s+/g, " ") === "[ 0 -0.014 0.48 0.7 ]", `Type 3 FontBBox is the glyph box (${bbox})`);
}
main();
