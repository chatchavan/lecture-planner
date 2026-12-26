const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Save/Open (file I/O stays in the main process; the renderer only ever
  // hands over/receives JSON strings).
  saveDoc: (jsonString) => ipcRenderer.invoke('save-doc', jsonString),
  quickSave: (jsonString) => ipcRenderer.invoke('quick-save', jsonString),
  openDoc: () => ipcRenderer.invoke('open-doc'),

  // Template library — persisted for real (see main.js: templateStore),
  // shared by every window, not per-document.
  loadTemplates: () => ipcRenderer.invoke('load-templates'),
  saveTemplates: (templates) => ipcRenderer.invoke('save-templates', templates),

  // Multi-window
  newWindowWithTemplate: (templateId) => ipcRenderer.send('new-window-with-template', templateId),
  reportDirty: (isDirty) => ipcRenderer.send('report-dirty', isDirty),
  rendererReady: () => ipcRenderer.send('renderer-ready'),

  // Native OS clipboard (see main.js: navigator.clipboard needs document
  // focus and hangs otherwise; this routes through Electron's own clipboard
  // module instead).
  writeClipboardText: (text) => ipcRenderer.send('write-clipboard-text', text),

  onMenuOpen: (cb) => ipcRenderer.on('menu-open', cb),
  onMenuSave: (cb) => ipcRenderer.on('menu-save', cb),
  onMenuPrint: (cb) => ipcRenderer.on('menu-print', cb),
  onMenuUndo: (cb) => ipcRenderer.on('menu-undo', cb),
  onMenuRedo: (cb) => ipcRenderer.on('menu-redo', cb),
  onLoadDoc: (cb) => ipcRenderer.on('load-doc', (_event, payload) => cb(payload)),
  onRequestDocJson: (cb) => ipcRenderer.on('request-doc-json', cb),
  sendDocJson: (json) => ipcRenderer.send('doc-json-response', json),
  // Fired after a save's fire-and-forget PDF export finishes (success or
  // failure) — see main.js: exportPdf. Arrives after the save's own IPC
  // response, since the PDF write isn't awaited by that response.
  onPdfExportDone: (cb) => ipcRenderer.on('pdf-export-done', (_event, result) => cb(result)),
});
