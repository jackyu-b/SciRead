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

// 5. Wiley-style front page: wide upper-left abstract + narrow right continuation column
//    + bottom-left author/affiliation/ORCID/copyright/DOI misclassified as `text` by PP-DocLayout-S
{
  const boxes = [
    { label: "header", score: 0.75, bbox: [51, 28, 136, 38] },
    { label: "doc_title", score: 0.63, bbox: [50, 72, 460, 92] },
    { label: "text", score: 0.63, bbox: [50, 111, 143, 124] },
    { label: "abstract", score: 0.91, bbox: [46, 156, 364, 390] },
    { label: "text", score: 0.76, bbox: [380, 149, 548, 280] },
    { label: "text", score: 0.8, bbox: [379, 282, 548, 422] },
    { label: "paragraph_title", score: 0.73, bbox: [48, 425, 121, 435] },
    { label: "text", score: 0.95, bbox: [47, 443, 292, 564] },
    { label: "text", score: 0.57, bbox: [47, 584, 194, 629] }, // affiliation mislabeled as text
    { label: "text", score: 0.59, bbox: [48, 639, 290, 703] }, // ORCID/copyright mislabeled as text
    { label: "text", score: 0.47, bbox: [50, 710, 167, 719] }, // DOI mislabeled as text
    { label: "text", score: 0.7, bbox: [303, 424, 546, 641] },
    { label: "text", score: 0.93, bbox: [302, 644, 547, 719] },
    { label: "footer", score: 0.63, bbox: [308, 742, 544, 751] },
  ];
  const spans = [
    { str: "PERSPECTIVE", x0: 51, y0: 30, x1: 120, y1: 37, fontSize: 8 },
    { str: "Revisiting the Definition of Solar Cell Generations", x0: 51, y0: 74, x1: 455, y1: 90, fontSize: 20 },
    { str: "Martina Schmid", x0: 51, y0: 112, x1: 140, y1: 123, fontSize: 12 },
    { str: "Abstract summary sentence.", x0: 51, y0: 170, x1: 340, y1: 181, fontSize: 9.7 },
    { str: "performance, low-cost photovoltaic product.", x0: 384, y0: 160, x1: 545, y1: 170, fontSize: 9 },
    { str: "In recent years, this early categorization.", x0: 384, y0: 290, x1: 545, y1: 300, fontSize: 9 },
    { str: "1. Introduction", x0: 51, y0: 426, x1: 120, y1: 435, fontSize: 11 },
    { str: 'The third generation, of a "high', x0: 51, y0: 455, x1: 280, y1: 465, fontSize: 9 },
    { str: "M. Schmid Faculty of Physics & CENIDE University of Duisburg-Essen Germany E-mail: m@uni-due.de", x0: 51, y0: 590, x1: 190, y1: 625, fontSize: 8 },
    { str: "The ORCID identification number(s) for the author(s) can be found under https://doi.org/10.1002/adom.202300697 © 2023 The Authors.", x0: 51, y0: 642, x1: 286, y1: 695, fontSize: 8 },
    { str: "DOI: 10.1002/adom.202300697", x0: 51, y0: 711, x1: 165, y1: 719, fontSize: 9 },
    { str: "surpassing the Shockley-Queisser limit.", x0: 306, y0: 440, x1: 540, y1: 450, fontSize: 9 },
    { str: "Given the recent development of viewpoints.", x0: 306, y0: 650, x1: 540, y1: 660, fontSize: 9 },
    { str: "2300697 (1 of 7)", x0: 310, y0: 743, x1: 400, y1: 751, fontSize: 7 },
  ];
  const regions = fuseLayoutWithSpans(boxes, spans, 595.3, 782.4);
  const llmText = buildStructuredTextForLlm(regions);
  const idxTitle = llmText.indexOf("Revisiting the Definition");
  const idxAbs = llmText.indexOf("Abstract summary");
  const idxIntro = llmText.indexOf("## 1. Introduction");
  const idxHigh = llmText.indexOf('of a "high');
  const idxPerf = llmText.indexOf("performance, low-cost");
  const idxSurp = llmText.indexOf("surpassing the Shockley");
  const idxGiven = llmText.indexOf("Given the recent development");
  const idxAffil = llmText.indexOf("M. Schmid Faculty of Physics");
  const idxOrcid = llmText.indexOf("The ORCID identification");
  const idxDoi = llmText.indexOf("DOI: 10.1002/adom.202300697");
  assert.ok(idxTitle < idxAbs && idxAbs < idxIntro && idxIntro < idxHigh, "Title -> Abstract -> Intro -> left col");
  assert.ok(idxHigh < idxPerf && idxPerf < idxSurp && idxSurp < idxGiven, "Left col flows into right col (upper narrow -> lower wide)");
  assert.ok(idxGiven < idxAffil && idxAffil < idxOrcid && idxOrcid < idxDoi, "Author/ORCID/DOI footnotes moved cleanly after body");
  assert.ok(!llmText.includes("2300697 (1 of 7)"), "Footer excluded");
  assert.ok(!llmText.includes("PERSPECTIVE"), "Header excluded");
}

// 6. False-positive low-confidence giant `abstract` swallowing right column must be dropped (Dai 2021)
{
  const raw = [
    { label: "text", score: 0.6, bbox: [51, 150, 320, 182] },
    { label: "text", score: 0.5, bbox: [43, 150, 484, 178] }, // wider author line duplicate
    { label: "abstract", score: 0.88, bbox: [48, 221, 368, 415] },
    { label: "abstract", score: 0.51, bbox: [308, 213, 549, 727] }, // bogus right-col abstract
    { label: "text", score: 0.72, bbox: [381, 214, 548, 365] },
    { label: "text", score: 0.81, bbox: [303, 443, 547, 563] },
  ];
  const refined = refineLayoutBoxes(raw, 595.3);
  assert.equal(refined.filter((b) => b.label === "abstract").length, 1, "Bogus low-score abstract dropped");
  const authorBox = refined.find((b) => b.bbox[1] <= 155);
  assert.ok(authorBox && authorBox.bbox[2] >= 480, "Wider author line span preserved during dedup");
}

console.log("ALL LAYOUT FUSION TESTS PASSED");
