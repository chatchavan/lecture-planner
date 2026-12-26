// Recently opened/saved .lecplan files: File > Open Recent and the Dock
// menu, plus macOS's own per-app recent list (app.addRecentDocument).
// Modeled on ../lecture-replay/src/main/recent.ts. Stored as
// <userData>/recent.json, most recent first. Only ever touched from user
// actions (Open, Save, Finder open) — never from session restore.
const { app } = require('electron');
const fsSync = require('fs');
const path = require('path');

const RECENT_LIMIT = 5;
const RECENT_EXTENSION = '.lecplan'; // legacy .json files are deliberately not tracked
const listeners = [];

const file = () => path.join(app.getPath('userData'), 'recent.json');

function read() {
  try {
    const j = JSON.parse(fsSync.readFileSync(file(), 'utf8'));
    return Array.isArray(j.recent) ? j.recent.filter((p) => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

function write(list) {
  try {
    fsSync.mkdirSync(path.dirname(file()), { recursive: true });
    fsSync.writeFileSync(file(), JSON.stringify({ recent: list }, null, 2));
  } catch { /* best effort */ }
  listeners.forEach((f) => f());
}

// Most recent first; entries whose file no longer exists are dropped.
function recentFiles() {
  const all = read();
  const existing = all.filter((p) => fsSync.existsSync(p));
  if (existing.length !== all.length) write(existing);
  return existing;
}

function addRecent(filePath) {
  if (path.extname(filePath).toLowerCase() !== RECENT_EXTENSION) return;
  write([filePath, ...read().filter((p) => p !== filePath)].slice(0, RECENT_LIMIT));
  try { app.addRecentDocument(filePath); } catch { /* not critical */ }
}

function clearRecent() {
  write([]);
  try { app.clearRecentDocuments(); } catch { /* not critical */ }
}

// Called whenever the list changes (to rebuild menus).
function onRecentChange(f) { listeners.push(f); }

module.exports = { RECENT_LIMIT, recentFiles, addRecent, clearRecent, onRecentChange };
