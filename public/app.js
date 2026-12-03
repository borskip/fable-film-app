const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const key = (m) => `${m.type}:${m.id}`;

const state = {
  watchlist: [], telegram: { linked: false }, ratings: {}, services: [], allServices: [],
  results: [], filter: 'all', code: null, error: null,
  tab: 'foryou', mode: 'tips', rtype: 'all',
  recs: null, recsError: null, profile: { count: 0, genres: [] }, recsStale: false,
  cal: null, // wachtrij met bekende titels om te beoordelen
};
let snapshot = '';

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Er ging iets mis');
  return data;
}
function toast(text, error = false) {
  const el = $('#toast');
  el.textContent = text;
  el.className = `show${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = ''), 2600);
}
const serviceName = (k) => state.allServices.find((s) => s.key === k)?.name || k;
const ratedCount = () => Object.values(state.ratings).filter((s) => s !== 0).length;

// --- weergave ---
const RATE = [[2, '❤️', 'Geweldig'], [1, '👍', 'Leuk'], [-1, '👎', 'Niks voor mij']];
/** ctx: 'search' | 'list' | 'rec' | 'cal' */
function card(m, ctx) {
  const item = state.watchlist.find((w) => key(w) === key(m));
  const score = state.ratings[key(m)];
  const main = ctx === 'list'
    ? `<button class="btn ${m.watched ? 'on' : 'subtle'}" data-act="watched">${m.watched ? '✓ Gezien' : 'Gezien?'}</button>
       <button class="btn icon" data-act="remove" title="Verwijderen" aria-label="Verwijderen">🗑</button>`
    : ctx === 'cal' ? ''
    : `<button class="btn ${item ? 'on' : ''}" data-act="${item ? 'remove' : 'add'}">${item ? '✓ Op watchlist' : '+ Watchlist'}</button>`;
  const extra = ctx === 'rec' ? '<button class="text" data-act="hide" title="Niet meer tonen">✕ Niet voor mij</button>'
    : ctx === 'cal' ? '<button class="text" data-act="skip" title="Overslaan">Niet gezien</button>' : '';
  const rate = `<div class="rate" title="Gezien? Geef je oordeel – daar worden je tips beter van.">${RATE.map(([s, icon, label]) =>
    `<button class="${score === s ? 'active' : ''}" data-act="rate" data-score="${s}" title="${label}" aria-label="${label}" aria-pressed="${score === s}">${icon}</button>`).join('')}${extra}</div>`;
  return `<article class="card ${ctx === 'list' && m.watched ? 'seen' : ''}" data-key="${key(m)}" data-ctx="${ctx}">
    <div class="poster">${m.type === 'tv' ? '📺' : '🎬'}
      ${m.poster ? `<img loading="lazy" alt="" src="https://image.tmdb.org/t/p/w342${esc(m.poster)}">` : ''}
      <span class="badge type">${m.type === 'tv' ? 'Serie' : 'Film'}</span>
      ${m.rating ? `<span class="badge rating">★ ${m.rating}</span>` : ''}
      ${m.services?.length ? `<div class="svc">${m.services.map((s) => `<span>${esc(serviceName(s))}</span>`).join('')}</div>` : ''}
    </div>
    <div class="info">
      <div><div class="title" title="${esc(m.title)}">${esc(m.title)}</div><div class="year">${esc(m.year || '—')}</div>
        ${m.reason ? `<div class="reason">${esc(m.reason)}</div>` : ''}</div>
      <div class="actions">${main}</div>${rate}
    </div></article>`;
}
const empty = (icon, text) => `<div class="empty"><b>${icon}</b>${text}</div>`;
const skeletons = '<div class="skeleton"></div>'.repeat(12);

function renderForYou() {
  $('#services').innerHTML = state.allServices.map((s) =>
    `<button class="chip ${state.services.includes(s.key) ? 'on' : ''}" data-service="${s.key}" aria-pressed="${state.services.includes(s.key)}">${state.services.includes(s.key) ? '✓ ' : ''}${esc(s.name)}</button>`).join('');
  const n = ratedCount();
  $('#rated').textContent = n;
  $('#taste').innerHTML = state.profile.genres.length ? `Je houdt van <b>${state.profile.genres.map(esc).join(' · ')}</b> <span>(op basis van ${n} beoordeling${n === 1 ? '' : 'en'})</span>`
    : 'Nog onbekend – beoordeel een paar titels die je kent met ❤️ 👍 👎.';
  const cal = state.mode === 'cal';
  $('#rtype').hidden = $('#reload').hidden = cal;
  $('#reload').classList.toggle('active', state.recsStale);
  $('#reload').textContent = state.recsStale ? '↻ Ververs tips (smaak gewijzigd)' : '↻ Ververs tips';
  $('#foryou-hint').textContent = cal ? 'Wat vond je hiervan? Tik ❤️ 👍 of 👎 bij wat je gezien hebt; de rest sla je over.'
    : n < 5 ? 'Dit zijn nog algemene tips. Beoordeel minstens 5 titels onder “Smaak afstemmen” en ze worden persoonlijk.'
    : !state.services.length ? 'Geen dienst gekozen: je ziet tips van alle aanbieders.' : '';
  let html;
  if (cal) html = !state.cal ? skeletons : state.cal.length ? state.cal.slice(0, 12).map((m) => card(m, 'cal')).join('') : empty('🎉', 'Je hebt alles beoordeeld of overgeslagen. Bekijk je tips!');
  else html = state.recsError ? empty('⚠️', esc(state.recsError)) : !state.recs ? skeletons
    : state.recs.length ? state.recs.map((m) => card(m, 'rec')).join('') : empty('🤔', 'Geen tips gevonden op deze diensten. Kies er een dienst bij of beoordeel meer titels.');
  $('#recs').innerHTML = html;
}

function render() {
  $('#count').textContent = state.watchlist.length;
  $('#tg-dot').classList.toggle('on', state.telegram.linked);
  renderForYou();
  $('#results').innerHTML = state.error ? empty('⚠️', esc(state.error))
    : state.results.length ? state.results.map((m) => card(m, 'search')).join('') : empty('🔍', 'Niets gevonden. Probeer een andere titel.');
  const items = state.watchlist.filter((m) => state.filter === 'all' || (state.filter === 'seen') === !!m.watched);
  $('#list').innerHTML = items.length ? items.map((m) => card(m, 'list')).join('')
    : empty('🍿', state.watchlist.length ? 'Niets in dit filter.' : 'Je watchlist is leeg. Zoek een titel en voeg hem toe – hier of via Telegram.');
  if ($('#tg').open) renderTelegram();
}

function renderTelegram() {
  const { linked, name, bot } = state.telegram;
  const botRef = bot ? `<a href="https://t.me/${esc(bot)}" target="_blank" rel="noopener">@${esc(bot)}</a>` : 'de bot';
  let html;
  if (linked) {
    html = `<h3>✅ Telegram gekoppeld</h3>
      <p>Gekoppeld met <b>${esc(name || 'je Telegram-account')}</b>. Alles wat je via ${botRef} toevoegt of afvinkt verschijnt hier automatisch, en andersom. Stuur <code>/tips</code> voor kijktips.</p>
      <button class="btn subtle" data-tg="unlink">Ontkoppelen</button>`;
  } else if (state.code && state.code.expiresAt > Date.now()) {
    const mins = Math.max(1, Math.ceil((state.code.expiresAt - Date.now()) / 60000));
    html = `<h3>Koppel je Telegram</h3>
      <div class="code" data-tg="copy" title="Klik om te kopiëren">${esc(state.code.code)}</div>
      <div class="hint">Nog ${mins} min geldig · wacht op koppeling…</div>
      <ol><li>Open ${botRef} in Telegram</li><li>Stuur <code>/koppel ${esc(state.code.code)}</code></li></ol>
      ${bot ? `<a class="btn" href="https://t.me/${esc(bot)}?start=${esc(state.code.code)}" target="_blank" rel="noopener">Open in Telegram en koppel direct</a>` : ''}
      <button class="btn subtle" data-tg="code">Nieuwe code</button>`;
  } else {
    html = `<h3>Koppel je Telegram</h3>
      <p>Zoek films en series via de bot, vraag om tips en werk je watchlist bij met één tik. Alles blijft overal gelijk.</p>
      <button class="btn" data-tg="code">Genereer koppelcode</button>`;
  }
  if ($('#tg-body').innerHTML !== html) $('#tg-body').innerHTML = html;
}

// --- data ---
function apply(data) {
  const next = JSON.stringify(data);
  if (next === snapshot) return;
  const wasLinked = state.telegram.linked;
  const tasteBefore = JSON.stringify([state.ratings, state.services]);
  const first = !snapshot;
  snapshot = next;
  Object.assign(state, data);
  if (!wasLinked && data.telegram.linked && state.code) { state.code = null; toast('Telegram gekoppeld 🎉'); }
  if (!first && tasteBefore !== JSON.stringify([state.ratings, state.services])) state.recsStale = true;
  render();
}
const refresh = () => api('GET', '/state').then(apply).catch(() => {});

let recSeq = 0;
async function loadRecs() {
  const seq = ++recSeq;
  state.recs = null; state.recsError = null; state.recsStale = false;
  render();
  try {
    const data = await api('GET', `/recommendations?type=${state.rtype}`);
    if (seq !== recSeq) return;
    state.recs = data.results; state.profile = data.profile;
  } catch (err) {
    if (seq !== recSeq) return;
    state.recs = []; state.recsError = err.message;
  }
  render();
}
async function loadCal() {
  try { state.cal = (await api('GET', '/calibrate')).results; } catch (err) { state.cal = []; toast(err.message, true); }
  render();
}

let searchSeq = 0;
async function runSearch() {
  const q = $('#q').value.trim();
  const seq = ++searchSeq;
  $('#heading').textContent = q ? `Resultaten voor “${q}”` : 'Trending deze week';
  $('#results').innerHTML = skeletons;
  try {
    const { results } = await api('GET', `/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return;
    state.results = results; state.error = null;
  } catch (err) {
    if (seq !== searchSeq) return;
    state.results = []; state.error = err.message;
  }
  render();
}

async function act(button) {
  const el = button.closest('.card');
  const k = el.dataset.key, ctx = el.dataset.ctx;
  const [type, id] = k.split(':');
  const item = state.watchlist.find((w) => key(w) === k);
  const drop = () => { // kaart uit de tips/afstem-lijst halen
    if (ctx === 'rec' && state.recs) state.recs = state.recs.filter((m) => key(m) !== k);
    if (ctx === 'cal' && state.cal) state.cal = state.cal.filter((m) => key(m) !== k);
  };
  const a = button.dataset.act;
  if (a === 'skip') { drop(); return render(); }
  el.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    if (a === 'add') { apply(await api('POST', '/watchlist', { type, id: +id })); toast('Toegevoegd aan je watchlist'); }
    if (a === 'remove') { apply(await api('DELETE', `/watchlist/${type}/${id}`)); toast('Verwijderd van je watchlist'); }
    if (a === 'watched') apply(await api('PATCH', `/watchlist/${type}/${id}`, { watched: !item?.watched }));
    if (a === 'rate' || a === 'hide') {
      const score = a === 'hide' ? 0 : +button.dataset.score;
      const clear = state.ratings[k] === score;
      drop();
      apply(await api('POST', '/rating', { type, id: +id, score: clear ? null : score }));
      toast(clear ? 'Beoordeling gewist' : a === 'hide' ? 'Die tonen we niet meer' : 'Opgeslagen – je tips worden hierop afgestemd');
      if (ctx === 'rec' && state.recs && state.recs.length < 8) return loadRecs(); // lijst raakt op: nieuwe tips met de bijgewerkte smaak
    }
  } catch (err) { toast(err.message, true); }
  render();
}

function showTab(tab) {
  state.tab = tab;
  document.querySelectorAll('nav [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const t of ['foryou', 'discover', 'watchlist']) $(`#${t}`).hidden = t !== tab;
  if (tab === 'foryou' && state.mode === 'tips' && state.recsStale) loadRecs();
}
function showMode(mode) {
  state.mode = mode;
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  if (mode === 'cal' && !state.cal) loadCal();
  if (mode === 'tips' && (state.recsStale || !state.recs)) return loadRecs();
  render();
}

// --- events ---
let debounce;
$('#q').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 300); });
document.querySelector('nav').addEventListener('click', (e) => { const tab = e.target.closest('[data-tab]')?.dataset.tab; if (tab) showTab(tab); });
$('#mode').addEventListener('click', (e) => { const mode = e.target.closest('[data-mode]')?.dataset.mode; if (mode) showMode(mode); });
$('#rtype').addEventListener('click', (e) => {
  const type = e.target.dataset.type;
  if (!type) return;
  state.rtype = type;
  document.querySelectorAll('#rtype button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  loadRecs();
});
$('#reload').addEventListener('click', loadRecs);
$('#services').addEventListener('click', async (e) => {
  const k = e.target.dataset.service;
  if (!k) return;
  const services = state.services.includes(k) ? state.services.filter((s) => s !== k) : [...state.services, k];
  try { apply(await api('PUT', '/services', { services })); if (state.mode === 'tips') loadRecs(); } catch (err) { toast(err.message, true); }
});
$('#filters').addEventListener('click', (e) => {
  const filter = e.target.dataset.filter;
  if (!filter) return;
  state.filter = filter;
  document.querySelectorAll('#filters button').forEach((b) => b.classList.toggle('active', b.dataset.filter === filter));
  render();
});
$('main').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) act(b); });
$('#tg-open').addEventListener('click', () => { renderTelegram(); $('#tg').showModal(); });
$('#tg').addEventListener('click', async (e) => {
  if (e.target === $('#tg') || e.target.closest('[data-close]')) return $('#tg').close();
  const action = e.target.closest('[data-tg]')?.dataset.tg;
  try {
    if (action === 'code') { state.code = await api('POST', '/link-code'); renderTelegram(); }
    if (action === 'unlink') { apply(await api('DELETE', '/link')); toast('Telegram ontkoppeld'); }
    if (action === 'copy') { await navigator.clipboard.writeText(`/koppel ${state.code.code}`); toast('Gekopieerd'); }
  } catch (err) { toast(err.message, true); }
});

// Synchronisatie met Telegram: peil de server zolang het tabblad zichtbaar is.
setInterval(() => { if (!document.hidden) { refresh(); if ($('#tg').open) renderTelegram(); } }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

await refresh();
loadRecs();
runSearch();
