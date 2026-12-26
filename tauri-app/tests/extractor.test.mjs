import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pdfjsLib from "../node_modules/pdfjs-dist/legacy/build/pdf.mjs";
import {
  cleanText,
  extractFromSpans,
  joinBlockLines,
  pdfjsItemsToSpans,
} from "../src/lib/pdfExtractor.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const samplePdf = path.resolve(__dirname, "../../samples/stem_sample.pdf");

// 1. Ligature & whitespace cleanup
assert.equal(cleanText("ef\ufb01cient\u00a0\ufb02ow\u00adtest"), "efficient flowtest");

// 2. Scientific de-hyphenation vs prefix preservation
assert.equal(
  joinBlockLines(["conti-", "nuum mechanics"]),
  "continuum mechanics",
);
assert.equal(
  joinBlockLines(["non-", "linear behavior"]),
  "non-linear behavior",
);
assert.equal(
  joinBlockLines(["quasi-", "static loading"]),
  "quasi-static loading",
);

// 3. Equation line break preservation
const eqJoined = joinBlockLines([
  "div(sigma) + rho * b = 0 (1)",
  "where sigma is the stress tensor.",
]);
assert.ok(eqJoined.includes("\n"), "Equation (1) should keep trailing line break");

// 4. Real STEM dual-column PDF extraction
const data = new Uint8Array(fs.readFileSync(samplePdf));
const doc = await pdfjsLib.getDocument({ data, verbosity: 0 }).promise;
assert.equal(doc.numPages, 3);

const p1 = await doc.getPage(1);
const vp1 = p1.getViewport({ scale: 1.0 });
const tc1 = await p1.getTextContent();
const text1 = extractFromSpans(pdfjsItemsToSpans(tc1.items, vp1.height), vp1.width, vp1.height);

// Abstract must stay intact as one paragraph
assert.ok(
  text1.includes("second-order convergence in the energy norm for both quasi-static and transient regimes."),
  "Abstract trailing line should remain joined with abstract paragraph",
);
// Reading order: Section 1 must appear before Section 2 (left col before right col)
const idx1 = text1.indexOf("1. Introduction");
const idx2 = text1.indexOf("2. Thermodynamic Framework");
const idxVol = text1.indexOf("volumetric locking");
assert.ok(idx1 >= 0 && idx2 > idx1 && idxVol < idx2, "Left column must finish before right column");
assert.ok(text1.includes("Table 1. Baseline material properties"), "Table 1 should be extracted");

const p2 = await doc.getPage(2);
const vp2 = p2.getViewport({ scale: 1.0 });
const tc2 = await p2.getTextContent();
const text2 = extractFromSpans(pdfjsItemsToSpans(tc2.items, vp2.height), vp2.width, vp2.height);
assert.ok(text2.includes("Navier-Stokes"), "Page 2 content extracted");
assert.ok(text2.includes("Fig. 1."), "Fig. 1 caption extracted");

const p3 = await doc.getPage(3);
const vp3 = p3.getViewport({ scale: 1.0 });
const tc3 = await p3.getTextContent();
const text3 = extractFromSpans(pdfjsItemsToSpans(tc3.items, vp3.height), vp3.width, vp3.height);
assert.ok(text3.includes("4. Numerical Convergence"), "Page 3 heading extracted");
assert.ok(text3.includes("References"), "References extracted");

console.log("ALL EXTRACTOR TESTS PASSED");
