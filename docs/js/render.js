import { formatIcap } from './icap.js';

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function renderRows(state, tbody, handlers) {
  tbody.innerHTML = '';
  for (const row of state.rows) {
    const tr = el(`
      <tr class="row${row.type === 'break' ? ' break-row' : ''}" data-id="${row.id}" data-indent="${row.indent}">
        <td class="col-clock row-clock computed">
          <span class="row-handle" draggable="true" title="Drag to move">⠿</span>
          <span class="clock-text"></span>
        </td>
        <td class="col-min"><input class="duration-input" type="text" inputmode="numeric" placeholder="" /></td>
        <td class="col-topic"><div class="editable-cell topic" contenteditable="true"></div></td>
        <td class="col-icap icap-cell"><span class="icap-value"></span></td>
        <td class="col-actual"><input class="duration-input actual-input" type="text" placeholder="" /></td>
        <td class="col-notes"><div class="editable-cell notes" contenteditable="true"></div></td>
      </tr>
    `);

    tr.querySelector('.clock-text').textContent = row.clock;

    const durationInput = tr.querySelector('.duration-input');
    durationInput.value = row.duration ?? '';
    durationInput.addEventListener('change', () => {
      const n = parseInt(durationInput.value.trim(), 10);
      handlers.onDurationChange(row.id, Number.isNaN(n) ? null : Math.max(0, n));
    });
    durationInput.addEventListener('keydown', (e) => handlers.onFieldKeydown(e, row.id, 'duration'));

    const topicEl = tr.querySelector('.topic');
    topicEl.innerHTML = row.topicHTML;
    topicEl.addEventListener('input', () => handlers.onTopicInput(row.id, topicEl.innerHTML));
    topicEl.addEventListener('keydown', (e) => handlers.onCellKeydown(e, row.id, 'topic'));
    handlers.attachRichText(topicEl);

    const notesEl = tr.querySelector('.notes');
    notesEl.innerHTML = row.notesHTML;
    notesEl.addEventListener('input', () => handlers.onNotesInput(row.id, notesEl.innerHTML));
    notesEl.addEventListener('keydown', (e) => handlers.onCellKeydown(e, row.id, 'notes'));
    handlers.attachRichText(notesEl);

    const actualInput = tr.querySelector('.actual-input');
    actualInput.value = row.actual || '';
    actualInput.addEventListener('change', () => handlers.onActualChange(row.id, actualInput.value));
    actualInput.addEventListener('keydown', (e) => handlers.onFieldKeydown(e, row.id, 'actual'));

    const icapCell = tr.querySelector('.icap-cell');
    const icapValue = icapCell.querySelector('.icap-value');
    icapValue.textContent = formatIcap(row.icap);
    icapValue.classList.toggle('off', row.icap.includes('off'));
    icapCell.addEventListener('click', () => handlers.onIcapClick(row, icapCell));

    tr.addEventListener('mousedown', (e) => {
      if (e.target.closest('input, [contenteditable], .icap-cell, .row-handle')) return;
      handlers.onSelectRow(row.id, e);
    });

    tbody.appendChild(tr);
  }
}

export function renderSummary(state, dom) {
  const s = state.summary;
  dom.summaryClock.textContent = s.endClock;
  dom.summaryMin.textContent = `${s.totalMin}m`;
  dom.summaryTarget.textContent = s.targetMin;
  dom.summaryRemaining.textContent = s.remainingMin < 0
    ? `(${Math.abs(s.remainingMin)} min over time)`
    : `(${s.remainingMin} min left)`;
  dom.summaryRow.classList.toggle('overrun', s.remainingMin < 0);
}

export function highlightSelection(tbody, selectedIds) {
  tbody.querySelectorAll('tr.row').forEach((tr) => {
    tr.classList.toggle('selected', selectedIds.has(tr.dataset.id));
  });
}
