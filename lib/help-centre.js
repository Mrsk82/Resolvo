/* Public help centre: /kb/<workspace>
   Pure functions only (no database, no Express), so they can be tested on their own.
   - Which articles are public (published, not drafts), search with simple ranking, related articles.
   - A small, safe text formatter for article bodies: everything is escaped first, then a few marks are allowed
     (## headings, - lists, 1. lists, **bold**, `code`, [text](https://link)). No raw HTML from an article ever reaches the page.
   - The HTML pages (home, category, article, search, not found), with the workspace's name and colour. */
'use strict';

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeColor = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : '#10B981');
const safeHttpUrl = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(String(u || '')) ? String(u) : '');

// Older articles were saved with either {published:true, content} or {status:'published', body}: accept both.
function isPublished(a) {
  if (!a || typeof a !== 'object' || !a.id || !a.title) return false;
  if (a.published === false || a.published === 'false') return false;
  return a.published === true || a.published === 'true' || a.status === 'published';
}
const bodyOf = (a) => String((a && (a.content != null ? a.content : a.body)) || '');
const categoryOf = (a) => String((a && a.category) || 'General').trim() || 'General';

function publishedArticles(db) {
  return ((db && db.knowledgeBase) || []).filter(isPublished);
}

function kebab(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}
// URL piece for an article: "<id>-<title-words>". Only the id part is used to find it, so renaming never breaks links.
function articlePath(a) { const k = kebab(a.title); return encodeURIComponent(a.id) + (k ? '-' + k : ''); }
function idFromPath(p, articles) {
  const s = decodeURIComponent(String(p || ''));
  // ids look like KB-1A2B3C4D; match the longest article id that the path starts with
  let best = null;
  for (const a of articles) { const id = String(a.id); if ((s === id || s.startsWith(id + '-')) && (!best || id.length > best.id.length)) best = a; }
  return best;
}

// Plain text of an article (for excerpts and search): formatting marks removed.
function plain(text) {
  return String(text || '').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1').replace(/[`*#>_]+/g, '').replace(/^\s*[-*]\s+/gm, '').replace(/^\s*\d+\.\s+/gm, '').replace(/\s+/g, ' ').trim();
}
function excerpt(a, n) {
  n = n || 160; const p = plain(bodyOf(a));
  return p.length > n ? p.slice(0, n).replace(/\s+\S*$/, '') + '…' : p;
}

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'is', 'it', 'my', 'i', 'how', 'do', 'can', 'what', 'why', 'with', 'not', 'does', 'be', 'are', 'me', 'we', 'you', 'your', 'this', 'that', 'at', 'from', 'by']);
function tokens(q) {
  return String(q || '').toLowerCase().replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).filter((t) => t.length >= 2 && !STOP.has(t)).slice(0, 12);
}
// Ranked search: the whole phrase in the title counts most, then words in the title, the category, the text.
function searchArticles(articles, q, limit) {
  limit = limit || 10;
  const phrase = String(q || '').trim().toLowerCase();
  const toks = tokens(q);
  if (!phrase || (!toks.length && phrase.length < 2)) return [];
  const out = [];
  for (const a of articles) {
    const title = String(a.title || '').toLowerCase(), cat = categoryOf(a).toLowerCase(), body = plain(bodyOf(a)).toLowerCase();
    let score = 0;
    if (phrase.length >= 3 && title.includes(phrase)) score += 25;
    if (phrase.length >= 4 && body.includes(phrase)) score += 6;
    for (const t of toks) {
      if (title.includes(t)) score += 8;
      if (cat.includes(t)) score += 3;
      let n = 0, i = body.indexOf(t); while (i !== -1 && n < 5) { n++; i = body.indexOf(t, i + t.length); }
      score += n;
    }
    if (score > 0) out.push({ article: a, score: score + Math.min(3, Math.log10(1 + (a.views || 0))) });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, limit).map((x) => x.article);
}
function relatedArticles(articles, a, n) {
  n = n || 4;
  const same = articles.filter((x) => x.id !== a.id && categoryOf(x) === categoryOf(a));
  const pool = same.length ? same : articles.filter((x) => x.id !== a.id);
  return pool.slice().sort((x, y) => (y.views || 0) - (x.views || 0)).slice(0, n);
}
function groupByCategory(articles) {
  const m = new Map();
  for (const a of articles) { const c = categoryOf(a); if (!m.has(c)) m.set(c, []); m.get(c).push(a); }
  for (const list of m.values()) list.sort((x, y) => String(x.title).localeCompare(String(y.title)));
  return [...m.entries()].sort((x, y) => x[0].localeCompare(y[0]));
}

// ── Safe formatter ─────────────────────────────────────────────────────────────
function inline(s) {
  // s is ALREADY escaped. Links: only http(s); the text and URL were escaped, so they cannot break out of the tag.
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener nofollow">$1</a>');
}
function renderBody(text) {
  const lines = esc(String(text || '').replace(/\r\n?/g, '\n')).split('\n');
  const html = []; let para = [], list = null;
  const flushPara = () => { if (para.length) { html.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; } };
  const flushList = () => { if (list) { html.push('<' + list.tag + '>' + list.items.map((i) => '<li>' + inline(i) + '</li>').join('') + '</' + list.tag + '>'); list = null; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { flushPara(); flushList(); continue; }
    if ((m = line.match(/^\s*(#{1,3})\s+(.+)$/))) { flushPara(); flushList(); const lvl = m[1].length <= 2 ? 2 : 3; /* the page title is the h1; # and ## are sections, ### a sub-section */ html.push('<h' + lvl + '>' + inline(m[2]) + '</h' + lvl + '>'); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.+)$/))) { flushPara(); if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.+)$/))) { flushPara(); if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    flushList(); para.push(line.trim());
  }
  flushPara(); flushList();
  return html.join('\n');
}

// ── Pages ──────────────────────────────────────────────────────────────────────
function fmtDate(iso) {
  const d = new Date(iso); if (isNaN(d)) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}
function shell(o) {
  const accent = safeColor(o.brand.accentColor), name = esc(o.brand.name || 'Help Centre'), base = '/kb/' + encodeURIComponent(o.slug);
  const logo = safeHttpUrl(o.brand.logoUrl) || (/^\/[^\s"'<>]*$/.test(String(o.brand.logoUrl || '')) ? o.brand.logoUrl : '');
  const contact = o.contactUrl ? '<a class="hc-btn" href="' + esc(o.contactUrl) + '">Contact support</a>' : '';
  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(o.title) + '</title><meta name="description" content="' + esc(o.description || '') + '">' +
    (o.canonical ? '<link rel="canonical" href="' + esc(o.canonical) + '">' : '') +
    (o.noindex ? '<meta name="robots" content="noindex">' : '') +
    '<style>' +
    ':root{--a:' + accent + '}*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2937;background:#f8fafc;line-height:1.6}' +
    'a{color:var(--a)}header{background:#fff;border-bottom:1px solid #e5e7eb}.wrap{max-width:860px;margin:0 auto;padding:0 20px}' +
    '.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;height:60px}.brand{display:flex;align-items:center;gap:10px;font-weight:800;color:#111827;text-decoration:none;font-size:17px}.brand img{height:28px;width:auto}' +
    '.hc-btn{display:inline-block;background:var(--a);color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:8px 16px;border-radius:8px}' +
    '.hero{background:var(--a);color:#fff;padding:40px 0 44px}.hero h1{margin:0 0 16px;font-size:28px}' +
    'form.s{display:flex;gap:8px}form.s input{flex:1;font-size:16px;padding:12px 14px;border-radius:10px;border:1px solid #d1d5db;min-width:0}form.s button{font-size:15px;font-weight:700;padding:0 18px;border-radius:10px;border:0;background:#111827;color:#fff;cursor:pointer}' +
    'main{padding:28px 0 48px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:16px}' +
    '.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:18px 20px}.card h2{font-size:16px;margin:0 0 10px}.card ul{list-style:none;margin:0;padding:0}.card li{padding:4px 0}.card li a{text-decoration:none;color:#374151}.card li a:hover{color:var(--a);text-decoration:underline}' +
    '.more{font-size:13px;font-weight:700;text-decoration:none}.crumbs{font-size:13px;color:#6b7280;margin-bottom:12px}.crumbs a{text-decoration:none}' +
    'article.doc{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 32px}article.doc h1{margin:0 0 6px;font-size:26px;line-height:1.3}.meta{font-size:13px;color:#6b7280;margin-bottom:20px}' +
    '.body h2{font-size:20px;margin:26px 0 8px}.body h3{font-size:17px;margin:22px 0 6px}.body code{background:#f3f4f6;padding:1px 6px;border-radius:5px;font-size:.92em}.body li{margin:3px 0}' +
    '.fb{margin-top:28px;padding-top:18px;border-top:1px solid #e5e7eb;display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:14px}.fb button{border:1px solid #d1d5db;background:#fff;border-radius:8px;padding:6px 14px;font-size:14px;cursor:pointer}.fb button:hover{border-color:var(--a)}' +
    '.list{list-style:none;margin:0;padding:0}.list li{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 18px;margin-bottom:10px}.list li a{font-weight:700;text-decoration:none;font-size:15px}.list p{margin:4px 0 0;font-size:14px;color:#6b7280}' +
    '.side{margin-top:24px}.side h2{font-size:15px;margin:0 0 8px}.help{margin-top:30px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}' +
    'footer{text-align:center;font-size:12px;color:#9ca3af;padding:20px 0 30px}@media(max-width:600px){article.doc{padding:20px}.hero h1{font-size:22px}}' +
    '</style></head><body>' +
    '<header><div class="wrap bar"><a class="brand" href="' + base + '">' + (logo ? '<img src="' + esc(logo) + '" alt="">' : '') + '<span>' + name + ' Help Centre</span></a>' + contact + '</div></header>' +
    (o.hero ? '<section class="hero"><div class="wrap"><h1>How can we help?</h1>' + searchForm(base, o.q) + '</div></section>' : '') +
    '<main><div class="wrap">' + (o.hero ? '' : '<div style="margin-bottom:20px">' + searchForm(base, o.q) + '</div>') + o.body +
    (o.contactUrl ? '<div class="help"><div><b>Still need help?</b><div style="font-size:14px;color:#6b7280">Our team will get back to you.</div></div>' + contact + '</div>' : '') +
    '</div></main><footer>Powered by Resolvo</footer></body></html>';
}
function searchForm(base, q) {
  return '<form class="s" action="' + base + '/search" method="get" role="search"><input name="q" value="' + esc(q || '') + '" placeholder="Search for answers…" aria-label="Search" maxlength="200"><button type="submit">Search</button></form>';
}
const link = (o, a) => '/kb/' + encodeURIComponent(o.slug) + '/a/' + articlePath(a);

function renderHome(o) {
  const groups = groupByCategory(o.articles);
  const popular = o.articles.slice().sort((x, y) => (y.views || 0) - (x.views || 0)).slice(0, 5);
  let body = '';
  if (!o.articles.length) body = '<div class="card">No articles have been published yet.</div>';
  else {
    if (popular.length >= 3 && popular.some((a) => a.views)) body += '<div class="card" style="margin-bottom:16px"><h2>Popular articles</h2><ul>' + popular.map((a) => '<li><a href="' + link(o, a) + '">' + esc(a.title) + '</a></li>').join('') + '</ul></div>';
    body += '<div class="grid">' + groups.map(([cat, list]) => '<div class="card"><h2>' + esc(cat) + '</h2><ul>' +
      list.slice(0, 6).map((a) => '<li><a href="' + link(o, a) + '">' + esc(a.title) + '</a></li>').join('') + '</ul>' +
      (list.length > 6 ? '<a class="more" href="/kb/' + encodeURIComponent(o.slug) + '/c/' + encodeURIComponent(kebab(cat) || 'general') + '">All ' + list.length + ' articles →</a>' : '') + '</div>').join('') + '</div>';
  }
  return shell({ ...o, hero: true, title: (o.brand.name || 'Help') + ' Help Centre', description: 'Answers and guides from ' + (o.brand.name || 'our team') + '.', body });
}
function renderCategory(o) {
  const groups = groupByCategory(o.articles);
  const hit = groups.find(([cat]) => (kebab(cat) || 'general') === String(o.catSlug || ''));
  if (!hit) return null;
  const [cat, list] = hit;
  const body = '<div class="crumbs"><a href="/kb/' + encodeURIComponent(o.slug) + '">Help Centre</a> › ' + esc(cat) + '</div><h1 style="margin:0 0 16px;font-size:24px">' + esc(cat) + '</h1>' + listHtml(o, list);
  return shell({ ...o, title: cat + ' — ' + (o.brand.name || 'Help Centre'), description: cat + ' articles', body });
}
function listHtml(o, list) {
  return '<ul class="list">' + list.map((a) => '<li><a href="' + link(o, a) + '">' + esc(a.title) + '</a><p>' + esc(excerpt(a)) + '</p></li>').join('') + '</ul>';
}
function renderArticle(o) {
  const a = o.article, base = '/kb/' + encodeURIComponent(o.slug), cat = categoryOf(a);
  const body = '<div class="crumbs"><a href="' + base + '">Help Centre</a> › <a href="' + base + '/c/' + encodeURIComponent(kebab(cat) || 'general') + '">' + esc(cat) + '</a></div>' +
    '<article class="doc"><h1>' + esc(a.title) + '</h1><div class="meta">Updated ' + esc(fmtDate(a.updatedAt || a.createdAt)) + '</div>' +
    '<div class="body">' + renderBody(bodyOf(a)) + '</div>' +
    '<div class="fb" id="fb"><span>Was this article helpful?</span><button type="button" data-v="yes">👍 Yes</button><button type="button" data-v="no">👎 No</button></div></article>' +
    (o.related && o.related.length ? '<div class="side"><h2>Related articles</h2>' + listHtml(o, o.related) + '</div>' : '') +
    // Feedback: one vote per article per browser; the server also limits votes per address.
    '<script>(function(){var box=document.getElementById("fb"),k="kbfb_' + esc(String(a.id).replace(/[^A-Za-z0-9_-]/g, '')) + '";' +
    'function done(v){box.innerHTML=v==="no"?"<span>Thanks. Sorry this did not help.</span>' + (o.contactUrl ? ' <a href=\\"' + esc(o.contactUrl) + '\\">Contact support</a>' : '') + '":"<span>Thanks for letting us know!</span>";}' +
    'try{var p=localStorage.getItem(k);if(p){done(p);return;}}catch(e){}' +
    'box.addEventListener("click",function(e){var b=e.target.closest("button");if(!b)return;var v=b.getAttribute("data-v");' +
    'fetch(location.pathname.replace(/\\/$/,"")+"/feedback",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({helpful:v})}).catch(function(){});' +
    'try{localStorage.setItem(k,v);}catch(e){}done(v);});})();</script>';
  return shell({ ...o, title: a.title + ' — ' + (o.brand.name || 'Help Centre'), description: excerpt(a, 155), canonical: o.canonical, body });
}
function renderSearch(o) {
  const q = String(o.q || '').slice(0, 200);
  const body = '<div class="crumbs"><a href="/kb/' + encodeURIComponent(o.slug) + '">Help Centre</a> › Search</div>' +
    '<h1 style="margin:0 0 16px;font-size:22px">' + (o.results.length ? o.results.length + ' result' + (o.results.length === 1 ? '' : 's') + ' for “' + esc(q) + '”' : 'No results for “' + esc(q) + '”') + '</h1>' +
    (o.results.length ? listHtml(o, o.results) : '<p>Try different words, or contact us and we will help.</p>');
  return shell({ ...o, q, noindex: true, title: 'Search: ' + q + ' — ' + (o.brand.name || 'Help Centre'), body });
}
function renderNotFound(o) {
  return shell({ ...o, noindex: true, title: 'Not found — ' + ((o.brand && o.brand.name) || 'Help Centre'), body: '<div class="card"><h2>We could not find that article</h2><p>It may have been moved or unpublished. Try searching above.</p></div>' });
}

// Counting a vote on the article object (the caller saves).
function applyFeedback(article, helpful) {
  if (helpful === 'yes') article.helpfulYes = (article.helpfulYes || 0) + 1;
  else if (helpful === 'no') article.helpfulNo = (article.helpfulNo || 0) + 1;
  else return false;
  return true;
}

module.exports = {
  esc, isPublished, publishedArticles, bodyOf, categoryOf, articlePath, idFromPath, kebab, plain, excerpt, tokens,
  searchArticles, relatedArticles, groupByCategory, renderBody, renderHome, renderCategory, renderArticle, renderSearch,
  renderNotFound, applyFeedback
};
