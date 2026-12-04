// Tidies a finished page so that strict PDF readers (Adobe InDesign, Acrobat, print RIPs)
// take it without complaint. Figma's export is tagged for accessibility, but the tags live
// in the document's structure tree, which doesn't come along when pages are joined into
// the final file. Left alone, the page would point at a structure that isn't there.
//
// What happens here, on the one-page document before it is joined:
// - all tagging goes: the page's /StructParents and /Tabs, and every marked-content
//   sequence (BDC/BMC ... EMC) in the page and its forms, plus the empty "q Q" left behind;
// - Figma's invisible "FigmaGlyphs" fonts get a box that really encloses their glyphs;
// - Figma clips the page with an alpha mask that is nothing but one opaque rectangle. That
//   mask is swapped for a plain clip, and the form it was drawn through loses its
//   transparency group, so the page no longer counts as transparent.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef } from "pdf-lib";
import { lex, fmt, Token } from "./lexer";
import { asDict, dictGet, fromLatin1, latin1, lookup, pageContent, pageResources, streamBytes } from "./objects";
import { maskRect } from "./assemble";

function newStream(doc: PDFDocument, old: PDFRawStream, content: string): PDFRawStream {
  const fresh = doc.context.flateStream(fromLatin1(content));
  for (const [k, v] of old.dict.entries()) {
    const key = k.decodeText();
    if (key === "Length" || key === "Filter" || key === "DecodeParms") continue;
    fresh.dict.set(k, v);
  }
  return fresh;
}

/** Content with every marked-content operator (and its operands) taken out, and empty "q Q" pairs removed. */
export function stripMarkedContent(content: string): string {
  let tokens: Token[];
  try { tokens = lex(content); } catch { return content; }
  const cut: [number, number][] = [];
  let operandStart = -1;
  let nested = 0;
  for (const t of tokens) {
    if (t.kind === "arrayStart" || t.kind === "dictStart") { if (operandStart < 0) operandStart = t.start; nested++; continue; }
    if (t.kind === "arrayEnd" || t.kind === "dictEnd") { nested--; continue; }
    if (nested > 0) continue;
    if (t.kind !== "op") { if (operandStart < 0) operandStart = t.start; continue; }
    if (["BDC", "BMC", "EMC", "MP", "DP"].includes(t.value)) cut.push([operandStart < 0 ? t.start : operandStart, t.end]);
    operandStart = -1;
  }
  let out = content;
  for (let i = cut.length - 1; i >= 0; i--) out = out.slice(0, cut[i][0]) + out.slice(cut[i][1]);
  // "q Q" with nothing between draws nothing; repeat for nested ones.
  for (;;) {
    const ops = lex(out);
    const drop: [number, number][] = [];
    for (let i = 0; i + 1 < ops.length; i++) {
      const a = ops[i], b = ops[i + 1];
      if (a.kind === "op" && a.value === "q" && b.kind === "op" && b.value === "Q") { drop.push([a.start, b.end]); i++; }
    }
    if (!drop.length) break;
    for (let i = drop.length - 1; i >= 0; i--) out = out.slice(0, drop[i][0]) + out.slice(drop[i][1]);
  }
  return out.replace(/\n{2,}/g, "\n");
}

function isForm(o: PDFObject | undefined): o is PDFRawStream {
  return o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype"))?.toString() === "/Form";
}

/** Removes all tagging from the document: page, forms and annotations. */
function stripTagging(doc: PDFDocument) {
  const ctx = doc.context;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (isForm(obj)) {
      const before = latin1(streamBytes(obj));
      const after = stripMarkedContent(before);
      const fresh = after === before ? obj : newStream(doc, obj, after);
      fresh.dict.delete(PDFName.of("StructParent"));
      fresh.dict.delete(PDFName.of("StructParents"));
      if (fresh !== obj) ctx.assign(ref, fresh);
    } else if (obj instanceof PDFDict) {
      obj.delete(PDFName.of("StructParent"));
    }
  }
  for (const page of doc.getPages()) {
    page.node.delete(PDFName.of("StructParents"));
    page.node.delete(PDFName.of("Tabs"));
    const content = pageContent(doc, page);
    const after = stripMarkedContent(content);
    if (after !== content) setPageContent(doc, page.node, after);
  }
  const cat = doc.catalog;
  for (const k of ["StructTreeRoot", "MarkInfo", "RoleMap"]) cat.delete(PDFName.of(k));
}

function setPageContent(doc: PDFDocument, node: PDFDict, content: string) {
  const old = node.get(PDFName.of("Contents"));
  const refs: PDFRef[] = old instanceof PDFRef ? [old] : [];
  const arr = lookup(doc, old);
  if (arr instanceof PDFArray) for (let i = 0; i < arr.size(); i++) { const r = arr.get(i); if (r instanceof PDFRef) refs.push(r); }
  node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(fromLatin1(content))));
  for (const r of refs) doc.context.delete(r);
}

/**
 * Figma's invisible text fonts say their glyphs fit in [0 0 1 1], but glyphs reach below
 * the baseline. Gives each Type 3 font the union of its glyph boxes, and drops an empty
 * /Resources.
 */
function fixType3Fonts(doc: PDFDocument) {
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of("Subtype"))?.toString() !== "/Type3") continue;
    const procs = asDict(dictGet(doc, obj, "CharProcs"));
    let box: number[] | undefined;
    for (const [, v] of procs?.entries() ?? []) {
      const p = lookup(doc, v);
      if (!(p instanceof PDFRawStream)) continue;
      const t = latin1(streamBytes(p)).trim().split(/\s+/);
      if (t[6] !== "d1") continue;
      const [, , a, b, c, d] = t.slice(0, 6).map(Number);
      const g = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
      if (g.some((n) => !isFinite(n))) continue;
      box = box ? [Math.min(box[0], g[0]), Math.min(box[1], g[1]), Math.max(box[2], g[2]), Math.max(box[3], g[3])] : g;
    }
    obj.set(PDFName.of("FontBBox"), doc.context.obj((box ?? [0, 0, 0, 0]).map((n) => PDFNumber.of(Number(fmt(n))))));
    const res = asDict(dictGet(doc, obj, "Resources"));
    if (res && res.keys().length === 0) obj.delete(PDFName.of("Resources"));
  }
}

const NORMAL = ["/Normal", "/Compatible"];

/** The clip rectangle that can replace this graphics state, if all it does is mask a rectangle. */
function maskOnlyRect(doc: PDFDocument, gs: PDFDict | undefined): number[] | undefined {
  if (!gs) return undefined;
  for (const [k, v0] of gs.entries()) {
    const key = k.decodeText();
    const v = lookup(doc, v0);
    if (key === "Type" || key === "SMask") continue;
    if ((key === "ca" || key === "CA") && v instanceof PDFNumber && v.asNumber() === 1) continue;
    if (key === "AIS" && v?.toString() === "false") continue;
    if (key === "BM") {
      if (v instanceof PDFArray && v.size() === 1 && NORMAL.includes(lookup(doc, v.get(0))!.toString())) continue;
      if (v && NORMAL.includes(v.toString())) continue;
    }
    return undefined;
  }
  const mask = asDict(dictGet(doc, gs, "SMask"));
  const r = mask && maskRect(doc, mask);
  return r ? [r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0] : undefined;
}

/**
 * In the page's own content: a graphics state that only masks a rectangle becomes a clip
 * to that rectangle, and a form drawn under plain painting loses its transparency group.
 * Anything less simple than Figma's usual pattern leaves the page as it is.
 */
function dropOpaqueMasks(doc: PDFDocument) {
  for (const page of doc.getPages()) {
    const res = pageResources(doc, page);
    const states = asDict(dictGet(doc, res, "ExtGState"));
    const xobjects = asDict(dictGet(doc, res, "XObject"));
    const content = pageContent(doc, page);
    let tokens: Token[];
    try { tokens = lex(content); } catch { continue; }

    const stack: { plain: boolean; clipped: boolean }[] = [];
    let plain = true;      // painting now looks the same as painting plainly, once masks become clips
    let clipped = false;   // a mask turned into a clip is in effect
    let unsure = false;
    const replace: { start: number; end: number; text: string }[] = [];
    const plainForms = new Set<PDFRawStream>();
    const otherForms = new Set<PDFRawStream>();
    let name: { value: string; start: number } | undefined;
    for (const t of tokens) {
      if (t.kind === "name") { name = t; continue; }
      if (t.kind !== "op") { if (t.kind !== "num") name = undefined; continue; }
      if (t.value === "q") stack.push({ plain, clipped });
      else if (t.value === "Q") ({ plain, clipped } = stack.pop() ?? { plain: true, clipped: false });
      else if (t.value === "gs" && name) {
        const gs = asDict(lookup(doc, states?.get(PDFName.of(name.value))));
        const r = maskOnlyRect(doc, gs);
        // A later state that changes the mask again would make the clip wrong.
        if (clipped && (!gs || gs.has(PDFName.of("SMask")))) { unsure = true; break; }
        if (r) {
          replace.push({ start: name.start, end: t.end, text: `${r.map(fmt).join(" ")} re W n` });
          clipped = true;
        } else {
          plain = plain && !!gs && isPlain(doc, gs);
        }
      } else if (t.value === "Do" && name) {
        const f = lookup(doc, xobjects?.get(PDFName.of(name.value)));
        if (isForm(f)) (plain ? plainForms : otherForms).add(f);
      }
      name = undefined;
    }
    if (unsure) continue;
    if (replace.length) {
      let out = content;
      for (let i = replace.length - 1; i >= 0; i--) out = out.slice(0, replace[i].start) + replace[i].text + out.slice(replace[i].end);
      setPageContent(doc, page.node, out);
    }
    for (const f of plainForms) {
      if (otherForms.has(f)) continue;
      const g = asDict(dictGet(doc, f.dict, "Group"));
      if (!g || dictGet(doc, g, "S")?.toString() !== "/Transparency") continue;
      // An isolated or knockout group can look different from its contents drawn directly.
      if (dictGet(doc, g, "I")?.toString() === "true" || dictGet(doc, g, "K")?.toString() === "true") continue;
      f.dict.delete(PDFName.of("Group"));
    }
  }
}

/** A graphics state with full opacity, normal blending and no mask. */
function isPlain(doc: PDFDocument, gs: PDFDict): boolean {
  for (const k of ["ca", "CA"]) {
    const v = dictGet(doc, gs, k);
    if (v instanceof PDFNumber && v.asNumber() < 1) return false;
  }
  const bm = dictGet(doc, gs, "BM");
  if (bm instanceof PDFArray) { if (bm.size() !== 1 || !NORMAL.includes(lookup(doc, bm.get(0))!.toString())) return false; }
  else if (bm && !NORMAL.includes(bm.toString())) return false;
  const mask = dictGet(doc, gs, "SMask");
  return !mask || mask.toString() === "/None";
}

/** Run on each one-page document just before the pages are joined. */
export function cleanPage(doc: PDFDocument) {
  stripTagging(doc);
  fixType3Fonts(doc);
  dropOpaqueMasks(doc);
}

/** The language Figma's own export gives, kept for the final file. */
export function catalogExtras(doc: PDFDocument): { lang?: PDFObject } {
  return { lang: dictGet(doc, doc.catalog, "Lang") };
}
