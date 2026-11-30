/* Blameless 2 dashboard: sign-in, page list, new page, news items. */
(async () => {
  const root = document.getElementById('dash-body');
  if (!window.Blameless || !window.Blameless.util) {
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/cms/cms.js'; s.onload = res; s.onerror = rej; document.head.append(s); });
  }
  const { gh, getFile, putFile, fileExists, cfg, ls } = window.Blameless.util;

  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v; else e.setAttribute(k, v);
    }
    kids.flat().forEach((c) => e.append(c)); return e;
  };
  const msg = h('div', { class: 'msg' });
  const say = (t, k = '') => { msg.textContent = t; msg.className = 'msg ' + k; };
  const field = (label, input) => h('label', {}, label, input);
  const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 40);

  /* ---- sign-in / connection ---- */
  function connectionForm(open) {
    const c = cfg();
    const tok = h('input', { type: 'password', value: c.token || '', autocomplete: 'off' });
    const repo = h('input', { type: 'text', value: c.repo });
    const branch = h('input', { type: 'text', value: c.branch });
    const adv = h('details', {}, h('summary', {}, 'advanced'), field('repository', repo), field('branch', branch),
      field('API address (leave alone unless testing)', h('input', { type: 'text', id: 'api', value: ls('api') || '' })));
    return h('details', open ? { open: '' } : {}, h('summary', {}, c.token ? 'connection' : 'sign in'),
      h('p', { class: 'cms-fine' }, 'Paste a GitHub fine-grained token with “Contents: read & write” on this repository. It is stored only in this browser.'),
      field('GitHub token', tok), adv,
      h('button', { class: 'btn primary', onclick: () => {
        ls('token', tok.value.trim() || null); ls('repo', repo.value.trim()); ls('branch', branch.value.trim());
        ls('api', adv.querySelector('#api').value.trim() || null); location.reload();
      } }, 'save connection'),
      ' ', c.token ? h('button', { class: 'btn danger', onclick: () => { ls('token', null); location.reload(); } }, 'sign out') : '');
  }

  root.append(msg, connectionForm(!cfg().token));
  if (!cfg().token) return;

  /* ---- pages ---- */
  let pages = [];
  try { pages = await (await fetch('/cms/pages.json', { cache: 'no-store' })).json(); } catch (e) { say('could not load the page index', 'err'); }

  const pageSec = h('div');
  root.append(h('h3', {}, 'pages'), h('p', { class: 'cms-fine' }, 'Click a title to open the page in edit mode. Greyed items are drafts.'), pageSec);
  const bySection = {};
  pages.forEach((p) => (bySection[p.section] = bySection[p.section] || []).push(p));
  for (const [sec, list] of Object.entries(bySection)) {
    const t = h('table', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'title'), h('th', {}, '')));
    list.forEach((p) => t.append(h('tr', p.draft ? { class: 'draft' } : {},
      h('td', {}, String(p.order)),
      h('td', {}, h('a', { href: p.url + '#edit' }, p.title || p.slug)),
      h('td', {}, p.draft ? 'draft' : ''))));
    pageSec.append(h('details', sec === 'art' ? {} : {}, h('summary', {}, `${sec} (${list.length})`), t));
  }

  /* ---- new page ---- */
  const sections = ['writing', 'work', 'random'].filter((s) => bySection[s]);
  const nSec = h('select', {}, sections.map((s) => h('option', { value: s }, s)));
  const nTitle = h('input', { type: 'text' });
  const nSlug = h('input', { type: 'text' });
  nTitle.addEventListener('input', () => { if (!nSlug.dataset.touched) nSlug.value = slugify(nTitle.value); });
  nSlug.addEventListener('input', () => (nSlug.dataset.touched = '1'));
  const nLive = h('input', { type: 'checkbox' }); nLive.checked = true;
  root.append(h('h3', {}, 'new page'),
    h('div', { class: 'row' }, field('section', nSec), field('title', nTitle), field('address (a–z, 0–9)', nSlug)),
    h('label', { class: 'cms-check' }, nLive, ' publish straight away (untick to save as a draft)'),
    h('button', { class: 'btn primary', onclick: async () => {
      const section = nSec.value, title = nTitle.value.trim(), slug = slugify(nSlug.value);
      if (!title || !slug) return say('give the page a title and address', 'err');
      if (pages.some((p) => p.section === section && p.slug === slug)) return say('that address is already used in this section', 'err');
      const path = `src/content/${section}/${slug}.md`;
      try {
        if (await fileExists(path)) return say('a file with that name already exists', 'err');
        const inSec = pages.filter((p) => p.section === section);
        const layout = (inSec[0] && inSec[0].layout) || 'content-page.html';
        const id = Math.max(0, ...pages.map((p) => p.id)) + 1;
        const order = Math.max(0, ...inSec.map((p) => p.order)) + 1;
        const date = new Date().toISOString().slice(0, 10);
        const text = `---\nid: ${id}\ntitle: ${JSON.stringify(title)}\nlayout: ${layout}\nsection: ${section}\nslug: ${slug}\ndraft: ${!nLive.checked}\nkeywords: ""\ndescription: ""\ndate: ${date}\norder: ${order}\n---\n<p>Write something here.</p>\n`;
        await putFile(path, text, null, `cms: new ${section} page "${title}"`);
        say(`created. It appears at /${section}/${slug}/ after the next build (about a minute).`, 'ok');
        nTitle.value = ''; nSlug.value = '';
      } catch (e) { say(e.message, 'err'); }
    } }, 'create page'));

  /* ---- news ---- */
  root.append(h('h3', {}, 'news items'));
  const newsBox = h('div', {}, 'loading news…');
  root.append(newsBox);
  const NEWS = 'src/_data/news.json';
  let news = [], newsSha = null;
  try { const f = await getFile(NEWS); news = JSON.parse(f.text); newsSha = f.sha; } catch (e) { newsBox.textContent = e.message; return; }

  const renderNews = () => {
    newsBox.replaceChildren();
    newsBox.append(h('button', { class: 'btn', onclick: () => {
      const id = String(Math.max(0, ...news.map((n) => Number(n.id) || 0)) + 1);
      news.unshift({ id, title: 'New item', summary: '', linkTitle: '', link: '', linkTarget: '_self', date: new Date().toISOString().slice(0, 10) });
      renderNews(); newsBox.querySelector('details').open = true;
    } }, '+ add news item'), ' ');
    news.forEach((n, i) => {
      const f = (k, label, ta) => {
        const inp = ta ? h('textarea', { rows: '5' }) : h('input', { type: 'text' });
        inp.value = n[k] || ''; inp.addEventListener('input', () => (n[k] = inp.value)); return field(label, inp);
      };
      newsBox.append(h('details', {}, h('summary', {}, `${n.date}  ${n.title}`),
        f('title', 'title'), f('date', 'date (YYYY-MM-DD)'), f('summary', 'summary (HTML allowed, use <br><br> for breaks)', true),
        h('div', { class: 'row' }, f('linkTitle', 'link text'), f('link', 'link address')),
        h('button', { class: 'btn danger', onclick: () => { if (confirm('Delete this news item?')) { news.splice(i, 1); renderNews(); } } }, 'delete')));
    });
    newsBox.append(h('p', {}, h('button', { class: 'btn primary', onclick: async () => {
      try {
        const text = JSON.stringify(news, null, 2) + '\n';
        const r = await putFile(NEWS, text, newsSha, 'cms: update news');
        newsSha = r.content.sha; say('news saved — live after the next build (about a minute).', 'ok');
      } catch (e) { say(e.status === 409 ? 'news was changed elsewhere — reload and retry' : e.message, 'err'); }
    } }, 'save news')));
  };
  renderNews();
})();
