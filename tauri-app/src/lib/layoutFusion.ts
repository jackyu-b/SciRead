/**
 * Model-assisted document layout fusion, horizontal fragment merging,
 * same-band X-cut-first XY-Cut reading order, and native PDF span binding.
 *
 * Defines a generic `LayoutDetector` interface so future models (e.g. DocLayout-YOLO)
 * can plug in cleanly without changing callers or full-page translation flow.
 */

import { cleanText, isAcademicMetadataBlock, joinBlockLines, type RawPdfSpan } from "./pdfExtractor.ts";

export type LayoutLabel =
  | "paragraph_title"
  | "image"
  | "text"
  | "number"
  | "abstract"
  | "content"
  | "figure_title"
  | "formula"
  | "table"
  | "table_title"
  | "reference"
  | "doc_title"
  | "footnote"
  | "header"
  | "algorithm"
  | "footer"
  | "seal"
  | "chart_title"
  | "chart"
  | "formula_number"
  | "header_image"
  | "footer_image"
  | "aside_text";

export interface LayoutBox {
  label: LayoutLabel;
  score: number;
  bbox: [number, number, number, number]; // [x0, y0, x1, y1] in PDF points
}

export interface FusedRegion {
  order: number;
  label: LayoutLabel;
  score: number;
  bbox: [number, number, number, number];
  text: string;
  isFormula: boolean;
  isProtectedVisual: boolean;
}

/** Generic detector extension interface for future pluggable ONNX models. */
export interface LayoutDetector {
  readonly key: string;
  detect(imageRgba: Uint8ClampedArray, imgW: number, imgH: number, pageW: number, pageH: number): Promise<{
    boxes: LayoutBox[];
    inferMs: number;
  }>;
}

export const PP_DOCLAYOUT_S_KEY = "pp-doclayout-s@v1";

export const PP_DOCLAYOUT_S_LABELS: LayoutLabel[] = [
  "paragraph_title",
  "image",
  "text",
  "number",
  "abstract",
  "content",
  "figure_title",
  "formula",
  "table",
  "table_title",
  "reference",
  "doc_title",
  "footnote",
  "header",
  "algorithm",
  "footer",
  "seal",
  "chart_title",
  "chart",
  "formula_number",
  "header_image",
  "footer_image",
  "aside_text",
];

const HEADER_CLASSES = new Set<LayoutLabel>(["header", "header_image"]);
const FOOTER_CLASSES = new Set<LayoutLabel>(["footer", "footer_image", "number", "aside_text"]);
const SKIP_VISUAL_CLASSES = new Set<LayoutLabel>(["image", "chart", "header_image", "footer_image", "seal"]);
const FORMULA_CLASSES = new Set<LayoutLabel>(["formula", "formula_number"]);
const MERGEABLE_TEXT_CLASSES = new Set<LayoutLabel>(["text", "abstract", "figure_title", "chart_title", "table_title"]);

function boxW(b: LayoutBox): number {
  return b.bbox[2] - b.bbox[0];
}
function boxH(b: LayoutBox): number {
  return b.bbox[3] - b.bbox[1];
}
function vertOverlap(a: LayoutBox, b: LayoutBox): number {
  return Math.max(0, Math.min(a.bbox[3], b.bbox[3]) - Math.max(a.bbox[1], b.bbox[1]));
}
function horizOverlap(a: LayoutBox, b: LayoutBox): number {
  return Math.max(0, Math.min(a.bbox[2], b.bbox[2]) - Math.max(a.bbox[0], b.bbox[0]));
}
function boxIoU(a: LayoutBox, b: LayoutBox): number {
  const inter = vertOverlap(a, b) * horizOverlap(a, b);
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, boxW(a) * boxH(a));
  const areaB = Math.max(1e-6, boxW(b) * boxH(b));
  return inter / (areaA + areaB - inter);
}
function areaRatioInside(inner: LayoutBox, outer: LayoutBox): number {
  const inter = vertOverlap(inner, outer) * horizOverlap(inner, outer);
  const innerArea = Math.max(1e-6, boxW(inner) * boxH(inner));
  return inter / innerArea;
}

/**
 * Post-process raw PP-DocLayout-S boxes to fix the two defects observed on real journals:
 * 1. Suppress tiny inline `formula` detections that sit inside single-line prose (`f_i(\xi_k)`).
 * 2. Merge horizontally adjacent / overlapping same-line text fragments (`4:text | 5:text | 6:text`).
 * 3. Deduplicate high-IoU overlapping boxes of the same label (keep larger/higher-score box).
 */
export function refineLayoutBoxes(rawBoxes: LayoutBox[], pageWidth: number): LayoutBox[] {
  if (rawBoxes.length === 0) return [];

  // 1) Deduplicate high-IoU same-label boxes (prefer fuller width when scores are close,
  //    avoiding Dai 2021 author line truncation where narrower 0.60 box beats wider 0.50 box!)
  const sortedByScore = [...rawBoxes].sort((a, b) => b.score - a.score);
  const deduped: LayoutBox[] = [];
  for (const b of sortedByScore) {
    const dupIdx = deduped.findIndex(
      (k) =>
        k.label === b.label &&
        (boxIoU(k, b) > 0.55 || areaRatioInside(b, k) > 0.85),
    );
    if (dupIdx === -1) {
      deduped.push({ ...b, bbox: [...b.bbox] as [number, number, number, number] });
    } else {
      const k = deduped[dupIdx];
      // If the lower-score duplicate is a thin single/double-line text box that fully covers `k`
      // and extends substantially wider, keep its wider horizontal span.
      if (
        k.label === "text" &&
        Math.max(boxH(k), boxH(b)) <= 45 &&
        areaRatioInside(k, b) > 0.8 &&
        boxW(b) > boxW(k) * 1.15 &&
        k.score - b.score < 0.2
      ) {
        k.bbox = [
          Math.min(k.bbox[0], b.bbox[0]),
          Math.min(k.bbox[1], b.bbox[1]),
          Math.max(k.bbox[2], b.bbox[2]),
          Math.max(k.bbox[3], b.bbox[3]),
        ];
      }
    }
  }

  // 1b) Drop low-confidence giant `abstract` boxes that swallow multiple higher-confidence `text` boxes
  //     (fixes PP-DocLayout-S false-positive right-column abstract on Wiley Dai 2021 p.1!)
  const confidentTexts = deduped.filter((b) => b.label === "text" && b.score >= 0.65);
  const cleanedDeduped = deduped.filter((b) => {
    if (b.label !== "abstract" || b.score >= 0.62) return true;
    const enclosedTexts = confidentTexts.filter((t) => areaRatioInside(t, b) > 0.6).length;
    return enclosedTexts < 2;
  });

  // 2) Merge overlapping / horizontally adjacent same-line text fragments
  const mergeSameLineFragments = (items: LayoutBox[]): LayoutBox[] => {
    let list = items.map((b) => ({ ...b, bbox: [...b.bbox] as [number, number, number, number] }));
    let changed = true;
    while (changed) {
      changed = false;
      const next: LayoutBox[] = [];
      const used = new Array<boolean>(list.length).fill(false);

      for (let i = 0; i < list.length; i++) {
        if (used[i]) continue;
        let cur = list[i];
        used[i] = true;

        if (MERGEABLE_TEXT_CLASSES.has(cur.label)) {
          for (let j = i + 1; j < list.length; j++) {
            if (used[j]) continue;
            const other = list[j];
            if (other.label !== cur.label) continue;

            const minH = Math.min(boxH(cur), boxH(other));
            const maxH = Math.max(boxH(cur), boxH(other));
            const vOv = vertOverlap(cur, other);
            const hGap = Math.max(other.bbox[0] - cur.bbox[2], cur.bbox[0] - other.bbox[2]);
            // Avoid merging two distinct columns (gutter is typically >= 16-24pt & boxes are tall paragraphs)
            const looksLikeTwoColumns = maxH > 55 && hGap > Math.max(10, pageWidth * 0.02);
            const sameThinLine = minH > 0 && vOv / minH >= 0.58 && maxH <= 38;
            // Never merge two tall `abstract` blocks sideways across columns
            const sameWideBand =
              cur.label !== "abstract" && minH > 0 && vOv / minH >= 0.72 && hGap < 8;
            const maxLineGap = maxH <= 26 ? Math.max(52, maxH * 4.0) : Math.max(24, maxH * 2.2);

            if (!looksLikeTwoColumns && ((sameThinLine && hGap <= maxLineGap) || sameWideBand)) {
              cur = {
                label: cur.label,
                score: Math.max(cur.score, other.score),
                bbox: [
                  Math.min(cur.bbox[0], other.bbox[0]),
                  Math.min(cur.bbox[1], other.bbox[1]),
                  Math.max(cur.bbox[2], other.bbox[2]),
                  Math.max(cur.bbox[3], other.bbox[3]),
                ],
              };
              used[j] = true;
              changed = true;
            }
          }
        }
        next.push(cur);
      }
      list = next;
    }
    return list;
  };

  let refined = mergeSameLineFragments(cleanedDeduped);

  // 3) Drop tiny inline formula boxes sandwiched inside a single horizontal prose line
  //    (they break sentences into pieces; keep real display formulas untouched!)
  const proseBoxes = refined.filter((b) => MERGEABLE_TEXT_CLASSES.has(b.label));
  refined = refined.filter((b) => {
    if (b.label !== "formula") return true;
    const h = boxH(b);
    const w = boxW(b);
    if (h >= 24 || w > pageWidth * 0.25 || b.score >= 0.78) return true;
    const inlineWithProse = proseBoxes.some((pb) => {
      const vOv = vertOverlap(b, pb);
      const minH = Math.min(h, boxH(pb));
      const overlapsOrSandwiched =
        areaRatioInside(b, pb) > 0.45 ||
        (minH > 0 && vOv / minH > 0.65 && boxH(pb) <= 28 && horizOverlap(b, pb) > -18);
      return overlapsOrSandwiched;
    });
    return !inlineWithProse;
  });

  // 4) Run one more pass of same-line merging in case removing an inline formula bridged two halves
  refined = mergeSameLineFragments(refined);

  // 5) Pair adjacent formula_number boxes with their formula row if vertically aligned (keeps numbering clean)
  const formulas = refined.filter((b) => b.label === "formula");
  const keep: LayoutBox[] = [];
  for (const b of refined) {
    if (b.label === "formula_number") {
      const host = formulas.find(
        (f) =>
          vertOverlap(b, f) >= Math.min(boxH(b), boxH(f)) * 0.35 &&
          Math.abs(b.bbox[0] - f.bbox[2]) < pageWidth * 0.25,
      );
      if (host) {
        host.bbox[2] = Math.max(host.bbox[2], b.bbox[2]);
        host.bbox[1] = Math.min(host.bbox[1], b.bbox[1]);
        host.bbox[3] = Math.max(host.bbox[3], b.bbox[3]);
        continue;
      }
    }
    keep.push(b);
  }
  return keep;
}

/**
 * Recursive X-cut-first XY-Cut reading order recovery.
 *
 * Key fix over naive Y-first XY-Cut:
 * - Splits by clean vertical column gutters FIRST (handles non-equal-width 2-col/3-col layouts
 *   and side-by-side captions like Nature Photonics Fig. 1 caption halves where right box y is 1px higher!).
 * - When a full-width spanning block prevents a clean X-cut, splits horizontally into Y-bands first
 *   and recurses (where each multi-column band immediately gets X-cut left-before-right!).
 */
export function orderLayoutBoxesXYCut(boxes: LayoutBox[], pageWidth?: number): LayoutBox[] {
  const headers = boxes
    .filter((b) => HEADER_CLASSES.has(b.label))
    .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
  const footers = boxes
    .filter((b) => FOOTER_CLASSES.has(b.label))
    .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
  const footnotes = boxes
    .filter((b) => b.label === "footnote")
    .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
  const body = boxes.filter(
    (b) => !HEADER_CLASSES.has(b.label) && !FOOTER_CLASSES.has(b.label) && b.label !== "footnote",
  );

  const mergeIntervals = (intervals: Array<[number, number]>, minGap: number): Array<[number, number]> => {
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [s, e] of sorted) {
      if (merged.length === 0 || s > merged[merged.length - 1][1] + minGap) {
        merged.push([s, e]);
      } else {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
      }
    }
    return merged;
  };

  const xyCut = (items: LayoutBox[], preferXCut = true): LayoutBox[] => {
    if (items.length <= 1) return items;

    const tryXCut = (): LayoutBox[] | null => {
      // Allow tiny 2pt tolerance so 1-2px overlapping chart/caption borders still split cleanly
      const xMerged = mergeIntervals(
        items.map((b) => [b.bbox[0] + 1, b.bbox[2] - 1]),
        4.0,
      );
      if (xMerged.length <= 1) return null;
      const cuts: number[] = [];
      for (let i = 0; i < xMerged.length - 1; i++) {
        cuts.push(0.5 * (xMerged[i][1] + xMerged[i + 1][0]));
      }
      const out: LayoutBox[] = [];
      let lo = -1e9;
      for (const cx of [...cuts, 1e9]) {
        const grp = items.filter((b) => {
          const midX = 0.5 * (b.bbox[0] + b.bbox[2]);
          return midX >= lo && midX < cx;
        });
        if (grp.length > 0) out.push(...xyCut(grp, false));
        lo = cx;
      }
      return out.length === items.length ? out : null;
    };

    const tryYCut = (): LayoutBox[] | null => {
      const yMerged = mergeIntervals(
        items.map((b) => [b.bbox[1] + 0.5, b.bbox[3] - 0.5]),
        2.0,
      );
      if (yMerged.length <= 1) return null;
      const cuts: number[] = [];
      for (let i = 0; i < yMerged.length - 1; i++) {
        cuts.push(0.5 * (yMerged[i][1] + yMerged[i + 1][0]));
      }
      const out: LayoutBox[] = [];
      let lo = -1e9;
      for (const cy of [...cuts, 1e9]) {
        const grp = items.filter((b) => {
          const midY = 0.5 * (b.bbox[1] + b.bbox[3]);
          return midY >= lo && midY < cy;
        });
        if (grp.length > 0) out.push(...xyCut(grp, true));
        lo = cy;
      }
      return out.length === items.length ? out : null;
    };

    // Inside a band (preferXCut = true), check if there are side-by-side non-overlapping columns first!
    if (preferXCut) {
      const xRes = tryXCut();
      if (xRes) return xRes;
      const yRes = tryYCut();
      if (yRes) return yRes;
    } else {
      const yRes = tryYCut();
      if (yRes) return yRes;
      const xRes = tryXCut();
      if (xRes) return xRes;
    }

    // Final tie-break: top-to-bottom bucketed by ~6pt, then left-to-right
    return [...items].sort((a, b) => {
      const ay = Math.round(a.bbox[1] / 6);
      const by = Math.round(b.bbox[1] / 6);
      if (ay !== by) return ay - by;
      return a.bbox[0] - b.bbox[0];
    });
  };

  // Handle upper-left wide shaded `abstract` beside a narrow right continuation column (e.g. Wiley):
  // emitting title/author + abstract first unlocks a clean vertical X-cut between the full left column
  // (1. Introduction) and the entire right column (narrow upper wrap-around + wide lower continuation).
  const estPageW =
    pageWidth && pageWidth > 0 ? pageWidth : Math.max(1, ...boxes.map((b) => b.bbox[2]));
  const wideLeftAbstract = body.find(
    (b) =>
      b.label === "abstract" &&
      b.bbox[0] < estPageW * 0.2 &&
      b.bbox[2] > estPageW * 0.52 &&
      b.bbox[2] < estPageW * 0.72 &&
      body.some(
        (other) =>
          other !== b &&
          !SKIP_VISUAL_CLASSES.has(other.label) &&
          other.bbox[0] > b.bbox[2] + 4 &&
          vertOverlap(b, other) > 20,
      ),
  );

  let orderedBody: LayoutBox[];
  if (wideLeftAbstract) {
    const frontAbove = body
      .filter((b) => b !== wideLeftAbstract && b.bbox[3] <= wideLeftAbstract.bbox[1] + 2)
      .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
    const aboveSet = new Set<LayoutBox>([...frontAbove, wideLeftAbstract]);
    const rest = body.filter((b) => !aboveSet.has(b));
    orderedBody = [...frontAbove, wideLeftAbstract, ...xyCut(rest, true)];
  } else {
    orderedBody = xyCut(body, true);
  }
  return [...headers, ...orderedBody, ...footnotes, ...footers];
}

function joinSpansToText(spans: RawPdfSpan[]): string {
  if (spans.length === 0) return "";
  const sorted = [...spans].sort((a, b) => {
    const midA = 0.5 * (a.y0 + a.y1);
    const midB = 0.5 * (b.y0 + b.y1);
    const tol = Math.max(2.5, Math.min(a.fontSize, b.fontSize) * 0.45);
    if (Math.abs(midA - midB) <= tol) return a.x0 - b.x0;
    return midA - midB;
  });

  const rows: RawPdfSpan[][] = [];
  for (const sp of sorted) {
    const midY = 0.5 * (sp.y0 + sp.y1);
    const last = rows[rows.length - 1];
    if (last) {
      const refMidY = 0.5 * (last[0].y0 + last[0].y1);
      const tol = Math.max(3.0, Math.min(last[0].fontSize, sp.fontSize) * 0.48);
      if (Math.abs(midY - refMidY) <= tol) {
        last.push(sp);
        continue;
      }
    }
    rows.push([sp]);
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    let line = "";
    let prevX1: number | null = null;
    for (const sp of row) {
      if (!sp.str) continue;
      if (
        prevX1 !== null &&
        sp.x0 - prevX1 > Math.max(1.3, sp.fontSize * 0.15) &&
        !line.endsWith(" ") &&
        !sp.str.startsWith(" ")
      ) {
        line += " ";
      }
      line += sp.str;
      prevX1 = sp.x1;
    }
    const cleaned = cleanText(line);
    if (cleaned) lines.push(cleaned);
  }

  return joinBlockLines(lines);
}

/**
 * Fuse ONNX layout boxes with native PDF.js span coordinates into ordered semantic regions.
 * Filters out header/footer/page-number/image/chart/seal noise automatically.
 */
export function fuseLayoutWithSpans(
  rawBoxes: LayoutBox[],
  spans: RawPdfSpan[],
  pageWidth: number,
  pageHeight?: number,
): FusedRegion[] {
  const refined = refineLayoutBoxes(rawBoxes, pageWidth);
  const ordered = orderLayoutBoxesXYCut(refined, pageWidth);
  const validSpans = spans.filter((s) => cleanText(s.str).length > 0);
  const assigned = new Array<boolean>(validSpans.length).fill(false);

  const effPageH =
    pageHeight && pageHeight > 0
      ? pageHeight
      : Math.max(
          ...refined.map((b) => b.bbox[3]),
          ...validSpans.map((s) => s.y1),
          782,
        );

  // Estimate dominant body font size from spans
  const fontBuckets = new Map<number, number>();
  for (const sp of validSpans) {
    const k = Math.round(sp.fontSize * 2) / 2;
    fontBuckets.set(k, (fontBuckets.get(k) ?? 0) + sp.str.trim().length);
  }
  let bodyFontSize = 10;
  let bestCount = -1;
  for (const [fs, cnt] of fontBuckets) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bodyFontSize = fs;
    }
  }

  const regions: Array<FusedRegion & { avgFont: number }> = [];

  // Mark spans inside visual/noise boxes as assigned first so they never leak into adjacent prose!
  for (const b of ordered) {
    if (
      SKIP_VISUAL_CLASSES.has(b.label) ||
      HEADER_CLASSES.has(b.label) ||
      FOOTER_CLASSES.has(b.label)
    ) {
      const [x0, y0, x1, y1] = b.bbox;
      for (let i = 0; i < validSpans.length; i++) {
        if (assigned[i]) continue;
        const cx = 0.5 * (validSpans[i].x0 + validSpans[i].x1);
        const cy = 0.5 * (validSpans[i].y0 + validSpans[i].y1);
        if (cx >= x0 - 1 && cx <= x1 + 1 && cy >= y0 - 1 && cy <= y1 + 1) {
          assigned[i] = true;
        }
      }
    }
  }

  for (const b of ordered) {
    if (
      SKIP_VISUAL_CLASSES.has(b.label) ||
      HEADER_CLASSES.has(b.label) ||
      FOOTER_CLASSES.has(b.label)
    ) {
      continue;
    }

    const [x0, y0, x1, y1] = b.bbox;
    const matched: RawPdfSpan[] = [];
    for (let i = 0; i < validSpans.length; i++) {
      if (assigned[i]) continue;
      const sp = validSpans[i];
      const cx = 0.5 * (sp.x0 + sp.x1);
      const cy = 0.5 * (sp.y0 + sp.y1);
      if (cx >= x0 - 3 && cx <= x1 + 3 && cy >= y0 - 3 && cy <= y1 + 3) {
        matched.push(sp);
        assigned[i] = true;
      }
    }

    const text = joinSpansToText(matched);
    const isFormula = FORMULA_CLASSES.has(b.label);
    const isProtectedVisual = isFormula || b.label === "table";

    if (!text && !isFormula) continue;

    let fSum = 0;
    let fWeight = 0;
    for (const sp of matched) {
      const w = Math.max(1, sp.str.trim().length);
      fSum += sp.fontSize * w;
      fWeight += w;
    }
    const avgFont = fWeight > 0 ? fSum / fWeight : bodyFontSize;

    // Reclassify mislabeled bottom-of-page author/affiliation/ORCID/copyright/DOI `text` blocks
    // as `footnote` so they never break sentence flow between left & right columns.
    const effLabel: LayoutLabel =
      b.label === "text" &&
      isAcademicMetadataBlock(text, y0, effPageH, avgFont, bodyFontSize)
        ? "footnote"
        : b.label;

    regions.push({
      order: 0,
      label: effLabel,
      score: b.score,
      bbox: b.bbox,
      text,
      isFormula,
      isProtectedVisual,
      avgFont,
    });
  }

  // Keep footnotes (both model-detected and reclassified metadata) cleanly after the main body.
  const mainRegions = regions.filter((r) => r.label !== "footnote");
  const footnoteRegions = regions
    .filter((r) => r.label === "footnote")
    .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);

  return [...mainRegions, ...footnoteRegions].map((r, idx) => ({
    order: idx + 1,
    label: r.label,
    score: r.score,
    bbox: r.bbox,
    text: r.text,
    isFormula: r.isFormula,
    isProtectedVisual: r.isProtectedVisual,
  }));
}

/**
 * Format fused regions into clean structured Markdown text for **Text LLM** mode.
 * Excludes chart/figure noise & headers/footers; marks display formulas clearly.
 */
export function buildStructuredTextForLlm(regions: FusedRegion[]): string {
  const blocks: string[] = [];
  let eqIdx = 0;
  for (const r of regions) {
    if (r.label === "doc_title") {
      blocks.push(`# ${r.text}`);
    } else if (r.label === "paragraph_title") {
      blocks.push(`## ${r.text}`);
    } else if (r.isFormula) {
      eqIdx++;
      blocks.push(
        r.text
          ? `[独立公式 #${eqIdx} 原提取片段]: ${r.text}`
          : `[独立公式 #${eqIdx} 无法提取文本]`,
      );
    } else if (r.label === "figure_title" || r.label === "chart_title" || r.label === "table_title") {
      blocks.push(`[图表说明] ${r.text}`);
    } else if (r.label === "footnote") {
      blocks.push(`[脚注] ${r.text}`);
    } else if (r.text) {
      blocks.push(r.text);
    }
  }
  return blocks.join("\n\n");
}

export type MtSegment =
  | { kind: "heading"; level: 1 | 2; text: string }
  | { kind: "text"; text: string }
  | { kind: "formula"; bbox: [number, number, number, number]; fallbackText: string };

/**
 * Build ordered segments for **Traditional Machine Translation** mode.
 * Standalone `formula` regions are kept as original high-DPI PDF crop images
 * so MT engines never corrupt equations, subscripts, or integral signs!
 */
export function buildSegmentsForMt(regions: FusedRegion[]): MtSegment[] {
  const segments: MtSegment[] = [];
  for (const r of regions) {
    if (r.isFormula) {
      segments.push({ kind: "formula", bbox: r.bbox, fallbackText: r.text });
    } else if (r.label === "doc_title" && r.text) {
      segments.push({ kind: "heading", level: 1, text: r.text });
    } else if (r.label === "paragraph_title" && r.text) {
      segments.push({ kind: "heading", level: 2, text: r.text });
    } else if (r.text) {
      segments.push({ kind: "text", text: r.text });
    }
  }
  return segments;
}
