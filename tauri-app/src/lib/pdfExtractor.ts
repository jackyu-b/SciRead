/**
 * Column-aware scientific PDF text extraction, de-hyphenation, ligature cleanup,
 * and balanced-resolution canvas rendering for Vision API translation.
 *
 * Ports and refines the Python PyMuPDF baseline (`src/sciread/pdf_service.py`)
 * directly on top of PDF.js text items with bounding geometry.
 */

export interface RawPdfSpan {
  str: string;
  x0: number;
  y0: number; // top-down coordinate
  x1: number;
  y1: number;
  fontSize: number;
  hasEOL?: boolean;
}

interface TextLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  fontSize: number;
  text: string;
}

interface BlockItem {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  lines: TextLine[];
  text: string;
}

const LIGATURE_RE = /[\ufb00-\ufb06\u00a0\u200b\u00ad]/g;
const LIGATURE_TABLE: Record<string, string> = {
  "\ufb00": "ff",
  "\ufb01": "fi",
  "\ufb02": "fl",
  "\ufb03": "ffi",
  "\ufb04": "ffl",
  "\ufb05": "st",
  "\ufb06": "st",
  "\u00a0": " ",
  "\u200b": "",
  "\u00ad": "",
};

const KEEP_HYPHEN_PREFIXES = [
  "non-",
  "sub-",
  "pre-",
  "post-",
  "semi-",
  "multi-",
  "quasi-",
  "pseudo-",
  "macro-",
  "micro-",
  "nano-",
  "cross-",
  "self-",
  "co-",
  "counter-",
  "inter-",
  "intra-",
  "two-",
  "three-",
  "one-",
  "first-",
  "second-",
  "third-",
  "steady-",
  "time-",
  "space-",
  "high-",
  "low-",
  "finite-",
  "zero-",
  "well-",
  "ill-",
];

const MATH_LINE_RE =
  /(=|≈|≡|≤|≥|±|∂|∇|∫|∑|∏|√|∞|→|↦|∈|∀|∃|\(\d+[a-z]?\)\s*$)/;
const LIST_START_RE = /^(\d+[.)]\s+|\(\d+\)\s+|[•·▪■◦–—-]\s+|[a-zA-Z]\)\s+)/;
const HEADING_NUM_RE =
  /^(\d+(?:\.\d+)*\.?\s+[A-Z]|[IVX]+\.\s+[A-Z]|Abstract\b|Introduction\b|Conclusion|References\b|Appendix\b)/;

const STRONG_METADATA_RE =
  /(\bDOI\s*:\s*10\.\d{4,}\/|\bORCID\s+identification\b|©\s*\d{4}\b|\bcopyright\s*©|\bCreative\s+Commons\b|\bopen\s+access\s+article\s+under\s+the\s+terms\b|\bE-?mail\s*:\s*\S+@\S+|\bCorresponding\s+authors?\b|^(?:Received|Accepted|Published\s+online)\s*:)/i;
const AFFILIATION_HINT_RE =
  /\b(University\s+of|Faculty\s+of|Department\s+of|School\s+of|Institute\s+of|College\s+of|Academy\s+of|National\s+Laboratory|Polytechnic|Research\s+Center|Research\s+Centre|Centre\s+for|Center\s+for)\b/i;

/**
 * Identify bottom-of-page academic metadata blocks (author affiliations,
 * correspondence/e-mail, ORCID, copyright/open-access notice, DOI) so they
 * can be moved to the end as footnotes instead of interrupting column flow.
 */
export function isAcademicMetadataBlock(
  text: string,
  y0: number,
  pageHeight: number,
  blockFontSize?: number,
  bodyFontSize?: number,
): boolean {
  if (pageHeight <= 0 || y0 < pageHeight * 0.64) return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 900) return false;

  if (STRONG_METADATA_RE.test(trimmed)) return true;

  // Standalone DOI / URL line at bottom
  if (/^https?:\/\/doi\.org\/\S+$/i.test(trimmed)) return true;

  // Author affiliation block near bottom (smaller font or compact multi-line address)
  if (y0 >= pageHeight * 0.66 && AFFILIATION_HINT_RE.test(trimmed)) {
    const smallerFont =
      blockFontSize !== undefined &&
      bodyFontSize !== undefined &&
      bodyFontSize > 0 &&
      blockFontSize <= bodyFontSize * 0.94;
    const looksLikeAddress =
      /\b\d{5}\b|@\S+|\b(?:Germany|USA|United\s+States|China|UK|United\s+Kingdom|Japan|France|Switzerland|Netherlands|Sweden|Korea|Singapore|Canada|Australia)\b/i.test(
        trimmed,
      ) || /^[A-Z0-9]\.\s+[A-Z]|^\d+[A-Z][a-z]/.test(trimmed);
    if (smallerFont || looksLikeAddress) return true;
  }

  return false;
}

export function cleanText(s: string): string {
  return s
    .replace(LIGATURE_RE, (ch) => LIGATURE_TABLE[ch] ?? ch)
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function joinBlockLines(lineTexts: string[]): string {
  const texts = lineTexts.map(cleanText).filter(Boolean);
  if (texts.length === 0) return "";

  const out: string[] = [texts[0]];
  for (let i = 1; i < texts.length; i++) {
    const nxt = texts[i];
    const prev = out[out.length - 1];

    if (LIST_START_RE.test(nxt) || HEADING_NUM_RE.test(nxt)) {
      out.push(nxt);
      continue;
    }

    const prevMath = MATH_LINE_RE.test(prev) && prev.length < 90;
    const nxtMath = MATH_LINE_RE.test(nxt) && nxt.length < 90;
    if (
      (prevMath && /\(\d+[a-z]?\)\s*$/.test(prev)) ||
      (nxtMath &&
        (nxt.startsWith("=") ||
          nxt.startsWith("+") ||
          /\(\d+[a-z]?\)\s*$/.test(nxt)))
    ) {
      out.push(nxt);
      continue;
    }

    // De-hyphenation across wrapped line break
    if (
      (prev.endsWith("-") || prev.endsWith("\u2010")) &&
      prev.length >= 2 &&
      /[A-Za-z]/.test(prev[prev.length - 2]) &&
      nxt.length > 0 &&
      /^[a-z]/.test(nxt)
    ) {
      const lastWord = prev.split(/[\s([{/'"]+/).pop()?.toLowerCase() ?? "";
      if (
        prev.endsWith("-") &&
        KEEP_HYPHEN_PREFIXES.some((pref) => lastWord.startsWith(pref))
      ) {
        out[out.length - 1] = prev + nxt;
      } else {
        out[out.length - 1] = prev.slice(0, -1) + nxt;
      }
      continue;
    }

    out[out.length - 1] = `${prev} ${nxt}`;
  }
  return out.join("\n");
}

function groupSpansIntoLines(spans: RawPdfSpan[], pageWidth: number): TextLine[] {
  const valid = spans.filter((s) => cleanText(s.str).length > 0 || s.str === " ");
  if (valid.length === 0) return [];

  // Sort roughly top-to-bottom, then left-to-right
  const sorted = [...valid].sort((a, b) => {
    const midA = 0.5 * (a.y0 + a.y1);
    const midB = 0.5 * (b.y0 + b.y1);
    const tol = Math.max(2.5, Math.min(a.fontSize, b.fontSize) * 0.45);
    if (Math.abs(midA - midB) <= tol) {
      return a.x0 - b.x0;
    }
    return midA - midB;
  });

  // First bucket into horizontal visual rows
  const rowBuckets: RawPdfSpan[][] = [];
  for (const sp of sorted) {
    const midY = 0.5 * (sp.y0 + sp.y1);
    const lastBucket = rowBuckets[rowBuckets.length - 1];
    if (lastBucket) {
      const ref = lastBucket[0];
      const refMidY = 0.5 * (ref.y0 + ref.y1);
      const tol = Math.max(3.0, Math.min(ref.fontSize, sp.fontSize) * 0.48);
      if (Math.abs(midY - refMidY) <= tol) {
        lastBucket.push(sp);
        continue;
      }
    }
    rowBuckets.push([sp]);
  }

  // Split each visual row whenever there is a column gutter gap (> ~2.2x fontSize or > 4% page width)
  const lines: TextLine[] = [];
  for (const bucket of rowBuckets) {
    bucket.sort((a, b) => a.x0 - b.x0);
    const segments: RawPdfSpan[][] = [];
    for (const sp of bucket) {
      const cur = segments[segments.length - 1];
      if (cur) {
        const prev = cur[cur.length - 1];
        const gap = sp.x0 - prev.x1;
        const gutterThreshold = Math.max(
          11,
          Math.min(prev.fontSize, sp.fontSize) * 1.4,
          pageWidth * 0.019,
        );
        if (gap > gutterThreshold) {
          segments.push([sp]);
          continue;
        }
        cur.push(sp);
      } else {
        segments.push([sp]);
      }
    }

    for (const seg of segments) {
      let text = "";
      let prevX1: number | null = null;
      let fontSum = 0;
      let fontCnt = 0;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;

      for (const sp of seg) {
        if (sp.str.length === 0) continue;
        if (
          prevX1 !== null &&
          sp.x0 - prevX1 > Math.max(1.4, sp.fontSize * 0.16) &&
          !text.endsWith(" ") &&
          !sp.str.startsWith(" ")
        ) {
          text += " ";
        }
        text += sp.str;
        prevX1 = sp.x1;
        fontSum += sp.fontSize;
        fontCnt += 1;
        if (sp.x0 < x0) x0 = sp.x0;
        if (sp.y0 < y0) y0 = sp.y0;
        if (sp.x1 > x1) x1 = sp.x1;
        if (sp.y1 > y1) y1 = sp.y1;
      }

      const cleaned = cleanText(text);
      if (cleaned) {
        lines.push({
          x0,
          y0,
          x1,
          y1,
          fontSize: fontCnt > 0 ? fontSum / fontCnt : 10,
          text: cleaned,
        });
      }
    }
  }

  return lines;
}

function groupLinesIntoBlocks(lines: TextLine[], pageWidth: number): BlockItem[] {
  if (lines.length === 0) return [];
  const mid = pageWidth * 0.5;

  const classify = (l: TextLine): "L" | "R" | "S" => {
    const w = l.x1 - l.x0;
    const cx = 0.5 * (l.x0 + l.x1);
    if (l.x0 < mid - pageWidth * 0.04 && l.x1 > mid + pageWidth * 0.04 && w > pageWidth * 0.56) {
      return "S";
    }
    if (cx < mid && l.x1 <= mid + pageWidth * 0.045) return "L";
    if (cx >= mid && l.x0 >= mid - pageWidth * 0.045) return "R";
    return "S";
  };

  // Detect lines that genuinely sit inside a two-column band (overlapping Y with an opposite-column line)
  const lLinesAll = lines.filter((l) => classify(l) === "L");
  const rLinesAll = lines.filter((l) => classify(l) === "R");
  const isInTwoColBand = (line: TextLine): boolean => {
    const cls = classify(line);
    if (cls === "L") {
      return rLinesAll.some((rb) => Math.min(line.y1, rb.y1) - Math.max(line.y0, rb.y0) > 2);
    }
    if (cls === "R") {
      return lLinesAll.some((lb) => Math.min(line.y1, lb.y1) - Math.max(line.y0, lb.y0) > 2);
    }
    return false;
  };
  let twoColOverlapCount = 0;
  if (lLinesAll.length >= 3 && rLinesAll.length >= 3) {
    for (const lb of lLinesAll) {
      if (isInTwoColBand(lb)) {
        twoColOverlapCount++;
        if (twoColOverlapCount >= 2) break;
      }
    }
  }
  const twoCol = twoColOverlapCount >= 2;

  const buckets: TextLine[][] = [];
  if (twoCol) {
    const lLines: TextLine[] = [];
    const rLines: TextLine[] = [];
    const sLines: TextLine[] = [];
    for (const line of lines) {
      const cls = classify(line);
      if (cls === "S") {
        sLines.push(line);
      } else {
        // Keep a short trailing line of a spanning paragraph (e.g. Abstract) in sLines
        // ONLY if it has no opposite-column partner, sits right below a spanning line,
        // AND is horizontally aligned with that spanning line (never pull a narrow side column!).
        const hasPartner = isInTwoColBand(line);
        const nearAboveSpan =
          !hasPartner &&
          lines.some(
            (other) =>
              classify(other) === "S" &&
              line.y0 - other.y1 >= -2 &&
              line.y0 - other.y1 <= Math.max(8, line.fontSize * 0.9) &&
              line.x0 >= other.x0 - 16 &&
              line.x0 <= other.x0 + 40 &&
              line.x1 <= other.x1 + 16,
          );
        if (nearAboveSpan) {
          sLines.push(line);
        } else if (cls === "L") {
          lLines.push(line);
        } else {
          rLines.push(line);
        }
      }
    }
    buckets.push(lLines, rLines, sLines);
  } else {
    buckets.push([...lines]);
  }

  const blocks: BlockItem[] = [];
  for (const bucket of buckets) {
    bucket.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    let current: TextLine[] = [];

    const flush = () => {
      if (current.length === 0) return;
      const x0 = Math.min(...current.map((l) => l.x0));
      const y0 = Math.min(...current.map((l) => l.y0));
      const x1 = Math.max(...current.map((l) => l.x1));
      const y1 = Math.max(...current.map((l) => l.y1));
      const text = joinBlockLines(current.map((l) => l.text));
      if (text) {
        blocks.push({ x0, y0, x1, y1, lines: current, text });
      }
      current = [];
    };

    for (const line of bucket) {
      if (current.length === 0) {
        current.push(line);
        continue;
      }
      const prev = current[current.length - 1];
      const gapY = line.y0 - prev.y1;
      const avgFont = 0.5 * (prev.fontSize + line.fontSize);
      const fontJump = Math.abs(line.fontSize - prev.fontSize) > avgFont * 0.28;
      const newSection = HEADING_NUM_RE.test(line.text) && gapY > avgFont * 0.2;
      const paraGap = gapY > Math.max(5.5, avgFont * 0.72);
      const bigHorizJump = twoCol
        ? false
        : Math.abs(line.x0 - prev.x0) > pageWidth * 0.28 && gapY > avgFont * 0.2;

      if (fontJump || newSection || paraGap || bigHorizJump) {
        flush();
      }
      current.push(line);
    }
    flush();
  }

  return blocks;
}

export function orderBlocksColumnAware(
  blocks: BlockItem[],
  pageWidth: number,
  pageHeight: number,
): BlockItem[] {
  if (blocks.length <= 1 || pageWidth <= 0) {
    return [...blocks].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  }

  const metadata: BlockItem[] = [];
  const body: BlockItem[] = [];

  // Estimate dominant body font size (weighted by character count)
  const fontBuckets = new Map<number, number>();
  for (const b of blocks) {
    for (const l of b.lines) {
      const k = Math.round(l.fontSize * 2) / 2;
      fontBuckets.set(k, (fontBuckets.get(k) ?? 0) + l.text.length);
    }
  }
  let bodyFontSize = 10;
  let bestCount = -1;
  for (const [fs, cnt] of fontBuckets) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bodyFontSize = fs;
    }
  }

  const blockAvgFont = (b: BlockItem): number => {
    if (b.lines.length === 0) return bodyFontSize;
    let sum = 0;
    let w = 0;
    for (const l of b.lines) {
      const len = Math.max(1, l.text.length);
      sum += l.fontSize * len;
      w += len;
    }
    return w > 0 ? sum / w : bodyFontSize;
  };

  if (pageHeight > 0) {
    for (const b of blocks) {
      const h = b.y1 - b.y0;
      if (h < 28 && b.y1 < pageHeight * 0.055 && !HEADING_NUM_RE.test(b.text)) {
        continue; // drop running header
      } else if (h < 28 && b.y0 > pageHeight * 0.925) {
        continue; // drop running footer / page number
      } else if (
        isAcademicMetadataBlock(b.text, b.y0, pageHeight, blockAvgFont(b), bodyFontSize)
      ) {
        metadata.push(b);
      } else {
        body.push(b);
      }
    }
  } else {
    body.push(...blocks);
  }

  metadata.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

  const mid = pageWidth * 0.5;
  const left: BlockItem[] = [];
  const right: BlockItem[] = [];
  const span: BlockItem[] = [];
  const leadingFrontBlocks: BlockItem[] = [];

  for (const b of body) {
    const w = b.x1 - b.x0;
    const cx = 0.5 * (b.x0 + b.x1);
    const crosses =
      b.x0 < mid - pageWidth * 0.04 && b.x1 > mid + pageWidth * 0.04;
    if (crosses && w > pageWidth * 0.56) {
      span.push(b);
    } else if (
      // Upper-left wide shaded abstract beside a narrow right continuation column (e.g. Wiley)
      crosses &&
      w > pageWidth * 0.45 &&
      pageHeight > 0 &&
      b.y0 < pageHeight * 0.38 &&
      b.x0 < pageWidth * 0.16 &&
      body.some(
        (other) =>
          other !== b &&
          other.x0 > b.x1 + 4 &&
          Math.min(b.y1, other.y1) - Math.max(b.y0, other.y0) > 20,
      )
    ) {
      leadingFrontBlocks.push(b);
    } else if (cx < mid && b.x1 <= mid + pageWidth * 0.045) {
      left.push(b);
    } else if (cx >= mid && b.x0 >= mid - pageWidth * 0.045) {
      right.push(b);
    } else {
      span.push(b);
    }
  }

  let hasTwoCols = false;
  if (left.length >= 1 && right.length >= 2) {
    for (const lb of left) {
      if (right.some((rb) => Math.min(lb.y1, rb.y1) - Math.max(lb.y0, rb.y0) > 8)) {
        hasTwoCols = true;
        break;
      }
    }
  }
  if (!hasTwoCols && leadingFrontBlocks.length > 0 && right.length >= 1 && left.length >= 1) {
    hasTwoCols = true;
  }

  if (!hasTwoCols) {
    const sorted = [...body].sort((a, b) =>
      Math.abs(a.y0 - b.y0) < 2 ? a.x0 - b.x0 : a.y0 - b.y0,
    );
    return [...sorted, ...metadata];
  }

  // Emit front spanning blocks strictly above any upper-left abstract box first, then the abstract box itself
  const ordered: BlockItem[] = [];
  let remainingSpan = span;
  if (leadingFrontBlocks.length > 0) {
    leadingFrontBlocks.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const minAbsY = leadingFrontBlocks[0].y0;
    const above = span
      .filter((sb) => sb.y1 <= minAbsY + 2)
      .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    remainingSpan = span.filter((sb) => sb.y1 > minAbsY + 2);
    ordered.push(...above, ...leadingFrontBlocks);
  }

  const spanSorted = [...remainingSpan].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

  const emitRegion = (yMin: number, yMax: number) => {
    const lp = left
      .filter((b) => {
        const my = 0.5 * (b.y0 + b.y1);
        return my >= yMin && my < yMax;
      })
      .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    const rp = right
      .filter((b) => {
        const my = 0.5 * (b.y0 + b.y1);
        return my >= yMin && my < yMax;
      })
      .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    ordered.push(...lp, ...rp);
  };

  let cursorY = -1e9;
  for (const sb of spanSorted) {
    const sbMid = 0.5 * (sb.y0 + sb.y1);
    if (sb.x1 - sb.x0 > pageWidth * 0.56) {
      emitRegion(cursorY, sb.y0 + 1);
      ordered.push(sb);
      cursorY = sb.y0 + 1;
    } else {
      emitRegion(cursorY, sbMid);
      ordered.push(sb);
      cursorY = sbMid;
    }
  }
  emitRegion(cursorY, 1e9);

  // Deduplicate safety guard; keep running headers/footers out and append metadata cleanly at the end
  const seen = new Set<BlockItem>();
  const finalBody: BlockItem[] = [];
  for (const b of [...ordered, ...left, ...right, ...span, ...leadingFrontBlocks]) {
    if (!seen.has(b)) {
      seen.add(b);
      finalBody.push(b);
    }
  }
  return [...finalBody, ...metadata];
}

export function extractFromSpans(
  spans: RawPdfSpan[],
  pageWidth: number,
  pageHeight: number,
): string {
  const lines = groupSpansIntoLines(spans, pageWidth);
  const blocks = groupLinesIntoBlocks(lines, pageWidth);
  const ordered = orderBlocksColumnAware(blocks, pageWidth, pageHeight);
  return ordered.map((b) => b.text).join("\n\n");
}

// Convert PDF.js textContent items to top-down RawPdfSpan list
export function pdfjsItemsToSpans(
  items: Array<{
    str?: string;
    transform?: number[];
    width?: number;
    height?: number;
    hasEOL?: boolean;
  }>,
  pageHeight: number,
): RawPdfSpan[] {
  const spans: RawPdfSpan[] = [];
  for (const item of items) {
    if (!item.str || !item.transform || item.transform.length < 6) continue;
    const [, , c, d, tx, ty] = item.transform;
    const fontSize = Math.max(1, Math.hypot(c, d) || item.height || 10);
    const width = Math.max(0, item.width ?? 0);
    const x0 = tx;
    const x1 = tx + width;
    // Flip PDF bottom-up y into top-down y
    const yBottom = pageHeight - ty;
    const y0 = yBottom - fontSize * 0.9;
    const y1 = yBottom + fontSize * 0.15;
    spans.push({ str: item.str, x0, y0, x1, y1, fontSize, hasEOL: item.hasEOL });
  }
  return spans;
}

import type { PDFPageProxy } from "pdfjs-dist";

// Per-PDFPageProxy serialization mutex: PDF.js 4.x shares internal intent/operator/font
// state on a single PDFPageProxy instance, so concurrent `page.render()` calls (e.g.
// visible canvas + layout analysis + vision/crop offscreen render) can corrupt glyphs.
const pageRenderQueues = new WeakMap<PDFPageProxy, Promise<void>>();

export async function withPageRenderLock<T>(
  page: PDFPageProxy,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = pageRenderQueues.get(page) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  pageRenderQueues.set(page, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (pageRenderQueues.get(page) === chained) {
      pageRenderQueues.delete(page);
    }
  }
}

/**
 * Render a PDF.js page proxy to a balanced base64 data URL for Vision API translation.
 */
export async function renderPdfPageToDataUrl(
  page: PDFPageProxy,
  opts: {
    dpi: number;
    maxDim: number;
    format: "jpeg" | "png";
    quality: number;
  },
): Promise<{ dataUrl: string; width: number; height: number }> {
  return withPageRenderLock(page, async () => {
    const baseVp = page.getViewport({ scale: 1.0 });
    let scale = Math.max(72, Math.min(300, opts.dpi)) / 72.0;
    const longest = Math.max(baseVp.width, baseVp.height) * scale;
    if (longest > opts.maxDim && longest > 0) {
      scale *= opts.maxDim / longest;
    }
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("无法创建离屏画布上下文");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, intent: "print" }).promise;

    const mime = opts.format === "png" ? "image/png" : "image/jpeg";
    const quality = Math.max(0.5, Math.min(1.0, opts.quality / 100));
    const dataUrl =
      opts.format === "png"
        ? canvas.toDataURL(mime)
        : canvas.toDataURL(mime, quality);
    return { dataUrl, width: canvas.width, height: canvas.height };
  });
}

/**
 * Render a normalized sub-rectangle `(u0, v0, u1, v1) ∈ [0, 1]` directly from
 * the PDF.js vector page stream at an independent high DPI (e.g. 280 DPI).
 *
 * Quality is completely independent of the current screen zoom level, keeping
 * subscripts, superscripts, fractions, and figure labels razor-sharp while
 * allocating only the cropped region's canvas pixels.
 */
export async function cropPdfRegionToDataUrl(
  page: PDFPageProxy,
  rect: { u0: number; v0: number; u1: number; v1: number },
  opts: {
    dpi?: number;
    maxDim?: number;
    format?: "jpeg" | "png";
    quality?: number;
  } = {},
): Promise<{ dataUrl: string; width: number; height: number }> {
  const u0 = Math.max(0, Math.min(1, Math.min(rect.u0, rect.u1)));
  const v0 = Math.max(0, Math.min(1, Math.min(rect.v0, rect.v1)));
  const u1 = Math.max(0, Math.min(1, Math.max(rect.u0, rect.u1)));
  const v1 = Math.max(0, Math.min(1, Math.max(rect.v0, rect.v1)));
  const du = Math.max(0.01, u1 - u0);
  const dv = Math.max(0.01, v1 - v0);

  const baseVp = page.getViewport({ scale: 1.0 });
  const regionPdfW = du * baseVp.width;
  const regionPdfH = dv * baseVp.height;

  const dpi = Math.max(150, Math.min(400, opts.dpi ?? 280));
  const maxDim = Math.max(600, Math.min(2400, opts.maxDim ?? 1600));
  let renderScale = dpi / 72.0;

  // Ensure small equation crops stay legible (~>= 48px height) without exploding memory
  const minEdge = Math.min(regionPdfW, regionPdfH) * renderScale;
  if (minEdge > 0 && minEdge < 64) {
    renderScale = Math.min(6.0, renderScale * (64 / minEdge));
  }
  const longest = Math.max(regionPdfW, regionPdfH) * renderScale;
  if (longest > maxDim && longest > 0) {
    renderScale *= maxDim / longest;
  }

  return withPageRenderLock(page, async () => {
    const fullVp = page.getViewport({ scale: renderScale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(regionPdfW * renderScale));
    canvas.height = Math.max(1, Math.round(regionPdfH * renderScale));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      throw new Error("无法创建局部截图画布上下文");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const offsetX = -u0 * fullVp.width;
    const offsetY = -v0 * fullVp.height;
    await page.render({
      canvasContext: ctx,
      viewport: fullVp,
      transform: [1, 0, 0, 1, offsetX, offsetY],
      intent: "print",
    }).promise;

    // PNG preserves razor-sharp thin strokes in equations; JPEG for large figure crops
    const fmt = opts.format ?? (canvas.width * canvas.height < 600_000 ? "png" : "jpeg");
    const mime = fmt === "png" ? "image/png" : "image/jpeg";
    const quality = Math.max(0.6, Math.min(1.0, (opts.quality ?? 92) / 100));
    const dataUrl =
      fmt === "png" ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality);
    return { dataUrl, width: canvas.width, height: canvas.height };
  });
}
