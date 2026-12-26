// Electron wrapper: runs one shared Express static server (so all windows
// are same-origin — required for localStorage-based sharing: the
// cross-window row clipboard and each window's own autosave key rely on
// this) and opens one BrowserWindow per lecture-plan document. Native
// save/open dialogs are wired via preload.js + IPC — the renderer never
// touches the filesystem directly. The template library used to be part of
// that same localStorage sharing too, but has since moved to a real file
// (see templateStore below) since it needs to survive across launches, not
// just across windows within one.
const {
  app, BrowserWindow, ipcMain, dialog, Menu, clipboard, shell, screen,
} = require('electron');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs/promises');
const { execFile } = require('child_process');

app.setName('Lecture Planner');

// Document file extension/filters — see electron/document-type.plist (merged
// into the packaged app's Info.plist by scripts/build-app.sh) for the actual
// macOS document-type/UTI registration that makes double-click-open work.
// .json is still accepted on Open for files saved by older versions; Save
// only ever writes the new extension going forward.
const NATIVE_DOC_EXTENSION = 'lecplan';
const OPEN_DOC_FILTERS = [{ name: 'Lecture Plan', extensions: [NATIVE_DOC_EXTENSION, 'json'] }];
const SAVE_DOC_FILTERS = [{ name: 'Lecture Plan', extensions: [NATIVE_DOC_EXTENSION] }];

// Diagnostic log file (electron-log), for after-the-fact troubleshooting —
// not shown to the user during normal use. Written to Electron's standard
// per-app logs folder (~/Library/Logs/Lecture Planner/main.log on macOS),
// separate from the session-restoration data in getPath('userData').
// - maxSize caps the *active* file at 1MB; once exceeded, electron-log
//   rotates it to main.old.log and starts the active file fresh again, so
//   current+backup together stay within a ~2MB ceiling (this is also the
//   library's own default, set explicitly here so the cap is documented,
//   not just inherited).
// - errorHandler.startCatching() covers this (main) process's own uncaught
//   exceptions/unhandled rejections. IMPORTANT side effect: registering
//   this handler means an uncaught exception in main no longer crashes the
//   app the way it did before this feature (Node's default behavior is to
//   terminate on an uncaught exception; a listener preempts that) — it's
//   now logged (and, for a genuine uncaught exception, shown in a native
//   dialog so the user notices something went wrong) and the app keeps
//   running instead.
// - initialize() injects a small preload into every renderer's session
//   (stacking with our own preload.js, not replacing it) that exposes a
//   `window.__electronLog` global with plain log/warn/error functions —
//   works without a bundler, matching this project's vanilla-JS frontend.
//   app.js uses it to forward the renderer's own uncaught
//   exceptions/rejections into this same file.
const log = require('electron-log/main');
log.transports.file.maxSize = 1024 * 1024;
log.errorHandler.startCatching();
log.initialize();

const { start } = require('../server');
const { recentFiles, addRecent, clearRecent, onRecentChange } = require('./recent');

let serverRef = null;
let serverPort = null;

// The lecture-plan template library, persisted for real (electron-store,
// backed by a plain JSON file at <userData>/templates.json) instead of the
// renderer's localStorage. localStorage used to be fine for this — all
// windows are the same origin, so it doubled as free cross-window sharing —
// but that origin's port is re-randomized on every launch (see `start(0)`
// below turning into a stable port instead), so localStorage never survived
// a quit-and-reopen: each relaunch got a fresh, empty storage bucket and the
// previous one's templates became permanently unreachable. A real file in
// userData is immune to that, and matches how session.json/autosaved-docs
// already persist across launches and app rebuilds.
const Store = require('electron-store');
const templateStore = new Store({ name: 'templates', defaults: { templates: null } });

// Session restoration (macOS document-resume convention): quitting the app
// never asks to save — see confirmCloseWithUnsavedChanges() below, which
// stays reserved for an individual window close instead. On quit, every
// open window's current content is saved for real (to its own file if it
// has one, otherwise to an internal slot here) and a small manifest records
// what to reopen next launch. Closing a window individually (not quitting)
// is unaffected and still prompts Save/Don't Save/Cancel.
const SESSION_FILE = path.join(app.getPath('userData'), 'session.json');
const AUTOSAVED_DOCS_DIR = path.join(app.getPath('userData'), 'autosaved-docs');

// webContents.id -> { win, filePath, isDirty, untitledNum, ready, pendingPayload }
const windows = new Map();
const usedUntitledNums = new Set();

function allocUntitledNum() {
  let n = 1;
  while (usedUntitledNums.has(n)) n += 1;
  usedUntitledNums.add(n);
  return n;
}

function windowTitle(meta) {
  return meta.filePath ? path.basename(meta.filePath) : `Untitled ${meta.untitledNum}`;
}

function updateWindowChrome(meta) {
  meta.win.setTitle(windowTitle(meta));
  meta.win.setDocumentEdited(!!meta.isDirty);
  if (meta.filePath) meta.win.setRepresentedFilename(meta.filePath);
}

// True if (x, y) falls within some currently-connected display's own
// bounds. Used before applying a remembered window position from a past
// session — a display that's since been disconnected (an external monitor
// unplugged, say) would otherwise place the restored window fully
// off-screen and unreachable.
function isPositionOnAnyDisplay(x, y) {
  if (typeof x !== 'number' || typeof y !== 'number') return false;
  return screen.getAllDisplays().some((d) => (
    x >= d.bounds.x && x < d.bounds.x + d.bounds.width
    && y >= d.bounds.y && y < d.bounds.y + d.bounds.height
  ));
}

// Offsets a new window's position from `refWin`'s current one by a fixed
// diagonal step, so a freshly-created window is never a perfect,
// invisible-looking overlap on top of the window it was spawned from —
// the same cascading-new-window convention most desktop apps use. Wraps
// back toward the display's own top-left corner once the cascade would
// otherwise walk the window mostly off that display's visible edge, so
// repeatedly creating new windows doesn't eventually push them off-screen.
// Returns null (falls back to BrowserWindow's own default placement) if
// there's no usable reference window — the very first window of a launch
// with nothing else open, for instance.
const NEW_WINDOW_CASCADE_OFFSET = 32;
function cascadeBoundsFrom(refWin) {
  if (!refWin || refWin.isDestroyed()) return null;
  const ref = refWin.getBounds();
  const area = screen.getDisplayMatching(ref).workArea;
  let x = ref.x + NEW_WINDOW_CASCADE_OFFSET;
  let y = ref.y + NEW_WINDOW_CASCADE_OFFSET;
  if (x + DEFAULT_WINDOW_WIDTH > area.x + area.width || y + DEFAULT_WINDOW_HEIGHT > area.y + area.height) {
    x = area.x + NEW_WINDOW_CASCADE_OFFSET;
    y = area.y + NEW_WINDOW_CASCADE_OFFSET;
  }
  return { x, y };
}

const DEFAULT_WINDOW_WIDTH = 1000;
const DEFAULT_WINDOW_HEIGHT = 900;

/**
 * Creates one window. `pendingPayload` (optional) is delivered via the
 * 'load-doc' IPC message once the renderer signals it has finished its own
 * initial (blank) render — avoids a race where the message arrives before
 * the page's listener is attached, and avoids a visible flash of the
 * default template before the real doc replaces it. `reason` is log-only
 * context for why this window was created (New Window, Open, restore, ...).
 * `options.bounds` (optional {x, y, width?, height?}) overrides the default
 * position/size — used both to restore a remembered position on relaunch
 * (see restoreSessionIfAny) and to cascade a freshly-created window's
 * position off whatever window spawned it (see cascadeBoundsFrom). Omitted
 * entirely, BrowserWindow falls back to the OS's own default placement,
 * same as before either feature existed.
 */
function createWindow(pendingPayload = null, initialFilePath = null, options = {}, reason = 'new window') {
  const meta = {
    win: null,
    webContentsId: null,
    filePath: initialFilePath,
    isDirty: false,
    untitledNum: initialFilePath ? null : allocUntitledNum(),
    ready: false,
    pendingPayload,
  };

  const win = new BrowserWindow({
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    ...options.bounds,
    title: windowTitle(meta),
    show: options.show !== false, // headless integration tests pass show:false
    webPreferences: {
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  meta.win = win;
  // Cached once here rather than read from win.webContents.id wherever
  // needed: by the time 'closed' fires, webContents is already destroyed
  // and .id throws "Object has been destroyed".
  meta.webContentsId = win.webContents.id;
  windows.set(meta.webContentsId, meta);
  log.info('Window created', { reason, title: windowTitle(meta) });

  win.on('closed', () => {
    log.info('Window closed', { title: windowTitle(meta) });
    if (meta.untitledNum) usedUntitledNums.delete(meta.untitledNum);
    windows.delete(meta.webContentsId);
  });

  // Chromium otherwise overwrites the window title with the page's own
  // <title> tag the moment it finishes loading — found via a smoke test
  // that (unlike the earlier one) waited for the page to actually load
  // before checking the title, and saw "Lecture Planner" instead of
  // "Untitled N". Our own setTitle() calls are the only source of truth.
  win.on('page-title-updated', (e) => e.preventDefault());

  win.on('close', (e) => {
    if (!meta.isDirty) return; // let it close normally
    e.preventDefault();
    confirmCloseWithUnsavedChanges(meta);
  });

  const winId = crypto.randomUUID();
  win.loadURL(`http://localhost:${serverPort}/?winId=${winId}`);

  return win;
}

async function confirmCloseWithUnsavedChanges(meta) {
  const { win } = meta;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `Do you want to save the changes you made to "${windowTitle(meta)}"?`,
    detail: "Your changes will be lost if you don't save them.",
  });
  if (response === 2) { log.info('Close cancelled', { title: windowTitle(meta) }); return; } // Cancel — leave the window open
  if (response === 1) { // Don't Save
    log.info('Closed without saving', { title: windowTitle(meta) });
    windows.delete(meta.webContentsId);
    win.destroy();
    return;
  }
  // Save, then close
  const jsonString = await requestDocJson(meta);
  const result = await writeDocToPath(meta, jsonString, false);
  if (!result.saved) { log.info('Close cancelled (save dialog cancelled)', { title: windowTitle(meta) }); return; }
  // Unlike Cmd+S/toolbar Save (where the window stays open indefinitely
  // afterward, so the PDF export can safely finish in the background),
  // this window is about to be destroyed — printToPDF needs a live
  // webContents to render from, so it must finish first or it fails with
  // "Printing failed" (found by testing this exact path for real).
  await meta.pendingPdfExport;
  windows.delete(meta.webContentsId);
  win.destroy();
}

// Fixed channel + per-sender resolver map, rather than dynamic channel
// names per window — simpler and avoids leaking one-off listeners.
const pendingDocJsonResolvers = new Map();
ipcMain.on('doc-json-response', (event, json) => {
  const resolve = pendingDocJsonResolvers.get(event.sender.id);
  if (resolve) {
    pendingDocJsonResolvers.delete(event.sender.id);
    resolve(json);
  }
});
function requestDocJson(meta) {
  return new Promise((resolve) => {
    pendingDocJsonResolvers.set(meta.webContentsId, resolve);
    meta.win.webContents.send('request-doc-json');
  });
}

function pdfPathFor(jsonFilePath) {
  const { dir, name } = path.parse(jsonFilePath);
  return path.join(dir, `${name}.pdf`);
}

/**
 * Renders the window's current page to a PDF alongside its JSON file
 * (same folder, same base name, `.pdf`). Deliberately fire-and-forget from
 * the caller's point of view — `writeDocToPath` doesn't await this, so a
 * save reports back to the renderer immediately and the PDF lands moments
 * later. `printToPDF` renders using the page's own `@media print` CSS, the
 * same rules the manual "Print / Export" button already relies on, so this
 * should look identical to that. Sends 'pdf-export-done' so the renderer
 * can flash a success indicator; a failure shows a dialog directly (the
 * JSON save already succeeded by this point, so this can't just silently
 * fail the whole operation, but it also can't reuse that already-returned
 * IPC response to report itself).
 */
async function exportPdf(meta, filePath) {
  const pdfPath = pdfPathFor(filePath);
  try {
    // Explicit zero margins + scale 1: `.page` (styles.css) already has its
    // own deliberate 14mm/12mm padding for visual margin, sized assuming it
    // owns the full 210x297mm physical page. Electron's own default print
    // margins used to stack on top of that uninvited, shrinking the actual
    // usable print area below what app.js's own page-count/QR-position math
    // (public/js/pagefit.js, app.js's updatePagePadding()) assumes — found
    // by comparing a real Page.printToPDF render's actual page count against
    // that JS-side estimate for a multi-page document and seeing them
    // disagree. Pinning both to known, explicit values makes the printed
    // output match what the app's own CSS already assumes, instead of
    // silently depending on whatever Chrome's print defaults happen to be.
    const buffer = await meta.win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: false,
      margins: {
        top: 0, bottom: 0, left: 0, right: 0,
      },
      scale: 1,
    });
    await fs.writeFile(pdfPath, buffer);
    log.info('PDF exported', { pdfPath });
    if (!meta.win.isDestroyed()) meta.win.webContents.send('pdf-export-done', { success: true });
  } catch (err) {
    log.error('PDF export failed', { pdfPath, error: err.message });
    dialog.showErrorBox(
      'Could not export PDF',
      `"${path.basename(filePath)}" was saved, but exporting the matching PDF failed:\n\n${err.message}`,
    );
    if (!meta.win.isDestroyed()) meta.win.webContents.send('pdf-export-done', { success: false });
  }
}

/**
 * Writes `jsonString` to disk for this window's document, showing a save
 * dialog when there's no known path yet (or when `forceDialog` is true —
 * the toolbar's "Save..." button always asks, matching its label; the
 * File-menu Cmd+S and the close/quit save-prompt only ask the first time).
 * Also (fire-and-forget) writes a matching PDF alongside the JSON — every
 * save path does this, including the close-with-unsaved-changes prompt.
 */
async function writeDocToPath(meta, jsonString, forceDialog) {
  let filePath = meta.filePath;
  if (!filePath || forceDialog) {
    const result = await dialog.showSaveDialog(meta.win, {
      title: 'Save lecture plan',
      defaultPath: filePath || `lecture-plan.${NATIVE_DOC_EXTENSION}`,
      filters: SAVE_DOC_FILTERS,
    });
    if (result.canceled || !result.filePath) return { saved: false };
    filePath = result.filePath;
  }
  try {
    await fs.writeFile(filePath, jsonString, 'utf8');
  } catch (err) {
    log.error('Save failed', { filePath, error: err.message });
    throw err;
  }
  log.info('Saved', { filePath });
  addRecent(filePath);
  if (meta.untitledNum) { usedUntitledNums.delete(meta.untitledNum); meta.untitledNum = null; }
  meta.filePath = filePath;
  meta.isDirty = false;
  updateWindowChrome(meta);
  // Not awaited here — see exportPdf's own comment — but stashed on meta
  // so a caller that's about to destroy this window (the close-prompt
  // Save path) can await it first; exportPdf never rejects (it catches
  // its own errors), so an un-awaited reference here is never a dangling
  // unhandled-rejection risk for the other callers that ignore it.
  meta.pendingPdfExport = exportPdf(meta, filePath);
  return { saved: true, filePath };
}

ipcMain.handle('save-doc', async (event, jsonString) => {
  const meta = windows.get(event.sender.id);
  if (!meta) return { saved: false };
  return writeDocToPath(meta, jsonString, true); // toolbar button: always ask
});

ipcMain.handle('quick-save', async (event, jsonString) => {
  const meta = windows.get(event.sender.id);
  if (!meta) return { saved: false };
  return writeDocToPath(meta, jsonString, false); // Cmd+S: silent once a path is known
});

ipcMain.handle('open-doc', async (event) => {
  const callerWin = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(callerWin, {
    title: 'Open lecture plan',
    filters: OPEN_DOC_FILTERS,
    properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return { opened: false };
  const filePath = filePaths[0];
  let contents;
  try {
    contents = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    log.error('Open failed', { filePath, error: err.message });
    throw err;
  }
  log.info('Opened', { filePath });
  addRecent(filePath);

  const meta = windows.get(event.sender.id);
  // !meta.filePath: only a genuinely blank Untitled window (never mind
  // dirty or not) is a fair reuse target — a window already showing some
  // other real file, just unmodified since opening it, is not "blank" and
  // shouldn't be silently replaced. Matches claimReuseTarget()'s own rule
  // below (the Finder open-file path), which needed the identical fix for
  // the identical reason.
  if (meta && !meta.isDirty && !meta.filePath) {
    if (meta.untitledNum) { usedUntitledNums.delete(meta.untitledNum); meta.untitledNum = null; }
    meta.filePath = filePath;
    updateWindowChrome(meta);
    return { opened: true, reuse: true, contents, filePath };
  }
  createWindow({ kind: 'file', contents, filePath }, filePath, {}, 'opened file');
  return { opened: true, reuse: false };
});

// Double-click-open from Finder (or "Open With") — macOS delivers this as
// an 'open-file' event per file, not via argv. Must be listened for before
// 'ready' too (a cold launch by double-click fires it first) — since this
// whole module runs synchronously top-to-bottom before any event loop
// activity, registering the listener anywhere at module scope is early
// enough; queue paths that arrive before we're ready and drain the queue
// once whenReady() sets up the server.
const filesToOpenOnReady = [];

// Reuses the same "current window, if it isn't dirty" rule as the open-doc
// IPC handler above, with "current" = the focused window (there's no
// invoking renderer to key off of for an OS-originated open). Multiple
// files opened at once (Finder multi-select, or several queued at a cold
// launch) each get their own window — `claimedIds` is a set the caller owns
// for the whole span of "opens" it's responsible for, and every window this
// function ends up using (reused *or freshly created*) gets added to it
// before returning. That second part matters as much as the first: a
// window created for an earlier file in the same batch is otherwise
// indistinguishable from any other non-dirty focused window, so a later
// file in a *sequentially awaited* batch (the cold-launch drain loop below)
// would happily "reuse" it and silently overwrite that earlier file's
// content — the window's own freshness doesn't protect it, only being in
// this set does.
//
// `meta.ready` (set once the renderer's own 'renderer-ready' IPC arrives —
// see below) must also be true. Without this: a window still loading —
// most commonly one just recreated by restoreSessionIfAny() with a dirty
// restored doc queued as its pendingPayload — starts with isDirty: false
// (the plain createWindow() default) until its renderer finishes loading,
// runs its own JS, and reports back that it's actually dirty. If an
// open-file event lands in that gap, this function sees a non-dirty
// focused window and wrongly claims it: the title updates immediately
// (a main-process-only side effect), but the 'load-doc' this function
// sends directly races the renderer's own pendingPayload delivery — sent
// before the renderer's listener exists, it's silently dropped by
// Electron, so the window ends up showing the file's name in its title
// while still displaying its original (restored) content underneath.
// Requiring `meta.ready` closes that gap: a not-yet-ready window is never
// offered as a reuse target at all, so it always gets left alone in favor
// of a fresh window for the file, exactly like a genuinely dirty one would.
//
// `!meta.filePath` matters just as much: "reuse if not dirty" alone would
// also reuse a window that's already showing a *different real file* the
// user has open, just unmodified since opening it — found by testing
// exactly that (open file1.lecplan, then double-click file2.lecplan: file2
// silently replaced file1's window instead of opening in its own). Only a
// window with no file behind it at all — a genuinely blank Untitled, not
// merely an unedited one — is a fair target to silently repurpose.
function claimReuseTarget(claimedIds) {
  const focused = BrowserWindow.getFocusedWindow();
  const meta = focused ? windows.get(focused.webContents.id) : null;
  if (meta && meta.ready && !meta.isDirty && !meta.filePath && !claimedIds.has(meta.webContentsId)) {
    claimedIds.add(meta.webContentsId);
    return meta;
  }
  return null;
}

async function openFileInWindow(filePath, reason, claimedIds) {
  let contents;
  try {
    contents = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    log.error('Open (from Finder) failed', { filePath, error: err.message });
    dialog.showErrorBox('Could not open file', `"${path.basename(filePath)}" could not be opened:\n\n${err.message}`);
    return;
  }
  log.info('Opened (from Finder)', { filePath, reason });
  addRecent(filePath);

  const meta = claimReuseTarget(claimedIds);
  if (meta) {
    if (meta.untitledNum) { usedUntitledNums.delete(meta.untitledNum); meta.untitledNum = null; }
    meta.filePath = filePath;
    updateWindowChrome(meta);
    meta.win.webContents.send('load-doc', { kind: 'file', contents, filePath });
    return;
  }
  const win = createWindow({ kind: 'file', contents, filePath }, filePath, {}, reason);
  claimedIds.add(win.webContents.id);
}

// Multiple 'open-file' events for an already-running app (Finder multi-
// select, or several "Open With" targets) fire back-to-back, synchronously,
// well before any one of them finishes its own async read/window-create —
// so they share one claimedIds set, reset only once every open from the
// current burst has actually finished (an in-flight counter, not a timer:
// a fixed delay like the previous setImmediate-based reset covers the
// synchronous dispatch of the events themselves, but not the much longer
// async gap a real file read/window creation takes, which is exactly what
// let a later file in the burst treat an earlier file's brand-new window
// as fair game).
let liveOpenClaimedIds = new Set();
let liveOpenInFlight = 0;

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (!app.isReady()) {
    filesToOpenOnReady.push(filePath);
    return;
  }
  // The Dock menu's native recent-documents list also arrives here, so an
  // already-open file just gets focused instead of opened a second time.
  if (focusWindowForFile(filePath)) return;
  liveOpenInFlight += 1;
  openFileInWindow(filePath, 'opened file (Finder)', liveOpenClaimedIds).finally(() => {
    liveOpenInFlight -= 1;
    if (liveOpenInFlight === 0) liveOpenClaimedIds = new Set();
  });
});

// Re-registers this app bundle with Launch Services on every launch, so the
// .lecplan document-type declaration in electron/document-type.plist is
// picked up promptly (rather than waiting on however/whenever macOS next
// happens to rescan). This only ever refreshes *our own* bundle's
// registration — it can't override another app's existing default-handler
// choice for some content type, so there's no separate "only if no other
// app has claimed it" check needed: since .lecplan is a brand-new format
// nothing else declares, this alone is enough for it to become the (only,
// hence default) registered handler. Dev mode (npm run electron) has no
// packaged Info.plist for this to register, so it's skipped there.
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
function registerWithLaunchServices() {
  if (!app.isPackaged) return;
  const bundlePath = path.resolve(app.getPath('exe'), '..', '..', '..');
  execFile(LSREGISTER, ['-f', bundlePath], (err) => {
    if (err) log.error('Launch Services registration failed', { bundlePath, error: err.message });
    else log.info('Registered with Launch Services', { bundlePath });
  });
}

ipcMain.on('new-window-with-template', (event, templateId) => {
  // Cascade off the window this was launched from, if any, so it's
  // visually obvious a new window just appeared rather than the old one
  // silently changing — see cascadeBoundsFrom's own comment.
  const sourceWin = BrowserWindow.fromWebContents(event.sender);
  createWindow({ kind: 'template', templateId }, null, { bounds: cascadeBoundsFrom(sourceWin) }, 'new from template');
});

// Native OS clipboard write for the row-copy's plain-text fallback. Uses
// Electron's main-process clipboard module rather than the renderer's
// navigator.clipboard API: the latter requires the *document* to have OS
// focus and otherwise hangs indefinitely rather than rejecting quickly
// (found via a headless multi-window test using hidden/unfocused windows —
// a real risk for the app too, since a window can lose focus between a
// user's click and the copy completing).
ipcMain.on('write-clipboard-text', (event, text) => {
  clipboard.writeText(text);
});

// Templates are shared across every window (not per-document), so there's
// no per-window `meta` to key off of here — unlike save-doc/open-doc, both
// handlers just read/write the one store directly.
ipcMain.handle('load-templates', () => templateStore.get('templates'));
ipcMain.handle('save-templates', (event, templates) => {
  try {
    templateStore.set('templates', templates);
  } catch (err) {
    log.error('Save templates failed', { error: err.message });
    throw err;
  }
});

ipcMain.on('report-dirty', (event, isDirty) => {
  const meta = windows.get(event.sender.id);
  if (!meta) return;
  meta.isDirty = isDirty;
  updateWindowChrome(meta);
});

ipcMain.on('renderer-ready', (event) => {
  const meta = windows.get(event.sender.id);
  if (!meta) return;
  meta.ready = true;
  if (meta.pendingPayload) {
    event.sender.send('load-doc', meta.pendingPayload);
    meta.pendingPayload = null;
  }
});

// Open a file chosen from Open Recent / the Dock menu: focus its window if
// it's already open, else the same reuse-if-blank-else-new-window rule as
// Open... (openFileInWindow -> claimReuseTarget, keyed off the focused window).
function focusWindowForFile(filePath) {
  for (const meta of windows.values()) {
    if (meta.filePath === filePath) {
      if (meta.win.isMinimized()) meta.win.restore();
      meta.win.show();
      meta.win.focus();
      return true;
    }
  }
  return false;
}

function openRecentFile(filePath) {
  if (!focusWindowForFile(filePath)) openFileInWindow(filePath, 'opened file (recent)', new Set());
}

function recentMenuItems() {
  const list = recentFiles();
  if (list.length === 0) return [{ label: 'No Recent Plans', enabled: false }];
  return [
    ...list.map((p) => ({
      label: path.basename(p).replace(/\.lecplan$/i, ''),
      toolTip: p,
      click: () => openRecentFile(p),
    })),
    { type: 'separator' },
    { label: 'Clear Menu', click: () => clearRecent() },
  ];
}

function buildMenu() {
  const isMacPlatform = process.platform === 'darwin';
  const template = [
    ...(isMacPlatform ? [{
      label: app.name,
      submenu: [
        { role: 'about' }, { type: 'separator' },
        { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Window',
          accelerator: 'CmdOrCtrl+N',
          // Cascade off the currently focused window, if any — see
          // cascadeBoundsFrom's own comment for why.
          click: (_item, focusedWindow) => createWindow(null, null, { bounds: cascadeBoundsFrom(focusedWindow) }, 'new window (menu)'),
        },
        {
          label: 'Open...',
          accelerator: 'CmdOrCtrl+O',
          click: (_item, focusedWindow) => focusedWindow && focusedWindow.webContents.send('menu-open'),
        },
        { label: 'Open Recent', submenu: recentMenuItems() },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: (_item, focusedWindow) => focusedWindow && focusedWindow.webContents.send('menu-save'),
        },
        { type: 'separator' },
        {
          label: 'Print...',
          accelerator: 'CmdOrCtrl+P',
          // Same path as the toolbar's Print button (app.js: printDoc).
          click: (_item, focusedWindow) => focusedWindow && focusedWindow.webContents.send('menu-print'),
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // Custom (not role: 'undo'/'redo'): the renderer decides between
        // text undo (a field is focused) and document-history undo.
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: (_item, focusedWindow) => focusedWindow && focusedWindow.webContents.send('menu-undo'),
        },
        {
          label: 'Redo',
          accelerator: 'Shift+CmdOrCtrl+Z',
          click: (_item, focusedWindow) => focusedWindow && focusedWindow.webContents.send('menu-redo'),
        },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        { label: 'Open Log File', click: () => shell.openPath(log.transports.file.getFile().path) },
        { label: 'Reveal Log Folder', click: () => shell.showItemInFolder(log.transports.file.getFile().path) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  // Dock icon menu: just New Window. macOS itself lists the app's
  // addRecentDocument entries at the top of the Dock menu (they arrive as
  // 'open-file' events), so adding our own recent items here duplicated them.
  if (app.dock) {
    app.dock.setMenu(Menu.buildFromTemplate([
      { label: 'New Window', click: () => createWindow(null, null, {}, 'new window (dock)') },
    ]));
  }
}
onRecentChange(() => { if (app.isReady()) buildMenu(); });

/**
 * Quit-time save: every currently open window's content is written for
 * real (own file, or an internal per-window slot for an Untitled doc), and
 * a manifest of how to reopen each one is written to SESSION_FILE. Windows
 * with nothing open (a fresh app with none created yet) write no manifest
 * at all, so the next launch just starts fresh.
 *
 * An Untitled window that's still !isDirty (never edited — including one
 * that just got a template applied via the picker's "New", which starts
 * clean the same as any other load) is skipped entirely: there's nothing
 * unsaved to protect, and restoring it would only pile up. The template
 * picker's "New" deliberately always opens a fresh window rather than
 * reusing a blank one (see its own comment in app.js), so browsing several
 * templates before picking one otherwise left a trail of throwaway blank
 * windows that used to all get faithfully resurrected on every later
 * launch. A file-backed window is still saved/restored regardless of
 * isDirty, same as before — it's already safely on disk either way, and
 * unlike an Untitled window it isn't an unbounded, ever-growing pile.
 */
async function saveAllOpenWindowsAndWriteSession() {
  if (!windows.size) {
    log.info('Quit with no open windows — nothing to restore next launch');
    await fs.rm(SESSION_FILE, { force: true });
    await fs.rm(AUTOSAVED_DOCS_DIR, { recursive: true, force: true });
    return;
  }
  log.info('Saving session on quit', { windowCount: windows.size });
  await fs.rm(AUTOSAVED_DOCS_DIR, { recursive: true, force: true });
  await fs.mkdir(AUTOSAVED_DOCS_DIR, { recursive: true });

  const manifest = [];
  for (const meta of windows.values()) {
    if (!meta.filePath && !meta.isDirty) continue;
    let json;
    try {
      json = await requestDocJson(meta);
    } catch (err) {
      log.error('Could not read a window\'s document for quit-save', { error: err.message });
      continue;
    }
    // {x, y, width, height} of the window as it stood at quit — restored
    // on next launch (see restoreSessionIfAny) so windows reopen where the
    // user left them. Captured per window/entry, not globally, so one
    // window's position is never lost or mixed up with another's; a file
    // that's gone missing by next launch (see below) just means this
    // particular bounds value is never read again, not that anything needs
    // cleaning up here.
    const bounds = meta.win.getBounds();
    if (meta.filePath) {
      try {
        await fs.writeFile(meta.filePath, json, 'utf8');
        manifest.push({
          type: 'file', filePath: meta.filePath, bounds,
        });
      } catch (err) {
        log.error('Could not save on quit', { filePath: meta.filePath, error: err.message });
      }
    } else {
      const autosaveFile = path.join(AUTOSAVED_DOCS_DIR, `${meta.webContentsId}.json`);
      await fs.writeFile(autosaveFile, json, 'utf8');
      manifest.push({
        type: 'untitled', autosaveFile, bounds,
      });
    }
  }
  await fs.writeFile(SESSION_FILE, JSON.stringify(manifest, null, 2), 'utf8');
  log.info('Session saved', { windowCount: manifest.length });
}

/** Recreates the windows from the last quit's manifest, if any. Returns true if it restored at least one. */
async function restoreSessionIfAny() {
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(SESSION_FILE, 'utf8'));
  } catch {
    log.info('No session to restore — starting fresh');
    return false; // no session file (or unreadable) — normal fresh start
  }
  // Consume it immediately: a crash before the *next* clean quit rewrites
  // this file should start fresh rather than repeatedly replaying old state.
  await fs.rm(SESSION_FILE, { force: true });
  if (!Array.isArray(manifest) || !manifest.length) return false;

  log.info('Restoring session', { windowCount: manifest.length });
  const show = process.env.LECTURE_PLANNER_TEST !== '1';
  let restoredAny = false;
  for (const entry of manifest) {
    try {
      // Only reapply a remembered position if it's still somewhere a real,
      // currently-connected display can show it — a display that's been
      // disconnected since (an external monitor unplugged, say) would
      // otherwise reopen the window fully off-screen and unreachable. Not
      // reused across entries: each window gets back its own remembered
      // spot, or falls back independently to the OS's own default
      // placement, never another window's position.
      const bounds = entry.bounds && isPositionOnAnyDisplay(entry.bounds.x, entry.bounds.y)
        ? entry.bounds
        : undefined;
      const options = { show, bounds };
      if (entry.type === 'file') {
        const contents = await fs.readFile(entry.filePath, 'utf8');
        createWindow({ kind: 'file', contents, filePath: entry.filePath }, entry.filePath, options, 'restored (file)');
        restoredAny = true;
      } else if (entry.type === 'untitled') {
        const contents = await fs.readFile(entry.autosaveFile, 'utf8');
        // forceDirty: an Untitled doc has no file to fall back on — its only
        // saved copy was the autosave slot just deleted below, so from the
        // renderer's point of view this content is unsaved from the moment
        // it loads, even though nothing has changed since. Without this,
        // isDirty starts false (same as any normal load) and closing the
        // window loses the content silently instead of prompting to save.
        createWindow({ kind: 'file', contents, filePath: null, forceDirty: true }, null, options, 'restored (untitled)');
        restoredAny = true;
      }
    } catch (err) {
      // A file that's moved/been deleted since the last session lands
      // here (fs.readFile above throws) — the whole entry, remembered
      // position included, is simply never restored; nothing further to
      // clean up, since SESSION_FILE itself was already consumed above.
      log.error('Could not restore a window from the last session', { entry, error: err.message });
    }
  }
  await fs.rm(AUTOSAVED_DOCS_DIR, { recursive: true, force: true });
  log.info('Session restored', { windowCount: manifest.length });
  return restoredAny;
}

let quitSaveStarted = false;
app.on('before-quit', (e) => {
  e.preventDefault(); // we always drive the actual exit ourselves, below
  if (quitSaveStarted) return; // already in flight from an earlier Cmd+Q
  quitSaveStarted = true;
  log.info('Quit requested');
  (async () => {
    try {
      await saveAllOpenWindowsAndWriteSession();
    } catch (err) {
      log.error('Failed to save the session on quit', { error: err.message });
    }
    windows.forEach((meta) => meta.win.destroy()); // bypasses the per-window close prompt
    if (serverRef) serverRef.close();
    log.info('Quit complete');
    app.exit(0);
  })();
});

app.whenReady().then(async () => {
  log.info('App ready', { appVersion: app.getVersion(), electronVersion: process.versions.electron, platform: process.platform });
  // Prefers the same fixed port every launch (see server.js: start) so the
  // app's window origin — and therefore anything scoped to it — stays
  // stable across relaunches; falls back to a random port only if 3400 is
  // already taken (e.g. a `npm start` dev server, or another instance).
  const { server, port } = await start();
  serverRef = server;
  serverPort = port;
  buildMenu();
  registerWithLaunchServices();

  const restored = await restoreSessionIfAny();
  if (filesToOpenOnReady.length) {
    const paths = filesToOpenOnReady.splice(0, filesToOpenOnReady.length);
    // One claimedIds set shared across the whole (sequential) drain loop —
    // see openFileInWindow's own comment for why a freshly-created window
    // must be excluded from later iterations' reuse check, not just an
    // already-existing one.
    const claimedIds = new Set();
    for (const filePath of paths) {
      await openFileInWindow(filePath, 'opened file (Finder, at launch)', claimedIds);
    }
  } else if (!restored) {
    createWindow(null, null, { show: process.env.LECTURE_PLANNER_TEST !== '1' }, 'new window (startup)');
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(null, null, {}, 'new window (activate)');
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

// Exposed for headless integration testing only (multi-window interaction
// otherwise has no seam a test script can drive from outside the module).
module.exports = {
  createWindow, windows, saveAllOpenWindowsAndWriteSession, restoreSessionIfAny,
  SESSION_FILE, AUTOSAVED_DOCS_DIR,
};
