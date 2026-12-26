// Bump this whenever the shape of the saved-document object changes in a
// way future code might need to detect and migrate from. There's no
// migration logic yet since this is the only version that's ever existed —
// app.js's resetDocState() is where a future migration step would live,
// right before it stamps a loaded doc with CURRENT_FORMAT_VERSION.
export const CURRENT_FORMAT_VERSION = 1;

// Per-document display settings (cogwheel overlay in app.js). Values match
// the pixel sizes/behavior this app always had before the setting existed,
// so an old document that predates this field renders identically once
// ensureSettings() fills it in.
export const DEFAULT_SETTINGS = {
  chipFontSize: 11.5,
  tableHeaderFontSize: 11.5,
  tableBodyFontSize: 12.5,
  qrVisibility: 'show', // 'show' (auto, per Course/Lecture) | 'hide' (forced off)
  fit: 'single', // 'single' (auto-shrink to one page) | 'multi' (allow overflow to more pages)
};

/**
 * Fills in `state.settings` for a document saved before this field existed
 * (an old autosave, a `.json`/`.lecplan` file, or a session-restore payload)
 * without clobbering any settings it does have — same "one choke-point"
 * approach as syncIdCounterAfterLoad/syncChipIdCounterAfterLoad. Call this
 * on every load path, not just resetDocState()'s, since the very first
 * load (loadInitialState() restoring from the per-window autosave) happens
 * before resetDocState ever runs.
 */
export function ensureSettings(state) {
  state.settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
}

let idCounter = 1;
export function nextId() {
  return `r${idCounter++}`;
}

// Every fresh load (autosave restore, file open, template apply, session
// restore) starts this module's idCounter back at 1, since it's plain
// in-memory state with no persistence of its own. Without resyncing it
// against the ids already present in the loaded document, the next
// row created (paste, +Row, indent split, ...) mints an id like "r1"
// that collides with a row already in the doc — two rows then share one
// id, and anything that looks rows up by id (selection highlighting,
// `tr[data-id=...]` queries) matches both. Call this right after loading
// any document, before any new row can be created.
//
// Also repairs documents already saved with a collision from before this
// function existed: a duplicate id can't be told apart from its twin by
// bumping the counter alone, so any row whose id repeats gets reassigned
// a fresh one (the counter is advanced past every existing id first, so
// the replacement can't collide with anything else in the same doc).
export function syncIdCounterAfterLoad(state) {
  let maxN = 0;
  (state.rows || []).forEach((row) => {
    const m = /^r(\d+)$/.exec(row.id);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  });
  idCounter = Math.max(idCounter, maxN + 1);

  const seen = new Set();
  (state.rows || []).forEach((row) => {
    if (seen.has(row.id)) row.id = nextId();
    seen.add(row.id);
  });
}

export function createRow(overrides = {}) {
  return {
    id: nextId(),
    type: 'normal', // 'normal' | 'break'
    indent: 0, // 0, 1, or 2
    duration: null, // minutes, null = blank
    topicHTML: '',
    icap: [], // subset of ['I','C','A','P'] (max 2) OR ['off']
    actual: '',
    notesHTML: '',
    clock: '', // computed by recomputeClocks
    ...overrides,
  };
}

export function createBreakRow(clockTime) {
  return createRow({
    type: 'break',
    icap: ['off'],
    duration: 10,
    topicHTML: clockTime ? `~${clockTime} BREAK (up to 10 min)` : 'BREAK',
  });
}

/**
 * Builds a fresh document from a template: either the template's own saved
 * table rows (if it has any — `defaultRows`, the table content as it stood
 * when the template was saved), replayed with fresh row ids and `actual`
 * cleared (that column is what happened during a specific delivered
 * lecture, not reusable planning content); or, for a template saved before
 * `defaultRows` existed (or with an empty table), the old fallback of 15
 * blank rows with the template's BREAK row placed around the middle. Plus
 * the template's default checklist chips pre-populated. `makeChip` creates
 * a {id, text} chip (injected so this module doesn't need to depend on
 * checklist.js's id counter).
 */
export function createDocFromTemplate(template, makeChip) {
  let rows;
  if (Array.isArray(template.defaultRows) && template.defaultRows.length) {
    rows = template.defaultRows.map((r) => createRow({
      type: r.type || 'normal',
      indent: r.indent || 0,
      duration: r.duration ?? null,
      topicHTML: r.topicHTML || '',
      icap: r.icap || [],
      notesHTML: r.notesHTML || '',
    }));
  } else {
    rows = [];
    for (let i = 0; i < 7; i++) rows.push(createRow());
    rows.push(createBreakRow(template.breakClock));
    for (let i = 0; i < 7; i++) rows.push(createRow());
  }

  const checklists = {};
  const slots = ['before-left', 'before-right', 'after-left', 'after-right'];
  slots.forEach((slot) => {
    const items = (template.defaultChipTexts && template.defaultChipTexts[slot]) || [];
    checklists[slot] = items.map((item) => makeChip(item));
  });

  return {
    formatVersion: CURRENT_FORMAT_VERSION,
    title: { courseName: template.courseName || '', lectureNumber: '', topic: '' },
    startTime: template.startTime,
    targetMode: template.targetMode || 'duration',
    targetDurationMin: template.targetDurationMin,
    targetEndTime: template.targetEndTime || '',
    templateId: template.id,
    rows,
    checklists,
    settings: { ...DEFAULT_SETTINGS },
  };
}

export function parseTimeToMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

export function formatMinutesToTime(totalMin) {
  const wrapped = ((totalMin % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Recomputes each row's clock time as start + cumulative duration of prior
 * rows. A row with no duration inherits the previous row's clock time
 * (matches the source lecture plans, where marker rows repeat the same time).
 * Also computes the fixed summary footer (actual end vs. target).
 */
export function recomputeClocks(state) {
  const startMin = parseTimeToMinutes(state.startTime) ?? 0;

  if (state.targetMode === 'end') {
    const endMin = parseTimeToMinutes(state.targetEndTime);
    state.targetDurationMin = endMin == null ? 0 : Math.max(0, endMin - startMin);
  }

  let cursor = startMin;
  for (const row of state.rows) {
    row.clock = formatMinutesToTime(cursor);
    cursor += row.duration || 0;
  }
  const totalMin = cursor - startMin;
  state.summary = {
    endClock: formatMinutesToTime(cursor),
    totalMin,
    targetMin: state.targetDurationMin,
    // Minutes remaining before target end time; negative = running over (matches source plans' "-Xm left").
    remainingMin: state.targetDurationMin - totalMin,
  };
  return state;
}

/** Clamp every row's indent so it never exceeds (previous row's indent + 1). */
export function normalizeIndents(state) {
  let prevIndent = 0;
  state.rows.forEach((row, i) => {
    if (i === 0) row.indent = 0;
    else row.indent = Math.max(0, Math.min(row.indent, prevIndent + 1, 2));
    prevIndent = row.indent;
  });
}

export function findRowIndex(state, id) {
  return state.rows.findIndex((r) => r.id === id);
}

/** Returns the contiguous block of child rows that follow `index` (indent > that row's indent). */
export function getChildIndices(state, index) {
  const baseIndent = state.rows[index].indent;
  const children = [];
  for (let i = index + 1; i < state.rows.length; i++) {
    if (state.rows[i].indent > baseIndent) children.push(i);
    else break;
  }
  return children;
}

export function indentRow(state, id, delta) {
  const i = findRowIndex(state, id);
  if (i < 0) return;
  const prevIndent = i === 0 ? -1 : state.rows[i - 1].indent;
  const maxAllowed = i === 0 ? 0 : Math.min(2, prevIndent + 1);
  state.rows[i].indent = Math.max(0, Math.min(maxAllowed, state.rows[i].indent + delta));
  normalizeIndents(state);
}

export function addRowAfter(state, id, newRow = createRow()) {
  const i = id ? findRowIndex(state, id) : state.rows.length - 1;
  const insertAt = i < 0 ? state.rows.length : i + 1;
  state.rows.splice(insertAt, 0, newRow);
  return newRow;
}

/** Union of row indices covered by `ids`, each together with its cascading children. */
export function computeMovingIndices(state, ids) {
  const idxSet = new Set();
  ids.forEach((id) => {
    const i = findRowIndex(state, id);
    if (i < 0) return;
    idxSet.add(i);
    getChildIndices(state, i).forEach((ci) => idxSet.add(ci));
  });
  return idxSet;
}

/** Deletes every row in `ids`, plus each one's cascading children, in a single pass. */
export function deleteRowBlocks(state, ids) {
  const idxSet = computeMovingIndices(state, ids);
  state.rows = state.rows.filter((_, i) => !idxSet.has(i));
}

/**
 * Rebuilds state.rows to match the DOM order after a drag-and-drop reorder.
 * DOM is the source of truth for ordering (mirrors grocery-populator's
 * reconstructFromDOM pattern) — avoids trying to keep model + Sortable's
 * internal DOM mutations in sync incrementally.
 */
export function reorderFromDomIds(state, orderedIds) {
  const byId = new Map(state.rows.map((r) => [r.id, r]));
  state.rows = orderedIds.map((id) => byId.get(id)).filter(Boolean);
  normalizeIndents(state);
}

/**
 * Moves exactly the selected rows — NOT each one's cascading children,
 * unlike drag/delete/indent's "moving set" (computeMovingIndices) — up or
 * down by exactly one slot, for the Cmd+Ctrl+Up/Down keyboard shortcut.
 * There's no parent/child concept here at all: a row's indent is never
 * read or changed by this operation, and an unselected neighbor is simply
 * swapped past, not reparented. Handles a scattered (non-contiguous)
 * selection by finding each maximal contiguous run within the selected
 * indices and rotating each one past its single adjacent row — e.g. for
 * "up", a run [start,end] swaps places with the lone row at start-1 by
 * removing that row and reinserting it right after `end` (using the
 * *original* end index: removing one row strictly before `start` shifts
 * everything from `start` on down by exactly one, so inserting at the
 * original `end` lands exactly one past the run's new position — "down" is
 * the mirror image). Runs are processed outward-in from the direction of
 * travel (ascending for "up", descending for "down") so one run's splice
 * never invalidates another run's still-to-be-processed indices. Since no
 * indent is ever touched, one call with direction -1 is always undone by
 * one call with direction +1 on the same selection. Returns true if
 * anything actually moved.
 */
export function shiftSelectionByOne(state, selectedIds, direction) {
  const movingIdxSet = new Set();
  selectedIds.forEach((id) => {
    const i = findRowIndex(state, id);
    if (i >= 0) movingIdxSet.add(i);
  });
  if (!movingIdxSet.size) return false;
  const n = state.rows.length;
  const marked = new Array(n).fill(false);
  movingIdxSet.forEach((i) => { marked[i] = true; });

  const runs = [];
  for (let i = 0; i < n;) {
    if (!marked[i]) { i += 1; continue; }
    let j = i;
    while (j + 1 < n && marked[j + 1]) j += 1;
    runs.push([i, j]);
    i = j + 1;
  }

  let changed = false;
  if (direction < 0) {
    for (const [start, end] of runs) {
      if (start === 0) continue;
      const [neighbor] = state.rows.splice(start - 1, 1);
      state.rows.splice(end, 0, neighbor);
      changed = true;
    }
  } else {
    for (let k = runs.length - 1; k >= 0; k -= 1) {
      const [start, end] = runs[k];
      if (end === n - 1) continue;
      const [neighbor] = state.rows.splice(end + 1, 1);
      state.rows.splice(start, 0, neighbor);
      changed = true;
    }
  }
  return changed;
}
