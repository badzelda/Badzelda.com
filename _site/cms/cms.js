/* Blameless 2 — headless, git-backed inline editor for badzelda.com
 *
 * No server, no database. Pages are Markdown files in the repo; saving an
 * edit commits the file through GitHub's contents API, and the existing
 * GitHub Actions workflow rebuilds and deploys the site.
 *
 * Loaded only when localStorage has "blameless.token" (see base.html).
 */
(() => {
  'use strict';

  if (window.Blameless && window.Blameless.util) return;   // already loaded
  const B = window.Blameless = window.Blameless || {};

  /* ---------- config & GitHub plumbing ---------- */

  const ls = (k, v) => {
    try {
      if (v === undefined) return localStorage.getItem('blameless.' + k);
      if (v === null) localStorage.removeItem('blameless.' + k);
      else localStorage.setItem('blameless.' + k, v);
    } catch (e) { /* storage blocked */ }
  };
  const cfg = () => ({
    token: ls('token'),
    repo: ls('repo') || 'badzelda/Badzelda.com',
    branch: ls('branch') || 'main',
    api: (ls('api') || 'https://api.github.com').replace(/\/$/, ''),
  });

  const utf8ToB64 = (str) => {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const b64ToUtf8 = (b64) => {
    const bin = atob(b64.replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  };

  async function gh(method, path, body) {
    const c = cfg();
    const res = await fetch(`${c.api}/repos/${c.repo}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${c.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch (e) { /* not json */ }
      const err = new Error(`GitHub ${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
  const cleanPath = (p) => p.replace(/^\.\//, '');

  async function getFile(path) {
    const c = cfg();
    const j = await gh('GET', `contents/${encPath(cleanPath(path))}?ref=${encodeURIComponent(c.branch)}`);
    return { text: b64ToUtf8(j.content), sha: j.sha };
  }

  // content may be a string (utf-8 text) or {base64} for binary files
  async function putFile(path, content, sha, message) {
    const c = cfg();
    return gh('PUT', `contents/${encPath(cleanPath(path))}`, {
      message,
      content: typeof content === 'string' ? utf8ToB64(content) : content.base64,
      branch: c.branch,
      ...(sha ? { sha } : {}),
    });
  }

  async function fileExists(path) {
    try { await getFile(path); return true; } catch (e) { if (e.status === 404) return false; throw e; }
  }

  /* ---------- front matter, edited surgically ----------
   * We never re-serialise the whole YAML block: we only touch the lines for
   * fields the editor changed, so everything else in the file stays byte-identical. */

  const splitFM = (text) => {
    // sep = whatever sits between the closing --- and the body (some files have none), kept verbatim
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---([ \t]*\r?\n|[ \t]*)([\s\S]*)$/);
    if (!m) return null;
    return { fm: m[1], sep: m[2], body: m[3], eol: text.includes('\r\n') ? '\r\n' : '\n' };
  };
  const joinFM = (p) => `---${p.eol}${p.fm}${p.eol}---${p.sep}${p.body}`;

  const fmGet = (fm, key) => {
    const m = fm.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'));
    if (!m) return '';
    let v = m[1].trim();
    if (/^".*"$/.test(v)) { try { return JSON.parse(v); } catch (e) { return v.slice(1, -1); } }
    if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
    return v;
  };
  const fmSet = (fm, key, value, raw) => {
    const line = `${key}: ${typeof value === 'string' && !raw ? JSON.stringify(value) : value}`;
    const re = new RegExp(`^${key}:.*$`, 'm');
    return re.test(fm) ? fm.replace(re, () => line) : fm + '\n' + line;
  };

  B.util = { utf8ToB64, b64ToUtf8, gh, getFile, putFile, fileExists, splitFM, joinFM, fmGet, fmSet, cfg, ls };

  /* ---------- the inline editor (only on pages that have an editable body) ---------- */

  const file = document.body.getAttribute('data-cms-file');
  const bodyEl = document.querySelector('[data-cms-body]');
  if (!file || !bodyEl || !file.includes('/content/')) { buildAdminLink(); return; }

  const titleEl = document.querySelector('[data-cms-title]');
  const state = { editing: false, source: null, sha: null, parts: null, dirty: false, htmlMode: false, orig: '' };
  let bar, tools, drawer, area, srcArea, statusEl, toast;

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    kids.flat().forEach((c) => e.append(c));
    return e;
  }

  function buildAdminLink() {
    if (document.querySelector('.cms-bar')) return;
    document.head.append(el('link', { rel: 'stylesheet', href: '/cms/cms.css' }));
    document.body.append(el('div', { class: 'cms-bar' },
      el('span', { class: 'cms-brand' }, 'blameless'),
      el('a', { href: '/edit/' }, 'dashboard')));
  }

  function say(msg, kind) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.className = 'cms-status' + (kind ? ' cms-' + kind : '');
  }

  function init() {
    document.head.append(el('link', { rel: 'stylesheet', href: '/cms/cms.css' }));
    statusEl = el('span', { class: 'cms-status' });
    const btn = (label, fn, cls = '') => el('button', { type: 'button', class: 'cms-btn ' + cls, onclick: fn }, label);
    bar = el('div', { class: 'cms-bar' },
      el('span', { class: 'cms-brand' }, 'blameless'),
      btn('✎ edit this page', startEdit, 'cms-edit'),
      btn('settings', toggleDrawer, 'cms-only-editing'),
      btn('save & publish', save, 'cms-primary cms-only-editing'),
      btn('cancel', cancelEdit, 'cms-only-editing'),
      el('a', { href: '/edit/' }, 'dashboard'),
      statusEl);
    document.body.append(bar);
    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && state.editing) { e.preventDefault(); save(); }
    });
    window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
    if (location.hash === '#edit') startEdit();
  }

  async function startEdit() {
    if (state.editing) return;
    say('loading source from GitHub…');
    try {
      const f = await getFile(file);
      state.source = f.text; state.sha = f.sha;
    } catch (e) { say(e.message, 'err'); return; }
    state.parts = splitFM(state.source);
    if (!state.parts) { say('this file has no front matter, so I will not touch it', 'err'); return; }
    if (/\{\{|\{%/.test(state.parts.body)) {
      say('this page contains template tags, so inline editing is switched off for it', 'err'); return;
    }
    state.editing = true;
    state.orig = state.parts.body;
    document.body.classList.add('cms-editing');

    area = el('div', { class: 'cms-area', contenteditable: 'true', spellcheck: 'true' });
    area.innerHTML = state.parts.body;
    state.origRendered = tidy(area.innerHTML);
    srcArea = el('textarea', { class: 'cms-src', spellcheck: 'false' });
    srcArea.hidden = true;
    bodyEl.replaceChildren(area, srcArea);

    if (titleEl) {
      titleEl.setAttribute('contenteditable', 'plaintext-only');
      titleEl.classList.add('cms-title');
    }
    [area, srcArea, titleEl].forEach((n) => n && n.addEventListener('input', () => { state.dirty = true; say('unsaved changes'); }));
    area.addEventListener('keydown', onKey);
    area.addEventListener('paste', onPaste);
    buildTools();
    say('editing — click into the text', '');
  }

  // Enter inserts <br>, matching the site's existing "<br><br>" paragraph style
  function onKey(e) {
    if (e.key === 'Enter') { e.preventDefault(); document.execCommand('insertLineBreak'); }
  }
  // paste as plain text, keep line breaks
  function onPaste(e) {
    e.preventDefault();
    const t = (e.clipboardData || window.clipboardData).getData('text/plain');
    const html = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r?\n/g, '<br>');
    document.execCommand('insertHTML', false, html);
  }

  function buildTools() {
    const cmd = (label, title, fn) => el('button', {
      type: 'button', title, class: 'cms-tool',
      onmousedown: (e) => { e.preventDefault(); if (!state.htmlMode) fn(); },
    }, label);
    const ex = (c, v) => () => document.execCommand(c, false, v);
    tools = el('div', { class: 'cms-tools' },
      cmd('B', 'bold', ex('bold')),
      cmd('I', 'italic', ex('italic')),
      cmd('link', 'make link', () => {
        const u = prompt('Link address (https://… or /writing/…)'); if (u) document.execCommand('createLink', false, u);
      }),
      cmd('unlink', 'remove link', ex('unlink')),
      cmd('• list', 'bulleted list', ex('insertUnorderedList')),
      cmd('❝', 'quote', () => document.execCommand('insertHTML', false, '<blockquote>' + (getSelection().toString() || 'quote') + '</blockquote>')),
      cmd('image', 'upload & insert image', insertImage),
      el('button', { type: 'button', class: 'cms-tool cms-tool-src', onclick: toggleHtml }, '‹/› html'));
    bodyEl.before(tools);
  }

  function toggleHtml() {
    state.htmlMode = !state.htmlMode;
    if (state.htmlMode) {
      srcArea.value = area.innerHTML;
      srcArea.style.height = Math.max(area.offsetHeight, 200) + 'px';
      area.hidden = true; srcArea.hidden = false;
    } else {
      area.innerHTML = srcArea.value;
      srcArea.hidden = true; area.hidden = false;
    }
    tools.classList.toggle('cms-html-on', state.htmlMode);
  }

  // strip things contenteditable likes to sneak in
  function tidy(html) {
    return html
      .replace(/ style="[^"]*"/gi, '').replace(/ class="Apple-[^"]*"/gi, '')
      .replace(/<span>([\s\S]*?)<\/span>/gi, '$1');
  }

  async function insertImage() {
    const inp = el('input', { type: 'file', accept: 'image/*' });
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      if (f.size > 3.5 * 1024 * 1024) { say('image is over 3.5MB — please shrink it first', 'err'); return; }
      const name = f.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
      const path = `src/img/uploads/${name}`;
      say('uploading image…');
      try {
        const buf = new Uint8Array(await f.arrayBuffer());
        let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        let sha; try { sha = (await getFile(path)).sha; } catch (e) { if (e.status !== 404) throw e; }
        await putFile(path, { base64: btoa(bin) }, sha, `cms: upload ${name}`);
        const alt = prompt('Describe the image (alt text, helps screen readers)', '') || '';
        area.focus();
        document.execCommand('insertHTML', false, `<img src="/img/uploads/${name}" alt="${alt.replace(/"/g, '&quot;')}">`);
        state.dirty = true; say('image uploaded', 'ok');
      } catch (e) { say(e.message, 'err'); }
    };
    inp.click();
  }

  /* settings drawer: front-matter fields */
  function toggleDrawer() {
    if (drawer) { drawer.remove(); drawer = null; return; }
    const p = state.parts;
    const field = (key, label, type = 'text', hint = '') => {
      const i = el('input', { type, name: key, value: fmGet(p.fm, key) });
      return el('label', {}, label, i, hint ? el('small', {}, hint) : '');
    };
    const draftBox = el('input', { type: 'checkbox', name: 'draft' });
    draftBox.checked = fmGet(p.fm, 'draft') === 'true';
    drawer = el('div', { class: 'cms-drawer' },
      el('h3', {}, 'page settings'),
      field('description', 'description'),
      field('keywords', 'keywords', 'text', 'comma separated'),
      field('order', 'order', 'number', 'position in the section menu'),
      field('date', 'date', 'text', 'YYYY-MM-DD'),
      el('label', { class: 'cms-check' }, draftBox, ' draft (hidden from the live site)'),
      el('p', { class: 'cms-fine' }, `file: ${cleanPath(file)}`),
      el('button', { type: 'button', class: 'cms-btn', onclick: toggleDrawer }, 'close'));
    document.body.append(drawer);
  }

  function applyDrawer(fm) {
    if (!drawer) return fm;
    drawer.querySelectorAll('input').forEach((i) => {
      const key = i.name, cur = fmGet(fm, key);
      if (key === 'draft') { const v = i.checked ? 'true' : 'false'; if (v !== cur) fm = fmSet(fm, key, v, true); }
      else if (key === 'order') { if (i.value !== '' && i.value !== cur) fm = fmSet(fm, key, String(parseInt(i.value, 10)), true); }
      else if (key === 'date') { if (/^\d{4}-\d{2}-\d{2}$/.test(i.value) && i.value !== cur) fm = fmSet(fm, key, i.value, true); }
      else if (i.value !== cur) fm = fmSet(fm, key, i.value);
    });
    return fm;
  }

  async function save() {
    if (!state.editing) return;
    const parts = { ...state.parts };
    if (state.htmlMode) toggleHtml();           // sync html view back into the editor first
    // if the text itself wasn't touched, keep the original bytes (browsers re-serialise HTML slightly)
    const body = tidy(area.innerHTML);
    parts.body = body === state.origRendered ? state.orig : body;
    if (titleEl) {
      const t = titleEl.textContent.trim();
      if (t && t !== fmGet(parts.fm, 'title')) parts.fm = fmSet(parts.fm, 'title', t);
    }
    parts.fm = applyDrawer(parts.fm);
    const next = joinFM(parts);
    if (next === state.source) { say('nothing changed'); return; }
    say('publishing…');
    try {
      const title = fmGet(parts.fm, 'title') || file;
      const r = await putFile(file, next, state.sha, `cms: edit "${title}"`);
      state.sha = r.content.sha; state.source = next; state.parts = splitFM(next); state.orig = state.parts.body; state.origRendered = tidy(area.innerHTML);
      state.dirty = false;
      say('saved — the site rebuilds in about a minute', 'ok');
    } catch (e) {
      say(e.status === 409 || e.status === 422
        ? 'someone else changed this file — reload and try again'
        : e.message, 'err');
    }
  }

  function cancelEdit() {
    if (state.dirty && !confirm('Discard your changes?')) return;
    state.dirty = false;
    location.hash = '';
    location.reload();
  }

  B.ready = true;
  init();
})();
