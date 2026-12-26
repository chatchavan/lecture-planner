const LETTERS = ['I', 'C', 'A', 'P'];

export function formatIcap(icap) {
  if (!icap || icap.length === 0) return '';
  if (icap.includes('off')) return 'off';
  return icap.join('/');
}

/**
 * Single shared popover, repositioned per invocation. Calls onChange(newIcapArray)
 * whenever the selection changes; caller is responsible for re-rendering.
 */
export function createIcapController(popoverEl) {
  let activeCell = null;
  let onChange = null;

  function buildButtons() {
    popoverEl.innerHTML = '';
    LETTERS.forEach((letter) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = letter;
      btn.dataset.letter = letter;
      btn.addEventListener('click', () => toggleLetter(letter));
      popoverEl.appendChild(btn);
    });
    const offBtn = document.createElement('button');
    offBtn.type = 'button';
    offBtn.textContent = 'off';
    offBtn.className = 'off-btn';
    offBtn.dataset.letter = 'off';
    offBtn.addEventListener('click', () => toggleOff());
    popoverEl.appendChild(offBtn);
  }
  buildButtons();

  function refreshButtonStates(icap) {
    [...popoverEl.querySelectorAll('button')].forEach((btn) => {
      btn.classList.toggle('active', icap.includes(btn.dataset.letter));
    });
  }

  function toggleLetter(letter) {
    if (!activeCell) return;
    let icap = activeCell.icap.filter((v) => v !== 'off');
    if (icap.includes(letter)) {
      icap = icap.filter((v) => v !== letter);
    } else {
      if (icap.length >= 2) icap.shift();
      icap.push(letter);
    }
    activeCell.icap = icap;
    refreshButtonStates(icap);
    onChange && onChange(icap);
  }

  function toggleOff() {
    if (!activeCell) return;
    const icap = activeCell.icap.includes('off') ? [] : ['off'];
    activeCell.icap = icap;
    refreshButtonStates(icap);
    onChange && onChange(icap);
  }

  function open(row, anchorEl, changeCallback) {
    activeCell = row;
    onChange = changeCallback;
    refreshButtonStates(row.icap);
    const rect = anchorEl.getBoundingClientRect();
    popoverEl.style.left = `${window.scrollX + rect.left}px`;
    popoverEl.style.top = `${window.scrollY + rect.bottom + 4}px`;
    popoverEl.classList.add('visible');
  }

  function close() {
    popoverEl.classList.remove('visible');
    activeCell = null;
    onChange = null;
  }

  document.addEventListener('click', (e) => {
    if (!popoverEl.classList.contains('visible')) return;
    if (popoverEl.contains(e.target)) return;
    if (e.target.closest && e.target.closest('.icap-cell')) return;
    close();
  });

  return { open, close };
}
