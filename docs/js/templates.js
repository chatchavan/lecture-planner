const TEMPLATES_KEY = 'lecture-planner:templates';
let templateIdCounter = 1;
function nextTemplateId() { return `t${templateIdCounter++}`; }

// Same collision risk as state.js's row idCounter / checklist.js's chip
// idCounter (see syncIdCounterAfterLoad there): this counter restarts at 1
// on every page load, so without resyncing it against whatever's already in
// the loaded template library, the next saved template could mint an id
// that collides with one saved in an earlier session. Called from
// loadTemplates() itself (the one place every caller already goes through)
// rather than requiring every call site to remember it separately.
// Returns true if any id was actually reassigned, so loadTemplates() below
// knows whether the repair needs writing back to storage.
function syncTemplateIdCounterAfterLoad(templates) {
  let maxN = 0;
  (templates || []).forEach((tpl) => {
    const m = /^t(\d+)$/.exec(tpl.id);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  });
  templateIdCounter = Math.max(templateIdCounter, maxN + 1);

  const seen = new Set();
  let changed = false;
  (templates || []).forEach((tpl) => {
    if (seen.has(tpl.id)) {
      tpl.id = nextTemplateId();
      changed = true;
    }
    seen.add(tpl.id);
  });
  return changed;
}

/**
 * Default chip placement, seeded from the recurring items across the example
 * lecture plans. Chips no longer get an automatic checkbox glyph (the user
 * types it as part of the text, like everything else) — these defaults
 * include a literal "❏ " prefix so a fresh doc still looks right out of the
 * box. The old bottom-right horizontal row (GoPro/remote control/phone/
 * bottle) has been folded into after-left; that separate drop zone is gone.
 */
export function defaultChipSlots() {
  return {
    'before-left': ['Upload slides PDF', 'Update OLAT landing page', 'test links', 'Kit: Display adapter + Remote control + Pen', 'DJI mic', 'Water bottle', 'Toilet'].map((t) => `❏ ${t}`),
    'before-right': ['Screensaver 20 min, sleep 20 min', 'Relaxing music', 'Timelime', 'mac Focus mode', 'Remote control', 'Microphone test', 'DJI mic on', 'iPhone voice recording', 'GoPro', 'Keynote slide number recording', 'Screenshot activity slide for 2nd screen'].map((t) => `❏ ${t}`),
    'after-left': ['Stop Timelime', 'Charge GoPro', 'GoPro', 'remote control', 'phone', 'bottle'].map((t) => `❏ ${t}`),
    'after-right': ['Student responses', 'lock doc', 'post on OLAT', 'Check responses to debrief questions', 'File recordings', 'Screensaver 5 min, sleep 10 min', 'Select reading for me next year to activate my brain for the lecture'].map((t) => `❏ ${t}`),
  };
}

export function builtinDefaultTemplate() {
  return {
    id: 't0',
    name: 'Standard lecture',
    courseName: '',
    startTime: '16:15',
    targetMode: 'duration',
    targetDurationMin: 105,
    targetEndTime: '',
    breakClock: '16:50',
    defaultChipTexts: defaultChipSlots(),
    defaultRows: null,
  };
}

/**
 * Templates persist differently depending on where this is running:
 * - Under Electron, a real file at <userData>/templates.json (via
 *   electron-store in the main process, over IPC) — survives app quits and
 *   rebuilds, unlike localStorage, whose origin (and therefore storage
 *   bucket) changes on every relaunch since the window's port isn't fixed
 *   from one launch to the next (see electron/main.js's templateStore for
 *   the full reasoning).
 * - In plain-browser dev mode (`npm start`, no window.electronAPI) there's
 *   no main process/userData to write to, so this keeps using localStorage
 *   as before — fine for that mode's purpose (manual/browser-preview
 *   testing), where cross-launch persistence was never the point.
 * Both paths return/take a plain array, so callers don't need to care which
 * one is active — just `await` either one.
 */
export async function loadTemplates() {
  let templates = null;
  try {
    if (window.electronAPI) {
      templates = await window.electronAPI.loadTemplates();
    } else {
      const raw = localStorage.getItem(TEMPLATES_KEY);
      if (raw) templates = JSON.parse(raw);
    }
  } catch (e) {
    console.warn('Could not load templates', e);
  }
  if (!Array.isArray(templates) || !templates.length) templates = [builtinDefaultTemplate()];
  const repaired = syncTemplateIdCounterAfterLoad(templates);
  if (repaired) {
    // Write the repair back so a second window loading around the same
    // time computes the same ids this one just did, instead of each
    // independently repairing the same duplicate into two different new
    // ids (see work-log/CLAUDE.md: this has already happened to real data
    // once before). Best-effort — a failure here just means the next
    // load repairs it again, same as before this existed.
    try {
      await saveTemplates(templates);
    } catch (e) {
      console.warn('Could not persist repaired template ids', e);
    }
  }
  return templates;
}

export async function saveTemplates(templates) {
  if (window.electronAPI) {
    await window.electronAPI.saveTemplates(templates);
  } else {
    localStorage.setItem(TEMPLATES_KEY, JSON.stringify(templates));
  }
}

export function createTemplateFrom(name, { courseName, startTime, targetMode, targetDurationMin, targetEndTime, breakClock, checklists, rows }) {
  const defaultChipTexts = {};
  Object.keys(checklists || {}).forEach((slot) => {
    defaultChipTexts[slot] = (checklists[slot] || []).map((c) => ({ kind: c.kind || 'item', text: c.text || '' }));
  });
  const defaultRows = (rows || []).map((r) => ({
    type: r.type || 'normal',
    indent: r.indent || 0,
    duration: r.duration ?? null,
    topicHTML: r.topicHTML || '',
    icap: r.icap || [],
    notesHTML: r.notesHTML || '',
  }));
  return {
    id: nextTemplateId(),
    name,
    courseName: courseName || '',
    startTime,
    targetMode: targetMode || 'duration',
    targetDurationMin,
    targetEndTime: targetEndTime || '',
    breakClock,
    defaultChipTexts,
    defaultRows,
  };
}
