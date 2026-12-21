const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const key = (m) => `${m.type}:${m.id}`;

const state = {
  watchlist: [], archive: [], hidden: [], telegram: { linked: false }, services: [], allServices: [], moods: [],
  results: [], error: null, code: null,
  tab: 'foryou', mode: 'feed', rtype: 'all', recent: false,
  feed: null, feedError: null, feedStale: false, profile: { count: 0, genres: [], people: [], themes: [] },
  tonight: { moods: [], type: 'all', len: 0, picks: null, loading: false, shown: [], error: null },
  cal: null,                                   // wachtrij met bekende titels om te beoordelen
  afilter: 'all', aquery: '', alimit: 60,
  imp: { step: 'paste', text: '', fallback: 2, items: [], busy: false },
  chat: { enabled: false, version: 0 }, convo: { loaded: 0, messages: [], busy: false },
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
const seen = (k) => state.archive.find((a) => key(a) === k);
const ratedCount = () => state.archive.filter((a) => a.score != null).length;

// --- weergave ---
const RATE = [[2, '❤️', 'Geweldig'], [1, '👍', 'Leuk'], [0, '😐', 'Oké (neutraal)'], [-1, '👎', 'Niks voor mij']];
const ICON = { 2: '❤️', 1: '👍', 0: '😐', '-1': '👎' };
function rateRow(m, ctx) {
  const a = seen(key(m));
  const extra = ctx === 'rec' || ctx === 'pick' ? '<button class="text" data-act="hide" title="Niet meer tonen">✕ Niet voor mij</button>'
    : ctx === 'cal' ? '<button class="text" data-act="skip" title="Overslaan">Niet gezien</button>'
    : ctx === 'arch' ? '' : a ? '' : '<button class="text" data-act="seen" title="Naar je archief, zonder oordeel">👁 Gezien, geen oordeel</button>';
  return `<div class="rate" title="Gezien? Geef je oordeel: de titel gaat naar je archief en je tips worden beter.">${RATE.map(([s, icon, label]) =>
    `<button class="${a?.score === s ? 'active' : ''}" data-act="rate" data-score="${s}" title="${label}" aria-label="${label}" aria-pressed="${a?.score === s}">${icon}</button>`).join('')}${extra}</div>`;
}
function posterHtml(m, ctx) {
  const a = ctx !== 'arch' && seen(key(m));
  const where = m.services?.length ? `<div class="svc">${m.services.map((s) => `<span>${esc(serviceName(s))}</span>`).join('')}</div>`
    : m.available === false ? `<div class="svc"><span class="off">${m.elsewhere ? 'Elders te streamen' : 'Niet op je diensten'}</span></div>` : '';
  return `<div class="poster">${m.type === 'tv' ? '📺' : '🎬'}
      ${m.poster ? `<img loading="lazy" alt="" src="https://image.tmdb.org/t/p/w342${esc(m.poster)}">` : ''}
      <span class="badge type">${m.type === 'tv' ? 'Serie' : 'Film'}</span>
      ${ctx === 'arch' && m.score != null ? `<span class="badge rating">${ICON[m.score]}</span>` : a ? '<span class="badge rating seenmark">✓ Gezien</span>' : m.rating ? `<span class="badge rating">★ ${m.rating}</span>` : ''}
      ${where}</div>`;
}
function mainButtons(m, ctx) {
  const item = state.watchlist.some((w) => key(w) === key(m));
  if (ctx === 'cal') return '';
  if (ctx === 'list') return '<button class="btn subtle" data-act="remove">Van lijst halen</button>';
  if (ctx === 'arch') return `<button class="btn subtle" data-act="restore" title="Terug naar je watchlist">↩ Nog eens</button>
    <button class="btn icon" data-act="unarchive" title="Uit archief verwijderen" aria-label="Uit archief verwijderen">🗑</button>`;
  return `<button class="btn ${item ? 'on' : ''}" data-act="${item ? 'remove' : 'add'}">${item ? '✓ Op watchlist' : '+ Watchlist'}</button>`;
}
/** ctx: 'search' | 'list' | 'rec' | 'cal' | 'arch' */
function card(m, ctx) {
  const when = ctx === 'arch' && m.seen_at ? new Date(m.seen_at).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  return `<article class="card" data-key="${key(m)}" data-ctx="${ctx}" ${m.overview ? `title="${esc(m.overview.slice(0, 300))}"` : ''}>
    ${posterHtml(m, ctx)}
    <div class="info">
      <div><div class="title" title="${esc(m.title)}">${esc(m.title)}</div><div class="year">${esc(m.year || '—')}${when ? ` · gezien ${when}` : ''}</div>
        ${m.when ? `<div class="when">${esc(m.when)}</div>` : ''}${m.reason ? `<div class="reason">${esc(m.reason)}</div>` : ''}</div>
      <div class="actions">${mainButtons(m, ctx)}</div>${rateRow(m, ctx)}
    </div></article>`;
}
/** Brede kaart voor de vanavond-keuze: met beschrijving, zodat je kunt kiezen zonder door te klikken. */
function pickCard(m) {
  const facts = [m.year, m.runtime && `${m.runtime} min${m.type === 'tv' ? ' per afl.' : ''}`, (m.genreNames || []).join(', ')].filter(Boolean).join(' · ');
  return `<article class="card pick" data-key="${key(m)}" data-ctx="pick">
    ${posterHtml(m, 'pick')}
    <div class="info">
      <div><div class="title">${esc(m.title)}</div><div class="year">${esc(facts)}</div>
        ${m.when ? `<div class="when">${esc(m.when)}</div>` : ''}
        ${m.shows?.length ? `<div class="shows">${m.shows.map((x) => `<a href="${esc(x.url || '#')}" target="_blank" rel="noopener">${esc(x.cinema)} ${new Date(x.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}${x.version ? ` · ${esc(x.version)}` : ''}</a>`).join('')}</div>` : ''}
        ${m.reason ? `<div class="reason">${esc(m.reason)}</div>` : ''}
        <p class="overview">${esc(m.overview || 'Geen beschrijving beschikbaar.')}</p></div>
      <div class="actions">${mainButtons(m, 'pick')}</div>${rateRow(m, 'pick')}
    </div></article>`;
}
const empty = (icon, text) => `<div class="empty"><b>${icon}</b>${text}</div>`;
const skeletons = (n = 12) => '<div class="skeleton"></div>'.repeat(n);
const chip = (on, attrs, label) => `<button class="chip ${on ? 'on' : ''}" ${attrs} aria-pressed="${on}">${on ? '✓ ' : ''}${esc(label)}</button>`;

function renderTonight() {
  const t = state.tonight;
  $('#moods').innerHTML = state.moods.map((m) => { const on = t.moods.includes(m.key); return `<button class="chip mood ${on ? 'on' : ''}" data-mood="${m.key}" aria-pressed="${on}">${on ? '✓ ' : ''}${esc(m.label)}</button>`; }).join('')
    + (t.moods.length > 1 ? '<button class="text" data-clear-moods>wis</button>' : '');
  $('#picks').innerHTML = t.loading ? '<div class="skeleton wide"></div>'.repeat(3)
    : t.error ? empty('⚠️', esc(t.error))
    : !t.picks ? ''
    : t.picks.length ? `${t.picks.map(pickCard).join('')}<button class="ghost small again" data-again>🔄 Andere drie</button>`
    : empty('🤔', t.shown.length ? 'Meer heb ik hiervoor niet. Kies een andere combinatie.' : t.moods.includes('bios') ? 'Ik vind nu niets in de bioscoop dat hierbij past.' : 'Hier vind ik niets voor dat deze maand nieuw is op je diensten of op je watchlist staat. Probeer minder of andere stemmingen, of een langere speelduur.');
}
function renderForYou() {
  $('#services').innerHTML = state.allServices.map((s) => chip(state.services.includes(s.key), `data-service="${s.key}"`, s.name)).join('');
  const n = ratedCount(), p = state.profile;
  $('#rated').textContent = n;
  const bits = [p.genres?.length && `Je houdt van <b>${p.genres.map(esc).join(' · ')}</b>`, p.people?.length && `vaak goed: <b>${p.people.slice(0, 4).map(esc).join(', ')}</b>`,
    p.avoid?.length && `minder: ${p.avoid.map(esc).join(', ')}`].filter(Boolean);
  $('#taste').innerHTML = bits.length ? `${bits.join(' · ')} <span>(op basis van ${n} beoordeling${n === 1 ? '' : 'en'})</span>`
    : 'Nog onbekend. Beoordeel wat je gezien hebt met ❤️ 👍 😐 👎, of <button class="link" data-import>plak een lijst met films</button> die je goed vond.';
  const cal = state.mode === 'cal';
  $('#rtype').hidden = $('#reload').hidden = $('#recent').hidden = cal;
  $('#recent').classList.toggle('active', state.recent);
  $('#recent').setAttribute('aria-pressed', state.recent);
  $('#tonight').hidden = cal;
  $('#reload').classList.toggle('active', state.feedStale);
  $('#reload').textContent = state.feedStale ? '↻ Ververs tips (smaak gewijzigd)' : '↻ Ververs tips';
  $('#foryou-hint').textContent = cal ? 'Wat vond je hiervan? Tik ❤️ 👍 😐 of 👎 bij wat je gezien hebt; de rest sla je over.'
    : n < 5 ? 'Dit zijn nog algemene tips. Beoordeel minstens 5 titels of importeer een lijst, dan worden ze persoonlijk.'
    : !state.services.length ? 'Geen dienst gekozen: je ziet tips van alle aanbieders.' : '';
  renderTonight();
  let html;
  if (cal) html = `<div class="grid">${!state.cal ? skeletons() : state.cal.length ? state.cal.slice(0, 12).map((m) => card(m, 'cal')).join('') : empty('🎉', 'Je hebt alles beoordeeld of overgeslagen. Bekijk je tips!')}</div>`;
  else if (state.feedError) html = `<div class="grid">${empty('⚠️', esc(state.feedError))}</div>`;
  else if (!state.feed) html = `<div class="rail">${skeletons(8)}</div><div class="rail">${skeletons(8)}</div>`;
  else {
    const rows = state.feed.map((s) => ({ ...s, items: s.items.filter((m) => !seen(key(m)) && !state.hidden.includes(key(m)) && (s.key !== 'watchlist' || state.watchlist.some((w) => key(w) === key(m)))) }))
      .filter((s) => s.items.length);
    html = rows.length ? rows.map((s) => `<section class="row" data-row="${esc(s.key)}"><h3>${esc(s.title)}</h3>${s.subtitle ? `<p>${esc(s.subtitle)}</p>` : ''}
      <div class="rail">${s.items.map((m) => card(m, 'rec')).join('')}</div></section>`).join('')
      : `<div class="grid">${empty('🤔', 'Geen tips gevonden op deze diensten. Kies er een dienst bij of beoordeel meer titels.')}</div>`;
  }
  $('#feed').innerHTML = html;
}
const AFILTERS = [['all', 'Alles'], ['2', '❤️ Geweldig'], ['1', '👍 Leuk'], ['0', '😐 Oké'], ['-1', '👎 Niks'], ['none', 'Zonder oordeel']];
function renderArchive() {
  const count = (f) => state.archive.filter((a) => f === 'all' || (f === 'none' ? a.score == null : String(a.score) === f)).length;
  $('#afilters').innerHTML = AFILTERS.map(([f, label]) => `<button data-afilter="${f}" class="${state.afilter === f ? 'active' : ''}">${label} <small>${count(f)}</small></button>`).join('');
  const words = state.aquery.toLowerCase().split(/\s+/).filter(Boolean);
  const items = state.archive.filter((a) => (state.afilter === 'all' || (state.afilter === 'none' ? a.score == null : String(a.score) === state.afilter))
    && words.every((w) => a.title.toLowerCase().includes(w)));
  $('#asummary').textContent = state.archive.length ? `${state.archive.length} titel${state.archive.length === 1 ? '' : 's'} gezien. Dit archief voedt je tips: hoe vollediger, hoe beter ze passen.` : '';
  $('#alist').innerHTML = items.length ? items.slice(0, state.alimit).map((m) => card(m, 'arch')).join('')
    : empty('🗄', state.archive.length ? 'Niets gevonden in dit filter.' : 'Je archief is nog leeg. Geef een oordeel bij iets wat je gezien hebt, of <button class="link" data-import>importeer een lijst</button> met films en series.');
  $('#amore').hidden = items.length <= state.alimit;
}
function render() {
  $('#count').textContent = state.watchlist.length;
  $('#acount').textContent = state.archive.length;
  $('#tg-dot').classList.toggle('on', state.telegram.linked);
  renderForYou();
  $('#results').innerHTML = state.error ? empty('⚠️', esc(state.error))
    : state.results.length ? state.results.map((m) => card(m, 'search')).join('') : empty('🔍', 'Niets gevonden. Probeer een andere titel.');
  $('#list').innerHTML = state.watchlist.length ? state.watchlist.map((m) => card(m, 'list')).join('')
    : empty('🍿', 'Je watchlist is leeg. Zoek een titel of pak er een uit je tips, hier of via Telegram.');
  renderArchive();
  if (state.tab === 'chat') renderChat();
  if ($('#tg').open) renderTelegram();
}

function renderChat() {
  const c = state.convo;
  const bubble = (m) => `<div class="msg ${m.role}">${esc(m.text)}${m.via === 'telegram' ? '<span class="via">via Telegram</span>' : ''}</div>`
    + (m.cards?.length ? `<div class="rail chat-cards">${m.cards.map((x) => card(x, 'rec')).join('')}</div>` : '');
  $('#chat-log').innerHTML = !state.chat.enabled ? empty('🔌', 'Chatten kan pas als er een sleutel voor een taalmodel in .env.local staat.')
    : c.messages.length || c.busy ? c.messages.map(bubble).join('') + (c.busy ? '<div class="msg assistant typing">aan het typen…</div>' : '')
    : empty('💬', 'Nog geen gesprek. Vraag gerust wat je vanavond moet kijken.');
  $('#chat-form').hidden = !state.chat.enabled;
  $('#chat-send').disabled = c.busy;
}
async function loadChat() {
  try {
    const { messages } = await api('GET', '/chat');
    state.convo.messages = messages; state.convo.loaded = state.chat.version;
  } catch (err) { toast(err.message, true); }
  renderChat();
  $('#chat-log').lastElementChild?.scrollIntoView({ block: 'end' });
}
async function sendChat() {
  const input = $('#chat-input'), text = input.value.trim(), c = state.convo;
  if (!text || c.busy) return;
  input.value = ''; input.style.height = '';
  c.messages.push({ role: 'user', text }); c.busy = true;
  renderChat(); $('#chat-log').lastElementChild?.scrollIntoView({ block: 'end' });
  try {
    const { reply, cards } = await api('POST', '/chat', { text });
    c.messages.push({ role: 'assistant', text: reply, cards });
  } catch (err) { c.messages.push({ role: 'assistant', text: `⚠️ ${err.message}` }); }
  c.busy = false;
  await refresh();
  state.convo.loaded = state.chat.version;
  renderChat(); $('#chat-log').lastElementChild?.scrollIntoView({ block: 'end' });
}

const NOTIFY = [['off', '🔕 Uit'], ['weekly', '📅 Elke vrijdag'], ['daily', '🌙 Elke avond']];
function renderTelegram() {
  const { linked, name, bot, notify, chat } = state.telegram;
  const botRef = bot ? `<a href="https://t.me/${esc(bot)}" target="_blank" rel="noopener">@${esc(bot)}</a>` : 'de bot';
  let html;
  if (linked) {
    html = `<h3>✅ Telegram gekoppeld</h3>
      <p>Gekoppeld met <b>${esc(name || 'je Telegram-account')}</b>. Watchlist en archief zijn hier en bij ${botRef} gelijk.
      ${chat ? 'Je kunt daar gewoon praten: “iets spannends voor vanavond” of “gisteren Dune gezien, geweldig”.' : 'Stuur <code>/vanavond</code> of <code>/tips</code> voor kijktips.'}</p>
      <h4>Tips uit zichzelf</h4>
      <div class="filters">${NOTIFY.map(([m, label]) => `<button data-notify="${m}" class="${notify === m ? 'active' : ''}">${label}</button>`).join('')}</div>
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
      <p>Vraag de bot wat je vanavond moet kijken, archiveer wat je gezien hebt en krijg af en toe uit zichzelf een tip. Alles blijft overal gelijk.</p>
      <button class="btn" data-tg="code">Genereer koppelcode</button>`;
  }
  if ($('#tg-body').innerHTML !== html) $('#tg-body').innerHTML = html;
}

const FALLBACK = [[2, '❤️ Dit zijn favorieten'], [1, '👍 Vond ik leuk'], [null, '👁 Alleen gezien']];
function renderImport() {
  const i = state.imp;
  let html;
  if (i.step === 'paste') {
    html = `<h3>📥 Lijst importeren</h3>
      <p>Plak films en series die je gezien hebt, één per regel. Een jaartal helpt bij titels die vaker voorkomen: <code>Heat (1995)</code>. Een eigen oordeel per regel mag ook: ❤️ 👍 😐 👎, sterren of <code>8/10</code>.</p>
      <textarea id="imp-text" rows="11" placeholder="The Godfather (1972)&#10;Parasite&#10;Breaking Bad ❤️&#10;…">${esc(i.text)}</textarea>
      <h4>Regels zonder eigen oordeel tellen als</h4>
      <div class="filters">${FALLBACK.map(([s, label]) => `<button data-fallback="${s}" class="${i.fallback === s ? 'active' : ''}">${label}</button>`).join('')}</div>
      <button class="btn" data-imp="preview" ${i.busy ? 'disabled' : ''}>${i.busy ? 'Titels opzoeken…' : 'Titels herkennen'}</button>`;
  } else {
    const found = i.items.filter((x) => x.match), missing = i.items.filter((x) => !x.match && !x.dup), chosen = found.filter((x) => x.on);
    html = `<h3>📥 ${found.length} van de ${i.items.length} titels herkend</h3>
      <p>Controleer de lijst. Vink uit wat niet klopt en tik op het oordeel om het te wijzigen.${missing.length ? ` Niet gevonden: ${missing.slice(0, 12).map((x) => esc(x.raw)).join(', ')}${missing.length > 12 ? '…' : ''}.` : ''}</p>
      <div class="imp-list">${found.map((x) => `<label class="imp-row ${x.sure ? '' : 'unsure'}">
        <input type="checkbox" data-imp-on="${i.items.indexOf(x)}" ${x.on ? 'checked' : ''}>
        <span class="imp-title"><b>${esc(x.match.title)}</b> ${esc(x.match.year || '')} <small>${x.match.type === 'tv' ? 'serie' : 'film'}${x.known ? ' · al in archief' : ''}</small>
          ${x.sure ? '' : `<small class="warn">❓ uit “${esc(x.raw)}”</small>`}</span>
        <button type="button" class="imp-score" data-imp-score="${i.items.indexOf(x)}" title="Oordeel wijzigen">${x.score == null ? '👁' : ICON[x.score]}</button></label>`).join('')}</div>
      <div class="imp-actions"><button class="btn subtle" data-imp="back">Terug</button>
      <button class="btn" data-imp="commit" ${i.busy || !chosen.length ? 'disabled' : ''}>${i.busy ? 'Bezig…' : `Zet ${chosen.length} titel${chosen.length === 1 ? '' : 's'} in mijn archief`}</button></div>`;
  }
  $('#imp-body').innerHTML = html;
}

// --- data ---
function apply(data) {
  const next = JSON.stringify(data);
  if (next === snapshot) return;
  const wasLinked = state.telegram.linked;
  const taste = () => JSON.stringify([state.archive.map((a) => [key(a), a.score]), state.hidden, state.services]);
  const before = taste(), first = !snapshot;
  snapshot = next;
  Object.assign(state, data);
  if (!wasLinked && data.telegram.linked && state.code) { state.code = null; toast('Telegram gekoppeld 🎉'); }
  if (!first && before !== taste()) state.feedStale = true;
  render();
  if (state.tab === 'chat' && !state.convo.busy && state.chat.version !== state.convo.loaded) loadChat();
}
const refresh = () => api('GET', '/state').then(apply).catch(() => {});

let feedSeq = 0;
async function loadFeed() {
  const seq = ++feedSeq;
  state.feed = null; state.feedError = null; state.feedStale = false;
  render();
  try {
    const data = await api('GET', `/feed?type=${state.rtype}${state.recent ? '&recent=1' : ''}`);
    if (seq !== feedSeq) return;
    state.feed = data.sections; state.profile = data.profile;
  } catch (err) {
    if (seq !== feedSeq) return;
    state.feed = []; state.feedError = err.message;
  }
  render();
}
async function loadCal() {
  try { state.cal = (await api('GET', '/calibrate')).results; } catch (err) { state.cal = []; toast(err.message, true); }
  render();
}
let pickSeq = 0, moodTimer;
async function loadPicks(more = false) {
  const t = state.tonight, seq = ++pickSeq;
  if (!t.moods.length) { t.picks = null; return renderTonight(); }
  if (!more) t.shown = [];
  t.loading = true; t.error = null;
  renderTonight();
  try {
    const data = await api('POST', '/tonight', { moods: t.moods, type: t.type, maxRuntime: t.len || null, exclude: t.shown });
    if (seq !== pickSeq) return;
    t.picks = data.results; t.shown.push(...data.results.map(key));
  } catch (err) {
    if (seq !== pickSeq) return;
    t.picks = null; t.error = err.message;
  }
  t.loading = false;
  renderTonight();
}

let searchSeq = 0;
async function runSearch() {
  const q = $('#q').value.trim();
  const seq = ++searchSeq;
  $('#heading').textContent = q ? `Resultaten voor “${q}”` : 'Trending deze week';
  $('#results').innerHTML = skeletons();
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
  const ref = { type, id: +id };
  const a = button.dataset.act;
  const dropCal = () => { if (ctx === 'cal' && state.cal) state.cal = state.cal.filter((m) => key(m) !== k); };
  const dropPick = () => { if (ctx === 'pick' && state.tonight.picks) state.tonight.picks = state.tonight.picks.filter((m) => key(m) !== k); };
  if (a === 'skip') { dropCal(); return render(); }
  el.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    if (a === 'add') { apply(await api('POST', '/watchlist', ref)); toast('Toegevoegd aan je watchlist'); }
    if (a === 'remove') { apply(await api('DELETE', `/watchlist/${type}/${id}`)); toast('Verwijderd van je watchlist'); }
    if (a === 'rate' || a === 'seen') {
      const current = seen(k);
      const score = a === 'seen' ? undefined : +button.dataset.score;
      const clear = a === 'rate' && current?.score === score;
      dropCal(); dropPick();
      apply(await api('POST', '/archive', { ...ref, score: clear ? null : score }));
      toast(clear ? 'Oordeel gewist' : current ? 'Oordeel aangepast' : a === 'seen' ? 'Naar je archief. Wat vond je ervan?' : 'Gearchiveerd, je tips worden hierop afgestemd');
    }
    if (a === 'hide') { dropPick(); apply(await api('POST', '/hidden', ref)); toast('Die tonen we niet meer'); }
    if (a === 'restore') { apply(await api('POST', `/archive/${type}/${id}/restore`)); toast('Terug op je watchlist'); }
    if (a === 'unarchive') { apply(await api('DELETE', `/archive/${type}/${id}`)); toast('Uit je archief gehaald'); }
  } catch (err) { toast(err.message, true); }
  render();
}

function showTab(tab) {
  state.tab = tab;
  document.querySelectorAll('nav [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const t of ['foryou', 'discover', 'watchlist', 'archive', 'chat']) $(`#${t}`).hidden = t !== tab;
  if (tab === 'chat') { renderChat(); if (state.convo.loaded !== state.chat.version || !state.convo.messages.length) loadChat(); $('#chat-input').focus(); }
  if (tab === 'foryou' && state.mode === 'feed' && state.feedStale) loadFeed();
}
function showMode(mode) {
  state.mode = mode;
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  if (mode === 'cal' && !state.cal) loadCal();
  if (mode === 'feed' && (state.feedStale || !state.feed)) return loadFeed();
  render();
}
const pressed = (group, attr, value) => document.querySelectorAll(`${group} button`).forEach((b) => b.classList.toggle('active', b.dataset[attr] === value));
function openImport() { state.imp = { ...state.imp, step: 'paste', busy: false }; renderImport(); $('#imp').showModal(); }

// --- events ---
let debounce;
$('#q').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 300); });
$('#aq').addEventListener('input', (e) => { state.aquery = e.target.value; state.alimit = 60; renderArchive(); });
$('#amore').addEventListener('click', () => { state.alimit += 120; renderArchive(); });
document.querySelector('nav').addEventListener('click', (e) => { const tab = e.target.closest('[data-tab]')?.dataset.tab; if (tab) showTab(tab); });
$('#mode').addEventListener('click', (e) => { const mode = e.target.closest('[data-mode]')?.dataset.mode; if (mode) showMode(mode); });
$('#rtype').addEventListener('click', (e) => {
  const type = e.target.dataset.type;
  if (!type) return;
  state.rtype = type; pressed('#rtype', 'type', type);
  loadFeed();
});
$('#reload').addEventListener('click', loadFeed);
$('#recent').addEventListener('click', () => { state.recent = !state.recent; loadFeed(); });
$('#services').addEventListener('click', async (e) => {
  const k = e.target.dataset.service;
  if (!k) return;
  const services = state.services.includes(k) ? state.services.filter((s) => s !== k) : [...state.services, k];
  try { apply(await api('PUT', '/services', { services })); if (state.mode === 'feed') loadFeed(); if (state.tonight.moods.length) loadPicks(); } catch (err) { toast(err.message, true); }
});
$('#tonight').addEventListener('click', (e) => {
  const t = state.tonight, b = e.target.closest('button');
  if (!b || b.closest('.card')) return;
  if (b.dataset.mood) { const k = b.dataset.mood; t.moods = t.moods.includes(k) ? t.moods.filter((x) => x !== k) : [...t.moods, k]; clearTimeout(moodTimer); renderTonight(); moodTimer = setTimeout(loadPicks, 350); return; }
  if (b.dataset.clearMoods != null) { t.moods = []; return loadPicks(); }
  if (b.dataset.ttype) { t.type = b.dataset.ttype; pressed('#ttype', 'ttype', t.type); return t.moods.length ? loadPicks() : null; }
  if (b.dataset.len != null) { t.len = +b.dataset.len; pressed('#tlen', 'len', b.dataset.len); return t.moods.length ? loadPicks() : null; }
  if (b.dataset.again != null) return loadPicks(true);
});
$('#afilters').addEventListener('click', (e) => {
  const f = e.target.closest('[data-afilter]')?.dataset.afilter;
  if (!f) return;
  state.afilter = f; state.alimit = 60;
  renderArchive();
});
$('main').addEventListener('click', (e) => {
  if (e.target.closest('[data-import]')) return openImport();
  const b = e.target.closest('[data-act]');
  if (b) act(b);
});
$('#chat-form').addEventListener('submit', (e) => { e.preventDefault(); sendChat(); });
$('#chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });
$('#chat-input').addEventListener('input', (e) => { e.target.style.height = ''; e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`; });
$('#chat-reset').addEventListener('click', async () => {
  try { await api('DELETE', '/chat'); state.convo.messages = []; await refresh(); state.convo.loaded = state.chat.version; renderChat(); toast('Schone lei'); } catch (err) { toast(err.message, true); }
});
$('#tg-open').addEventListener('click', () => { renderTelegram(); $('#tg').showModal(); });
$('#tg').addEventListener('click', async (e) => {
  if (e.target === $('#tg') || e.target.closest('[data-close]')) return $('#tg').close();
  const action = e.target.closest('[data-tg]')?.dataset.tg, notify = e.target.closest('[data-notify]')?.dataset.notify;
  try {
    if (notify) { apply(await api('PUT', '/notify', { mode: notify })); toast(notify === 'off' ? 'Geen tips meer uit zichzelf' : 'Opgeslagen'); }
    if (action === 'code') { state.code = await api('POST', '/link-code'); renderTelegram(); }
    if (action === 'unlink') { apply(await api('DELETE', '/link')); toast('Telegram ontkoppeld'); }
    if (action === 'copy') { await navigator.clipboard.writeText(`/koppel ${state.code.code}`); toast('Gekopieerd'); }
  } catch (err) { toast(err.message, true); }
});
$('#imp').addEventListener('click', async (e) => {
  const i = state.imp;
  if (e.target === $('#imp') || e.target.closest('[data-close]')) return $('#imp').close();
  if ($('#imp-text')) i.text = $('#imp-text').value;
  const fb = e.target.closest('[data-fallback]');
  if (fb) { i.fallback = fb.dataset.fallback === 'null' ? null : +fb.dataset.fallback; return renderImport(); }
  const sc = e.target.closest('[data-imp-score]');
  if (sc) { e.preventDefault(); const x = i.items[+sc.dataset.impScore]; x.score = { 2: 1, 1: 0, 0: -1, '-1': null, null: 2 }[x.score]; return renderImport(); }
  const on = e.target.closest('[data-imp-on]');
  if (on) { i.items[+on.dataset.impOn].on = on.checked; return renderImport(); }
  const action = e.target.closest('[data-imp]')?.dataset.imp;
  if (action === 'back') { i.step = 'paste'; return renderImport(); }
  if (action !== 'preview' && action !== 'commit') return;
  i.busy = true; renderImport();
  try {
    if (action === 'preview') {
      const { items } = await api('POST', '/import/preview', { text: i.text });
      i.items = items.map((x) => ({ ...x, score: x.hasScore ? x.score : i.fallback, on: !!x.match }));
      if (!i.items.some((x) => x.match)) throw new Error('Ik herken hier geen titels in. Zet er één per regel.');
      i.step = 'review';
    } else {
      const r = await api('POST', '/import', { items: i.items.filter((x) => x.match && x.on).map((x) => ({ type: x.match.type, id: x.match.id, score: x.score })) });
      state.imp = { step: 'paste', text: '', fallback: i.fallback, items: [], busy: false };
      $('#imp').close();
      apply(r.state);
      toast(`${r.added} titel${r.added === 1 ? '' : 's'} in je archief gezet${r.updated ? `, ${r.updated} bijgewerkt` : ''}`);
      if (state.mode === 'feed') loadFeed();
      return;
    }
  } catch (err) { toast(err.message, true); }
  i.busy = false; renderImport();
});

// Synchronisatie met Telegram: peil de server zolang het tabblad zichtbaar is.
setInterval(() => { if (!document.hidden) { refresh(); if ($('#tg').open) renderTelegram(); } }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

await refresh();
loadFeed();
runSearch();
