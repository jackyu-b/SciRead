import assert from "node:assert/strict";
import {
  buildSegmentsForMt,
  buildStructuredTextForLlm,
  fuseLayoutWithSpans,
  orderLayoutBoxesXYCut,
  refineLayoutBoxes,
} from "../src/lib/layoutFusion.ts";

// 1. Same-band X-cut-first reading order (Nature Photonics Fig. 1 caption bug:
//    right half y0 is 1px higher than left half -> naive Y-first fails, X-cut-first succeeds!)
{
  const boxes = [
    { label: "chart", score: 0.96, bbox: [30, 50, 560, 320] },
    { label: "chart_title", score: 0.85, bbox: [30, 331, 285, 410] }, // left caption (y=331)
    { label: "chart_title", score: 0.84, bbox: [305, 330, 560, 410] }, // right caption (y=330, 1px higher!)
    { label: "text", score: 0.94, bbox: [30, 430, 285, 700] },
    { label: "text", score: 0.93, bbox: [305, 428, 560, 700] },
  ];
  const ordered = orderLayoutBoxesXYCut(boxes);
  const captions = ordered.filter((b) => b.label === "chart_title");
  assert.equal(captions[0].bbox[0], 30, "Left caption half must precede right caption half");
  assert.equal(captions[1].bbox[0], 305);
  const texts = ordered.filter((b) => b.label === "text");
  assert.equal(texts[0].bbox[0], 30, "Left text column must precede right text column");
  assert.equal(texts[1].bbox[0], 305);
}

// 2. Non-equal-width two-column layout (narrow left sidebar 32%, wide right body 60%)
{
  const boxes = [
    { label: "doc_title", score: 0.95, bbox: [30, 40, 560, 85] },
    { label: "text", score: 0.91, bbox: [30, 100, 195, 500] },  // narrow left column (30..195)
    { label: "text", score: 0.92, bbox: [215, 98, 560, 500] }, // wide right column (215..560)
  ];
  const ordered = orderLayoutBoxesXYCut(boxes);
  assert.equal(ordered[0].label, "doc_title");
  assert.equal(ordered[1].bbox[0], 30, "Narrow left col must come before wide right col");
  assert.equal(ordered[2].bbox[0], 215);
}

// 3. Horizontal same-line fragment merge + inline formula suppression (textbook_bower bug)
{
  const raw = [
    { label: "text", score: 0.72, bbox: [50, 120, 120, 134] },
    { label: "formula", score: 0.58, bbox: [122, 121, 155, 134] }, // tiny inline math
    { label: "text", score: 0.71, bbox: [158, 120, 340, 134] },
    { label: "formula", score: 0.94, bbox: [160, 220, 380, 260] }, // real display formula
    { label: "formula_number", score: 0.9, bbox: [500, 232, 525, 248] },
  ];
  const refined = refineLayoutBoxes(raw, 594);
  const textBoxes = refined.filter((b) => b.label === "text");
  const formulaBoxes = refined.filter((b) => b.label === "formula");
  assert.equal(textBoxes.length, 1, "Same-line fragments must merge into one text box");
  assert.deepEqual(textBoxes[0].bbox, [50, 120, 340, 134]);
  assert.equal(formulaBoxes.length, 1, "Inline formula dropped, display formula kept");
  assert.equal(formulaBoxes[0].bbox[2], 525, "formula_number merged into display formula box");
}

// 4. Span fusion masks out chart/header/footer noise and separates MT segments cleanly
{
  const boxes = [
    { label: "header", score: 0.9, bbox: [30, 10, 560, 28] },
    { label: "chart", score: 0.95, bbox: [30, 40, 560, 200] },
    { label: "paragraph_title", score: 0.9, bbox: [30, 220, 280, 240] },
    { label: "text", score: 0.92, bbox: [30, 248, 280, 310] },
    { label: "formula", score: 0.94, bbox: [60, 320, 260, 355] },
    { label: "footer", score: 0.9, bbox: [30, 760, 560, 780] },
  ];
  const spans = [
    { str: "Journal Header", x0: 40, y0: 14, x1: 120, y1: 24, fontSize: 9 },
    { str: "Oxford PV 29.5%", x0: 120, y0: 100, x1: 210, y1: 112, fontSize: 8 },
    { str: "1. Introduction", x0: 35, y0: 224, x1: 140, y1: 238, fontSize: 12 },
    { str: "Stress equals stiffness times strain.", x0: 35, y0: 255, x1: 240, y1: 268, fontSize: 10 },
    { str: "sigma = E eps", x0: 80, y0: 330, x1: 180, y1: 344, fontSize: 10 },
    { str: "Page 2", x0: 260, y0: 764, x1: 300, y1: 774, fontSize: 9 },
  ];
  const regions = fuseLayoutWithSpans(boxes, spans, 595);
  assert.equal(regions.length, 3, "header/chart/footer must be excluded");
  const llmText = buildStructuredTextForLlm(regions);
  assert.ok(!llmText.includes("Oxford PV"), "Chart label noise must NOT leak into prose");
  assert.ok(!llmText.includes("Journal Header"));
  assert.ok(llmText.includes("## 1. Introduction"));
  assert.ok(llmText.includes("[独立公式 #1 原提取片段]: sigma = E eps"));

  const mtSegs = buildSegmentsForMt(regions);
  assert.equal(mtSegs.length, 3);
  assert.equal(mtSegs[0].kind, "heading");
  assert.equal(mtSegs[1].kind, "text");
  assert.equal(mtSegs[2].kind, "formula", "MT must keep display formula as protected crop segment");
}

console.log("ALL LAYOUT FUSION TESTS PASSED");
