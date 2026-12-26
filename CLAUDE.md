# lecture-planner

A local web/desktop app for planning a lecture's timeline onto a printable
DIN A4 page. 

## Stack (mirrors `../grocery-populator`'s end goal)
- Node/Express static server (`server.js`) serving `public/`.
- Vanilla JS ES modules in `public/js/` — **no bundler, no framework**. Load
  scripts as `<script type="module">` directly.
- SortableJS (vendored at `public/vendor/Sortable.min.js`, MIT) for drag-
  reordering. **Do not use nested Sortable groups** — grocery-populator hit
  an unfixable upstream bug with nested drag containers (see its
  `CLAUDE.local.workspace/wishes-4.md`). Table rows use one flat Sortable
  instance; checklist chips use one *per slot* but all sharing the same
  `group` name so chips can drag across the 4 checklist zones (that's a
  flat cross-list setup, not a nested one — safe, and the same pattern
  grocery-populator uses for its aisle-editor lists).
  - **Multi-row move**: dragging any selected table row moves the *entire*
    selection (each row's cascading children included) as one block,
    preserving the original relative order of the whole set. Sortable only
    ever drags the one `<tr>` the user grabbed; every other row in the
    moving set is detached from the DOM before the drag (split into
    "belongs before the dragged row" / "belongs after it", by each row's
    rank in the set — reinserting everyone unconditionally *after* the
    dragged row, an earlier and simpler version of this, silently
    reordered the set whenever the grabbed row wasn't first), then
    reinserted on both sides of the dragged row's new position on drop.
    `state.rows` is rebuilt from the resulting DOM order afterwards
    (`state.js: reorderFromDomIds`) — DOM is the source of truth after any
    reorder, then a full re-render syncs the model back to a clean DOM,
    same pattern grocery-populator uses in `aisle-editor.js`.
  - **Row selection** supports click / shift-click (range) / cmd-click
    (toggle non-consecutive) and, when a row is selected and no text field
    is focused: ArrowUp/Down (+ Shift to extend), Tab/Shift+Tab (indent/
    outdent the whole selection), Cmd+Ctrl+Up/Down (nudge *exactly* the
    selected row(s) up/down by one slot — `state.js: shiftSelectionByOne`,
    see below), Cmd+Ctrl+Left/Right (indent/outdent the whole selection,
    same as Tab/Shift+Tab — kept as two parallel shortcuts for the same
    action), and Cmd+Backspace (bulk delete). Indent/Outdent/Delete/drag
    all act on the whole selection (each selected row plus its cascading
    children, selected or not) — Cmd+Ctrl+Up/Down is the deliberate
    exception: it moves only the rows actually selected, leaving an
    unselected child behind rather than dragging it along, and has no
    concept of parent/child at all (see `shiftSelectionByOne`'s own
    comment for why).
  - **`shiftSelectionByOne`** (Cmd+Ctrl+Up/Down) is a pure data operation on
    `state.rows`, no DOM/drag involved, and never reads or changes any
    row's indent. It finds each maximal *contiguous* run within the moving
    set — exactly the selected row indices, *not* `computeMovingIndices`'s
    cascading-children expansion that drag/delete/indent use (a scattered
    cmd-click selection can still be several runs) — and rotates each one
    past its single adjacent row (remove that neighbor, reinsert it on the
    far side of the run) — "up" processes runs ascending, "down"
    descending, so one run's splice never invalidates another's indices.
    Because indent is never touched, one Cmd+Ctrl+Up is always undone by
    one Cmd+Ctrl+Down on the same selection (`app.js`'s call site passes
    `fullRender({ skipNormalizeIndents: true })` so the render pipeline's
    usual `normalizeIndents()` pass doesn't clamp indent as a side effect
    of a row landing next to a new neighbor).
  - **Table field keyboard behavior** (`app.js`, applies to all four
    editable table fields — Topic, Notes, and the plain `<input>` Min/
    Actual fields, but deliberately *not* chip text, title fields, or
    other inputs elsewhere in the app — `getActiveTableFieldInfo` is the
    one gate all of this goes through):
    - **Esc round-trip**: while editing any of the four fields, Escape
      blurs it and selects that row (for Topic/Notes this handler calls
      `e.stopPropagation()`, since otherwise the same keypress would
      bubble to the document-level Escape handler below and immediately
      undo itself; Min/Actual get an equivalent `onFieldKeydown` handler,
      since plain `<input>`s had no keydown handling here at all before).
      Escape **again**, immediately afterward, jumps back into that exact
      field with its cursor/selection restored — but only as a *strict
      toggle*: a module-level `pendingFieldRestore` is set the instant a
      field blurs this way, and cleared by anything else that happens
      before the second Escape (a `focusin` listener on `document` for
      any click into a field, `onSelectRow` for a click on a row, or an
      unconditional clear on every other key once back at the row level).
      Topic/Notes restore a caret **character offset** (`getCaretOffset`/
      `setCaretOffset`, walking text nodes with a `TreeWalker`) rather
      than holding a DOM `Range` — a `Range` can't survive a re-render
      (which can happen in between, e.g. Min's own `change` handler),
      but a plain offset can. Min/Actual use `selectionStart`/
      `selectionEnd` directly. Min is a plain `type="text"`
      (`inputmode="numeric"`, no spinner) — it was `type="number"` once,
      where selection access doesn't work; its `change` handler parses
      with `parseInt` (non-numeric → blank, negative → 0).
    - **Cmd+Ctrl+Left/Right** also indent/outdent while one of these
      fields is focused — acting only on *that field's own row*,
      ignoring any stale `selectedIds` left over from before the field
      was focused (deliberate — the field you're actively editing wins
      over whatever you'd clicked-selected earlier). Captures the
      row id/field/cursor first, runs `indentRow` + `fullRender()`
      (which necessarily destroys and recreates the field's DOM node),
      then re-queries the new node by row id and restores focus/cursor —
      same capture-then-restore shape as the Esc round-trip, reusing its
      helpers.
    - **Cmd+Backspace** also deletes a row while its own field is
      focused — deletes *that field's row* (with cascading children,
      same `deleteRowBlocks` the selection-based path uses), again
      overriding any stale `selectedIds` rather than deleting those
      instead, and clears selection afterward (nothing stays highlighted
      once that row is gone).
    - **Cmd+Enter** inserts a blank row right after that field's row,
      then focuses the *same field* on the new (blank) row — no row
      gets marked `selected` by this, same as clicking straight into a
      field never does either. Outside a field, Cmd+Enter is the
      keyboard equivalent of the toolbar's "+ Row" button: inserts after
      `focusedId` and selects the new row.
  - The reverse of the round-trip above: with a row selected and no text
    field focused, Escape focuses that row's (or, for a multi-row
    selection, the *first* row's) Topic cell for editing, cursor at the
    end of any existing text — unless the toggle above applies, in which
    case it wins instead.
- The drag handle (`.row-handle`) is a true overlay, **not a table
  column/cell** — absolutely positioned inside the (position:relative)
  Clock cell, extending left into the page's own padding, outside the
  table's rendered edge entirely. This was a deliberate reliability choice
  over keeping it as a real (if reordered) column: hiding a real column on
  print doesn't reliably reclaim its width in `table-layout:fixed` across
  engines without a parallel print-only width table to maintain, whereas
  hiding an overlay changes nothing about column layout at all.
  - **The handle gutter counts as part of the table for drops
    (2026-10-02)**: the handle sits in the page's left padding, outside
    the table. In `_onDragOver`, Sortable treats a pointer more than 10px
    left of the list as "before the first row" regardless of its Y — so
    releasing a dragged row anywhere in the gutter used to send it to the
    very top and un-indent it (`normalizeIndents`). (The old suspect, the
    handle's hardcoded `draggable="true"`, was a red herring: removing it
    changed nothing. An invisible `.row-gutter` drop-zone element didn't
    help either: Sortable checks the rows' real rects, not hit targets.)
    Fix (`app.js: setupSortable`, `clampGutterDragOver`): `onStart` adds a
    capture-phase document `dragover` listener that re-dispatches any
    dragover seen in the gutter (x within the `.page` left padding, y
    within the tbody's) as a synthetic `DragEvent` just inside the table's
    left edge (`table.left + 2`) at the same Y, targeted at
    `elementFromPoint` there (flagged `__gutterClamped` to avoid
    re-handling; the real event's default is prevented and propagation
    stopped). Sortable then places the row at the row under the pointer.
    Also `direction: 'vertical'` is set explicitly (auto-detection
    doesn't know `display: table-row`).
    Pointers outside the table that can't be mapped to a row (right of
    it, above/below it) are *cancelled* instead: `trackRowDragPointer`
    records whether the last (post-clamp) dragover was over
    `#plan-table`; if not, `onEnd` leaves `state.rows` untouched, pushes
    no history entry and just calls `fullRender()` — which rebuilds the
    DOM, also reinserting the other selected rows detached in `onStart`,
    in the original order (selection kept).
    Verified with real drags in the browser pane (`left_click_drag`
    works for native DnD once coordinates are converted from the
    screenshot frame to viewport pixels; it emits only a few mouse-move
    steps, so the last dragover can lag the release point): gutter drop
    lands where a body drop does, body drop unchanged, 2-row selection
    moves as a block in order, drop right of the table cancels. Note
    `setupSortable()` recreates the instance on every render, so
    instrumenting `Sortable.get(tbody).options` must be redone per drag.
- **Multi-window Electron** (`electron/main.js` + `electron/preload.js`):
  the Express server is started **once**, in `app.whenReady()`, and every
  window loads `http://localhost:<port>/?winId=<uuid>` — all windows are
  therefore the same origin, which is *why* localStorage can be used for
  cross-window sharing (the row clipboard below) without any Electron IPC
  relay. Do not go back to starting a fresh server per window (an earlier
  version did that) — it would silently break that sharing.
  - `server.js: start(port)` tries `port` (electron/main.js calls it with
    no argument, so it defaults to 3400 — the same port `npm start` uses)
    and only falls back to a random free port (`listen(0)`) if that one's
    already taken. It used to always call `start(0)` (always random), so
    the window's origin — and therefore anything scoped to it, like
    localStorage — changed on *every* launch. That's exactly what broke
    the template library before it was moved off localStorage (see
    below): each relaunch got a fresh, empty storage bucket, silently
    orphaning the previous one's data forever (confirmed by finding 23
    distinct orphaned `localhost:<port>` origins accumulated in `Local
    Storage/leveldb` from one day of real use). The row clipboard and
    per-window autosave key are unaffected by this (both are already
    understood to be session-scoped, not meant to survive a relaunch), but
    a stable port still means fewer orphaned origins piling up over time.
  - Each window has its own document (`state`, undo history, selection)
    and its own autosave slot: `lecture-planner:autosave:win:<winId>`
    until the doc is saved to or opened from a real file, then
    `lecture-planner:autosave:path:<filePath>` (`app.js: autosaveKey`,
    reassigned via `resetDocState`). This localStorage autosave is
    separate from — and doesn't replace — the session-restoration file
    persistence described below; it's per-window, continuous, in-session
    backup, whereas session restoration is what makes *quitting and
    relaunching* bring windows back at all.
  - **New Window** (File menu / Cmd+N) always creates a fresh window.
    **Open...** (File menu, Cmd+O, or the toolbar button) *reuses the
    current window if it's still blank* — genuinely blank: no file behind
    it (`!filePath`) *and* `isDirty` false (the flag `app.js` sets on
    every `pushHistory()`/undo/redo and clears on load/save) — *and
    spawns a new window otherwise* — see `open-doc` in `main.js`. Both
    conditions matter, not just `isDirty`: a window already showing some
    other real file, just unmodified since opening it, is not "blank"
    either, and reusing it would silently replace that file with whatever
    was just opened (found by testing exactly that — open file1, then
    open file2 from Finder while file1's window is still focused and
    unedited — see the identical fix and reasoning on `claimReuseTarget`,
    the Finder open-file path's own version of this same rule). The
    in-app **"New"** template picker is *not* the same: it always spawns
    a new window, even over a blank/untouched Untitled one — "New" means
    new, deliberately not tied to `isDirty`/`filePath` at all — see
    `app.js`: the `.use-btn` handler in the template modal. The
    **"Templates"** toolbar button's modal has no equivalent "apply in
    place" action at all — it's template-library management only
    (rename/delete/reorder), not a way to load a template into the
    current window; starting a document from a template only ever
    happens via "New".
  - `main.js` tracks each window's `{filePath, isDirty, untitledNum,
    webContentsId}` in a `webContents.id -> meta` map — **read
    `win.webContents.id` exactly once, right after creating the window,
    and cache it as `meta.webContentsId`; never read it again later.** By
    the time a `'closed'` event fires, the webContents is already
    destroyed and `.id` throws `TypeError: Object has been destroyed` —
    this crashed for real on the close-with-unsaved-changes path (the one
    place that calls `win.destroy()`), fixed by switching every later
    reference to the cached `meta.webContentsId`. Title bar =
    `path.basename(filePath)` or `Untitled N` (`N` = lowest unused number,
    like Finder/TextEdit — `allocUntitledNum`/`usedUntitledNums`);
    `win.setDocumentEdited(isDirty)` drives macOS's native unsaved-changes
    dot. The renderer only ever reports its own `isDirty` boolean to main
    (`report-dirty` IPC) — main already owns `filePath` itself (it's the
    one running the save/open dialogs), so there's no need to round-trip
    a filename back from the
    renderer.
  - Closing a *single* dirty window (its own close button, Cmd+W — the app
    keeps running) shows a native Save/Don't Save/Cancel prompt
    (`confirmCloseWithUnsavedChanges`). "Save" round-trips through the
    renderer once (`request-doc-json` / `doc-json-response`) to get the
    current JSON, since the document only ever lives in that window's own
    JS, not in the main process. **Quitting the app never shows this
    prompt** — see session restoration below, which replaces it with a
    silent auto-save-and-resume flow (macOS's own document-resume
    convention). This is a deliberate distinction: closing one window is
    "I'm done with this," quitting is not.
  - **Session restoration**: `app.on('before-quit', ...)` always
    `preventDefault()`s and drives the real exit itself via
    `saveAllOpenWindowsAndWriteSession()` → destroy every window directly
    (bypassing the per-window close prompt entirely) → `app.exit(0)`.
    That save function writes each open window's *current* content for
    real — straight to its own file if it has one, otherwise to
    `<userData>/autosaved-docs/<webContentsId>.json` — and records a small
    manifest at `<userData>/session.json` describing how to reopen each
    one. On the next launch, `restoreSessionIfAny()` reads that manifest
    (deleting it immediately — a crash before the *next* clean quit
    rewrites it should start fresh, not repeatedly replay stale state),
    recreates each window (file-backed ones re-read from disk; Untitled
    ones get their saved content back via the same `kind:'file'`
    `pendingPayload` path used for Open, just with `filePath: null` so
    they stay Untitled and behave normally from then on), and cleans up
    the `autosaved-docs` directory. If nothing was open at quit (or the
    file is missing/unreadable), nothing is restored and one fresh window
    opens as usual. Closing all windows individually (not via Cmd+Q) still
    ends up calling `app.quit()` (via `window-all-closed`) with zero
    windows left to save — correctly restoring nothing next launch, since
    nothing was "left open."
  - **A restored Untitled window must come back already marked dirty**
    (the restore payload carries `forceDirty: true`, and `app.js`'s
    `onLoadDoc` handler calls `markDirty(true)` right after loading it) —
    found by manual testing (not the headless test below, which never
    checked `isDirty` after restore): its only saved copy was the
    `autosaved-docs/<id>.json` slot, which is deleted as soon as the
    manifest is consumed, so from the moment it's back on screen there is
    *no* file this content matches. A plain load (the file-backed restore
    path, and every other `applyLoadedJson` caller) correctly starts
    clean since the loaded content **does** match something on disk.
    Without `forceDirty`, closing a just-restored Untitled window (Cmd+W,
    not Cmd+Q) closed it silently instead of prompting to save, discarding
    its content for good — `isDirty` starts false after any load, same as
    a real file open, and nothing had "changed" yet from the app's point
    of view.
  - Verified headlessly by calling `saveAllOpenWindowsAndWriteSession()`
    and `restoreSessionIfAny()` directly (both exported for this) rather
    than actually quitting/relaunching the process: created a file-backed
    and an Untitled window, edited both, saved+wrote the manifest,
    destroyed both windows, then restored — confirmed both windows came
    back with the right content, the right titles, and that the manifest/
    autosave-docs were cleaned up after being consumed, and (after adding
    `forceDirty`) that the restored Untitled window's `meta.isDirty` comes
    back `true`. (One gotcha in that test itself, not the app: destroying
    the last window to simulate quitting also fires the *real*
    `window-all-closed` → `app.quit()` → `before-quit` → `app.exit(0)`
    chain, which raced with and killed the process mid-way through the
    test's own explicit restore call — fixed by
    `app.removeAllListeners('window-all-closed')` in the test, not in
    production code.)
  - `writeDocToPath(meta, json, forceDialog)` is the one save code path:
    the toolbar's "Save..." button always shows a dialog (`forceDialog:
    true`, preserving its originally-tested behavior); the File menu's
    Cmd+S and the close/quit save-prompt are "smart" — silent once a path
    is known (`forceDialog: false`).
  - A window created via `createWindow(pendingPayload, ...)` doesn't
    receive `pendingPayload` (a specific file or template to load)
    until the renderer sends `renderer-ready` (after its own initial
    blank render) — avoids a race where the IPC message arrives before
    the page's listener exists, and a visible flash of the default
    template before the real doc replaces it.
  - **Window position: remembered across relaunch, cascaded on
    creation.** `createWindow`'s 3rd argument (`options`) accepts an
    optional `bounds: {x, y, width?, height?}` — spread directly into the
    `BrowserWindow` constructor, so passing nothing (the default) falls
    back to the OS's own placement, exactly as before either feature
    below existed.
    - **Remembered across relaunch**: `saveAllOpenWindowsAndWriteSession`
      captures each open window's current `win.getBounds()` into its own
      manifest entry (`bounds`) alongside the existing `filePath`/
      `autosaveFile`; `restoreSessionIfAny` passes that entry's `bounds`
      back into `createWindow` for the window it recreates. Scoped
      per-entry, not globally, so one window's remembered spot is never
      mixed up with another's, and a file that's moved/been deleted by
      the next launch (that entry's own `fs.readFile` throws, caught the
      same as any other restore failure) simply never restores that
      window at all — its remembered position is discarded right along
      with it, nothing further to clean up. `isPositionOnAnyDisplay(x,
      y)` (checked before reusing a remembered position) guards against
      restoring a window onto a display that's since been disconnected
      (an external monitor unplugged between sessions, say) — falls back
      to the OS default placement instead of reopening somewhere
      unreachable.
    - **Cascaded on creation**: a freshly-created window (**New Window**,
      Cmd+N; and the template picker's **"New"**) is positioned diagonally
      offset from whatever window it was created from — `cascadeBoundsFrom
      (refWin)`, a fixed `NEW_WINDOW_CASCADE_OFFSET` (32px) added to
      `refWin`'s current `x`/`y` — so it's immediately obvious a new
      window just appeared rather than the old one silently changing.
      Wraps back to the display's own top-left corner (`workArea`) once
      the cascade would otherwise walk mostly off that display's visible
      edge, so repeated New Window presses don't eventually push windows
      off-screen. Returns `null` (→ OS default placement) when there's no
      reference window at all — the very first window of a launch, or
      the Dock-icon "activate" case with nothing else open.
    - Verified headlessly: saved two windows at distinct, deliberately
      chosen bounds, quit (real `saveAllOpenWindowsAndWriteSession`) and
      restored (real `restoreSessionIfAny`), confirmed both windows came
      back at their exact remembered `{x, y, width, height}`; repeated
      with one of the two files deleted before restore, confirmed the
      still-existing file's window restored at its remembered position
      and the missing file's entry (position included) was silently
      skipped, no crash; hand-wrote a manifest with an obviously
      off-display position and confirmed restore fell back to a normal,
      on-display placement instead; simulated both "New Window" (via the
      real `Menu` item's own `.click()`) and "New from template" (via the
      real `new-window-with-template` IPC path) from a window at a known
      position and confirmed the new window landed at exactly
      `+32,+32`; and confirmed the wraparound by positioning the source
      window at a display's bottom-right edge first.
  - `npm run electron` to run it. `npm run build:app` (`scripts/
    build-app.sh`) packages a universal (arm64+x64) `Lecture Planner.app`
    via `@electron/packager --arch=universal` — merges separately-built
    x64 and arm64 slices into one bundle, ad-hoc signs it (required for
    arm64 to launch unsigned), and stamps it with the app and document
    icons (`build_icns()` in `build-app.sh`, rasterizing `Resources/
    icon-final.svg`/`Resources/file-icon-final.svg` straight to each
    `.iconset` size via `sips` — confirmed crisper than generating one
    1024px PNG and downscaling it, see work-log 2026-09-21; replaced the
    earlier procedurally-generated placeholder icon,
    `scripts/make-icon.py`, now deleted). `npm run dist` additionally runs `scripts/
    package-dmg.sh`, which wraps the `.app` in a drag-to-Applications
    DMG. Both scripts are adapted line-for-line from grocery-populator's
    equivalents (same `robust_rm`/DMG-background/Finder-layout-template
    approach), swapped to this app's name/bundle id and with no `Data`
    folder to seed. Verified end-to-end on this Intel (x86_64) dev
    machine: `lipo -info` on the built binary confirms both `x86_64` and
    `arm64` slices are present, and the x64 slice actually launches,
    serves its embedded Express server, and quits cleanly (exercising
    the real quit/session-restoration path, not just the dev-run one).
    The arm64 slice was also confirmed to actually launch and work
    correctly, by hand, on real Apple Silicon hardware. `package-dmg.sh`'s
    first-ever run needs a one-time human step — it pauses and opens the
    mounted DMG in Finder for you to drag-arrange the icon/Applications
    alias, then saves that layout (`Resources/dmg_template.ds_store`) for
    every run after; this can't be scripted or verified by the
    available automation (same reasoning as Electron's own native
    dialogs, see below), so it was not run in this session.
- **Cross-window row clipboard** (`app.js: copySelectedRows`/`pasteRows`):
  Cmd+C/Cmd+V (or the toolbar Copy/Paste buttons) on a table row selection
  only — not chips, not the whole document. The structured copy (full row
  data: type, indent, duration, ICAP, rich-text HTML) goes through
  `localStorage['lecture-planner:row-clipboard']`, which — because all
  windows share one origin — works exactly like the template library, no
  IPC needed. Paste inserts a fresh block (new ids) after the selected
  row and re-normalizes indents, so a pasted parent still brings its
  children (same `computeMovingIndices` used by drag/delete).
  - The plain-text OS-clipboard fallback (tab-separated) is written via
    Electron's **native** `clipboard.writeText`, routed through IPC
    (`write-clipboard-text`) — **not** the renderer's `navigator.
    clipboard.writeText`. Found via a headless multi-window test: the Web
    Clipboard API requires the *document* to have OS focus and otherwise
    hangs indefinitely rather than rejecting (confirmed by reproducing it
    with a hidden/unfocused test window) — a real risk for a real user
    too, if focus moves between the click and the write completing.
    `navigator.clipboard` is still used as the plain-browser dev-mode
    fallback (no `window.electronAPI` there).
- Native Save/Open (`.lecplan`) only appear when running inside Electron
  (`window.electronAPI`, exposed via `preload.js`) — deliberately no
  browser fallback, per the original spec answer that save/load should
  wait for native dialogs rather than browser download/upload.
- **`.lecplan` file extension + double-click-to-open** (`electron/
  document-type.plist`, merged into the packaged Info.plist by
  `scripts/build-app.sh` via `--extend-info`; `electron/main.js`): the
  document format is unchanged — still the same JSON `state.js` reads/
  writes — only the on-disk extension and its macOS registration are new.
  - `document-type.plist` declares a `CFBundleDocumentTypes` entry +
    a custom exported UTI (`com.lectureplanner.lecplan`,
    `UTTypeConformsTo: public.json` — so Quick Look/text editors/`file`
    still recognize it as JSON, it's not opaque custom data) with
    `LSHandlerRank: Owner`, since this app defines the format rather than
    being merely one of several apps that could open it.
    `CFBundleTypeIconFile` points at `file-icon.icns` — built from
    `Resources/file-icon-final.svg` and copied into `Contents/Resources`
    by `build-app.sh` before signing, since electron-packager's own
    `--icon` flag only sets the app's *own* icon, not a document type's
    (see work-log 2026-09-21 for how the icon artwork itself was tuned —
    `file-icon.svg`/`icon.svg` were hand-authored in Illustrator, and
    `-final` variants adjust margin/scale, not repaint the artwork).
  - **Only works for the packaged `.app`** (`npm run build:app`/`npm run
    dist`), not `npm run electron` dev mode — dev mode runs under the
    stock Electron binary, which has no custom Info.plist for
    `--extend-info` to have merged into; `electron/main.js`'s own
    Launch-Services-registration and `open-file` handling below both
    guard on `app.isPackaged` / silently no-op accordingly, but testing
    "does double-click actually open this app" needs a real build.
  - **Backward compatible on Open, cutover on Save**: the Open dialog's
    filter (and Finder double-click, since both old and new files can be
    double-clicked once this UTI exists) accepts both `.lecplan` and
    legacy `.json` files saved by earlier versions; the Save dialog only
    ever offers/writes `.lecplan` going forward. No file-content migration
    needed — same JSON either way.
  - **`app.on('open-file', ...)`** (Finder double-click / "Open With")
    must be registered before `app.whenReady()` resolves — Electron fires
    it before `ready` for a cold launch-by-double-click, and this module
    runs synchronously top-to-bottom before any event-loop activity, so
    registering the listener anywhere at module scope (not literally the
    first line) is early enough. Paths that arrive before the app is
    ready queue in `filesToOpenOnReady` and are drained right after
    `restoreSessionIfAny()` in the `whenReady()` handler — when there are
    files to open, they take priority over the normal "no restored
    session → open one blank window" startup fallback, so double-clicking
    a file from a cold start doesn't also pop an extra blank window.
  - **Reuse-current-window rule matches the existing Open button**
    (`ipcMain.handle('open-doc', ...)`): reuse the current window if it's
    genuinely blank (no file behind it *and* not dirty — see the
    multi-window section above), otherwise open a new one — except
    "current window" has no invoking-renderer to key off
    of for an OS-originated open, so it's `BrowserWindow.getFocusedWindow()`
    instead. `reuseClaimedThisBurst` (cleared via `setImmediate`, i.e.
    once the current synchronous burst of `open-file` emissions has fully
    dispatched) guards a real race: opening several files at once from
    Finder fires one `open-file` event per file, back-to-back and
    synchronously, before any single one's `fs.readFile`/IPC round-trip
    resolves — without the claim set, two such events could both see the
    same focused window as still "not dirty" and both try to reuse it,
    silently dropping one of the files instead of opening it in its own
    window.
  - **`registerWithLaunchServices()`** re-runs `lsregister -f <bundle
    path>` (the system Launch Services CLI, not a third-party tool like
    `duti` — not installed on this machine) on every launch, so the new
    document-type declaration is picked up promptly rather than waiting
    on whatever normally triggers a Launch Services rescan. This only
    ever refreshes *this app's own* registration — it cannot override
    another app's existing default-handler choice for some content type —
    so there's no separate "only if no other app already handles this
    format" check to write: since `.lecplan` is a brand-new UTI nothing
    else could possibly already declare, self-registration alone is
    sufficient for this app to end up as the (only, hence default)
    handler. Not yet verified by an actual double-click in Finder after a
    fresh `npm run build:app` — same "needs a human, can't be driven by
    the available automation" reasoning as every other native-dialog-
    adjacent thing in this file.
- **Open Recent** (`electron/recent.js` + `main.js: openRecentFile`/
  `recentMenuItems`), modeled on `../lecture-replay/src/main/recent.ts`:
  last 5 `.lecplan` files opened *or* saved (`addRecent`, called from
  `writeDocToPath`, `open-doc` and `openFileInWindow` after success — never
  from session restore; legacy `.json` files are deliberately not tracked),
  stored in `<userData>/recent.json` (most recent first) and mirrored to
  macOS's own list via `app.addRecentDocument`. Shown in File > Open Recent
  (with "Clear Menu"); the Dock menu's recent list is macOS's own
  (`addRecentDocument`, arrives as `open-file`) — our `app.dock.setMenu` only
  adds New Window, since custom recent items there duplicated the native ones;
  `buildMenu()` re-runs on every list change (`onRecentChange`). Entries
  whose file no longer exists are pruned whenever the list is read. Clicking
  one **focuses that file's window if already open** (matched on
  `meta.filePath`), else goes through `openFileInWindow` — reuse the focused
  window only if genuinely blank, otherwise a new window. The
  focus-if-open rule (`focusWindowForFile`) also applies to live `open-file`
  events (so native Dock recents work), not to Open... or launch-time opens.
  Verified headlessly (isolated `userData`): cap/dedupe/order, `.json`
  skipped, pruning, menu contents, click opens a window, second click
  doesn't, Clear Menu.
- **Diagnostic log file** (`electron-log`, `electron/main.js`): a
  background troubleshooting aid, not user-facing during normal use.
  Electron-only — the plain-web mode (`npm start`) has no equivalent, same
  reasoning as the rest of this list.
  - Written to Electron's standard per-app logs folder
    (`app.getPath('logs')` → `~/Library/Logs/Lecture Planner/main.log` on
    macOS) — a different standard location from `app.getPath('userData')`
    (where `session.json`/`autosaved-docs/` live, see session restoration
    above). Two different kinds of persisted data, two different
    OS-standard folders; don't conflate them.
  - Capped via `log.transports.file.maxSize = 1024 * 1024` (1MB): once the
    active file exceeds that, electron-log itself rotates it to
    `main.old.log` and starts the active file clean, so current+backup
    together stay within a ~2MB ceiling. This is also the library's own
    *default* — set explicitly here only so the cap is documented in one
    place rather than silently inherited.
  - `log.errorHandler.startCatching()` catches this (main) process's own
    uncaught exceptions/unhandled promise rejections by registering
    `process.on('uncaughtException'/'unhandledRejection', ...)`.
    **Behavior change worth remembering:** registering that listener means
    an uncaught exception in main **no longer crashes the app** the way it
    did before this feature existed — Node's default is to terminate the
    process on an uncaught exception, and a listener preempts that. Now
    it's logged (and, for a genuine uncaught exception specifically, shown
    in a native dialog so the user notices something went wrong), and the
    app keeps running in whatever state it was in. If a future bug ever
    needs the app to hard-crash-and-restart instead of limping on, this is
    where to look.
  - `log.initialize()` (no options — default `preload: true`) injects a
    small preload into every renderer's session (via
    `session.setPreloads`, which **stacks** with our own per-window
    `webPreferences.preload: preload.js` rather than replacing it) that
    exposes a plain `window.__electronLog` global (`.info`/`.warn`/
    `.error`/...). This is the reusable trick worth remembering: it's how
    a vanilla-JS, no-bundler renderer (`public/js/`) gets access to a
    main-process capability *without* editing `preload.js`/adding a new
    `contextBridge` API — useful again if a future feature needs something
    similar. `app.js` uses it in exactly two places, both near the top of
    the file: `window.addEventListener('error'/'unhandledrejection', ...)`
    forward that window's own uncaught exceptions/rejections into
    `window.__electronLog.error(...)`, which is a no-op (global is simply
    `undefined`) in plain-browser dev mode.
  - "Major operations" logged (all via `log.info`, always alongside the
    errors above regardless): app ready, quit requested/complete, session
    save/restore (with window counts), each window created (with a
    `reason` string threaded through every `createWindow()` call site —
    New Window, Open, template, restored-file, restored-untitled, startup,
    activate) and closed, and each Open/Save outcome (including the
    close-with-unsaved-changes dialog's own Save/Don't Save/Cancel
    choice). `writeDocToPath()` and the `open-doc` handler wrap their
    `fs.writeFile`/`fs.readFile` calls in try/catch purely to log failures
    on the way through (`log.error(...)` then re-`throw`) — the error
    still propagates to the renderer exactly as before, this only adds
    observability.
  - A "Help" menu (new — the app previously had none) has "Open Log File"
    and "Reveal Log Folder", both just `shell.openPath`/
    `shell.showItemInFolder` on `log.transports.file.getFile().path`.
  - Verified headlessly: booted the app, read back
    `~/Library/Logs/Lecture Planner/main.log` and confirmed it contains
    the app-ready/window-created lines; fired a synthetic
    `process.emit('uncaughtException', ...)` and confirmed the process
    *didn't* crash and the error was logged; triggered a real uncaught
    exception inside a renderer via `executeJavaScript` and confirmed it
    reached the same log file through `window.__electronLog`; and drove a
    real Save through the actual `save-doc` IPC handler (mocked
    `dialog.showSaveDialog`) end-to-end to confirm the new try/catch
    logging wrapper didn't change its behavior. Rotation past 1MB was
    *not* independently reproduced (would mean generating over 1MB of log
    lines) — trusted as the library's own well-established default
    behavior rather than re-verified here. The Help menu's two click
    handlers were sanity-checked by confirming `getFile().path` resolves
    to the right path; actually clicking them to see Finder/the log opener
    launch needs a human, same reasoning as every other native-dialog-
    adjacent thing in this file.
- **Auto-export PDF alongside JSON** (`electron/main.js: exportPdf`/
  `writeDocToPath`): every real save (Cmd+S, the toolbar "Save..."
  dialog, and the close-with-unsaved-changes dialog's own "Save" button)
  also writes a PDF next to the JSON file (`pdfPathFor`: same folder,
  same base name minus whatever extension it had, `.pdf`). Uses
  `webContents.printToPDF({ pageSize: 'A4', printBackground: false })` —
  this renders using the page's existing `@media print` CSS (`styles.css`,
  the same rules the older, separate "Print / Export" toolbar button
  already relies on via `window.print()`), so the exported PDF matches
  what that button already produces; no new CSS was needed for this.
  `printBackground: false` means the indent-row tint colors and any other
  background styling are omitted from the PDF (plain black-and-white),
  unlike what you'd see live on screen — a deliberate choice, not an
  oversight, if this ever looks surprising later.
  - **Not** triggered by the quit-time session-restoration resave in
    `saveAllOpenWindowsAndWriteSession()` — that function writes files
    directly, bypassing `writeDocToPath` entirely, so it's excluded with
    zero extra code (worth remembering if that function ever gets
    refactored to go through `writeDocToPath` instead — it would then
    start exporting PDFs too, unless explicitly guarded against).
    Every other save path *does* export a PDF — there's no longer a
    per-call-site opt-out (`writeDocToPath` originally had a 4th
    `exportPdfAfterSave` param the close-prompt set to `false`; removed
    once that path was asked to export too, since every remaining caller
    wanted the default).
  - **Fire-and-forget by design, except when the window is about to die**:
    `writeDocToPath` does not `await exportPdf()` — it stashes the promise
    on `meta.pendingPdfExport` instead. The save's IPC response (and the
    renderer's "Saved ✓") returns immediately for Cmd+S/toolbar Save,
    and the PDF write happens moments later in the background, so neither
    gains the latency of a full-page PDF render. **The close-with-
    unsaved-changes "Save" path is the one exception**: it `await
    meta.pendingPdfExport` before calling `win.destroy()`. Found the hard
    way — the first version of "close-prompt Save should also export"
    didn't await it, and `win.destroy()` running immediately after
    `writeDocToPath` returned tore down the webContents while
    `printToPDF()` was still mid-render, which fails with a generic
    "Printing failed" (not a permissions/disk error — a *destroyed-
    target* error, easy to misdiagnose as something else). Blocking here
    costs nothing perceptually, since the window is closing anyway and
    there's no "Saved ✓" flash to protect the instantness of.
    `exportPdf` never rejects (it catches its own errors internally), so
    leaving `meta.pendingPdfExport` un-awaited for the other two callers
    is never an unhandled-rejection risk.
  - Completion (success or failure, for the two paths that don't await
    it) is reported back asynchronously via a dedicated
    `'pdf-export-done'` IPC event (`preload.js: onPdfExportDone`) sent
    from `exportPdf` itself, arriving *after* the save's own response —
    this is why it needs its own channel rather than reusing
    `save-doc`/`quick-save`'s return value.
  - **Two-stage visible feedback** (`app.js: flashSaveStatus`): the
    toolbar Save button flashes "Saved ✓" immediately on the save
    response, then upgrades in place to "Saved + PDF ✓" if/when
    `pdf-export-done` arrives with `success: true` — reconciles "instant
    save feedback" with "visible PDF confirmation" without blocking one on
    the other. Cmd+S (`quickSaveViaElectron`) was extended to flash this
    too, even though it previously had no text feedback at all — Cmd+S is
    the more common save path, and there'd otherwise be nothing on screen
    for the "Saved + PDF ✓" upgrade to ever land on.
  - **Failure is surfaced directly**, unlike JSON save failures (which
    just propagate to the renderer as a rejected promise): since
    `exportPdf` runs after `writeDocToPath` has already returned, a
    failure can't ride along on that already-sent response, so it calls
    `dialog.showErrorBox(...)` itself and also still sends
    `'pdf-export-done'` with `success: false` (the renderer does nothing
    with that beyond *not* flashing "PDF ✓" — the dialog is the actual
    notification, per how this was scoped).
  - Verified headlessly: a real Save through the actual `save-doc` IPC
    handler produces a valid PDF (correct path, `%PDF-` header) and
    delivers `pdf-export-done: {success:true}` to the renderer, which
    correctly upgrades the button text to "Saved + PDF ✓"; a simulated
    `printToPDF` failure was confirmed to still let the JSON save
    succeed, call `dialog.showErrorBox` with a clear message, and deliver
    `pdf-export-done: {success:false}`; the close-with-unsaved-changes
    "Save" path was confirmed to produce a PDF with no error dialog, and
    the log line order confirmed the PDF finishes *before* the window
    closes. Also opened a generated PDF directly (not just its header/
    size) — single A4 page, table/checklist layout correctly styled,
    toolbar/drag-handle/doc-settings chrome correctly hidden — confirming
    `@media print` really does apply to `printToPDF` output, the same as
    `window.print()`.
  - **Lesson**: the close-prompt-export-fails-silently-until-awaited bug
    above was first "verified" by code review only (the diff that added
    it looked obviously correct — a boolean flip and a removed parameter)
    rather than re-run headlessly, because a real `npm run electron`
    session happened to be open on this machine at the time and a
    concurrent headless test hung instead of failing cleanly (see the
    "Working conventions" note on this below). Code review missed it
    because the bug isn't visible in the diff itself — it's an execution-
    order interaction between an existing fire-and-forget async call and
    a *newly added* caller that immediately destroys the window, which
    only shows up by actually running the path. It was the user's own
    real-app testing that caught it. Don't let "the diff looks small and
    safe" substitute for actually running a changed code path when a
    headless run is possible.
- **QR code, bottom-left corner** (`public/vendor/qrcode.js` +
  `app.js: updateQrCode()`): encodes `"<Course> - <Lecture>"` (from the
  title row's `title.courseName`/`title.lectureNumber`, literal even if
  one side is blank) into a 20mm×20mm QR code positioned 10mm from
  `.page`'s own left/bottom edges (`.qr-corner`, an absolute overlay
  anchored to `.page`'s now-`position:relative`, same technique as
  `.row-handle`). Hidden entirely (`#qr-corner[hidden]`) until at least
  one of Course/Lecture is non-blank.
  - Vendored `davidshimjs/qrcodejs` (MIT, plain JS, no deps) rather than
    Nayuki's qrcodegen or paulmillr/qr — both of those ship TypeScript
    source only with no committed plain-JS build artifact, so vendoring
    either would mean compiling it ourselves instead of pulling the real
    upstream artifact, unlike the existing `Sortable.min.js` precedent.
    Loaded via `useSVG: true`, so it renders a real `<svg>` (viewBox +
    `<use>` tiles) rather than a rasterized canvas/PNG — matches this
    app's "same DOM/CSS drives screen, browser print, and Electron's
    `printToPDF`" approach (see `pagefit.js` below), so the QR stays
    crisp at any print scale.
  - **Screen shows a placeholder, not the real QR**: `.qr-code` (where
    the library draws) is always kept in the DOM and current — via
    `updateQrCode()`, on doc load/template apply and (debounced — see
    below) on Course/Lecture edits, through the same `bindTitleFields()`
    hook that already syncs those inputs into `state` — but it's
    CSS-hidden on screen in favor of a static dashed-box
    `.qr-placeholder`; the two swap under `@media print`. This is
    deliberate, not a shortcut: Electron's `printToPDF` doesn't fire
    `beforeprint`/`afterprint` the way a real print dialog does, so
    there's no reliable JS moment to regenerate the QR "right before
    printing" — keeping it always-correct-but-hidden in the DOM and
    swapping purely via CSS sidesteps that entirely.
  - **`updateQrCode()` is debounced from `oninput`, same problem and same
    fix as `pagefit.js`'s `fitToPage()` below**: rebuilding the QR redraws
    its whole SVG from scratch — hundreds to low thousands of `<use>`
    elements for a realistic Course/Lecture string (measured: ~300 nodes/
    ~1-3ms for a short string, up to ~2400 nodes/~10ms for a long one on
    a fast dev machine, worse on slower hardware) — so calling it
    straight from every keystroke was real, synchronous per-keystroke
    work, same class of bug as the page-fit one. This was *missed* in
    that earlier fix because it only showed up while editing Course/
    Lecture specifically (the only fields wired to `updateQrCode()`), not
    while editing Topic/Notes/chips (the fields that fix addressed) — a
    reminder that "typing is slow" needs checking *each* keystroke-driven
    call site, not just the first one found. `scheduleQrUpdate()`/
    `flushQrUpdate()` mirror `schedulePageFitUpdate()`/
    `flushPageFitUpdate()` exactly (500ms debounce; `flushPendingUpdates()`
    now calls both together at every site that needs either — window
    blur, Print, and all 3 Electron save entry points — since a save/
    print must never use a QR left over from mid-debounce, same reasoning
    as the page-fit scale vars). `state.title.courseName`/`lectureNumber`
    themselves are still updated synchronously on every keystroke
    (`bindTitleFields()`'s `oninput`) — only the QR's *rendering* is
    debounced, so a saved `.json` is never affected, only the QR image in
    an export taken mid-debounce (handled by the flush above). Verified
    in-browser: 10 rapid keystrokes into Lecture # produced zero SVG
    rebuilds until 500ms after the last one (confirmed via a
    `MutationObserver` on `#qr-code`), and dispatching a `blur` mid-
    debounce resolved it immediately instead (confirmed via
    `setTimeout`/`clearTimeout` instrumentation, same technique as the
    page-fit fix).
  - **`.qr-corner` is `position:fixed` in print, `position:absolute` on
    screen** — found by actually rendering a PDF (`Page.printToPDF`, the
    same primitive Electron's `printToPDF` wraps) rather than trusting a
    code-reviewed diff: `@media print` resets `.page { min-height: 0 }`
    (a pre-existing rule, so the on-screen "floating paper" box doesn't
    force blank print pages), so whenever a doc's content doesn't fill a
    full A4 sheet, `.page`'s own box shrinks to fit that content — and a
    `position:absolute` `.qr-corner` anchors to *that* shrunk box's
    bottom edge, not the physical page's, so the QR visibly drifted up
    to wherever the content happened to end. `position:fixed` anchors to
    the actual printed page box instead (the standard print-CSS trick for
    headers/footers), independent of how tall `.page`'s content is.
    Screen keeps `position:absolute`, since `.page` always has its full
    297mm `min-height` there (anchoring to it is already correct) and
    `position:fixed` on screen would instead stick the placeholder to the
    *browser window*, not the scrolling page.
  - **No reserved space for the `after-left` checklist column**: an
    earlier version indented that whole column with `padding-left` so it
    could never reach under the QR's footprint. Explicitly rejected —
    the requirement is that column's chips stay flush-left with the
    table, matching the other 3 checklist slots, even though that means
    the QR can end up overlapping the last chip(s) if that column runs
    long enough to reach the bottom-left corner. `.qr-corner` is a plain
    overlay (like `.row-handle`) precisely so it never affects that
    column's own layout either way.
  - Verified with real `Page.printToPDF` renders (via a scratch CDP
    script against the same system Chrome build Electron embeds, not
    just visual inspection) both before and after the `position:fixed`
    fix — confirmed the QR drifting bug first, then confirmed it's fixed
    to the true page corner afterward, and confirmed the checklist chips
    now sit flush-left with no reserved gap. Not yet re-verified via an
    actual `npm run electron` run — no `main.js` changes were needed
    here (same DOM/CSS path the existing PDF-export feature already
    proved works through Electron), so this should carry over the same
    way, but is still worth a quick manual check next time Electron is
    open.
- **Cogwheel settings overlay** (`app.js`, `⚙` toolbar button immediately
  before the `?` shortcuts button; toggled the same way — own button, no
  outside-click-to-close): per-document display settings, stored on
  `state.settings` (`state.js: DEFAULT_SETTINGS`/`ensureSettings()` — same
  "fill in a field an older doc doesn't have" pattern as
  `syncIdCounterAfterLoad`, called from every load path so an old document
  without `settings` keeps its exact previous appearance). Five controls:
  - Chip / Table header / Table body font size — three separate number
    spinners (6–24px, step 0.5), replacing what used to be hardcoded
    `11.5px`/`11.5px`/`12.5px` in `styles.css`. Each is its own CSS custom
    property (`--chip-font-size`/`--table-header-font-size`/
    `--table-body-font-size`, defaulted on `.page`), multiplied together
    with — not merged into — the existing `--checklist-scale`/
    `--table-scale` auto-shrink vars from `pagefit.js`, which resets those
    two on every recompute; sharing one variable would've silently
    clobbered a user's chosen size on the very next keystroke.
  - QR code — Show (today's existing auto-behavior: visible whenever
    Course/Lecture has content) / Hide (force off regardless of content).
  - Fit — "Fit on one page" (existing auto-shrink-then-accept-overflow
    behavior, unchanged) / "Allow multiple pages": `pagefit.js:
    fitToPage(pageEl, fitMode)` skips the shrink-step loop entirely in
    this mode (text always renders at the chosen font size) and instead
    reports a computed `pageCount`, which the toolbar's status label
    shows ("Spans N pages") in place of a shrink/overflow verdict.
    `.page.multi-page-fit .qr-corner { position: absolute }` (`styles.css`
    `@media print`) overrides the single-page fix's `position: fixed`
    back to `absolute` specifically in this mode: `.page`'s height now
    correctly represents the whole multi-sheet document (nothing shrinks
    it to fit one page), so anchoring to `.page`'s own bottom edge lands
    on the true last page's bottom instead of repeating on every page.
    `.plan-table thead { display: table-header-group }` repeats the
    column header row on every printed page past the first (already the
    UA default for `<thead>`; stated explicitly so it can't be silently
    lost), and `.plan-table tr.row { break-inside: avoid }` keeps one
    row's content from being cut across a page boundary.
  - **`<tfoot>`'s own UA default display is also `table-footer-group`** —
    a real multi-page `Page.printToPDF` test (same scratch-CDP technique
    as the QR corner fix above) caught this repeating the one-off summary
    row on *every* page, not just the last — wrong, since it's a
    document grand-total, not a per-page footer. Fixed with
    `.plan-table tfoot { display: table-row-group }` (the same
    non-repeating behavior `<tbody>` already has) and re-verified: the
    summary row and the checklists that follow it now render exactly
    once, on the actual last page. This was only found by rendering a
    real paginated PDF and inspecting each page's image — a hypothesis
    about `<thead>`'s repeat behavior doesn't by itself say anything
    about `<tfoot>`'s, and a computed-style check alone (no real
    pagination) wouldn't have shown the repeat either.
  - **Row height follows the table font size** (2026-10-02): table cell
    vertical padding, the Clock/Min input padding, the summary row's top
    padding, `.editable-cell` min-height and its `ul` margins are all in
    `em` (of the cell's own font size, which already includes
    `--table-scale`), not px — calibrated (0.32em body, 0.35em header,
    1.44em min-height) so the default 12.5px/11.5px sizes render exactly
    as before (row = 28px) while e.g. 8px → ~18px and 20px → ~43px rows
    (before: 27.5/36.5, because of the fixed 18px floor). Existing
    documents change appearance only when their font size isn't the
    default. Auto-shrink keeps working the same way (it scales font, and
    padding now follows).
  - Deliberately **not** captured by "Save as template" — the request was
    for per-document storage only, and template capture already has a
    precedent (`actual` cleared) for not carrying everything forward; a
    template-created doc gets fresh `DEFAULT_SETTINGS`. Worth revisiting
    if a saved template's own density/QR preference turns out to matter.
  - Verified against a real `Page.printToPDF` render: the default (short)
    document still prints as exactly 1 page with the QR pinned to the
    true physical page corner (regression-checked, unchanged single-page
    behavior); a 75-row document at max font size with "Allow multiple
    pages" printed as exactly 3 pages (matching the on-screen `pageCount`
    estimate exactly), header repeating on pages 2–3, summary row and QR
    appearing exactly once on page 3, no row visibly split across a page
    boundary.
- No test framework yet (no automated tests exist — verification so far
  has been manual: browser-tool-driven in a real browser for the web UI,
  plus headless Electron integration tests (`BrowserWindow` with
  `show:false`, driven via `executeJavaScript`) that create multiple
  windows and check independent docs / shared templates / the row
  clipboard / per-window autosave keys / the native dirty flag. `main.js`
  exports `{ createWindow, windows }` *solely* for this kind of test to
  have a seam to drive multi-window behavior from outside the module —
  nothing else should import it. The native save/open **dialogs**
  themselves (and the close/quit save-prompt dialog) still need a human
  to click through at least once — dialog *content* can't be driven by
  the available automation tools, only the logic that leads up to them.

## Frontend architecture (`public/js/`)
- `state.js` — the data model (rows, indent, clock computation, template
  fields) and pure operations on it (indent/outdent, add/delete, reorder,
  clock recompute). No DOM code. Exports `CURRENT_FORMAT_VERSION` — every
  document (a fresh one from `createDocFromTemplate`, a saved `.json`
  file, and each localStorage autosave) carries a top-level
  `formatVersion` field. There's no migration logic yet (nothing has ever
  needed one — this is the only version that's existed), but
  `app.js: resetDocState()` is the one choke-point every loaded/created
  doc passes through before use, and is where a future migration step
  would go, right before it stamps the doc with the current version.
  Opening a file whose `formatVersion` is *higher* than
  `CURRENT_FORMAT_VERSION` (saved by a newer app) shows a warning but
  still loads it as-is.
- `render.js` — rebuilds the table DOM from `state`. Called on structural
  changes (add/delete/reorder/indent/duration/ICAP). Text edits in
  contenteditable cells do NOT trigger a full re-render (would steal focus/
  cursor position) — they just patch `state` directly and autosave. The
  summary footer's "left"/"over" figure is inlined into the same cell as
  "Out of N min" (e.g. "Out of 90 min (52 min left)" / "(5 min over time)")
  — there's no separate delta cell anymore.
- `icap.js` — the ICAP multi-select popover (max 2 of I/C/A/P, or `off`).
- `richtext.js` — **keyboard-only**, no floating toolbar UI (removed —
  see "Table field keyboard behavior" below): a `keydown` listener
  attached to each contenteditable cell maps Cmd+B/I/U/L to
  `execCommand('bold'/'italic'/'underline'/'insertUnorderedList')`.
  `execCommand` already fires a native `input` event on the cell, so no
  separate change-notification plumbing is needed — the cell's own
  `input` listener (see `render.js`) picks it up like any other edit.
  Paste into those cells is filtered (`sanitizePastedHtml`): only bold/
  italic/underline/`<a href>` (http, https, mailto) survive, block elements
  become `<br>`, no-text pastes are dropped. Chip text pastes as plain text.
- `checklist.js` — renders the 4 checklist slots (before-left/right,
  after-left/right — the old separate bottom-right horizontal row was
  folded into after-left). Chips carry **no automatic checkbox glyph** —
  the user types "❏ " (or whatever) directly into the chip's editable text,
  like everything else; a chip is `{id, kind, text}` where `kind` is
  `'item'` (editable text), `'spacer'` (a blank forced line-break, for
  vertical grouping, no visible marker), `'divider'` (a full-width
  `<hr>`-style rule), or `'flex-space'` (see below) — `spacer`/`divider`
  get a `flex-basis:100%` to force their own line in the wrapping chip
  row; `flex-space` does not. "+ add" opens a 4-item menu: "Chip" (a
  blank editable text chip, focused immediately), "(blank line)" (a
  spacer), "------" (a divider), "(flexible space)" (a flex-space chip)
  — no chip *library*/picker concept anymore. Each chip has its own
  small `.chip-handle` drag grip (SortableJS needs a dedicated handle
  here, not the whole pill — the pill's text is itself contenteditable,
  so a plain click needs to place a cursor, not start a drag).
  - **`'flex-space'`** chips (`styles.css: .chip-flexspace`) use
    `flex: 1 1 0` instead of `flex-basis: 100%` — they grow to fill
    whatever room is left on whichever wrapped line they land on,
    pushing later chips on *that* line flush to the right edge, like
    macOS Finder toolbar's flexible space adapted to a line that can
    wrap (a real Finder toolbar never does). Several on one line split
    the remainder evenly for free — ordinary flexbox behavior, no extra
    code needed. Round-trips through templates for free too:
    `templates.js` already copies every chip's `{kind, text}`
    generically, with no kind whitelist to extend.
- `templates.js` — a template's default chips are stored as `{kind, text}`
  objects (not bare strings) so a divider/spacer chip round-trips through
  save-as-template correctly, not just plain text items. A template also
  stores `targetMode` (`'duration'` or `'end'`) + both possible values
  (`targetDurationMin`, `targetEndTime`), so a template saved in "End" mode
  reapplies in "End" mode. It also stores `courseName` (so applying a
  template prefills the Course field — Lecture #/Topic stay blank) and
  `defaultRows` (the table's own rows as they stood when saved, replayed
  through `createRow(...)` — fresh ids, `actual` cleared since that's
  per-delivered-lecture data, not reusable planning content — instead of
  the old hardcoded 15-blank-rows-plus-BREAK layout; a template saved
  before this existed, or with `defaultRows: null`/empty, still falls back
  to that old layout, keyed off `breakClock`).
  - **Storage is not localStorage-only anymore.** `loadTemplates`/
    `saveTemplates` are `async`: under Electron they go through
    `window.electronAPI.loadTemplates`/`saveTemplates` (IPC to
    `electron/main.js`'s `templateStore`, an `electron-store` instance
    persisting to `<userData>/templates.json` — a real file, survives
    quitting and rebuilding the app); in plain-browser dev mode (`npm
    start`, no `window.electronAPI`) they still use `localStorage`
    directly, since there's no main process/userData there and
    cross-launch persistence was never the point of that mode. See the
    "Multi-window Electron" section above for *why* localStorage alone
    wasn't enough (the window's origin/port used to change on every
    launch). Every caller in `app.js` (`applyTemplateById`,
    `renderTemplateList`, the delete-btn and save-template-btn handlers)
    `await`s both.
  - `nextTemplateId()`'s counter is resynced against the loaded library
    inside `loadTemplates()` itself (`syncTemplateIdCounterAfterLoad`,
    same pattern as `state.js: syncIdCounterAfterLoad` / `checklist.js:
    syncChipIdCounterAfterLoad`) — without this, the counter restarting at
    1 on every page load could mint an id that collides with one saved in
    an earlier session (confirmed this had already happened to real data
    during development: two templates saved in separate sessions both
    landed on `t1`). The save-template-btn handler loads (and thereby
    syncs the counter) *before* calling `createTemplateFrom` — creating
    the new template's id first and only loading afterward would let the
    new id itself collide with whatever the sync was about to repair.
  - **Drag-to-reorder** (`app.js: renderTemplateList`): a flat Sortable
    instance on the template list, same pattern as table rows/chips —
    a small `.template-handle` (⠿) grip per row rather than the whole
    row, so the row's own Apply/Delete buttons keep taking plain clicks.
    Since `renderTemplateList` already rebuilds the list's DOM from
    scratch on every call, the Sortable instance is destroyed and
    recreated every render too (module-level `templateSortableInstance`,
    same as the table's `sortableInstance`). `onEnd` reorders the
    already-loaded `templates` array to match the post-drop DOM order
    (by `data-id`) and saves it directly — no re-render needed, since
    the array is only ever looked up by id elsewhere in this function
    (delete-btn, use-btn), never by position.
- `pagefit.js` — measures the `.page` element's real rendered height against
  the CSS-spec A4 height (297mm, via the fixed 96/25.4 px-per-mm ratio) and
  drives live auto-shrink: checklist text shrinks first, then table text,
  down to a readable floor, before accepting overflow. This is what makes
  "does it fit one page" a measured fact, not a guess — it works the same
  whether the eventual print path is browser print-to-PDF or Electron's
  `printToPDF`, since both render the same DOM/CSS.
  - **`fitToPage()` is expensive and must not run on every keystroke**: it
    forces a synchronous layout reflow (`getBoundingClientRect()`) per
    shrink step, up to 11 of them when content overflows one page — which
    is this app's normal, near-the-page-boundary editing state, not an
    edge case, since the whole point is packing content to fit. Measured
    directly: ~0.01ms/call when content already fits at 100%, but
    ~10–30ms/call (worst case, small test doc — scales up with a bigger
    real document) when the full shrink loop runs. `app.js` calls it two
    ways accordingly: `fullRender()` (structural changes — add/delete/
    indent/etc.) calls `updatePageFit()` directly by default, since
    those are already one discrete call per action; `onTopicInput`/
    `onNotesInput`/`onChipTextInput` (per-keystroke text edits) instead
    call `schedulePageFitUpdate()`, which debounces 500ms after the last
    keystroke. `autosave()` stays un-debounced in both cases — measured
    as sub-millisecond (`JSON.stringify`+`localStorage.setItem`) even
    before this fix, so it was never the actual cause of typing feeling
    slow, and it only ever writes a `localStorage` crash-recovery
    backup — an explicit Save always reads live `state` directly, never
    that copy, so debouncing/not-debouncing it can't affect real-document
    correctness either way.
  - **Pure reordering (`fullRender({ deferPageFit: true })`) also routes
    through `schedulePageFitUpdate()` instead of calling `updatePageFit()`
    synchronously** — the table-row drag handler (`setupSortable()`'s
    `onEnd`) and the Cmd+Ctrl+Up/Down nudge (`shiftSelectionByOne`) both
    pass this. Reordering existing rows can only ever shrink the page or
    leave it the same height, never grow it: `normalizeIndents()` (called
    by both reorder paths) only ever clamps a row's indent *down*, never
    up, and less indent means *more* width for the topic text to wrap
    into, never less — so a reorder can't be the thing that pushes a
    doc from fitting to overflowing. Deferred rather than skipped
    outright, so the status label still self-corrects (debounced, off
    the drag/keypress's own critical path) rather than staying stale
    indefinitely if this proof ever stops holding for some future change
    to `normalizeIndents()`. Verified in-browser: nudging a row with
    Cmd+Ctrl+Up/Down produced zero page-fit rebuilds immediately (only a
    scheduled 500ms timer, confirmed via the same `setTimeout` instrumentation
    as the other debounce fixes), then exactly one after waiting.
  - **`flushPageFitUpdate()` resolves a pending debounced recompute
    immediately** — needed wherever the live `--checklist-scale`/
    `--table-scale` CSS custom properties (not just the on-screen status
    label) must be current *right now*, not just eventually: both
    `window.print()` and Electron's `printToPDF` render whatever those
    vars currently say, so a save/print/close-prompt immediately after
    typing must not use a stale scale from before the last few
    keystrokes. Called (via `flushPendingUpdates()`, which also flushes
    the QR debounce below — every site that needs one needs the other)
    from: `window`'s `blur` event, the "Print / Export" toolbar action,
    and all 3 Electron save entry points (`saveJsonViaElectron`,
    `quickSaveViaElectron`, and `onRequestDocJson` — the close/quit
    save-prompt's "Save" path, which goes on to `printToPDF` this
    window). Verified in-browser (not the Electron-specific save paths,
    which need `npm run electron` — same reasoning as everywhere else in
    this file) by instrumenting `setTimeout`/`clearTimeout`: typing
    schedules a 500ms timer, and it's confirmed cleared (not left to fire
    naturally) the instant the Print action runs.
- `app.js` — wires everything together: state loading/autosave (localStorage,
  per-window key — see the multi-window section below), undo/redo history
  (in-memory array of JSON snapshots), toolbar actions, SortableJS setup.

## Migrating legacy Pages lecture plans (`from-pages-files/`)
- `pages-to-plan-json input.pages output.json` (Node, executable, no npm
  deps) converts an old hand-authored Apple Pages lecture plan into this
  app's own JSON document format. Self-contained in `from-pages-files/`;
  nothing here is imported by the app itself.
- `.pages` is Apple's iWork zip/Protobuf format with no public spec and no
  maintained JS parser — reverse-engineering it was rejected in favor of
  driving the real Pages.app via AppleScript and reading its own
  *formatted* display text for each cell (`formatted value of cell ...`,
  e.g. `"10m"`, `"Out of 105 min"`, `"16:15"` — not the raw underlying
  value, whose units are inconsistent between a duration cell and a plain
  number). This only runs on a Mac with Pages installed, unlike the rest
  of this repo.
- **Two AppleScript quirks worth remembering for any future automation of
  Pages in this repo — both silent hangs, neither raises a catchable
  error:**
  1. Sending Pages *any* Apple Event while the display is asleep can block
     indefinitely (creating/updating a window apparently needs an active
     display). `pages-to-plan-json` holds the display awake for the whole
     run with `caffeinate -d -u`, with a short warm-up sleep after
     starting it — racing an in-progress wake still hangs.
  2. `open` sent *to Pages* as an Apple Event (`tell application "Pages" to
     open POSIX file ...`) hung unpredictably on some real sample
     documents even with Pages already running and the display held
     awake — reproduced repeatedly on one file, never on another,
     structurally identical zip/Protobuf archives, no dialog visible (this
     session's automation client has no Accessibility/System-Events
     permission to inspect one if it existed). Launching the file via the
     OS's own `open -a Pages <path>` instead (what double-clicking it in
     Finder does) was reliable in every trial. So `pages-to-plan-json`
     never sends Pages an `open` command at all: it shells out to `open -a
     Pages`, polls `is-doc-open.applescript` (matches by document name)
     until Pages reports the document open, then runs
     `extract-pages-table.applescript` — which only ever reads/closes an
     *already-open* document — against it.
- Table columns are matched by **header name** (`Clock`/`Min`/`Topic`/
  `ICAP`/`Actual`/`Notes`), not fixed position, so a document missing the
  ICAP column (optional per the source spec) doesn't break — only
  `Clock`/`Min`/`Topic`/`Notes` are required. `Clock` and `Actual` are
  read only to find the start time (first data row) and target duration
  (last row); per-row they're skipped entirely, same as the app itself
  (`Clock` is recomputed by `state.js: recomputeClocks` the moment the
  file is opened, and `Actual` was out of scope for the migration).
- Row semantics inferred from the source text, since the source table has
  no dedicated columns for them: a row is `type:'break'` if its Topic
  text contains "BREAK" (case-insensitive) anywhere, matching how these
  plans were actually authored (e.g. `"~17:00 BREAK (up to 10 min)"`); a
  Topic starting with a literal "• " bullet becomes `indent:1` with the
  bullet stripped; rows with both Min and Topic blank (leftover unfilled
  template rows) are kept as-is, not dropped.
- The document title (course/lecture/topic) isn't table row 1 — that's
  just the column headers. It's the first line of a separate text frame
  on the page (`paragraph 1 of (body text of document)`), formatted
  `"<course> - Lecture <n> - <topic>"` (the separator before `<topic>` is
  sometimes " - ", sometimes just a space, e.g. `"Lecture 01.2 Research
  contributions"` — both accepted). A line that doesn't match this
  pattern at all falls back to putting the whole line in `topic` with a
  warning printed, rather than aborting the whole file. Any other content
  in that text frame (checklist items, kit lists) is out of scope and
  ignored, along with the checklists in the app's own document model
  (`checklists` is emitted empty) — this tool only migrates the table and
  the title line, per the original spec.
- Verified against all 4 real sample files in `from-pages-files/input/`:
  each one's output was independently re-validated by importing this
  app's actual `state.js` (`recomputeClocks`/`normalizeIndents`/
  `syncIdCounterAfterLoad`) in a throwaway Node script and running it
  against the produced JSON — confirmed unique row ids, valid indents,
  and (for the one file whose source table's own footer row was
  cross-checked by hand) a recomputed summary that matches the source
  document's own footer exactly (`106m` total / `-1m left` against a
  105-minute target, both sides agreeing). Not yet verified by opening an
  output file in the actual app UI (Electron's native Open dialog can't
  be driven by the available automation, same as everywhere else this
  file notes that limitation) — worth a quick manual check next time
  Electron is open.

## Web-only build (`docs/`)
- `npm run build:web` (`scripts/build-web.js`) regenerates `docs/` from
  `public/`: full copy + `web/web-shim.js` + three `index.html` patches (drop
  the Templates button, replace the "Document (desktop app)" shortcuts block,
  inject the shim before the vendor scripts). `docs/` is committed (GitHub
  Pages folder) but derived — **edit `public/` or `web/`, then rebuild and
  commit `docs/` with the change.** The script throws if a patch pattern no
  longer matches `public/index.html`, so index.html edits can't silently
  break the build.
- Code sharing works because `web/web-shim.js` implements the same
  `window.electronAPI` surface as `electron/preload.js` in the browser, so
  `app.js` is shared unmodified apart from one hook (`electronAPI.webNewTab`
  in the `new-doc` toolbar case). Shim behavior: Save/Save... via
  `showSaveFilePicker` (Cmd+S silently overwrites the last saved/opened
  handle), Open via `showOpenFilePicker` (confirm-if-dirty runs *after* the
  picker so user activation isn't lost), download / `<input type=file>`
  fallback without FS Access; Cmd+S / Cmd+O intercepted; `beforeunload`
  warning while dirty; "New" opens `?winId=<uuid>` in a new tab (own
  autosave slot => blank default doc; those slots are never cleaned up).
  Save results carry no `filePath`, deliberately, so the autosave key stays
  the window's own slot and reload restores it (an Electron-style
  path-keyed slot would never be looked up on reload).
- **Default document**: `web/default-doc.lecplan` (a normal saved doc) is what a
  fresh web tab starts with instead of the builtin template. It lives in
  `web/`, not `docs/`, because the build wipes `docs/`. The build emits it as
  `docs/default-doc.js` (`window.LP_DEFAULT_DOC`, a classic script injected
  before the shim) so `app.js: loadInitialState` can read it synchronously;
  the autosave slot still wins if present. Desktop is unaffected (global
  undefined there).
- Removed vs desktop: multi-window/cascade/Open Recent/session restore,
  template library (modal stays hidden in the DOM because `app.js` binds it
  at load), auto-PDF on save, log file, native menu. Row clipboard still
  works across tabs (same-origin localStorage).
- Verified in a browser against a local static server (load, Save/Open with
  stubbed FS handles, Cmd+S). Not verified: real Chromium file pickers,
  Safari/Firefox fallbacks, Cmd+N-style new-tab popup behavior.

## Working conventions
- Summarize work as you go in `work-log.md` (chronological, most recent
  entries at the bottom, one entry per work session/feature).
- Toolchain: Node v26.9.0 + npm, installed via Homebrew (`brew install
  node`) — this machine had neither Node nor Homebrew's node formula
  pre-installed, so Homebrew **built Node from source** (no bottle
  available for this OS), which took a long time (order of an hour). It's
  installed now; a future `brew install`/`upgrade` on this machine may hit
  the same slow path if a bottle still isn't available.
- Dev preview: `npm start` runs the real Express server on port 3400. (An
  earlier session, before Node finished installing, used a plain
  `python3 -m http.server` against `public/` as a stand-in — no longer
  needed, but worth remembering as a fallback if Node ever needs
  reinstalling.)
- Print/page-fit correctness is verified by directly measuring DOM height
  in the browser (see `pagefit.js`), not by eyeballing a print preview.
- **Anything whose correctness depends on print-time layout** (not just
  which CSS rules apply, but how the page actually gets sized/paginated
  — e.g. the QR corner's `position:fixed` fix, see work-log 2026-09-21)
  needs a real print render to verify, not a `<style>` block manually
  injected into the live DOM copying the `@media print` rules — that
  trick (used earlier for this same QR feature, and it missed the bug)
  only reproduces which *rules* apply, not effects like `.page`'s
  `min-height: 0` actually collapsing its box to content height, which
  only happens under real print/printToPDF pagination. This machine has
  no npm-installed headless-browser tooling (no puppeteer/playwright/ws),
  but does have the system Chrome + Node's built-in `WebSocket`/`fetch` —
  enough to drive `Page.printToPDF` over the DevTools protocol directly
  with a throwaway script and no new dependencies, which is exactly the
  primitive Electron's own `printToPDF` wraps.
- Electron and its native dialogs can't be driven by the available browser-
  automation tools — verify those manually (`npm run electron`, then try
  Save/Open) rather than assuming they work from headless checks alone.
- **Don't run a headless `require('electron/main.js')` test while a real
  `npm run electron` session is open** (check `ps aux` for one first if
  unsure) — both resolve `app.getPath('userData')`/`app.getPath('logs')`
  to the identical path (same app name, `Lecture Planner`), so they
  contend over the same session.json/log file/userData-directory lock.
  Observed directly: a headless test launched while a real session was
  running just hung indefinitely (almost certainly Chromium's userData
  singleton lock) rather than erroring cleanly or corrupting anything —
  it had to be killed by PID. If a headless check is needed while a real
  session might be open, ask first or verify by code review instead.
  - **This risk isn't limited to a currently-*running* real session.**
    Merely `require`-ing `main.js` — even to test something unrelated —
    runs its normal startup sequence, which includes
    `restoreSessionIfAny()` *consuming* (reading, then deleting)
    whatever real `session.json` exists from the user's actual last quit,
    regardless of whether a real app instance is running right now. A
    headless test that then exits via `app.exit()` (bypassing the normal
    quit/save flow) never writes a new one back — the real "reopen these
    windows on next launch" data is silently gone, discovered the hard
    way in this file's own history (see work-log 2026-09-22, the window-
    position work) only when an earlier test's stale data leaked into a
    later one. **Always pass an isolated scratch directory via
    `app.setPath('userData', ...)` before requiring `main.js` in any
    headless test**, unless the test is specifically, deliberately
    exercising real session save/restore against real user data with
    the user's knowledge.
