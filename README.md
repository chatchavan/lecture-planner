# Lecture Planner

A desktop app (and local web app) for planning a lecture's timeline onto a
printable DIN A4 page: a time-boxed activity table, before/after checklists,
and templates for recurring course formats.

## Running it

```bash
npm start          # web version at http://localhost:3400 (for quick dev/testing)
npm run electron   # the real desktop app (multiple windows, native Save/Open, Print)
npm run build:app  # build a distributable Lecture Planner.app (universal: arm64 + x64)
ARCH=arm64 npm run build:app # build only for ARM
npm run dist       # build:app, then wrap it in a .dmg
```

The native File menu (New Window, Open, Save), Save/Open toolbar buttons,
and the cross-window row clipboard only work inside `npm run electron` — the
plain web version (`npm start`) is a lighter-weight way to iterate on the UI
and always uses localStorage for autosave instead. The template library also
persists differently depending on which you run: `npm run electron` stores
it in a real file under the OS's app-data folder (survives quitting and
rebuilding the app), while `npm start` stores it in the browser's
localStorage (cleared if you clear site data).

## Features

- **Table**: auto-computed clock times from a start time + each row's
  duration; indent rows up to 2 levels; ICAP tagging (I/C/A/P, max 2, or
  "off"); rich text (bold/italic/underline/bullets) in Topic/Notes; a BREAK
  row type; a fixed summary row showing time remaining (or over) vs. your
  target; full multi-row selection, drag-reorder, indent, and delete.
- **Checklists**: before/after two-column checklists plus chips you type
  freely (no forced checkbox glyph — write "❏ Water bottle" yourself, or
  anything else). Chips drag-reorder within and across all 4 checklist
  zones. Add a blank chip, a blank spacer line, a divider line, or a
  flexible-space chip (grows to fill the rest of its line, macOS
  Finder-toolbar style, pushing later chips on that line to the right
  edge).
- **Templates**: save the course name, start time, target duration (or a
  target *end* clock time instead), break time, default chips, and the
  table's own rows as a reusable template; start new documents from any
  saved template. In the real app, templates persist in a real file
  (survives quitting and rebuilding the app), not the browser's
  localStorage.
- **Page fit**: a live check measures the page against the real A4 height
  and auto-shrinks checklist text, then table text, so the printed output
  fits one page.
- **Multi-window**: each window is an independent document with its own
  undo history. New Window always opens fresh; Open and "New" reuse the
  current window only if it's untouched, otherwise they open a new one so
  your unsaved work is never silently discarded.
- **Session restoration**: quitting the app never asks to save — every
  open document is saved automatically (to its file if it has one,
  otherwise to an internal slot) and the same set of windows reopens next
  launch. Closing an individual window (without quitting) still asks
  Save/Don't Save/Cancel, since that's a deliberate "I'm done with this
  one" action.
- **Cross-window row clipboard**: copy whole rows (indent, duration, ICAP,
  rich text, and any children) in one window, paste them in another. A
  tab-separated copy also goes to the system clipboard for pasting into
  Excel, Notes, etc.
- **Save/Open**: `.lecplan` files (plain JSON under the hood, versioned via
  `formatVersion` so a future format change has something to detect and
  migrate from) — double-click one in Finder to open it in the app.
  Opening still accepts old `.json` files saved by earlier versions. Every
  Cmd+S or "Save..." also writes a matching PDF alongside the `.lecplan`
  file (same name, same folder) in the background, so you always have an
  up-to-date printable copy without a separate export step.
- **Diagnostic log**: a background log file for troubleshooting after the
  fact (app lifecycle, Open/Save, and any uncaught error), capped at
  ~2MB. Help menu → "Open Log File" / "Reveal Log Folder".

## Keyboard shortcuts

### Table rows

| Shortcut | Action |
|---|---|
| Click a row's Clock cell | Select that row |
| Shift+Click | Select a range |
| Cmd+Click | Add/remove a row from the selection |
| ↑ / ↓ | Move the selection (row selected, no text field focused) |
| Shift+↑ / ↓ | Extend the selection range |
| Tab / Shift+Tab | Indent / outdent the whole selection |
| Cmd+Ctrl+← / → | Indent / outdent the whole selection (also works while editing a field — see below) |
| Cmd+Ctrl+↑ / ↓ | Move exactly the selected row(s) up/down by one row — an unselected child is left behind, not dragged along |
| Cmd+Backspace (or Delete) | Delete the selected row(s) and their children (also works while editing a field — see below) |
| Cmd+Enter | Add a blank row below the selected row (also works while editing a field — see below) |
| Cmd+C | Copy the selected row(s) (works across windows) |
| Cmd+V | Paste rows after the selected row |
| Escape | Edit the (first) selected row's Topic; press again to return to whichever field you last Escaped out of, cursor restored |
| Drag the ⠿ handle | Reorder row(s) — dragging a parent brings its children |

### Editing Topic / Notes / Min / Actual

| Shortcut | Action |
|---|---|
| Enter | Insert a line break (Topic/Notes support multiple lines) |
| Shift+Enter | Jump to the same field on the next row, cursor at the start (Topic/Notes only) |
| Escape | Stop editing and select the row instead. Press Escape *again* right away (before doing anything else) to jump back into that exact field with the cursor where you left it |
| Cmd+B / Cmd+I / Cmd+U / Cmd+L | Bold / italic / underline / bullet-list the selected text (Topic/Notes only) — no toolbar, keyboard only |
| Cmd+Ctrl+← / → | Indent / outdent *this row*, without leaving the field |
| Cmd+Backspace (or Delete) | Delete *this row* (and its children), without leaving the field first — overrides any other row you'd previously clicked-selected |
| Cmd+Enter | Add a blank row right below *this row*, and jump into the same field on it |

### Checklist chips

| Action | How |
|---|---|
| Add a chip, a blank spacer line, a divider, or a flexible space | Click "+ add" |
| Reorder chips (within or across the 4 checklist areas) | Drag a chip's ⠿ handle |
| Remove a chip | Click its × |
| Edit a chip's text | Click into it and type |

### App (Electron only)

| Shortcut | Action |
|---|---|
| Cmd+N | New Window |
| Cmd+O | Open... |
| Cmd+S | Save (silent once the window has a file; otherwise shows a dialog) |
| Cmd+W | Close Window |
| Cmd+Q | Quit — saves everything automatically, no prompt |

Undo/Redo currently only have toolbar buttons, not a keyboard shortcut (Cmd+Z
only affects native text editing inside a focused field, not the app's own
undo history). Print/Export is also toolbar-only. The Help menu ("Open Log
File" / "Reveal Log Folder") has no shortcut either.

## Migrating old Pages lecture plans

If you have old lecture plans authored as Apple Pages documents (a title
line + a table with Clock/Min/Topic/ICAP/Notes columns), convert them to
this app's JSON format with:

```bash
from-pages-files/pages-to-plan-json path/to/plan.pages path/to/plan.lecplan
```

Requires Pages to be installed (it drives Pages via AppleScript to read
the table — see [CLAUDE.md](CLAUDE.md) for how and why). Only the table
and the title line (course/lecture/topic) are migrated; checklists aren't.

## Web version (`docs/`)

A browser-only build lives in `docs/` (committed, so it can be served from
GitHub Pages "deploy from folder"). It is **generated** — never edit it by
hand:

```bash
npm run build:web
```

It copies `public/` and adds `web/web-shim.js`. Differences from the desktop
app: no multi-window/Open Recent/session restore ("New" opens a new tab), no
template library, no auto-PDF on save (use Print → Save as PDF), and Save/Open
use the File System Access API in Chromium browsers (download + file picker
fallback in Safari/Firefox). New documents in the web version start from
[`web/default-doc.lecplan`](web/default-doc.lecplan) — open it in the app,
edit, save over it, then run `npm run build:web`. Details in [CLAUDE.md](CLAUDE.md).

## Project layout

See [CLAUDE.md](CLAUDE.md) for architecture notes, conventions, and the
reasoning behind some of the trickier implementation choices (multi-window,
the drag-and-drop model, page-fit measurement, etc.) — that file is the
primary reference for anyone (human or AI) making further changes here.

## License

MIT, see [LICENSE](LICENSE).
