let chipIdCounter = 1;
export function nextChipId() {
  return `c${chipIdCounter++}`;
}

// Same collision risk as state.js's row idCounter (see
// syncIdCounterAfterLoad there) — resync after every document load so a
// freshly-added chip can never mint an id that already exists in the
// loaded checklists, and repair any duplicate already baked into a doc
// saved before this function existed by reassigning the repeat a fresh id.
export function syncChipIdCounterAfterLoad(checklists) {
  let maxN = 0;
  Object.values(checklists || {}).forEach((chips) => {
    (chips || []).forEach((chip) => {
      const m = /^c(\d+)$/.exec(chip.id);
      if (m) maxN = Math.max(maxN, Number(m[1]));
    });
  });
  chipIdCounter = Math.max(chipIdCounter, maxN + 1);

  const seen = new Set();
  Object.values(checklists || {}).forEach((chips) => {
    (chips || []).forEach((chip) => {
      if (seen.has(chip.id)) chip.id = nextChipId();
      seen.add(chip.id);
    });
  });
}

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/**
 * Renders one checklist slot (the before/after two-column areas — the old
 * separate bottom-right horizontal row was folded into after-left) as a
 * wrapping line of plain-text chips — several per line, matching the example
 * lecture plans — plus a "+" control that adds a blank line or a divider.
 * Chips carry no automatic checkbox glyph; the user types one (or anything
 * else) directly into the chip, like "❏ Water bottle".
 *
 * Chips drag-reorder within and ACROSS all checklist slots: every slot's
 * Sortable instance shares one `group` name (a flat cross-list setup, not a
 * nested one — see CLAUDE.md on why nested Sortable groups are avoided).
 * A single shared `onEnd` callback re-derives the entire `state.checklists`
 * map from the live DOM afterwards, so partial per-slot bookkeeping here
 * isn't needed.
 */
export function renderChecklistSlot(container, chips, handlers) {
  container.innerHTML = '';
  const line = el('<div class="chip-line"></div>');

  chips.forEach((chip) => {
    const kind = chip.kind || 'item';
    const handle = '<span class="chip-handle" title="Drag to move">⠿</span>';
    let chipEl;
    if (kind === 'divider') {
      chipEl = el(`
        <span class="chip chip-divider" data-id="${chip.id}">${handle}<span class="chip-divider-line"></span><button type="button" class="chip-remove" title="Remove">×</button></span>
      `);
    } else if (kind === 'spacer') {
      chipEl = el(`
        <span class="chip chip-spacer" data-id="${chip.id}">${handle}<button type="button" class="chip-remove" title="Remove">×</button></span>
      `);
    } else if (kind === 'flex-space') {
      chipEl = el(`
        <span class="chip chip-flexspace" data-id="${chip.id}">${handle}<button type="button" class="chip-remove" title="Remove">×</button></span>
      `);
    } else {
      chipEl = el(`
        <span class="chip chip-item" data-id="${chip.id}">${handle}<span class="chip-text" contenteditable="true"></span><button type="button" class="chip-remove" title="Remove">×</button></span>
      `);
      const textEl = chipEl.querySelector('.chip-text');
      textEl.textContent = chip.text || '';
      textEl.addEventListener('input', () => handlers.onChipTextInput(chip.id, textEl.textContent));
      textEl.addEventListener('blur', () => handlers.onChipTextBlur());
      // Chip text is plain: paste only the text, on a single line.
      textEl.addEventListener('paste', (e) => {
        e.preventDefault();
        const text = e.clipboardData && e.clipboardData.getData('text/plain');
        if (text) document.execCommand('insertText', false, text.replace(/\s*[\r\n]+\s*/g, ' '));
      });
      textEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); textEl.blur(); }
      });
      if (chip.autofocus) {
        requestAnimationFrame(() => {
          textEl.focus();
          const range = document.createRange();
          range.selectNodeContents(textEl);
          range.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        });
      }
    }
    chipEl.querySelector('.chip-remove').addEventListener('click', () => handlers.onRemove(chip.id));
    line.appendChild(chipEl);
  });

  const addBtn = el('<button type="button" class="chip add-chip-btn">+ add</button>');
  addBtn.addEventListener('click', (e) => handlers.onAddClick(e.currentTarget));
  line.appendChild(addBtn);

  container.appendChild(line);

  if (window.Sortable) {
    window.Sortable.create(line, {
      group: 'checklist-chips',
      animation: 150,
      handle: '.chip-handle',
      onEnd: () => handlers.onAnyReorder(),
    });
  }
}

/**
 * Tiny "+" menu: "Chip" adds a blank editable text chip; "(blank line)" adds
 * an invisible full-width spacer (a blank line, no marker); "------" adds a
 * full-width visible divider line; "(flexible space)" adds a chip that
 * grows to fill whatever room is left on its own wrapped line, pushing the
 * chips after it to the far edge (macOS Finder toolbar's flexible space,
 * adapted to a wrapping line: multiple flexible-space chips on one line
 * split the remainder evenly, same as Finder).
 */
export function createAddChipMenu(popoverEl) {
  let current = null;

  function render() {
    popoverEl.innerHTML = '';
    const chipBtn = el('<button type="button">Chip</button>');
    chipBtn.addEventListener('click', () => { current && current.onChip(); close(); });
    const blankBtn = el('<button type="button">(blank line)</button>');
    blankBtn.addEventListener('click', () => { current && current.onBlank(); close(); });
    const dividerBtn = el('<button type="button">------</button>');
    dividerBtn.addEventListener('click', () => { current && current.onDivider(); close(); });
    const flexSpaceBtn = el('<button type="button">(flexible space)</button>');
    flexSpaceBtn.addEventListener('click', () => { current && current.onFlexSpace(); close(); });
    popoverEl.appendChild(chipBtn);
    popoverEl.appendChild(blankBtn);
    popoverEl.appendChild(dividerBtn);
    popoverEl.appendChild(flexSpaceBtn);
  }
  render();

  function open(anchorEl, callbacks) {
    current = callbacks;
    const rect = anchorEl.getBoundingClientRect();
    popoverEl.style.left = `${window.scrollX + rect.left}px`;
    popoverEl.style.top = `${window.scrollY + rect.bottom + 4}px`;
    popoverEl.classList.add('visible');
  }
  function close() {
    popoverEl.classList.remove('visible');
    current = null;
  }
  document.addEventListener('click', (e) => {
    if (!popoverEl.classList.contains('visible')) return;
    if (popoverEl.contains(e.target)) return;
    if (e.target.closest && e.target.closest('.add-chip-btn')) return;
    close();
  });

  return { open, close };
}
