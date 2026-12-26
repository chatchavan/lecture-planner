#!/usr/bin/env node
// build-web.js — generate the static, browser-only build into docs/.
// docs/ is a derived copy of public/ (the single source of truth shared with
// the Electron app) plus web/web-shim.js and a few index.html patches.
// Never edit docs/ by hand; rerun `npm run build:web` (this script).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'docs');

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true, filter: (p) => path.basename(p) !== '.DS_Store' });
fs.copyFileSync(path.join(ROOT, 'web', 'web-shim.js'), path.join(OUT, 'web-shim.js'));

// New documents start from web/default-doc.lecplan (edit that file, then rebuild).
// Emitted as a classic script so app.js can read it synchronously at load.
const defaultDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'default-doc.lecplan'), 'utf8'));
fs.writeFileSync(path.join(OUT, 'default-doc.js'), `window.LP_DEFAULT_DOC = ${JSON.stringify(defaultDoc)};\n`);

const indexPath = path.join(OUT, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');

function patch(label, re, replacement) {
  if (!re.test(html)) throw new Error(`build-web: could not find "${label}" in public/index.html — update scripts/build-web.js`);
  html = html.replace(re, replacement);
}

// No template library in the web build.
patch('Templates button', /[ \t]*<button data-action="templates">Templates<\/button>\n/, '');
// (The hidden #template-modal stays in the DOM: app.js binds to it at load, and
// with the Templates/New-picker entry points gone it is unreachable.)
// Desktop-only shortcuts section.
patch('desktop shortcuts', /<h4>Document \(desktop app\)<\/h4>\s*<ul>[\s\S]*?<\/ul>/, `<h4>Document</h4>
        <ul>
          <li><span>Open...</span><kbd>⌘O</kbd></li>
          <li><span>Save</span><kbd>⌘S</kbd></li>
        </ul>`);
// Shim must run before app.js reads window.electronAPI.
patch('vendor script', /<script src="vendor\/Sortable\.min\.js"><\/script>/, '<script src="default-doc.js"></script>\n  <script src="web-shim.js"></script>\n  $&');

fs.writeFileSync(indexPath, html);
console.log(`build-web: wrote ${path.relative(ROOT, OUT)}/`);
