// Browser stand-in for electron/preload.js's `window.electronAPI`, used only
// by the web build (scripts/build-web.js injects this before app.js).
// app.js already branches on `window.electronAPI` for Save/Open/dirty/
// clipboard, so implementing the same surface here lets the web build share
// app.js unchanged. Not loaded by the Electron app.
(() => {
  const hasFsAccess = 'showSaveFilePicker' in window && 'showOpenFilePicker' in window;
  const FILE_TYPES = [{ description: 'Lecture plan', accept: { 'application/json': ['.lecplan', '.json'] } }];

  let fileHandle = null; // the file Cmd+S overwrites (FS Access API only)
  let dirty = false;

  function suggestedName(json) {
    try {
      const t = JSON.parse(json).title || {};
      const base = [t.courseName, t.lectureNumber].filter(Boolean).join(' - ');
      if (base) return `${base.replace(/[\\/:*?"<>|]/g, '_')}.lecplan`;
    } catch { /* fall through */ }
    return 'lecture.lecplan';
  }

  function downloadFallback(json) {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName(json);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { saved: true };
  }

  async function writeTo(handle, json) {
    const w = await handle.createWritable();
    await w.write(json);
    await w.close();
  }

  async function saveDoc(json) {
    if (!hasFsAccess) return downloadFallback(json);
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: suggestedName(json), types: FILE_TYPES });
      await writeTo(handle, json);
      fileHandle = handle;
      return { saved: true };
    } catch (e) {
      if (e.name === 'AbortError') return { saved: false };
      throw e;
    }
  }

  async function quickSave(json) {
    if (!fileHandle) return saveDoc(json);
    try {
      await writeTo(fileHandle, json);
      return { saved: true };
    } catch (e) {
      fileHandle = null; // permission revoked or file gone: ask again
      return saveDoc(json);
    }
  }

  function pickFileViaInput() {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.lecplan,.json,application/json';
      input.addEventListener('change', async () => {
        const f = input.files[0];
        resolve(f ? { contents: await f.text(), handle: null } : null);
      });
      input.addEventListener('cancel', () => resolve(null));
      input.click();
    });
  }

  async function pickFile() {
    if (!hasFsAccess) return pickFileViaInput();
    try {
      const [handle] = await window.showOpenFilePicker({ types: FILE_TYPES });
      return { contents: await (await handle.getFile()).text(), handle };
    } catch (e) {
      if (e.name === 'AbortError') return null;
      throw e;
    }
  }

  // Runs the picker first: a confirm() before it could eat the click's
  // user activation, which showOpenFilePicker requires.
  async function openDoc() {
    const picked = await pickFile();
    if (!picked) return { opened: false };
    if (dirty && !window.confirm('Replace the current plan? Unsaved changes will be lost.')) {
      return { opened: false };
    }
    fileHandle = picked.handle;
    return { opened: true, reuse: true, contents: picked.contents };
  }

  let menuOpen = () => {};
  let menuSave = () => {};
  let menuPrint = null;

  // Browsers reserve Cmd+N/W, but Cmd+S / Cmd+O / Cmd+P can be intercepted
  // (Cmd+P goes through app.js: printDoc so pending layout updates flush first).
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    if (e.key === 's') { e.preventDefault(); menuSave(); }
    else if (e.key === 'o') { e.preventDefault(); menuOpen(); }
    else if (e.key === 'p' && menuPrint) { e.preventDefault(); menuPrint(); }
  }, true);

  window.addEventListener('beforeunload', (e) => {
    if (!dirty) return;
    e.preventDefault();
    e.returnValue = '';
  });

  window.electronAPI = {
    isWeb: true,
    saveDoc,
    quickSave,
    openDoc,
    // "New" opens a fresh tab; a distinct ?winId gives it its own autosave
    // slot (app.js: winId) and therefore a default, blank document.
    webNewTab: () => window.open(`${location.pathname}?winId=${crypto.randomUUID()}`, '_blank'),
    reportDirty: (d) => { dirty = d; },
    rendererReady: () => {},
    writeClipboardText: (text) => { navigator.clipboard?.writeText(text).catch(() => {}); },
    onMenuOpen: (cb) => { menuOpen = cb; },
    onMenuSave: (cb) => { menuSave = cb; },
    onMenuPrint: (cb) => { menuPrint = cb; },
    // Desktop-only hooks: never fire in the browser.
    onLoadDoc: () => {},
    onRequestDocJson: () => {},
    onPdfExportDone: () => {},
    newWindowWithTemplate: () => {},
    loadTemplates: async () => [],
    saveTemplates: async () => {},
  };
})();
