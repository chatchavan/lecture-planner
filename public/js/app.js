import {
  createDocFromTemplate, recomputeClocks, normalizeIndents, indentRow,
  addRowAfter, deleteRowBlocks, createRow, createBreakRow, reorderFromDomIds,
  findRowIndex, computeMovingIndices, shiftSelectionByOne, CURRENT_FORMAT_VERSION,
  syncIdCounterAfterLoad, ensureSettings, DEFAULT_SETTINGS,
} from './state.js';
import { renderRows, renderSummary, highlightSelection } from './render.js';
import { createIcapController, formatIcap } from './icap.js';
import { createRichTextController } from './richtext.js';
import { renderChecklistSlot, createAddChipMenu, nextChipId, syncChipIdCounterAfterLoad } from './checklist.js';
import { fitToPage, A4_HEIGHT_PX } from './pagefit.js';
import { loadTemplates, saveTemplates, builtinDefaultTemplate, createTemplateFrom } from './templates.js';

// Every window loads the same Express origin (required so localStorage —
// the template library and the cross-window row clipboard — is actually
// shared); `winId` distinguishes each window's own autosave slot.
const winId = new URLSearchParams(location.search).get('winId') || 'default';
const ROW_CLIPBOARD_KEY = 'lecture-planner:row-clipboard';

const CHECKLIST_SLOTS = ['before-left', 'before-right', 'after-left', 'after-right'];

// Forward this window's own uncaught exceptions/rejections into the main
// process's diagnostic log file. `window.__electronLog` is injected by
// electron-log's own preload (see electron/main.js: log.initialize()) —
// a plain global, not an import, so this works without a bundler. It's
// simply undefined in plain-browser dev mode (`npm start`, no Electron),
// so this is a no-op there.
window.addEventListener('error', (e) => {
  window.__electronLog?.error('Uncaught exception:', e.error?.stack || e.message);
});
window.addEventListener('unhandledrejection', (e) => {
  window.__electronLog?.error('Unhandled rejection:', e.reason?.stack || e.reason);
});

function isMac() {
  return /mac/i.test(navigator.platform || navigator.userAgent || '');
}

// Per-window autosave key: starts scoped to this window's generated id, and
// switches to a path-based key the moment the doc is saved to or opened
// from a real file (so a crash-recovery lookup could key off the same
// path later — see CLAUDE.md). A plain-browser dev session (no ?winId=,
// e.g. testing outside Electron) falls back to one shared 'default' key,
// matching the single-document behavior this app always had before
// multi-window existed.
let autosaveKey = `lecture-planner:autosave:win:${winId}`;
const HISTORY_LIMIT = 100;

const dom = {
  tbody: document.getElementById('plan-rows'),
  summaryRow: document.getElementById('summary-row'),
  summaryClock: document.getElementById('summary-clock'),
  summaryMin: document.getElementById('summary-min'),
  summaryTarget: document.getElementById('summary-target'),
  summaryRemaining: document.getElementById('summary-remaining'),
  qrCorner: document.getElementById('qr-corner'),
  qrCode: document.getElementById('qr-code'),
  deleteRowBtn: document.getElementById('delete-row-btn'),
  copyRowsBtn: document.getElementById('copy-rows-btn'),
};

let state = loadInitialState();

// ---- Row selection (multi-select: click / shift-click / cmd-click / arrow keys) ----
let selectedIds = new Set();
let anchorId = null; // shift-range extends from here
let focusedId = null; // the "cursor" row for arrow-key navigation

let history = [snapshot(state)];
let historyIndex = 0;

// Accepts either a plain string (the builtin template's defaults) or a
// {kind, text} object (a user-saved template, which can also carry
// divider/spacer chips, not just text items).
function makeChip(item) {
  if (typeof item === 'string') return { id: nextChipId(), kind: 'item', text: item };
  return { id: nextChipId(), kind: item.kind || 'item', text: item.text || '' };
}

function loadInitialState() {
  // Stamp/sync a parsed doc the same way whichever source it came from —
  // see resetDocState() for where an actual future migration would go.
  const adopt = (parsed) => {
    if (!parsed || !Array.isArray(parsed.rows)) return null;
    parsed.formatVersion = CURRENT_FORMAT_VERSION;
    syncIdCounterAfterLoad(parsed);
    syncChipIdCounterAfterLoad(parsed.checklists);
    ensureSettings(parsed);
    return parsed;
  };
  try {
    const raw = localStorage.getItem(autosaveKey);
    const restored = raw && adopt(JSON.parse(raw));
    if (restored) return restored;
  } catch (e) {
    console.warn('Could not restore autosave, starting fresh.', e);
  }
  // Web build only (docs/default-doc.js, generated from web/default-doc.lecplan):
  // a new document starts from this file instead of the builtin template.
  try {
    const seeded = window.LP_DEFAULT_DOC && adopt(JSON.parse(JSON.stringify(window.LP_DEFAULT_DOC)));
    if (seeded) return seeded;
  } catch (e) {
    console.warn('Could not use the bundled default document.', e);
  }
  return createDocFromTemplate(builtinDefaultTemplate(), makeChip);
}

function selectSingle(id) {
  selectedIds = new Set(id ? [id] : []);
  anchorId = id;
  focusedId = id;
}

function selectRange(fromId, toId) {
  const idxA = findRowIndex(state, fromId);
  const idxB = findRowIndex(state, toId);
  if (idxA < 0 || idxB < 0) return;
  const [lo, hi] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
  selectedIds = new Set(state.rows.slice(lo, hi + 1).map((r) => r.id));
}

function toggleSelect(id) {
  const next = new Set(selectedIds);
  if (next.has(id)) next.delete(id); else next.add(id);
  selectedIds = next;
  anchorId = id;
  focusedId = id;
}

function clearSelection() {
  selectedIds = new Set();
  anchorId = null;
  focusedId = null;
}

// ---- Esc round-trip between a table field and its row selection ----
// Set the instant Esc blurs a field (see onCellKeydown / onFieldKeydown
// below); consumed only if the very next keydown is Esc on that same,
// still-singly-selected row (a strict toggle) — anything else in between
// (a click, a different keypress, any other focus change) invalidates it
// via the `focusin` listener or the unconditional clear in the document
// keydown handler, so "Esc again" can never fire on stale state.
let pendingFieldRestore = null;
document.addEventListener('focusin', (e) => {
  pendingFieldRestore = null;
  // Focusing a table field leaves exactly one highlighted row — the one
  // being edited (CSS `:focus-within`) — so any earlier row selection is
  // dropped. The field's row stays the nav/insert reference row.
  const info = getActiveTableFieldInfo(e.target);
  if (!info) return;
  anchorId = info.rowId;
  focusedId = info.rowId;
  if (selectedIds.size) {
    selectedIds = new Set();
    syncSelectionUI();
  }
});

// Table field elements only (topic/notes/duration/actual) — chip text,
// title fields, template inputs etc. are deliberately out of scope for
// the Esc-round-trip / Ctrl+Cmd+Left-Right / Cmd+Backspace-while-editing
// behaviors below.
function getActiveTableFieldInfo(el) {
  const tr = el && el.closest && el.closest('tr.row');
  if (!tr) return null;
  const rowId = tr.dataset.id;
  if (el.classList.contains('topic')) return { rowId, field: 'topic', el };
  if (el.classList.contains('notes')) return { rowId, field: 'notes', el };
  // Check actual-input before duration-input: the Actual field carries
  // both classes ("duration-input actual-input"), Min only the first.
  if (el.classList.contains('actual-input')) return { rowId, field: 'actual', el };
  if (el.classList.contains('duration-input')) return { rowId, field: 'duration', el };
  return null;
}

function findTableFieldEl(rowId, field) {
  const tr = dom.tbody.querySelector(`tr[data-id="${rowId}"]`);
  if (!tr) return null;
  const selector = {
    topic: '.topic', notes: '.notes', actual: '.actual-input',
    duration: '.duration-input:not(.actual-input)',
  }[field];
  return tr.querySelector(selector);
}

// Caret offset as a plain character count within the field's own text —
// robust across a re-render (which rebuilds the DOM nodes entirely) since
// restoring only needs the count, not a reference to any particular node.
function getCaretOffset(el) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return null;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

function setCaretOffset(el, offset) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let remaining = offset;
  let target = null;
  let targetOffset = 0;
  while (node) {
    if (remaining <= node.nodeValue.length) {
      target = node;
      targetOffset = remaining;
      break;
    }
    remaining -= node.nodeValue.length;
    node = walker.nextNode();
  }
  const range = document.createRange();
  if (target) range.setStart(target, targetOffset);
  else range.selectNodeContents(el); // fallback: no text node reached this far, land at the end
  range.collapse(!target);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function captureFieldCursor(field, el) {
  if (field === 'topic' || field === 'notes') return { type: 'richtext', offset: getCaretOffset(el) };
  return { type: 'input', start: el.selectionStart, end: el.selectionEnd };
}

function restoreFieldCursor(el, cursor) {
  el.focus();
  if (!cursor) return;
  if (cursor.type === 'richtext') {
    if (cursor.offset != null) setCaretOffset(el, cursor.offset);
  } else if (cursor.start != null) {
    try { el.setSelectionRange(cursor.start, cursor.end ?? cursor.start); } catch { /* not supported for this input type */ }
  }
}

function restoreFieldFocus(pf) {
  const el = findTableFieldEl(pf.rowId, pf.field);
  if (el) restoreFieldCursor(el, pf.cursor);
}

// Ctrl+Cmd+Left/Right while a table field is focused: indents/outdents
// just that field's own row (ignoring any stale selectedIds left over
// from before the field was focused), then restores focus + cursor —
// same "OK to blur, mutate, refocus" allowance as the Esc round-trip.
function indentFromActiveField(info, delta) {
  const cursor = captureFieldCursor(info.field, info.el);
  indentRow(state, info.rowId, delta);
  fullRender();
  pushHistory();
  const el = findTableFieldEl(info.rowId, info.field);
  if (el) restoreFieldCursor(el, cursor);
}

// Cmd+Backspace while a table field is focused: deletes that field's own
// row (with its cascading children, same as a normal row delete), and
// clears any stale row selection left over from before the field was
// focused — the row being edited wins over whatever was highlighted
// elsewhere, and nothing stays selected afterward since there's no
// pending field to return to once its row is gone.
function deleteRowFromActiveField(info) {
  pendingFieldRestore = null;
  deleteRowBlocks(state, [info.rowId]);
  clearSelection();
  fullRender();
  pushHistory();
}

// Cmd+Enter while a table field is focused: inserts a new blank row right
// after that field's row, then focuses the same field on the new row
// (blank, so the cursor just lands at its start) — no row gets marked
// selected, same as clicking straight into a field never does.
function addRowAfterActiveField(info) {
  pendingFieldRestore = null;
  const newRow = addRowAfter(state, info.rowId, createRow());
  fullRender();
  pushHistory();
  const el = findTableFieldEl(newRow.id, info.field);
  if (!el) return;
  const cursor = (info.field === 'topic' || info.field === 'notes')
    ? { type: 'richtext', offset: 0 }
    : { type: 'input', start: 0, end: 0 };
  restoreFieldCursor(el, cursor);
}

function orderedSelectedIds() {
  return state.rows.filter((r) => selectedIds.has(r.id)).map((r) => r.id);
}

// The single chokepoint for reflecting `selectedIds` into the DOM — every
// place selection changes calls this instead of highlightSelection()
// directly, so the Delete/Copy buttons' disabled state can never drift
// out of sync with the actual selection.
function syncSelectionUI() {
  highlightSelection(dom.tbody, selectedIds);
  dom.deleteRowBtn.disabled = !selectedIds.size;
  dom.copyRowsBtn.disabled = !selectedIds.size;
}

function snapshot(s) {
  return JSON.stringify(s);
}

// ---- Dirty tracking (drives the window title / macOS "unsaved" dot, and
// the "reuse this window if it's blank" rule for Open — the template
// picker's "New" no longer follows that rule, see the .use-btn handler) ----
let isDirty = false;
function markDirty(dirty) {
  isDirty = dirty;
  if (window.electronAPI) window.electronAPI.reportDirty(dirty);
}

function pushHistory() {
  history = history.slice(0, historyIndex + 1);
  history.push(snapshot(state));
  if (history.length > HISTORY_LIMIT) history.shift();
  historyIndex = history.length - 1;
  markDirty(true);
  autosave();
}

function autosave() {
  localStorage.setItem(autosaveKey, snapshot(state));
}

function undo() {
  if (historyIndex <= 0) return;
  historyIndex -= 1;
  state = JSON.parse(history[historyIndex]);
  markDirty(true);
  autosave();
  bindSettingsFields();
  fullRender();
}

function redo() {
  if (historyIndex >= history.length - 1) return;
  historyIndex += 1;
  state = JSON.parse(history[historyIndex]);
  markDirty(true);
  autosave();
  bindSettingsFields();
  fullRender();
}

const richText = createRichTextController();

const handlers = {
  onSelectRow(id, e) {
    pendingFieldRestore = null;
    const cmdKey = isMac() ? e.metaKey : e.ctrlKey;
    if (e.shiftKey) {
      selectRange(anchorId || id, id);
      focusedId = id;
    } else if (cmdKey) {
      toggleSelect(id);
    } else {
      selectSingle(id);
    }
    syncSelectionUI();
  },
  onDurationChange(id, value) {
    const row = state.rows.find((r) => r.id === id);
    if (!row) return;
    row.duration = value;
    recomputeClocks(state);
    fullRender();
    pushHistory();
  },
  onActualChange(id, value) {
    const row = state.rows.find((r) => r.id === id);
    if (!row) return;
    row.actual = value;
    pushHistory();
  },
  onTopicInput(id, html) {
    const row = state.rows.find((r) => r.id === id);
    if (row) row.topicHTML = html;
    autosave();
    schedulePageFitUpdate();
  },
  onNotesInput(id, html) {
    const row = state.rows.find((r) => r.id === id);
    if (row) row.notesHTML = html;
    autosave();
    schedulePageFitUpdate();
  },
  onIcapClick(row, anchorEl) {
    icapController.open(row, anchorEl, () => {
      fullRender();
      pushHistory();
    });
  },
  onCellKeydown(e, rowId, field) {
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      const idx = findRowIndex(state, rowId);
      const nextRow = idx >= 0 ? state.rows[idx + 1] : null;
      if (!nextRow) return;
      const nextTr = dom.tbody.querySelector(`tr[data-id="${nextRow.id}"]`);
      const nextCell = nextTr && nextTr.querySelector(field === 'topic' ? '.topic' : '.notes');
      if (!nextCell) return;
      nextCell.focus();
      const range = document.createRange();
      range.selectNodeContents(nextCell);
      range.collapse(true); // cursor at the start
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // Without this, blur() moves focus off the text field before this
      // event finishes bubbling, so the document-level Escape handler
      // (which re-enters edit mode on a selected row) would see a "not
      // editing" state and immediately fire too, undoing the blur.
      e.stopPropagation();
      const cursor = captureFieldCursor(field, e.target);
      e.target.blur();
      selectSingle(rowId);
      syncSelectionUI();
      pendingFieldRestore = { rowId, field, cursor };
    }
  },
  // Escape on the Min/Actual <input> fields — same de-select-field-and-
  // select-row behavior as onCellKeydown above, just for the two plain
  // <input> fields instead of the two contenteditable cells.
  onFieldKeydown(e, rowId, field) {
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      const idx = findRowIndex(state, rowId);
      const nextRow = idx >= 0 ? state.rows[idx + 1] : null;
      if (!nextRow) return;
      // Blur first: committing Min fires `change` -> fullRender(), which
      // rebuilds every row's DOM, so the target must be looked up after.
      e.target.blur();
      const nextInput = findTableFieldEl(nextRow.id, field);
      if (!nextInput) return;
      nextInput.focus();
      nextInput.setSelectionRange(0, 0); // cursor at the start
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    const cursor = captureFieldCursor(field, e.target);
    e.target.blur();
    selectSingle(rowId);
    syncSelectionUI();
    pendingFieldRestore = { rowId, field, cursor };
  },
  attachRichText(cell) {
    richText.attach(cell);
    cell.addEventListener('blur', () => pushHistory());
  },
};

const icapController = createIcapController(document.getElementById('icap-popover'));
const addChipMenu = createAddChipMenu(document.getElementById('chip-picker'));

// `deferPageFit`: pure reordering (drag, Cmd+Ctrl+Up/Down) can only ever
// shrink a row's height or leave it unchanged, never grow it. For drag
// (reorderFromDomIds), normalizeIndents() only clamps indent *down*, never
// up, and less indent means MORE width for the topic text to wrap into,
// never less. For Cmd+Ctrl+Up/Down (shiftSelectionByOne), indent is never
// touched at all, so row width can't change either. Either way total page
// height can only stay the same or decrease, never overflow more than it
// already did. Callers that know they're a pure reorder pass this to skip
// the reflow-heavy fitToPage() pass on their own critical path, same
// reasoning as schedulePageFitUpdate() below, while still eventually
// correcting the status label (debounced, not skipped outright) in case
// that proof ever stops holding for some future change.
function fullRender({ deferPageFit = false, skipNormalizeIndents = false } = {}) {
  if (!skipNormalizeIndents) normalizeIndents(state);
  recomputeClocks(state);
  renderRows(state, dom.tbody, handlers);
  renderSummary(state, dom);
  syncSelectionUI();
  setupSortable();
  renderAllChecklists();
  if (deferPageFit) schedulePageFitUpdate();
  else updatePageFit();
}

// The QR corner's `bottom: 10mm` (styles.css) only lands at the true
// physical bottom of the last page when `.page`'s own box is exactly one
// page tall. Once it spans several (multi-page-fit), `.page`'s *measured*
// height (`getBoundingClientRect()`) is only as tall as its actual
// content — it ends wherever the last row/chip happens to stop, not at a
// clean multiple of a full A4 sheet. A real printed/exported last page is
// still a full 297mm sheet physically, even when its content doesn't reach
// the bottom of it, so `.page`'s own box ends partway through that last
// physical page.
//
// Anchoring the QR to wherever `.page`'s box *currently* ends (whether via
// `bottom`, or a `top` computed from that same measured height — tried
// first, confirmed wrong via a real Page.printToPDF render, see prior
// revision of this comment) always lands it too high, at the content's own
// end rather than the physical page's end. Explicitly padding `.page`'s
// own box out to a whole multiple of a full page height fixes the root
// cause instead of the symptom: once the box itself truly is that tall,
// plain `bottom: 10mm` (unchanged, no separate top/bottom-specific case
// needed) resolves correctly again, exactly as it already does for the
// single-page case. This padding is applied in print CSS only (see the
// `.multi-page-fit` height rule) — driven by `--page-padded-height-px`,
// computed here — so it never affects on-screen layout, only print/PDF
// output. (An earlier attempt tried computing this same padding directly
// into a QR-specific `top` value instead of padding `.page` itself — that
// version created a feedback loop: pushing the QR's own position past
// the content's natural end effectively grew `.page`'s content further,
// which could change the very page count the position was computed from.
// Padding `.page` itself first sidesteps that: the box's size no longer
// depends on where anything *inside* it happens to be positioned.)
function updatePagePadding(pageEl, isMultiPageFit) {
  if (!isMultiPageFit) {
    pageEl.style.removeProperty('--page-padded-height-px');
    return;
  }
  const pageHeightPx = pageEl.getBoundingClientRect().height;
  const numPages = Math.max(1, Math.ceil((pageHeightPx - 0.5) / A4_HEIGHT_PX));
  pageEl.style.setProperty('--page-padded-height-px', `${numPages * A4_HEIGHT_PX}px`);
}

function updatePageFit() {
  const pageEl = document.querySelector('.page');
  const result = fitToPage(pageEl, state.settings.fit);
  // .multi-page-fit governs print-time layout (see styles.css) for any
  // document that will actually span more than one physical printed page —
  // that's true both for the deliberate "Allow multiple pages" setting and
  // for "Fit on one page" mode genuinely exhausting its shrink floor
  // (result.fits === false). Gating this purely on the settings value would
  // leave an accidentally-overflowing single-page-mode document using the
  // single-page QR positioning, which repeats/misplaces the QR at print
  // time — the exact bug the multi-page CSS was written to avoid, just for
  // the unintentional-overflow case instead of the deliberate one.
  const isMultiPageFit = state.settings.fit === 'multi' || !result.fits;
  pageEl.classList.toggle('multi-page-fit', isMultiPageFit);
  // Measured *after* fitToPage() has settled the page's real height (scale
  // vars included) for this same reason — see fitToPage()'s own multi-page
  // branch and the shrink loop's floor case above.
  updatePagePadding(pageEl, isMultiPageFit);
  const statusEl = document.getElementById('fit-status');
  if (!statusEl) return;
  if (state.settings.fit === 'multi') {
    // Auto-shrink is skipped entirely in this mode (see pagefit.js), so
    // page count — not a shrink/overflow verdict — is the useful signal.
    statusEl.textContent = result.pageCount === 1 ? '1 page ✓' : `Spans ${result.pageCount} pages`;
    statusEl.className = 'fit-status ok';
    return;
  }
  if (result.fits && result.checklistScale === 1 && result.tableScale === 1) {
    statusEl.textContent = 'Fits A4 ✓';
    statusEl.className = 'fit-status ok';
  } else if (result.fits) {
    const parts = [];
    if (result.checklistScale < 1) parts.push(`checklist ${Math.round(result.checklistScale * 100)}%`);
    if (result.tableScale < 1) parts.push(`table ${Math.round(result.tableScale * 100)}%`);
    statusEl.textContent = `Fits A4 (shrunk: ${parts.join(', ')})`;
    statusEl.className = 'fit-status shrunk';
  } else {
    statusEl.textContent = `Over by ~${Math.round(result.overBy)}px at min. size`;
    statusEl.className = 'fit-status overflow';
  }
}

// Per-keystroke text edits (Topic/Notes/chip text) debounce through this
// instead of calling updatePageFit() directly — fitToPage() forces a layout
// reflow per shrink step (up to 11 when content overflows one page, which is
// this app's normal, near-the-boundary state, not an edge case), and doing
// that on every keystroke is what was making typing feel unresponsive.
// Most structural changes (fullRender()'s default) still call
// updatePageFit() directly, since those are already one discrete call per
// action, not per keystroke — except pure reorders (fullRender's
// deferPageFit option), which route through here too, since a reorder
// alone can never make the page taller (see that option's own comment).
const PAGE_FIT_DEBOUNCE_MS = 500;
let pageFitDebounceTimer = null;
function schedulePageFitUpdate() {
  clearTimeout(pageFitDebounceTimer);
  pageFitDebounceTimer = setTimeout(() => {
    pageFitDebounceTimer = null;
    updatePageFit();
  }, PAGE_FIT_DEBOUNCE_MS);
}

// Resolves a pending debounced recompute immediately. Needed wherever the
// live --checklist-scale/--table-scale (not just the status label) must be
// current, not just eventually current: window.print() and Electron's
// printToPDF both render whatever those CSS vars currently say, so a save/
// print/close-prompt right after typing must not use a stale scale.
function flushPageFitUpdate() {
  if (pageFitDebounceTimer === null) return;
  clearTimeout(pageFitDebounceTimer);
  pageFitDebounceTimer = null;
  updatePageFit();
}
window.addEventListener('blur', flushPendingUpdates);

let pendingFocusChipId = null;

function findChip(chipId) {
  for (const slot of CHECKLIST_SLOTS) {
    const chip = (state.checklists[slot] || []).find((c) => c.id === chipId);
    if (chip) return chip;
  }
  return null;
}

function renderAllChecklists() {
  CHECKLIST_SLOTS.forEach((key) => {
    const container = document.querySelector(`[data-slot="${key}"]`);
    if (!container) return;
    const chips = (state.checklists[key] || []).map((c) => (
      c.id === pendingFocusChipId ? { ...c, autofocus: true } : c
    ));
    renderChecklistSlot(container, chips, {
      onRemove(chipId) {
        state.checklists[key] = state.checklists[key].filter((c) => c.id !== chipId);
        renderAllChecklists();
        updatePageFit();
        pushHistory();
      },
      onAddClick(anchorEl) {
        const addChip = (chip) => {
          state.checklists[key] = state.checklists[key] || [];
          state.checklists[key].push(chip);
          renderAllChecklists();
          updatePageFit();
          pushHistory();
        };
        addChipMenu.open(anchorEl, {
          onChip() {
            const chip = { id: nextChipId(), kind: 'item', text: '' };
            pendingFocusChipId = chip.id;
            addChip(chip);
          },
          onBlank() {
            addChip({ id: nextChipId(), kind: 'spacer' });
          },
          onDivider() {
            addChip({ id: nextChipId(), kind: 'divider' });
          },
          onFlexSpace() {
            addChip({ id: nextChipId(), kind: 'flex-space' });
          },
        });
      },
      onChipTextInput(chipId, text) {
        const chip = findChip(chipId);
        if (chip) chip.text = text;
        autosave();
        schedulePageFitUpdate();
      },
      onChipTextBlur() {
        pendingFocusChipId = null;
        pushHistory();
      },
      onAnyReorder() {
        // Chips can move between any of the 4 checklist zones — DOM is the
        // source of truth after a drag, same pattern as table row reorder.
        const byId = new Map();
        CHECKLIST_SLOTS.forEach((slot) => (state.checklists[slot] || []).forEach((c) => byId.set(c.id, c)));
        CHECKLIST_SLOTS.forEach((slot) => {
          const slotContainer = document.querySelector(`[data-slot="${slot}"]`);
          const ids = slotContainer ? [...slotContainer.querySelectorAll('.chip[data-id]')].map((el) => el.dataset.id) : [];
          state.checklists[slot] = ids.map((id) => byId.get(id)).filter(Boolean);
        });
        renderAllChecklists();
        updatePageFit();
        pushHistory();
      },
    });
  });
}

// ---- Drag-and-drop reordering (flat SortableJS + custom multi-row/children block move) ----
// Dragging any one selected row moves the ENTIRE selection (plus each
// selected row's cascading children) as one block, preserving the whole
// set's original relative order — a generalization of the original
// single-row "parent brings children" trick. Sortable only ever drags the
// one row the user grabbed; every OTHER row in the moving set is detached
// from the DOM before the drag starts, split into "belongs before the
// dragged row" and "belongs after it" (by original index, relative to the
// dragged row's own rank in the set), then reinserted on both sides of the
// dragged row's new position on drop. Reinserting everything unconditionally
// *after* the dragged row (the earlier, simpler version of this) silently
// reordered the set whenever the grabbed row wasn't the first one in it.
let sortableInstance = null;
// The handle sits in the page's left padding, outside the table. Sortable
// treats a pointer more than 10px left of the list as "before the first
// row" (in `_onDragOver`, regardless of the pointer's Y), so releasing a row
// anywhere in that gutter used to send it to the very top. While a row drag
// is active, `clampGutterDragOver` therefore re-dispatches a dragover seen
// in the gutter as if it were just inside the table's left edge, at the
// same Y — Sortable then places the row at the row under the pointer, and
// the gutter effectively counts as part of the table.
//
// Anything else outside the table (right of it, above/below it) can't be
// mapped to a row; those drops are cancelled instead (`dropWasOutsideTable`,
// based on whether the last dragover — after clamping — was over the table).
let lastDragOverTable = null;
function clampGutterDragOver(e) {
  if (e.__gutterClamped) return;
  const table = document.getElementById('plan-table').getBoundingClientRect();
  const body = dom.tbody.getBoundingClientRect();
  const gutterPx = parseFloat(getComputedStyle(document.querySelector('.page')).paddingLeft) || 0;
  if (e.clientX >= table.left || e.clientX < table.left - gutterPx
      || e.clientY < body.top || e.clientY > body.bottom) return;
  const x = table.left + 2;
  const target = document.elementFromPoint(x, e.clientY);
  if (!target || !dom.tbody.contains(target)) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  const clamped = new DragEvent('dragover', {
    bubbles: true, cancelable: true, clientX: x, clientY: e.clientY,
    screenX: e.screenX, screenY: e.screenY, dataTransfer: e.dataTransfer,
  });
  clamped.__gutterClamped = true;
  target.dispatchEvent(clamped);
}
function trackRowDragPointer(e) {
  lastDragOverTable = !!(e.target.closest && e.target.closest('#plan-table'));
}
function dropWasOutsideTable() {
  return lastDragOverTable === false;
}
let pendingBeforeEls = null;
let pendingAfterEls = null;

function setupSortable() {
  if (sortableInstance) sortableInstance.destroy();
  sortableInstance = window.Sortable.create(dom.tbody, {
    handle: '.row-handle',
    direction: 'vertical', // auto-detect doesn't know `display: table-row`
    animation: 150,
    onStart(evt) {
      lastDragOverTable = null;
      document.addEventListener('dragover', clampGutterDragOver, true);
      document.addEventListener('dragover', trackRowDragPointer, true);
      const draggedId = evt.item.dataset.id;
      if (!selectedIds.has(draggedId)) {
        selectSingle(draggedId);
        syncSelectionUI();
      }
      const movingIdxSet = computeMovingIndices(state, [...selectedIds]);
      const movingIdsOrdered = [...movingIdxSet].sort((a, b) => a - b).map((i) => state.rows[i].id);
      const rank = movingIdsOrdered.indexOf(draggedId);
      const beforeEls = movingIdsOrdered.slice(0, rank)
        .map((id) => dom.tbody.querySelector(`tr[data-id="${id}"]`)).filter(Boolean);
      const afterEls = movingIdsOrdered.slice(rank + 1)
        .map((id) => dom.tbody.querySelector(`tr[data-id="${id}"]`)).filter(Boolean);
      beforeEls.forEach((elm) => elm.remove());
      afterEls.forEach((elm) => elm.remove());
      pendingBeforeEls = beforeEls;
      pendingAfterEls = afterEls;
    },
    onEnd(evt) {
      document.removeEventListener('dragover', clampGutterDragOver, true);
      document.removeEventListener('dragover', trackRowDragPointer, true);
      if (dropWasOutsideTable()) {
        // Cancel: leave state.rows untouched and let a full render rebuild
        // the DOM (which also reinserts the rows detached in onStart) in
        // the original order. No history entry — nothing changed.
        pendingBeforeEls = null;
        pendingAfterEls = null;
        fullRender({ deferPageFit: true });
        return;
      }
      const draggedRow = dom.tbody.querySelector(`tr[data-id="${evt.item.dataset.id}"]`);
      if (draggedRow) {
        let beforeAnchor = draggedRow;
        (pendingBeforeEls || []).slice().reverse().forEach((elm) => {
          beforeAnchor.before(elm);
          beforeAnchor = elm;
        });
        let afterAnchor = draggedRow;
        (pendingAfterEls || []).forEach((elm) => {
          afterAnchor.after(elm);
          afterAnchor = elm;
        });
      }
      pendingBeforeEls = null;
      pendingAfterEls = null;
      const orderedIds = [...dom.tbody.querySelectorAll('tr.row')].map((tr) => tr.dataset.id);
      reorderFromDomIds(state, orderedIds);
      fullRender({ deferPageFit: true });
      pushHistory();
    },
  });
}

// ---- Toolbar ----
document.getElementById('toolbar').addEventListener('click', (e) => {
  const action = e.target.dataset.action;
  if (!action) return;
  switch (action) {
    case 'add-row': {
      const newRow = addRowAfter(state, focusedId, createRow());
      selectSingle(newRow.id);
      fullRender();
      pushHistory();
      break;
    }
    case 'add-break': {
      const newRow = addRowAfter(state, focusedId, createBreakRow());
      selectSingle(newRow.id);
      fullRender();
      pushHistory();
      break;
    }
    case 'delete-row':
      if (selectedIds.size) {
        deleteRowBlocks(state, [...selectedIds]);
        clearSelection();
        fullRender();
        pushHistory();
      }
      break;
    case 'copy-rows': copySelectedRows(); break;
    case 'paste-rows': pasteRows(); break;
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'print': printDoc(); break;
    case 'shortcuts': toggleShortcutsOverlay(); break;
    case 'settings': toggleSettingsOverlay(); break;
    case 'new-doc':
      // Web build (web/web-shim.js): no template library, "New" is a fresh tab.
      if (window.electronAPI?.webNewTab) { window.electronAPI.webNewTab(); break; }
      openTemplateModal({ forNewDoc: true });
      break;
    case 'templates': openTemplateModal({ forNewDoc: false }); break;
    case 'save-json': saveJsonViaElectron(); break;
    case 'open-json': openJsonViaElectron(); break;
  }
});

// ---- Keyboard shortcuts overlay ----
// Toggled only by its own "?" button (no outside-click-to-close, unlike
// the icap/chip popovers) — it's a reference panel meant to stay up while
// the user reads it and works elsewhere on the page.
const shortcutsOverlay = document.getElementById('shortcuts-overlay');
function toggleShortcutsOverlay() {
  shortcutsOverlay.hidden = !shortcutsOverlay.hidden;
}

// ---- Settings overlay (cogwheel) ----
// Same toggle pattern as the shortcuts overlay above (own button, no
// outside-click-to-close). Controls live in state.settings — per-document,
// so they save/load/round-trip with the rest of the doc.
const settingsOverlay = document.getElementById('settings-overlay');
function toggleSettingsOverlay() {
  settingsOverlay.hidden = !settingsOverlay.hidden;
}

const chipFontSizeField = document.getElementById('chip-font-size-field');
const tableHeaderFontSizeField = document.getElementById('table-header-font-size-field');
const tableBodyFontSizeField = document.getElementById('table-body-font-size-field');
const qrVisibilitySelect = document.getElementById('qr-visibility-select');
const fitModeSelect = document.getElementById('fit-mode-select');

/** Pushes state.settings' font sizes onto the live .page element as CSS vars. */
function applyFontSizeVars() {
  const pageEl = document.querySelector('.page');
  if (!pageEl) return;
  pageEl.style.setProperty('--chip-font-size', `${state.settings.chipFontSize}px`);
  pageEl.style.setProperty('--table-header-font-size', `${state.settings.tableHeaderFontSize}px`);
  pageEl.style.setProperty('--table-body-font-size', `${state.settings.tableBodyFontSize}px`);
}

function bindSettingsFields() {
  chipFontSizeField.value = state.settings.chipFontSize;
  tableHeaderFontSizeField.value = state.settings.tableHeaderFontSize;
  tableBodyFontSizeField.value = state.settings.tableBodyFontSize;
  qrVisibilitySelect.value = state.settings.qrVisibility;
  fitModeSelect.value = state.settings.fit;
  applyFontSizeVars();
  updateQrCode();
}

function onFontSizeFieldChange(key, field) {
  const parsed = parseFloat(field.value);
  const v = Math.max(6, Math.min(24, Number.isNaN(parsed) ? DEFAULT_SETTINGS[key] : parsed));
  field.value = v;
  state.settings[key] = v;
  applyFontSizeVars();
  updatePageFit();
  pushHistory();
}
chipFontSizeField.addEventListener('change', () => onFontSizeFieldChange('chipFontSize', chipFontSizeField));
tableHeaderFontSizeField.addEventListener('change', () => onFontSizeFieldChange('tableHeaderFontSize', tableHeaderFontSizeField));
tableBodyFontSizeField.addEventListener('change', () => onFontSizeFieldChange('tableBodyFontSize', tableBodyFontSizeField));

document.getElementById('restore-font-defaults-btn').addEventListener('click', () => {
  state.settings.chipFontSize = DEFAULT_SETTINGS.chipFontSize;
  state.settings.tableHeaderFontSize = DEFAULT_SETTINGS.tableHeaderFontSize;
  state.settings.tableBodyFontSize = DEFAULT_SETTINGS.tableBodyFontSize;
  bindSettingsFields();
  updatePageFit();
  pushHistory();
});

qrVisibilitySelect.addEventListener('change', () => {
  state.settings.qrVisibility = qrVisibilitySelect.value;
  updateQrCode();
  pushHistory();
});

fitModeSelect.addEventListener('change', () => {
  state.settings.fit = fitModeSelect.value;
  applyFontSizeVars();
  updatePageFit();
  pushHistory();
});

// ---- Cross-window row clipboard ----
// Scoped to whole rows only (not chips, not the whole document). The
// structured copy goes through localStorage — all windows share one origin
// (see electron/main.js), so this works exactly like the shared template
// library, no Electron IPC needed. A plain-text tab-separated fallback also
// goes to the real OS clipboard, so pasting into Excel/Notes/etc. is
// reasonable too (best-effort: some Electron/OS combinations restrict
// programmatic clipboard writes outside a user gesture, so this is wrapped
// defensively and never blocks the row-clipboard path if it fails).
function htmlToPlainText(html) {
  const div = document.createElement('div');
  div.innerHTML = html || '';
  return div.textContent || '';
}

function copySelectedRows() {
  if (!selectedIds.size) return;
  const idxSet = computeMovingIndices(state, [...selectedIds]);
  const orderedIdx = [...idxSet].sort((a, b) => a - b);
  const rows = orderedIdx.map((i) => state.rows[i]);
  if (!rows.length) return;

  const payload = rows.map((r) => ({
    type: r.type,
    indent: r.indent,
    duration: r.duration,
    topicHTML: r.topicHTML,
    icap: r.icap,
    actual: r.actual,
    notesHTML: r.notesHTML,
  }));
  localStorage.setItem(ROW_CLIPBOARD_KEY, JSON.stringify(payload));

  const tsvLines = ['Clock\tMin\tTopic\tICAP\tActual\tNotes'];
  rows.forEach((r) => {
    tsvLines.push([
      r.clock || '', r.duration ?? '', htmlToPlainText(r.topicHTML),
      formatIcap(r.icap), r.actual || '', htmlToPlainText(r.notesHTML),
    ].join('\t'));
  });
  const tsv = tsvLines.join('\n');
  if (window.electronAPI) {
    // Electron: route through the main process's native clipboard module —
    // navigator.clipboard needs document focus and hangs otherwise (see
    // CLAUDE.md / electron/main.js).
    window.electronAPI.writeClipboardText(tsv);
  } else if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(tsv).catch(() => {});
  }
}

function pasteRows() {
  const raw = localStorage.getItem(ROW_CLIPBOARD_KEY);
  if (!raw) return;
  let items;
  try {
    items = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(items) || !items.length) return;

  const newRows = items.map((item) => createRow({
    type: item.type || 'normal',
    indent: item.indent || 0,
    duration: item.duration ?? null,
    topicHTML: item.topicHTML || '',
    icap: item.icap || [],
    actual: item.actual || '',
    notesHTML: item.notesHTML || '',
  }));

  const anchorIdx = focusedId ? findRowIndex(state, focusedId) : state.rows.length - 1;
  const insertAt = (anchorIdx < 0 ? state.rows.length - 1 : anchorIdx) + 1;
  state.rows.splice(insertAt, 0, ...newRows);
  normalizeIndents(state);

  selectedIds = new Set(newRows.map((r) => r.id));
  anchorId = newRows[0].id;
  focusedId = newRows[newRows.length - 1].id;
  fullRender();
  pushHistory();
}

// ---- Keyboard row navigation (only when no text field is focused, and no
// modal/popover is open — otherwise arrow keys would leak through to the
// table underneath whatever's on top) ----
function isOverlayOpen() {
  if (!templateModal.hidden) return true;
  if (!shortcutsOverlay.hidden) return true;
  if (!settingsOverlay.hidden) return true;
  return !!document.querySelector('.icap-popover.visible');
}

document.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  const isTextEditing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
  const cmdKey = isMac() ? e.metaKey : e.ctrlKey;

  if (isTextEditing) {
    const info = getActiveTableFieldInfo(active);
    if (info && e.metaKey && e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      indentFromActiveField(info, e.key === 'ArrowRight' ? 1 : -1);
      return;
    }
    if (info && cmdKey && !e.shiftKey && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      deleteRowFromActiveField(info);
      return;
    }
    if (info && cmdKey && !e.shiftKey && e.key === 'Enter') {
      e.preventDefault();
      addRowAfterActiveField(info);
      return;
    }
    return;
  }
  if (isOverlayOpen()) return;

  // Cmd+Z / Cmd+Shift+Z outside a text field: undo/redo the document
  // history (row moves, indent, delete, ...). Inside a text field the
  // browser's own text undo is left alone (see isTextEditing above). Under
  // Electron the Edit menu owns this shortcut and sends 'menu-undo'/
  // 'menu-redo' instead (the keydown never reaches here), see below.
  if (cmdKey && !e.altKey && e.key.toLowerCase() === 'z' && !(window.electronAPI && window.electronAPI.onMenuUndo)) {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }

  if (!selectedIds.size && !focusedId) return;

  if (e.key === 'Escape') {
    if (!selectedIds.size) return;
    e.preventDefault();
    // Strict toggle: only restores the exact field+cursor if this Escape
    // is the very next keydown after that field blurred (still the sole
    // selected row) — anything else in between already cleared it.
    if (pendingFieldRestore && selectedIds.size === 1 && selectedIds.has(pendingFieldRestore.rowId)) {
      const pf = pendingFieldRestore;
      pendingFieldRestore = null;
      restoreFieldFocus(pf);
      return;
    }
    const firstId = orderedSelectedIds()[0];
    const tr = dom.tbody.querySelector(`tr[data-id="${firstId}"]`);
    const topicEl = tr && tr.querySelector('.topic');
    if (topicEl) {
      topicEl.focus();
      const range = document.createRange();
      range.selectNodeContents(topicEl);
      range.collapse(false); // cursor at the end of any existing text
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return;
  }
  pendingFieldRestore = null;

  if ((e.key === 'Backspace' || e.key === 'Delete') && cmdKey) {
    if (!selectedIds.size) return;
    e.preventDefault();
    deleteRowBlocks(state, [...selectedIds]);
    clearSelection();
    fullRender();
    pushHistory();
    return;
  }

  if (e.key === 'Tab') {
    if (!selectedIds.size) return;
    e.preventDefault();
    orderedSelectedIds().forEach((id) => indentRow(state, id, e.shiftKey ? -1 : 1));
    fullRender();
    pushHistory();
    return;
  }

  if (e.metaKey && e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    if (!selectedIds.size) return;
    e.preventDefault();
    const moved = shiftSelectionByOne(state, selectedIds, e.key === 'ArrowUp' ? -1 : 1);
    if (moved) {
      // shiftSelectionByOne never touches indent — skip normalizeIndents
      // here so the nudge can't change indent as a side effect of landing
      // next to a new neighbor (see shiftSelectionByOne's own comment).
      fullRender({ deferPageFit: true, skipNormalizeIndents: true });
      pushHistory();
    }
    return;
  }

  if (e.metaKey && e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (!selectedIds.size) return;
    e.preventDefault();
    orderedSelectedIds().forEach((id) => indentRow(state, id, e.key === 'ArrowRight' ? 1 : -1));
    fullRender();
    pushHistory();
    return;
  }

  if (cmdKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
    if (!selectedIds.size) return;
    e.preventDefault();
    copySelectedRows();
    return;
  }

  if (cmdKey && !e.shiftKey && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    pasteRows();
    return;
  }

  if (cmdKey && !e.shiftKey && e.key === 'Enter') {
    e.preventDefault();
    const newRow = addRowAfter(state, focusedId, createRow());
    selectSingle(newRow.id);
    fullRender();
    pushHistory();
    return;
  }

  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  if (!state.rows.length) return;
  e.preventDefault();

  const dir = e.key === 'ArrowDown' ? 1 : -1;
  const curIdx = focusedId ? findRowIndex(state, focusedId) : -1;
  const nextIdx = Math.max(0, Math.min(state.rows.length - 1, curIdx < 0 ? 0 : curIdx + dir));
  const nextId = state.rows[nextIdx].id;

  if (e.shiftKey) {
    selectRange(anchorId || focusedId || nextId, nextId);
    focusedId = nextId;
  } else {
    selectSingle(nextId);
  }
  syncSelectionUI();
  const rowEl = dom.tbody.querySelector(`tr[data-id="${nextId}"]`);
  if (rowEl) rowEl.scrollIntoView({ block: 'nearest' });
});

// ---- Native save/open/multi-window (Electron only — electron/main.js + preload.js) ----
const saveJsonBtn = document.getElementById('save-json-btn');
const openJsonBtn = document.getElementById('open-json-btn');
if (window.electronAPI) {
  saveJsonBtn.hidden = false;
  openJsonBtn.hidden = false;
}

/** Resets selection/history/autosave for a freshly-loaded-or-created document. */
function resetDocState(newState, { filePath } = {}) {
  // No migration logic exists yet (nothing has ever needed one) — this is
  // simply where a future version bump would transform newState before
  // stamping it current, so old files/autosaves keep loading correctly.
  newState.formatVersion = CURRENT_FORMAT_VERSION;
  syncIdCounterAfterLoad(newState);
  syncChipIdCounterAfterLoad(newState.checklists);
  ensureSettings(newState);
  state = newState;
  clearSelection();
  history = [snapshot(state)];
  historyIndex = 0;
  if (filePath) autosaveKey = `lecture-planner:autosave:path:${filePath}`;
  autosave();
  markDirty(false);
  bindTitleFields();
  bindDocSettingsFields();
  bindSettingsFields();
  fullRender();
}

function applyLoadedJson(jsonString, filePath) {
  let parsed;
  try {
    parsed = JSON.parse(jsonString);
  } catch (e) {
    window.alert(`Could not read that file: ${e.message}`);
    return;
  }
  if (!parsed || !Array.isArray(parsed.rows)) {
    window.alert('That file does not look like a lecture plan.');
    return;
  }
  const loadedVersion = typeof parsed.formatVersion === 'number' ? parsed.formatVersion : 0;
  if (loadedVersion > CURRENT_FORMAT_VERSION) {
    window.alert(
      `This file was saved by a newer version of Lecture Planner (format ${loadedVersion}; `
      + `this version supports up to ${CURRENT_FORMAT_VERSION}). It will still be opened, `
      + 'but some data may not load correctly.',
    );
  }
  resetDocState(parsed, { filePath });
}

async function applyTemplateById(templateId) {
  const templates = await loadTemplates();
  const tpl = templates.find((t) => t.id === templateId) || builtinDefaultTemplate();
  resetDocState(createDocFromTemplate(tpl, makeChip));
}

// Transient text on the toolbar Save button — the only save-feedback
// affordance the UI has, so both Cmd+S and the toolbar button share it.
// A save's own IPC response flashes 'Saved ✓' right away; a save also
// kicks off a fire-and-forget PDF export in main.js (see writeDocToPath),
// whose completion arrives later via 'pdf-export-done' and upgrades
// whatever's showing to 'Saved + PDF ✓' — two visible steps rather than
// one, so Cmd+S still feels instant instead of waiting on the PDF render.
let saveStatusResetTimer = null;
function flashSaveStatus(text, duration = 1500) {
  saveJsonBtn.textContent = text;
  clearTimeout(saveStatusResetTimer);
  saveStatusResetTimer = setTimeout(() => { saveJsonBtn.textContent = 'Save...'; }, duration);
}

async function saveJsonViaElectron() {
  if (!window.electronAPI) return;
  flushPendingUpdates();
  const result = await window.electronAPI.saveDoc(JSON.stringify(state, null, 2));
  if (result.saved) {
    if (result.filePath) autosaveKey = `lecture-planner:autosave:path:${result.filePath}`;
    autosave();
    markDirty(false);
    flashSaveStatus('Saved ✓');
  }
}

async function quickSaveViaElectron() {
  if (!window.electronAPI) return;
  flushPendingUpdates();
  const result = await window.electronAPI.quickSave(JSON.stringify(state, null, 2));
  if (result.saved) {
    if (result.filePath) autosaveKey = `lecture-planner:autosave:path:${result.filePath}`;
    autosave();
    markDirty(false);
    flashSaveStatus('Saved ✓');
  }
}

async function openJsonViaElectron() {
  if (!window.electronAPI) return;
  const result = await window.electronAPI.openDoc();
  if (!result.opened || !result.reuse) return; // cancelled, or a new window is handling it
  applyLoadedJson(result.contents, result.filePath);
}

if (window.electronAPI) {
  window.electronAPI.onMenuOpen(() => openJsonViaElectron());
  window.electronAPI.onMenuSave(() => quickSaveViaElectron());
  // File > Print... (Cmd+P); the web shim routes Cmd+P here too.
  window.electronAPI.onMenuPrint?.(() => printDoc());
  // Edit > Undo/Redo (Cmd+Z / Cmd+Shift+Z). While a text field is focused
  // this is the browser's text undo (as before the menu items were custom);
  // otherwise it undoes/redoes the document history.
  const undoOrRedo = (redoIt) => {
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) {
      document.execCommand(redoIt ? 'redo' : 'undo');
    } else if (redoIt) redo(); else undo();
  };
  // Desktop only: the web shim (web/web-shim.js) has no menu, so the
  // keydown handler above covers Cmd+Z there.
  if (window.electronAPI.onMenuUndo) {
    window.electronAPI.onMenuUndo(() => undoOrRedo(false));
    window.electronAPI.onMenuRedo(() => undoOrRedo(true));
  }
  window.electronAPI.onRequestDocJson(() => {
    // This is the close/quit save-prompt's "Save" path (confirmCloseWithUnsavedChanges
    // in main.js) — it goes on to printToPDF this window, so both the live
    // --checklist-scale/--table-scale and the QR's SVG must be current,
    // same as the other Save paths above.
    flushPendingUpdates();
    window.electronAPI.sendDocJson(JSON.stringify(state, null, 2));
  });
  // A PDF-export failure is surfaced by main.js via its own dialog, not
  // here — this is purely the success-side visible confirmation.
  window.electronAPI.onPdfExportDone(({ success }) => {
    if (success) flashSaveStatus('Saved + PDF ✓');
  });
  window.electronAPI.onLoadDoc((payload) => {
    if (!payload) return;
    if (payload.kind === 'file') {
      applyLoadedJson(payload.contents, payload.filePath);
      // A restored Untitled doc's only saved copy was already deleted (see
      // main.js: restoreSessionIfAny) — mark it dirty despite the fresh
      // load so closing this window still prompts to save instead of
      // silently discarding it.
      if (payload.forceDirty) markDirty(true);
    } else if (payload.kind === 'template') {
      applyTemplateById(payload.templateId).catch((err) => {
        window.alert(`Could not load that template: ${err.message}`);
      });
    }
  });
}

// ---- Title fields ----
function bindTitleFields() {
  document.querySelectorAll('.title-field').forEach((input) => {
    const key = input.classList.contains('course-name') ? 'courseName'
      : input.classList.contains('lecture-number') ? 'lectureNumber' : 'topic';
    input.value = state.title[key] ?? '';
    input.oninput = () => {
      state.title[key] = input.value;
      autosave();
      if (key === 'courseName' || key === 'lectureNumber') scheduleQrUpdate();
    };
    input.onchange = () => pushHistory();
  });
  updateQrCode();
}

// Kept in sync with Course/Lecture on every edit (see bindTitleFields above),
// not just at print time — Electron's printToPDF renders whatever is
// already in the DOM under @media print, with no JS hook of its own to
// regenerate it right before printing (see styles.css: .qr-code).
function updateQrCode() {
  if (state.settings.qrVisibility === 'hide') {
    dom.qrCorner.hidden = true;
    return;
  }
  const course = state.title.courseName || '';
  const lecture = state.title.lectureNumber || '';
  if (!course.trim() && !lecture.trim()) {
    dom.qrCorner.hidden = true;
    return;
  }
  dom.qrCorner.hidden = false;
  dom.qrCode.innerHTML = '';
  new window.QRCode(dom.qrCode, {
    text: `${course} - ${lecture}`,
    width: 128,
    height: 128,
    useSVG: true,
  });
}

// Rebuilding the QR (vendor/qrcode.js) redraws its whole SVG from scratch —
// hundreds to low thousands of <use> elements for a realistic Course/
// Lecture string — so calling updateQrCode() straight from oninput() was
// itself doing real per-keystroke work, same class of problem as
// updatePageFit() above, just missed in that earlier pass because it only
// showed up while editing Course/Lecture specifically, not Topic/Notes.
const QR_DEBOUNCE_MS = 500;
let qrDebounceTimer = null;
function scheduleQrUpdate() {
  clearTimeout(qrDebounceTimer);
  qrDebounceTimer = setTimeout(() => {
    qrDebounceTimer = null;
    updateQrCode();
  }, QR_DEBOUNCE_MS);
}
function flushQrUpdate() {
  if (qrDebounceTimer === null) return;
  clearTimeout(qrDebounceTimer);
  qrDebounceTimer = null;
  updateQrCode();
}

// Resolves both of the above debounced recomputes immediately — every spot
// that needs one needs the other too (see each function's own comment).
function flushPendingUpdates() {
  flushPageFitUpdate();
  flushQrUpdate();
}

// Toolbar Print button and Cmd+P (File > Print... / web shim) share this.
function printDoc() {
  flushPendingUpdates();
  window.print();
}

// ---- Start time / target-or-end fields ----
const startTimeField = document.getElementById('start-time-field');
const targetModeSelect = document.getElementById('target-mode-select');
const targetDurationField = document.getElementById('target-duration-field');
const targetEndField = document.getElementById('target-end-field');

function bindDocSettingsFields() {
  startTimeField.value = state.startTime;
  targetModeSelect.value = state.targetMode || 'duration';
  targetDurationField.value = state.targetDurationMin;
  targetEndField.value = state.targetEndTime || '';
  targetDurationField.hidden = targetModeSelect.value !== 'duration';
  targetEndField.hidden = targetModeSelect.value !== 'end';
}
startTimeField.addEventListener('change', () => {
  if (/^\d{1,2}:\d{2}$/.test(startTimeField.value.trim())) {
    state.startTime = startTimeField.value.trim();
    fullRender();
    pushHistory();
  } else {
    startTimeField.value = state.startTime;
  }
});
targetModeSelect.addEventListener('change', () => {
  state.targetMode = targetModeSelect.value;
  targetDurationField.hidden = state.targetMode !== 'duration';
  targetEndField.hidden = state.targetMode !== 'end';
  fullRender();
  pushHistory();
});
targetDurationField.addEventListener('change', () => {
  const v = Math.max(0, parseInt(targetDurationField.value, 10) || 0);
  state.targetDurationMin = v;
  fullRender();
  pushHistory();
});
targetEndField.addEventListener('change', () => {
  if (/^\d{1,2}:\d{2}$/.test(targetEndField.value.trim())) {
    state.targetEndTime = targetEndField.value.trim();
  } else {
    targetEndField.value = state.targetEndTime || '';
    return;
  }
  fullRender();
  pushHistory();
});

// ---- Template modal ----
const templateModal = document.getElementById('template-modal');
const templateListEl = document.getElementById('template-list');
let templateModalMode = { forNewDoc: false };
// Flat SortableJS instance for drag-reordering the template list — same
// destroy-then-recreate-on-every-render pattern as the table's own
// sortableInstance (setupSortable, above), needed because renderTemplateList
// rebuilds templateListEl.innerHTML from scratch on every call (open, plus
// after every save/delete/reorder).
let templateSortableInstance = null;

function openTemplateModal(mode) {
  templateModalMode = mode;
  renderTemplateList();
  templateModal.hidden = false;
}
function closeTemplateModal() {
  templateModal.hidden = true;
}

async function renderTemplateList() {
  const templates = await loadTemplates();
  templateListEl.innerHTML = '';
  templates.forEach((tpl) => {
    const row = document.createElement('div');
    row.className = 'template-row';
    row.dataset.id = tpl.id;
    // The Templates modal (forNewDoc: false) is template-library management
    // only — no "Apply"/in-place-replace action, since silently overwriting
    // the current window's content was a footgun. Starting a document from
    // a template only ever happens via the "New" toolbar button
    // (forNewDoc: true), which always opens it in a fresh window instead.
    row.innerHTML = `
      <span class="template-handle" title="Drag to reorder">⠿</span>
      <div class="template-info">
        <div class="template-name"></div>
        <div class="template-meta"></div>
      </div>
      ${templateModalMode.forNewDoc ? '<button type="button" class="use-btn">New doc</button>' : ''}
      <button type="button" class="delete-btn">Delete</button>
    `;
    row.querySelector('.template-name').textContent = tpl.name;
    const targetText = tpl.targetMode === 'end' ? `End ${tpl.targetEndTime}` : `${tpl.targetDurationMin}min`;
    row.querySelector('.template-meta').textContent = `Start ${tpl.startTime} · ${targetText} · Break ${tpl.breakClock || '—'}`;
    if (templateModalMode.forNewDoc) {
      row.querySelector('.use-btn').addEventListener('click', () => {
        // Always opens in a fresh window, unlike Open's/the picker-
        // launch's own "reuse the current window if it's still blank"
        // rule — "New" means new, even when the current window happens to
        // be an untouched Untitled. (Electron only: a plain-browser dev
        // session has no concept of another window, so it falls back to
        // replacing the current one in place — there's nowhere else for
        // it to go.)
        if (window.electronAPI) {
          window.electronAPI.newWindowWithTemplate(tpl.id);
          closeTemplateModal();
          return;
        }
        resetDocState(createDocFromTemplate(tpl, makeChip));
        closeTemplateModal();
      });
    }
    const deleteBtn = row.querySelector('.delete-btn');
    // Two-step delete: the first click arms the button (red "Confirm"),
    // the second deletes. Disarms on blur or after a few seconds.
    let disarmTimer = null;
    const disarm = () => {
      clearTimeout(disarmTimer);
      deleteBtn.classList.remove('confirming');
      deleteBtn.textContent = 'Delete';
    };
    deleteBtn.addEventListener('blur', disarm);
    deleteBtn.addEventListener('click', async () => {
      if (!deleteBtn.classList.contains('confirming')) {
        deleteBtn.classList.add('confirming');
        deleteBtn.textContent = 'Confirm';
        disarmTimer = setTimeout(disarm, 4000);
        return;
      }
      disarm();
      const remaining = templates.filter((t) => t.id !== tpl.id);
      try {
        await saveTemplates(remaining.length ? remaining : [builtinDefaultTemplate()]);
      } catch (err) {
        window.alert(`Could not delete that template: ${err.message}`);
      }
      // Re-fetches from storage either way, so a failed save still shows
      // the template list as it actually is on disk, not the optimistic
      // (and in that case wrong) in-memory version above.
      renderTemplateList();
    });
    templateListEl.appendChild(row);
  });

  if (templateSortableInstance) templateSortableInstance.destroy();
  if (window.Sortable) {
    templateSortableInstance = window.Sortable.create(templateListEl, {
      handle: '.template-handle',
      animation: 150,
      onEnd: async () => {
        const orderedIds = [...templateListEl.querySelectorAll('.template-row')].map((el) => el.dataset.id);
        const byId = new Map(templates.map((t) => [t.id, t]));
        const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
        try {
          await saveTemplates(reordered);
        } catch (err) {
          window.alert(`Could not save the new template order: ${err.message}`);
          // The DOM already shows the dragged-to order (Sortable moved it
          // before onEnd ran); re-render from storage so the list snaps
          // back to what's actually persisted instead of lying about it.
          renderTemplateList();
        }
      },
    });
  }
}

document.getElementById('close-template-modal').addEventListener('click', closeTemplateModal);
templateModal.addEventListener('click', (e) => {
  if (e.target === templateModal) closeTemplateModal();
});
document.getElementById('save-template-btn').addEventListener('click', async () => {
  const nameInput = document.getElementById('new-template-name');
  const name = nameInput.value.trim();
  if (!name) return;
  // Load (and thereby sync the id counter against what's already saved)
  // before minting the new template's id, so a template saved in an
  // earlier session can't collide with one saved in this one.
  const templates = await loadTemplates();
  const breakRow = state.rows.find((r) => r.type === 'break');
  const template = createTemplateFrom(name, {
    courseName: state.title.courseName,
    startTime: state.startTime,
    targetMode: state.targetMode,
    targetDurationMin: state.targetDurationMin,
    targetEndTime: state.targetEndTime,
    breakClock: breakRow ? breakRow.clock : state.startTime,
    checklists: state.checklists,
    rows: state.rows,
  });
  templates.push(template);
  try {
    await saveTemplates(templates);
  } catch (err) {
    window.alert(`Could not save that template: ${err.message}`);
    return;
  }
  nameInput.value = '';
  renderTemplateList();
});

bindTitleFields();
bindDocSettingsFields();
bindSettingsFields();
fullRender();

// Tell main this window's initial (blank) render is done — it's now safe
// to deliver a pending 'load-doc' payload (a specific file or template)
// without a visible flash of the default document first.
if (window.electronAPI) window.electronAPI.rendererReady();
