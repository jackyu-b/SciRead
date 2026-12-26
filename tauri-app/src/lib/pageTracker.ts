/**
 * Viewport-based dominant page selection with hysteresis for continuous PDF scrolling.
 *
 * Unlike IntersectionObserver with inflated rootMargin (which counts off-screen
 * pages and only emits threshold-crossing entries), this compares ALL visible
 * pages against the true scroll viewport rectangle.
 */

export interface PageRectMetric {
  pageIndex: number; // 0-based internal PDF page index
  top: number;       // relative to screen/viewport
  bottom: number;
}

export interface PageDisplayLabel {
  physical: number;       // 1-based physical PDF page number
  printed: string | null; // book printed page label when distinct from physical
}

/**
 * Determine the dominant visible page in the real viewport `[viewTop, viewTop + viewHeight]`.
 *
 * Rules:
 * 1. Compute exact overlap height inside the true viewport (zero rootMargin).
 * 2. Pick the page with the largest visible height (ties broken by closeness to
 *    the upper-middle reading line `viewTop + viewHeight * 0.42`).
 * 3. Apply hysteresis relative to `currentPage` so boundary scrolling never flickers
 *    or prematurely switches when the next page only peeks in slightly.
 */
export function pickDominantPage(
  viewTop: number,
  viewHeight: number,
  pages: PageRectMetric[],
  currentPage: number,
): number {
  if (pages.length === 0 || viewHeight <= 0) {
    return currentPage;
  }

  const viewBottom = viewTop + viewHeight;
  const readingLine = viewTop + viewHeight * 0.42;

  let bestIdx = -1;
  let bestVisible = 0;
  let bestDist = Infinity;

  let currentVisible = 0;

  for (const p of pages) {
    const visible = Math.max(0, Math.min(p.bottom, viewBottom) - Math.max(p.top, viewTop));
    if (p.pageIndex === currentPage) {
      currentVisible = visible;
    }
    if (visible <= 0) continue;

    const center = 0.5 * (p.top + p.bottom);
    const dist = Math.abs(center - readingLine);

    if (
      visible > bestVisible + 0.5 ||
      (Math.abs(visible - bestVisible) <= 0.5 && dist < bestDist)
    ) {
      bestVisible = visible;
      bestIdx = p.pageIndex;
      bestDist = dist;
    }
  }

  if (bestIdx === -1) {
    return currentPage;
  }
  if (bestIdx === currentPage) {
    return currentPage;
  }

  const currentShare = currentVisible / viewHeight;
  const bestShare = bestVisible / viewHeight;
  const switchMargin = Math.max(24, viewHeight * 0.08);

  // If the current page is completely out of view, switch immediately
  if (currentVisible <= 0) {
    return bestIdx;
  }

  // If the challenger clearly commands the viewport (>= 58%), switch immediately
  if (bestShare >= 0.58) {
    return bestIdx;
  }

  // If the current page has almost left the viewport (< 15%), allow switching to the largest visible page
  if (currentShare < 0.15 && bestVisible > currentVisible) {
    return bestIdx;
  }

  // Hysteresis: challenger must beat current page by at least switchMargin
  if (bestVisible >= currentVisible + switchMargin) {
    return bestIdx;
  }

  return currentPage;
}

/**
 * Format 0-based internal page index into distinct PDF physical page & optional
 * printed book page label (e.g., physical 36, printed "13").
 */
export function formatPageLabel(
  pageIndex: number,
  pageLabels?: string[] | null,
): PageDisplayLabel {
  const physical = pageIndex + 1;
  const rawLabel = pageLabels?.[pageIndex]?.trim() ?? "";
  const printed = rawLabel && rawLabel !== String(physical) ? rawLabel : null;
  return { physical, printed };
}
