// CSS-spec mm→px ratio (96px/inch ÷ 25.4mm/inch) — a fixed reference value,
// independent of actual screen DPI, so this stays accurate at any zoom level.
const PX_PER_MM = 96 / 25.4;
export const A4_HEIGHT_PX = 297 * PX_PER_MM;

const CHECKLIST_STEPS = [1, 0.9, 0.8, 0.7, 0.6];
const TABLE_STEPS = [1, 0.95, 0.9, 0.85, 0.8, 0.75];

function fitsOnePage(pageEl) {
  return pageEl.getBoundingClientRect().height <= A4_HEIGHT_PX + 0.5;
}

/**
 * Live auto-shrink: tries the checklist text first (per spec), then falls back
 * to shrinking the table text too, down to a readable floor. If content still
 * doesn't fit at the floor, it's left there rather than overflowing further
 * (a full 15-row doc should always fit; true overflow is an edge case).
 *
 * `fitMode: 'multi'` (the cogwheel's "Allow multiple pages" setting) skips
 * all of the above entirely: text always renders at the user's chosen font
 * size, and the page is simply left to grow past one A4 sheet — pagination
 * is handled by the browser/printToPDF at print time (see styles.css'
 * @media print rules for the repeating table header and the row-splitting
 * guard), not by JS. `pageCount` is reported instead of a shrink/overflow
 * verdict, since shrinking-to-fit is moot once overflow is allowed.
 */
export function fitToPage(pageEl, fitMode = 'single') {
  pageEl.style.setProperty('--checklist-scale', '1');
  pageEl.style.setProperty('--table-scale', '1');

  if (fitMode === 'multi') {
    const pageCount = Math.max(1, Math.ceil((pageEl.getBoundingClientRect().height - 0.5) / A4_HEIGHT_PX));
    return {
      fits: true, checklistScale: 1, tableScale: 1, overBy: 0, pageCount,
    };
  }

  if (fitsOnePage(pageEl)) {
    return {
      fits: true, checklistScale: 1, tableScale: 1, overBy: 0, pageCount: 1,
    };
  }

  for (const scale of CHECKLIST_STEPS) {
    pageEl.style.setProperty('--checklist-scale', String(scale));
    if (fitsOnePage(pageEl)) {
      return {
        fits: true, checklistScale: scale, tableScale: 1, overBy: 0, pageCount: 1,
      };
    }
  }

  for (const scale of TABLE_STEPS) {
    pageEl.style.setProperty('--table-scale', String(scale));
    if (fitsOnePage(pageEl)) {
      return {
        fits: true, checklistScale: CHECKLIST_STEPS.at(-1), tableScale: scale, overBy: 0, pageCount: 1,
      };
    }
  }

  const overBy = pageEl.getBoundingClientRect().height - A4_HEIGHT_PX;
  return {
    fits: false,
    checklistScale: CHECKLIST_STEPS.at(-1),
    tableScale: TABLE_STEPS.at(-1),
    overBy,
    pageCount: 1,
  };
}
