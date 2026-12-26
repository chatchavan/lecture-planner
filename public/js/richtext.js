/**
 * Keyboard-only rich-text shortcuts for contenteditable cells: bold/italic/
 * underline/bullet-list on the current selection, via execCommand. No
 * floating toolbar — Cmd+B/I/U/L are the only way to reach these, listed
 * in the keyboard-shortcuts help popup.
 *
 * Paste is filtered too: only bold, italic, underline and links survive
 * (everything else — fonts, colors, sizes, lists, headings, tables — is
 * reduced to its text); pastes with no text (images, files) are dropped.
 */
const SAFE_HREF = /^(https?:|mailto:)/i;
const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'UL', 'OL', 'TABLE', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER']);
const SKIP_TAGS = new Set(['STYLE', 'SCRIPT', 'HEAD', 'TITLE', 'META', 'TEMPLATE', 'NOSCRIPT']);

function escapeHtml(t) {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Bold/italic/underline as declared by an element's own inline style —
// word processors and Google Docs express formatting this way (often as
// <span style="font-weight:700">, or <b style="font-weight:normal"> as a
// wrapper that must NOT count as bold).
function styleFlags(node) {
  const st = node.style;
  if (!st) return {};
  const out = {};
  const w = st.fontWeight;
  if (w) out.b = w === 'bold' || w === 'bolder' || parseInt(w, 10) >= 600;
  if (st.fontStyle) out.i = st.fontStyle === 'italic' || st.fontStyle === 'oblique';
  const td = st.textDecorationLine || st.textDecoration;
  if (td) out.u = /underline/.test(td);
  return out;
}

/** Reduces pasted HTML to <b>/<i>/<u>/<a href> markup; blocks become <br>. */
export function sanitizePastedHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let out = '';
  let pendingBreak = false;
  const breakHere = () => { if (out) pendingBreak = true; };

  function walk(node, fmt, inPre) {
    if (node.nodeType === Node.TEXT_NODE) {
      let t = inPre ? node.nodeValue : node.nodeValue.replace(/\s+/g, ' ');
      if (!inPre && (!out || pendingBreak || out.endsWith('<br>'))) t = t.replace(/^ /, '');
      if (!t) return;
      if (pendingBreak) { out += '<br>'; pendingBreak = false; }
      let h = escapeHtml(t).replace(/\n/g, '<br>');
      if (fmt.u) h = `<u>${h}</u>`;
      if (fmt.i) h = `<i>${h}</i>`;
      if (fmt.b) h = `<b>${h}</b>`;
      if (fmt.href) h = `<a href="${escapeHtml(fmt.href).replace(/"/g, '&quot;')}">${h}</a>`;
      out += h;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;
    if (SKIP_TAGS.has(tag)) return;
    if (tag === 'BR') { breakHere(); return; }
    const block = BLOCK_TAGS.has(tag);
    if (block) breakHere();
    const next = { ...fmt };
    if (tag === 'B' || tag === 'STRONG') next.b = true;
    if (tag === 'I' || tag === 'EM') next.i = true;
    if (tag === 'U') next.u = true;
    if (tag === 'A') {
      const href = node.getAttribute('href') || '';
      if (SAFE_HREF.test(href.trim())) next.href = href.trim();
    }
    Object.assign(next, styleFlags(node));
    const pre = inPre || tag === 'PRE';
    node.childNodes.forEach((c) => walk(c, next, pre));
    if (block) breakHere();
  }

  walk(doc.body, {}, false);
  return out.replace(/(<br>)+$/, '').replace(/^(<br>)+/, '');
}

/** Plain-text view of clipboard data, or null when it carries no text. */
function clipboardPlainText(e) {
  const t = e.clipboardData && e.clipboardData.getData('text/plain');
  return t ? t : null;
}
export function createRichTextController() {
  function attach(cell) {
    cell.addEventListener('paste', (e) => {
      e.preventDefault();
      const html = e.clipboardData && e.clipboardData.getData('text/html');
      const clean = html ? sanitizePastedHtml(html) : '';
      if (clean) {
        document.execCommand('insertHTML', false, clean);
        return;
      }
      const text = clipboardPlainText(e);
      if (text) document.execCommand('insertText', false, text);
    });
    cell.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      switch (e.key.toLowerCase()) {
        case 'b': e.preventDefault(); document.execCommand('bold'); break;
        case 'i': e.preventDefault(); document.execCommand('italic'); break;
        case 'u': e.preventDefault(); document.execCommand('underline'); break;
        case 'l': e.preventDefault(); document.execCommand('insertUnorderedList'); break;
        default: break;
      }
    });
  }

  return { attach };
}
