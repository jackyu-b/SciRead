import assert from "node:assert/strict";
import fs from "node:fs";
import * as pdfjsLib from "../node_modules/pdfjs-dist/legacy/build/pdf.mjs";
import { formatPageLabel, pickDominantPage } from "../src/lib/pageTracker.ts";

// Viewport: height 800px, top 0 -> [0, 800]

// 1. Exact user screenshot scenario:
//    PDF page 36 (idx 35) occupies ~82% (0..656), PDF page 37 (idx 36) peeks in ~16% (672..800)
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 35, top: -180, bottom: 656 }, // visible 656px (82%)
      { pageIndex: 36, top: 672, bottom: 1620 }, // visible 128px (16%)
    ],
    35,
  );
  assert.equal(picked, 35, "Must stay on page 36 (idx 35) when page 37 only peeks in at bottom");
}

// 2. Same scenario even if state happened to start on page 36 (idx 35) with even smaller peek (8%)
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 35, top: -200, bottom: 720 }, // visible 720px
      { pageIndex: 36, top: 736, bottom: 1680 }, // visible 64px
    ],
    35,
  );
  assert.equal(picked, 35);
}

// 3. Hysteresis near 50/50 split: 46% vs 52% (delta 6% < 8% margin) -> do NOT flicker
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 35, top: -500, bottom: 368 }, // visible 368px (46%)
      { pageIndex: 36, top: 384, bottom: 1300 }, // visible 416px (52%)
    ],
    35,
  );
  assert.equal(picked, 35, "Hysteresis should prevent premature switch near 50/50 boundary");
}

// 4. Genuine scroll past majority: page 37 occupies 62% -> switch to idx 36
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 35, top: -600, bottom: 288 }, // visible 288px (36%)
      { pageIndex: 36, top: 304, bottom: 1200 }, // visible 496px (62%)
    ],
    35,
  );
  assert.equal(picked, 36, "Must switch to page 37 (idx 36) once it dominates viewport");
}

// 5. Reverse scrolling back up: page 36 dominates again (64%) -> switch back to idx 35
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 35, top: -300, bottom: 512 }, // visible 512px (64%)
      { pageIndex: 36, top: 528, bottom: 1400 }, // visible 272px (34%)
    ],
    36,
  );
  assert.equal(picked, 35, "Must switch back to page 36 (idx 35) when scrolling upward");
}

// 6. Current page completely off-screen -> immediate switch
{
  const picked = pickDominantPage(
    0,
    800,
    [{ pageIndex: 99, top: 100, bottom: 1050 }],
    35,
  );
  assert.equal(picked, 99, "Must immediately adopt visible page if current page left viewport");
}

// 7. Current page almost gone (<15%), challenger larger -> switch
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 35, top: -800, bottom: 80 }, // 10%
      { pageIndex: 36, top: 96, bottom: 320 },  // short page 224px (28%)
    ],
    35,
  );
  assert.equal(picked, 36);
}

// 8. Last page peeking slightly at bottom should NOT hijack penultimate page
{
  const picked = pickDominantPage(
    0,
    800,
    [
      { pageIndex: 772, top: -150, bottom: 600 }, // 75%
      { pageIndex: 773, top: 616, bottom: 800 },  // 23%
    ],
    772,
  );
  assert.equal(picked, 772);
}

// 9. Distinct physical vs printed page labels on REAL 774-page textbook
const textbookPath =
  "D:\\浏览器下载\\Applied Mechanics of Solids (Allan F. Bower) (z-library.sk, 1lib.sk, z-lib.sk).pdf";
if (fs.existsSync(textbookPath)) {
  const data = new Uint8Array(fs.readFileSync(textbookPath));
  const doc = await pdfjsLib.getDocument({ data, verbosity: 0 }).promise;
  assert.equal(doc.numPages, 774, "Expected 774 physical pages");
  const labels = await doc.getPageLabels();
  assert.ok(Array.isArray(labels) && labels.length === 774, "Expected 774 pageLabels");

  const l36 = formatPageLabel(35, labels);
  assert.equal(l36.physical, 36);
  assert.equal(l36.printed, "13");

  const l37 = formatPageLabel(36, labels);
  assert.equal(l37.physical, 37);
  assert.equal(l37.printed, "14");

  const lCover = formatPageLabel(0, labels);
  assert.equal(lCover.physical, 1);
  assert.equal(lCover.printed, "Cover");

  console.log("VERIFIED 774-PAGE TEXTBOOK LABELS:", { lCover, l36, l37 });
} else {
  console.log("SKIPPED local textbook check (file missing)");
}

// 10. Identical label collapses printed to null
assert.deepEqual(formatPageLabel(4, ["1", "2", "3", "4", "5"]), {
  physical: 5,
  printed: null,
});

console.log("ALL PAGE TRACKER TESTS PASSED");
