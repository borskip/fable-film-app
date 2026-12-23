const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const key = (m) => `${m.type}:${m.id}`;

const state = {
  watchlist: [], archive: [], hidden: [], hiddenItems: [], telegram: { linked: false }, services: [], allServices: [], moods: [],
  results: [], error: null, code: null,
  tab: 'foryou', mode: 'feed', rtype: 'all', recent: false,
  ahead: null, feed: null, feedError: null, feedStale: false, profile: { count: 0, genres: [], people: [], themes: [] },
  tonight: { moods: [], type: 'all', len: 0, picks: null, loading: false, shown: [], error: null },
  cal: null,                                   // wachtrij met bekende titels om te beoordelen
  afilter: 'all', aquery: '', alimit: 60,
  imp: { step: 'paste', text: '', fallback: 2, items: [], busy: false },
  groups: [], version: null,
  duo: { group: null, away: [], moods: [], type: 'all', len: 0, picks: null, shown: [], chosen: [], loading: false, error: null, overview: null, loaded: null },
  chat: { enabled: false, version: 0 }, done: new Set(), // kaarten waar je in deze sessie iets mee deed
  info: null, convo: { loaded: 0, messages: [], busy: false },
};

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) showLogin();
  if (!res.ok) throw new Error(data.error || 'Er ging iets mis');
  return data;
}
/** actions: [[tekst, functie]] – knoppen in de melding; die blijft dan wat langer staan. */
function toast(text, error = false, actions = []) {
  const el = $('#toast');
  el.textContent = text;
  for (const [label, run] of actions) {
    const b = Object.assign(document.createElement('button'), { textContent: label, type: 'button' });
    b.addEventListener('click', () => { el.className = ''; run().catch((err) => toast(err.message, true)); });
    el.append(b);
  }
  el.className = `show${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = ''), actions.length ? 8000 : 2600);
}
const serviceName = (k) => state.allServices.find((s) => s.key === k)?.name || k;
const seen = (k) => state.archive.find((a) => key(a) === k);
const ratedCount = () => state.archive.filter((a) => a.score != null).length;

// --- weergave ---
const RATE = [[2, '❤️', 'Geweldig'], [1, '👍', 'Leuk'], [0, '😐', 'Oké (neutraal)'], [-1, '👎', 'Niks voor mij']];
const ICON = { 2: '❤️', 1: '👍', 0: '😐', '-1': '👎' };
/** Nog niet uit: dan valt er niets te beoordelen. */
const isComing = (m) => !!m.coming && !seen(key(m));
const dateOf = (m) => (m.released ? new Date(`${m.released}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' }) : 'datum onbekend');
function rateRow(m, ctx) {
  const a = seen(key(m));
  if (isComing(m)) return ['rec', 'pick', 'chat', 'info'].includes(ctx) ? '<div class="rate"><button class="text" data-act="hide" title="Wegvegen; zegt niets over je smaak">✕ Geen zin in</button></div>' : '';
  const extra = ['rec', 'pick', 'chat', 'info'].includes(ctx) && !a ? `${ctx === 'chat' || ctx === 'info' ? '<button class="text half" data-act="seen">👁 Gezien</button>' : ''}<button class="text ${ctx === 'chat' || ctx === 'info' ? 'half' : ''}" data-act="hide" title="Wegvegen; zegt niets over je smaak">✕ Geen zin in</button>`
    : ctx === 'hid' ? `<button class="text ${m.kind === 'taste' ? 'active' : ''}" data-act="${m.kind === 'taste' ? 'skipkind' : 'tastekind'}" aria-pressed="${m.kind === 'taste'}" title="Telt mee in je smaak">🚫 Niet mijn smaak</button>`
    : ctx === 'cal' ? '<button class="text" data-act="skip" title="Overslaan">Niet gezien</button>'
    : ctx === 'arch' ? '' : a ? '' : '<button class="text" data-act="seen" title="Naar je archief, zonder oordeel">👁 Gezien, geen oordeel</button>';
  return `<div class="rate" title="Gezien? Geef je oordeel: de titel gaat naar je archief en je tips worden beter.">${RATE.map(([s, icon, label]) =>
    `<button class="${a?.score === s ? 'active' : ''}" data-act="rate" data-score="${s}" title="${label}" aria-label="${label}" aria-pressed="${a?.score === s}">${icon}</button>`).join('')}${extra}</div>`;
}
function posterHtml(m, ctx) {
  const a = ctx !== 'arch' && seen(key(m));
  const where = m.services?.length ? `<div class="svc">${m.services.map((s) => `<span>${esc(serviceName(s))}</span>`).join('')}</div>`
    : m.available === false ? `<div class="svc"><span class="off">${m.elsewhere ? 'Elders te streamen' : 'Niet op je diensten'}</span></div>` : '';
  return `<div class="poster" data-info role="button" tabindex="0" aria-label="Meer over ${esc(m.title)}">${m.poster ? (m.type === 'tv' ? '📺' : '🎬') : `<span class="noposter">${m.type === 'tv' ? '📺' : isComing(m) ? '🔭' : '🎬'}<b>${esc(m.title)}</b></span>`}
      ${m.poster ? `<img loading="lazy" alt="" src="https://image.tmdb.org/t/p/w342${esc(m.poster)}">` : ''}
      <span class="badge type">${m.type === 'tv' ? 'Serie' : 'Film'}</span>
      ${ctx === 'arch' && m.score != null ? `<span class="badge rating">${ICON[m.score]}</span>` : a ? '<span class="badge rating seenmark">✓ Gezien</span>' : isComing(m) ? '<span class="badge rating soon">🔭 Verwacht</span>' : m.rating ? `<span class="badge rating">★ ${m.rating}</span>` : ''}
      ${where}</div>`;
}
function mainButtons(m, ctx) {
  const item = state.watchlist.some((w) => key(w) === key(m));
  if (ctx === 'cal') return '';
  if (ctx === 'list') return '<button class="btn subtle" data-act="remove">Van lijst halen</button>';
  if (ctx === 'hid') return '<button class="btn subtle" data-act="unhide">↩ Terugzetten</button>';
  if (ctx === 'arch') return `<button class="btn subtle" data-act="restore" title="Terug naar je watchlist">↩ Nog eens</button>
    <button class="btn icon" data-act="unarchive" title="Uit archief verwijderen" aria-label="Uit archief verwijderen">🗑</button>`;
  return `<button class="btn ${item ? 'on' : ''}" data-act="${item ? 'remove' : 'add'}">${item ? '✓ Op watchlist' : '+ Watchlist'}</button>`;
}
const LEVEL = { top: '🔥', ok: '👍', mwah: '😐', nee: '👎' };
/** Voor wie in de groep is dit iets? */
const forWho = (m) => (m.by?.length ? `<div class="by">${m.by.map((x) => `<span title="${{ top: 'Helemaal iets voor', ok: 'Past bij', mwah: 'Mwah voor', nee: 'Niets voor' }[x.level]} ${esc(x.name)}">${LEVEL[x.level]} ${esc(x.name)}${x.wants ? ' 📌' : ''}</span>`).join('')}</div>` : '');
/** ctx: 'search' | 'list' | 'rec' | 'cal' | 'arch' | 'group' */
function card(m, ctx) {
  const when = ctx === 'arch' && m.seen_at ? new Date(m.seen_at).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  return `<article class="card" data-key="${key(m)}" data-ctx="${ctx}" ${m.overview ? `title="${esc(m.overview.slice(0, 300))}"` : ''}>
    ${posterHtml(m, ctx)}
    <div class="info">
      <div><div class="title" title="${esc(m.title)}">${esc(m.title)}</div><div class="year">${esc(m.year || '—')}${when ? ` · gezien ${when}` : ''}</div>
        ${m.when || isComing(m) ? `<div class="when">${esc(m.when || `Verwacht: ${dateOf(m)}`)}</div>` : ''}${m.reason ? `<div class="reason">${esc(m.reason)}</div>` : ''}${m.whoHtml || ''}</div>
      <div class="actions">${mainButtons(m, ctx)}</div>${rateRow(m, ctx)}
    </div></article>`;
}
/** Brede kaart voor de vanavond-keuze: met beschrijving, zodat je kunt kiezen zonder door te klikken. */
function pickCard(m, ctx = 'pick') {
  const facts = [m.year, m.runtime && `${m.runtime} min${m.type === 'tv' ? ' per afl.' : ''}`, (m.genreNames || []).join(', ')].filter(Boolean).join(' · ');
  return `<article class="card pick" data-key="${key(m)}" data-ctx="${ctx}">
    ${posterHtml(m, ctx)}
    <div class="info">
      <div><div class="title">${esc(m.title)}</div><div class="year">${esc(facts)}</div>
        ${m.when ? `<div class="when">${esc(m.when)}</div>` : ''}
        ${m.shows?.length ? `<div class="shows">${m.shows.map((x) => `<a href="${esc(x.url || '#')}" target="_blank" rel="noopener">${esc(x.cinema)} ${new Date(x.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}${x.version ? ` · ${esc(x.version)}` : ''}</a>`).join('')}</div>` : ''}
        ${forWho(m)}${m.reason ? `<div class="reason">${esc(m.reason)}</div>` : ''}
        <p class="overview">${esc(m.overview || 'Geen beschrijving beschikbaar.')}</p></div>
      <div class="actions">${ctx === 'group' ? `<button class="btn subtle ${state.duo.chosen.includes(key(m)) ? 'on' : ''}" data-choose="${key(m)}" aria-pressed="${state.duo.chosen.includes(key(m))}">${state.duo.chosen.includes(key(m)) ? '✓ Gekozen' : '🗳 Kies'}</button>` : ''}${mainButtons(m, ctx)}</div>${rateRow(m, ctx)}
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
    : t.picks.length ? `${t.picks.map((m) => pickCard(m)).join('')}<button class="ghost small again" data-again>🔄 Andere drie</button>`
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
    const shown = new Set(state.feed.flatMap((s) => s.items.map(key)));
    const ahead = state.rtype === 'tv' ? [] : (state.ahead || []).filter((m) => !shown.has(key(m)));
    const rows = [...state.feed, { key: 'ahead', title: '🔭 Om naar uit te kijken', subtitle: 'Komt nog in de bios, soms pas over een jaar. Zet het vast op je watchlist: we houden het voor je bij.', items: ahead }].map((s) => ({ ...s, items: s.items.filter((m) => !seen(key(m)) && !state.hidden.includes(key(m)) && (s.key !== 'watchlist' || state.watchlist.some((w) => key(w) === key(m)))) }))
      .filter((s) => s.items.length);
    html = rows.length ? rows.map((s) => `<section class="row" data-row="${esc(s.key)}"><h3>${esc(s.title)}</h3>${s.subtitle ? `<p>${esc(s.subtitle)}</p>` : ''}
      <div class="rail">${s.items.map((m) => card(m, 'rec')).join('')}</div></section>`).join('')
      : `<div class="grid">${empty('🤔', 'Geen tips gevonden op deze diensten. Kies er een dienst bij of beoordeel meer titels.')}</div>`;
  }
  $('#feed').innerHTML = html;
}
const AFILTERS = [['all', 'Alles'], ['2', '❤️ Geweldig'], ['1', '👍 Leuk'], ['0', '😐 Oké'], ['-1', '👎 Niks'], ['none', 'Zonder oordeel'], ['hidden', '✕ Weggeveegd']];
function renderArchive() {
  const count = (f) => f === 'hidden' ? state.hiddenItems.length : state.archive.filter((a) => f === 'all' || (f === 'none' ? a.score == null : String(a.score) === f)).length;
  $('#afilters').innerHTML = AFILTERS.map(([f, label]) => `<button data-afilter="${f}" class="${state.afilter === f ? 'active' : ''}">${label} <small>${count(f)}</small></button>`).join('');
  const words = state.aquery.toLowerCase().split(/\s+/).filter(Boolean);
  const away = state.afilter === 'hidden';
  const items = (away ? state.hiddenItems : state.archive).filter((a) => (away || state.afilter === 'all' || (state.afilter === 'none' ? a.score == null : String(a.score) === state.afilter))
    && words.every((w) => a.title.toLowerCase().includes(w)));
  $('#asummary').textContent = away ? 'Deze krijg je niet als tip. “Geen zin in” zegt niets over je smaak en verloopt na een halfjaar; “niet mijn smaak” telt mee en blijft weg.' : state.archive.length ? `${state.archive.length} titel${state.archive.length === 1 ? '' : 's'} gezien. Dit archief voedt je tips: hoe vollediger, hoe beter ze passen.` : '';
  $('#alist').innerHTML = items.length ? items.slice(0, state.alimit).map((m) => card(m, away ? 'hid' : 'arch')).join('')
    : away ? empty('✕', state.aquery ? 'Niets gevonden.' : 'Je hebt nog niets weggeveegd.') : empty('🗄', state.archive.length ? 'Niets gevonden in dit filter.' : 'Je archief is nog leeg. Geef een oordeel bij iets wat je gezien hebt, of <button class="link" data-import>importeer een lijst</button> met films en series.');
  $('#amore').hidden = items.length <= state.alimit;
}
function render() {
  $('#count').textContent = state.watchlist.length;
  $('#acount').textContent = state.archive.length;
  $('#tg-dot').classList.toggle('on', state.telegram.linked);
  renderForYou();
  $('#results').innerHTML = state.error ? empty('⚠️', esc(state.error))
    : state.results.length ? state.results.map((m) => card(m, 'search')).join('') : empty('🔍', 'Niets gevonden. Probeer een andere titel.');
  const now = state.watchlist.filter((m) => !m.coming), later = state.watchlist.filter((m) => m.coming).sort((a, b) => (a.released || '9').localeCompare(b.released || '9'));
  $('#list').innerHTML = state.watchlist.length ? now.map((m) => card(m, 'list')).join('')
    + (later.length ? `<div class="grid-head"><h2>🔭 Nog niet uit</h2><p>Poster en datum worden vanzelf aangevuld. Via Telegram hoor je het als ze te zien zijn.</p></div>${later.map((m) => card(m, 'list')).join('')}` : '')
    : empty('🍿', 'Je watchlist is leeg. Zoek een titel of pak er een uit je tips, hier of via Telegram.');
  renderArchive();
  if (state.tab === 'chat') renderChat();
  if (state.tab === 'together') renderTogether();
  if ($('#tg').open) renderTelegram();
}

// --- samen ---
const duoGroup = () => state.groups.find((g) => g.id === state.duo.group) || state.groups[0] || null;
const duoMembers = () => (duoGroup()?.members || []).filter((m) => !state.duo.away.includes(m.id));
const ICONS = { 2: '❤️', 1: '👍', 0: '😐', '-1': '👎' };
function renderTogether() {
  const d = state.duo, g = duoGroup(), { linked, bot } = state.telegram;
  $('#t-body').hidden = !g;
  const addUrl = bot ? `https://t.me/${esc(bot)}?startgroup=start` : null;
  $('#t-intro').innerHTML = g ? '' : `<div class="panel steps"><h3>👥 Samen kiezen met je vrienden</h3>
    <ol>${linked ? '' : '<li><b>Koppel eerst je Telegram</b>, dan weet de app wie je bent. <button class="link" data-open-tg>Koppelen</button></li>'}
    <li>Zet de bot in jullie Telegram-groep${addUrl ? `: <a href="${addUrl}" target="_blank" rel="noopener">kies een groep</a>` : ''}.</li>
    <li>Iedereen tikt daar op <b>Ik doe mee</b>.</li></ol><p>Daarna zie je hier wat bij jullie allemaal past, en kun je de groep laten stemmen.</p></div>`;
  if (!g) return;
  $('#t-groups').innerHTML = state.groups.length > 1 ? state.groups.map((x) => chip(x.id === g.id, `data-group="${x.id}"`, x.title)).join('') : '';
  $('#t-members').innerHTML = g.members.map((m) => chip(!d.away.includes(m.id), `data-member="${m.id}"`, m.me ? `${m.name} (jij)` : m.name)).join('');
  const few = g.members.filter((m) => m.rated < 5).map((m) => (m.me ? 'jou' : m.name));
  $('#t-hint').textContent = g.members.length < 2 ? 'Je bent nog de enige. Laat je vrienden in de groep op “Ik doe mee” tikken (of /meedoen typen).'
    : few.length ? `Van ${few.length > 1 ? `${few.slice(0, -1).join(', ')} en ${few.at(-1)}` : few[0]} weet ik nog weinig. Vijf oordelen of een geïmporteerde lijst maakt de tips meteen beter.` : '';
  $('#t-moods').innerHTML = state.moods.filter((m) => m.key !== 'verras').map((m) => chip(d.moods.includes(m.key), `data-mood="${m.key}"`, m.label)).join('');
  $('#t-type').innerHTML = [['all', 'Film of serie'], ['movie', 'Film'], ['tv', 'Serie']].map(([k, l]) => `<button data-type="${k}" class="${d.type === k ? 'active' : ''}">${l}</button>`).join('');
  $('#t-len').innerHTML = [[0, 'Lengte maakt niet uit'], [105, 'Korter dan 1u45'], [135, 'Korter dan 2u15']].map(([k, l]) => `<button data-len="${k}" class="${d.len === k ? 'active' : ''}">${l}</button>`).join('');
  $('#t-search').textContent = d.picks?.length ? '🔄 Andere titels' : '🔎 Zoek titels voor ons';
  $('#t-search').disabled = d.loading || !duoMembers().length;
  $('#t-vote').hidden = !d.picks?.length;
  $('#t-vote').disabled = d.chosen.length < 2;
  $('#t-vote').classList.toggle('subtle', d.chosen.length < 2);
  $('#t-search').classList.toggle('subtle', !!d.picks?.length);
  $('#t-vote').textContent = d.chosen.length < 2 ? 'Kies er minstens twee voor een stemming' : `🗳 Laat de groep stemmen (${d.chosen.length})`;
  $('#t-picks').innerHTML = d.loading ? '<div class="skeleton wide"></div>'.repeat(3) : d.error ? empty('⚠️', esc(d.error)) : !d.picks ? ''
    : d.picks.length ? d.picks.filter((m) => !seen(key(m))).map((m) => pickCard(m, 'group')).join('') : empty('🤔', d.shown.length ? 'Meer heb ik hier niet voor.' : 'Niets gevonden dat bij iedereen past en dat niemand al zag. Probeer andere of minder stemmingen.');
  const o = d.overview, nameOf = (id) => g.members.find((m) => m.id === id)?.name || '?';
  const verdicts = (x) => x.votes.map((v) => `${ICONS[v.score]} ${esc(v.name)}`).join(' ');
  const rows = (title, list) => (list.length ? `<div><h4>${title}</h4>${list.map((x) => `<p><b>${esc(x.title)}</b> ${verdicts(x)}</p>`).join('')}</div>` : '');
  $('#t-taste').innerHTML = o?.taste.shared ? `<div class="panel tastes"><div><h4>Zo eens zijn jullie het</h4>${o.taste.pairs.filter((p) => p.match != null).map((p) => `<p>${p.names.map(esc).join(' &amp; ')} <b>${p.match}%</b> <small>(${p.count} titel${p.count === 1 ? '' : 's'})</small></p>`).join('')}</div>
    ${rows('Vonden jullie allemaal goed', o.taste.loved.slice(0, 5))}${rows('Hier komen jullie niet uit', o.taste.split)}</div>` : '';
  $('#t-list').innerHTML = !o ? skeletons(6) : o.watchlist.length ? o.watchlist.map((m) => card({ ...m,
    whoHtml: `<div class="by"><span>📌 ${m.wants.map(nameOf).map(esc).join(', ')}</span>${m.seen.length ? `<span>👁 ${m.seen.map(nameOf).map(esc).join(', ')}</span>` : ''}</div>` }, 'group')).join('')
    : empty('📋', 'Nog niemand heeft iets op de watchlist staan.');
}
async function loadOverview() {
  const g = duoGroup(), d = state.duo;
  if (!g) return;
  const mark = `${g.id}:${state.version}`;
  if (d.loaded === mark) return;
  d.loaded = mark;
  try {
    const data = await api('GET', `/groups/${g.id}/overview`);
    if (duoGroup()?.id !== g.id) return;
    d.overview = data;
  } catch (err) { d.loaded = null; toast(err.message, true); }
  if (state.tab === 'together') renderTogether();
}
let duoSeq = 0;
async function loadDuo() {
  const d = state.duo, g = duoGroup(), seq = ++duoSeq;
  Object.assign(d, { loading: true, error: null, chosen: [] });
  renderTogether();
  try {
    const { results } = await api('POST', `/groups/${g.id}/picks`, { members: duoMembers().map((m) => m.id), moods: d.moods, type: d.type, maxRuntime: d.len || null, exclude: d.shown });
    if (seq !== duoSeq) return;
    d.picks = results; d.shown.push(...results.map(key));
  } catch (err) {
    if (seq !== duoSeq) return;
    d.picks = null; d.error = err.message;
  }
  d.loading = false;
  renderTogether();
}
/** Andere keuze: opnieuw beginnen in plaats van doorbladeren. */
const resetDuo = () => { duoSeq++; Object.assign(state.duo, { picks: null, shown: [], chosen: [], error: null, loading: false }); renderTogether(); };

/** Kaarten in de chat. Doe je er iets mee (oordeel, gezien, wegvegen), dan verdwijnt de kaart en blijft er een korte regel staan. */
function chatCards(cards) {
  const handled = (x) => state.done.has(key(x)) || (!x.known && (!!seen(key(x)) || state.hidden.includes(key(x))));
  const open = cards.filter((x) => !handled(x)), done = cards.filter(handled);
  const mark = (x) => { const a = seen(key(x)); return a ? ICON[a.score] || '👁' : '✕'; };
  return (open.length ? `<div class="rail chat-cards">${open.map((x) => card(x, 'chat')).join('')}</div>` : '')
    + (done.length ? `<div class="handled">${done.map((x) => `<button data-info data-key="${key(x)}">${mark(x)} ${esc(x.title)}</button>`).join('')}</div>` : '');
}
function renderChat() {
  const c = state.convo;
  const bubble = (m) => `<div class="msg ${m.role}">${esc(m.text)}${m.via === 'telegram' ? '<span class="via">via Telegram</span>' : ''}</div>`
    + chatCards(m.cards || []);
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
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Stuurt een bericht en wacht op het antwoord, ook als de verbinding onderweg wegvalt. Na ruim twee minuten geven we het op. */
async function askChat(text) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, '0')).join('');
  const until = Date.now() + 140e3;
  for (let sent = false; Date.now() < until; ) {
    try {
      // Dezelfde id nog eens sturen kan geen kwaad: de server begint er dan niet opnieuw aan.
      const res = await fetch(sent ? `/api/chat/${id}` : '/api/chat', { ...(sent ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, id }) }), signal: AbortSignal.timeout(30e3) });
      const data = await res.json();
      if (res.status === 401) showLogin();
      if (!res.ok) throw Object.assign(new Error(data.error || 'Er ging iets mis'), { final: true });
      if (!data.pending) return data;
      sent = true;
    } catch (err) {
      if (err.final) throw err;
      await wait(2000); // verbinding weg of te traag: opnieuw proberen
    }
  }
  throw new Error('Dit duurt te lang. Probeer het zo nog eens; onder “Voor jou” en “Samen” vind je intussen ook tips.');
}
async function sendChat() {
  const input = $('#chat-input'), text = input.value.trim(), c = state.convo;
  if (!text || c.busy) return;
  input.value = ''; input.style.height = '';
  c.messages.push({ role: 'user', text }); c.busy = true;
  renderChat(); $('#chat-log').lastElementChild?.scrollIntoView({ block: 'end' });
  try {
    const { reply, cards } = await askChat(text);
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
      <h4>Op je telefoon of een andere computer</h4>
      <p>Stuur <code>/web</code> naar ${botRef}: je krijgt een link waarmee je daar meteen bent ingelogd.</p>
      <button class="btn subtle" data-tg="unlink">Telegram ontkoppelen</button>
      <button class="btn subtle" data-tg="logout">Uitloggen op dit apparaat</button>`;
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
  if (data.unchanged || (data.version && data.version === state.version)) return;
  const wasLinked = state.telegram.linked;
  const taste = () => JSON.stringify([state.archive.map((a) => [key(a), a.score]), state.hidden, state.services]);
  const before = taste(), first = !state.allServices.length;
  if (!data.version) state.version = null; // antwoord op een wijziging: bij de volgende peiling het geheel ophalen
  Object.assign(state, data);
  if (!wasLinked && data.telegram.linked && state.code) { state.code = null; toast('Telegram gekoppeld 🎉'); }
  if (!first && before !== taste()) state.feedStale = true;
  render();
  if (state.tab === 'chat' && !state.convo.busy && state.chat.version !== state.convo.loaded) loadChat();
  if (state.tab === 'together' && state.version) loadOverview();
}
const refresh = () => api('GET', `/state${state.version ? `?v=${state.version}` : ''}`).then((data) => { apply(data); return true; }, () => false);

let feedSeq = 0;
async function loadFeed() {
  const seq = ++feedSeq;
  state.feed = null; state.feedError = null; state.feedStale = false;
  render();
  try {
    const data = await api('GET', `/feed?type=${state.rtype}${state.recent ? '&recent=1' : ''}`);
    if (seq !== feedSeq) return;
    state.feed = data.sections; state.profile = data.profile;
    // De vooruitblik komt er later bij, zodat de gewone tips er niet op hoeven te wachten.
    api('GET', '/upcoming').then(({ results }) => { if (seq === feedSeq) { state.ahead = results; render(); } }, () => {});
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
  const k = el.dataset.key;
  const [type, id] = k.split(':');
  const ref = { type, id: +id };
  const a = button.dataset.act;
  const dropCal = () => { if (state.cal) state.cal = state.cal.filter((m) => key(m) !== k); };
  const dropPick = () => { if (state.tonight.picks) state.tonight.picks = state.tonight.picks.filter((m) => key(m) !== k); };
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
      if (!clear) { state.done.add(k); closeInfo(); }
      toast(clear ? 'Oordeel gewist' : current ? 'Oordeel aangepast' : a === 'seen' ? 'Naar je archief, zonder oordeel' : 'Gearchiveerd, je tips worden hierop afgestemd');
    }
    if (a === 'hide') {
      const listed = state.watchlist.some((w) => key(w) === k);
      dropPick(); dropCal(); apply(await api('POST', '/hidden', ref));
      state.done.add(k); closeInfo();
      toast('Weg.', false, [['🚫 Niet mijn smaak', async () => { apply(await api('POST', '/hidden', { ...ref, kind: 'taste' })); toast('Duidelijk: minder in deze hoek'); }],
        ['↩ Ongedaan maken', async () => { apply(await api('DELETE', `/hidden/${type}/${id}`)); if (listed) apply(await api('POST', '/watchlist', ref)); state.done.delete(k); render(); toast('Teruggezet'); }]]);
    }
    if (a === 'unhide') { apply(await api('DELETE', `/hidden/${type}/${id}`)); state.done.delete(k); toast('Teruggezet: kan weer als tip langskomen'); }
    if (a === 'tastekind' || a === 'skipkind') { apply(await api('POST', '/hidden', { ...ref, kind: a === 'tastekind' ? 'taste' : 'skip' })); toast(a === 'tastekind' ? 'Telt nu mee in je smaak' : 'Telt niet meer mee in je smaak'); }
    if (a === 'restore') { apply(await api('POST', `/archive/${type}/${id}/restore`)); toast('Terug op je watchlist'); }
    if (a === 'unarchive') { apply(await api('DELETE', `/archive/${type}/${id}`)); toast('Uit je archief gehaald'); }
  } catch (err) { toast(err.message, true); }
  render();
  if ($('#info').open) renderInfo();
}

// --- infoscherm: tik op een poster ---
const infoCache = new Map();
function fetchInfo(k) {
  if (!infoCache.has(k)) {
    const job = api('GET', `/title/${k.replace(':', '/')}`);
    infoCache.set(k, job);
    job.catch(() => infoCache.delete(k));
    if (infoCache.size > 60) infoCache.delete(infoCache.keys().next().value);
  }
  return infoCache.get(k);
}
/** Wat we al van een titel weten, zodat het scherm meteen iets laat zien. */
const knownTitle = (k) => [state.ahead, state.feed?.flatMap((s) => s.items), state.tonight.picks, state.duo.picks, state.convo.messages.flatMap((m) => m.cards || []), state.results, state.cal, state.watchlist, state.archive, state.hiddenItems, state.duo.overview?.watchlist]
  .flatMap((l) => l || []).filter((m) => key(m) === k).sort((a, b) => (b.overview || '').length - (a.overview || '').length)[0];
async function openInfo(k) {
  const known = knownTitle(k), [type, id] = k.split(':');
  state.info = { key: k, data: { type, id: +id, title: '', ...known, genres: known?.genreNames || [] }, full: false, play: false, error: null };
  renderInfo();
  if (!$('#info').open) { $('#info').showModal(); history.pushState({ info: true }, ''); }
  $('#info').scrollTop = 0;
  try { const data = await fetchInfo(k); if (state.info?.key === k) Object.assign(state.info, { data, full: true }); } catch (err) { if (state.info?.key === k) state.info.error = err.message; }
  if (state.info?.key === k) renderInfo();
}
const closeInfo = () => { if ($('#info').open) $('#info').close(); };
$('#info').addEventListener('close', () => { state.info = null; $('#info-body').innerHTML = ''; if (history.state?.info) history.back(); });
window.addEventListener('popstate', closeInfo); // de terugknop van je telefoon sluit het scherm
function renderInfo() {
  const i = state.info;
  if (!i) return;
  const m = i.data, img = (path, size) => `https://image.tmdb.org/t/p/${size}${esc(path)}`;
  const facts = [m.year, m.runtime && `${m.runtime} min${m.type === 'tv' ? ' per afl.' : ''}`, m.seasons && `${m.seasons} seizoen${m.seasons === 1 ? '' : 'en'}`, m.rating && `★ ${m.rating}`].filter(Boolean).join(' · ');
  const yt = m.trailer ? `https://www.youtube.com/watch?v=${esc(m.trailer.key)}` : `https://www.youtube.com/results?search_query=${encodeURIComponent(`${m.title} ${m.year || ''} trailer`)}`;
  const names = (label, list) => (list?.length ? `<p><span>${label}</span> <b>${list.map(esc).join(', ')}</b></p>` : '');
  const svc = (list) => list.map((k) => esc(serviceName(k))).join(', ');
  const art = m.backdrop ? img(m.backdrop, 'w780') : m.poster ? img(m.poster, 'w500') : null;
  $('#info-body').innerHTML = `<div class="hero">${i.play && m.trailer ? `<iframe src="https://www.youtube-nocookie.com/embed/${esc(m.trailer.key)}?autoplay=1&playsinline=1&rel=0" title="Trailer" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
      : `${art ? `<img alt="" src="${art}">` : ''}${m.trailer ? '<button class="play" data-play>▶ Trailer</button>' : ''}`}</div>
    <article class="card info-card" data-key="${i.key}" data-ctx="info">
      <h3>${esc(m.title || 'Laden…')}</h3>
      <div class="year">${esc(facts)}${m.original && m.original !== m.title ? ` · ${esc(m.original)}` : ''}</div>
      ${m.genres?.length ? `<div class="year">${m.genres.map(esc).join(', ')}</div>` : ''}
      ${m.when && isComing(m) ? `<div class="when">🔭 ${esc(m.when)}</div>` : ''}${m.tagline ? `<p class="tagline">${esc(m.tagline)}</p>` : ''}
      <p class="plot">${esc(m.overview || (i.full ? 'Nog geen beschrijving beschikbaar.' : ''))}</p>
      <div class="actions">${mainButtons(m, 'info')}</div>${rateRow(m, 'info')}
      ${i.full ? `<div class="facts">${names(m.type === 'tv' ? 'Bedacht door' : 'Regie', m.makers)}${names('Scenario', m.writers)}
        ${m.services.length ? `<p><span>Te zien op</span> <b class="ok">${svc(m.services)}</b></p>` : ''}${m.others.length ? `<p><span>${m.services.length ? 'Ook op' : 'Niet op je diensten, wel op'}</span> ${svc(m.others)}</p>` : ''}</div>
      ${m.shows.length ? `<div class="shows">${m.shows.map((x) => `<a ${/^https?:/.test(x.url || '') ? `href="${esc(x.url)}"` : ''} target="_blank" rel="noopener">🎟 ${esc(x.cinema)} ${new Date(x.at).toLocaleString('nl-NL', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</a>`).join('')}</div>` : ''}
      ${m.cast.length ? `<h4>Cast</h4><div class="cast">${m.cast.map((c) => `<div><span class="face">${c.photo ? `<img loading="lazy" alt="" src="${img(c.photo, 'w185')}">` : esc(c.name[0])}</span><b>${esc(c.name)}</b><small>${esc(c.role)}</small></div>`).join('')}</div>` : ''}
      <div class="links"><a href="${yt}" target="_blank" rel="noopener">${m.trailer ? 'Trailer op YouTube' : 'Zoek trailer op YouTube'}</a>${m.imdb ? `<a href="${esc(m.imdb)}" target="_blank" rel="noopener">IMDb</a>` : ''}</div>`
      : i.error ? `<p class="year">⚠️ ${esc(i.error)}</p>` : '<div class="skeleton wide info-wait"></div>'}
    </article>`;
}
$('#info').addEventListener('click', (e) => {
  if (e.target === $('#info') || e.target.closest('[data-close]')) return closeInfo();
  if (e.target.closest('[data-play]')) { state.info.play = true; return renderInfo(); }
  const b = e.target.closest('[data-act]');
  if (b) act(b);
});
const infoTarget = (e) => e.target.closest?.('[data-info]');
const infoKey = (el) => el.dataset.key || el.closest('.card')?.dataset.key;
$('main').addEventListener('click', (e) => { const el = infoTarget(e); if (el) openInfo(infoKey(el)); });
$('main').addEventListener('keydown', (e) => { const el = infoTarget(e); if (el?.classList.contains('poster') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openInfo(infoKey(el)); } });
// Alvast ophalen zodra je vinger of muis op de poster komt: dat scheelt net het wachten.
$('main').addEventListener('pointerdown', (e) => { const el = infoTarget(e); if (el) fetchInfo(infoKey(el)).catch(() => {}); });

function showTab(tab) {
  state.tab = tab;
  document.querySelectorAll('nav [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const t of ['foryou', 'together', 'discover', 'watchlist', 'archive', 'chat']) $(`#${t}`).hidden = t !== tab;
  if (tab === 'chat') { renderChat(); if (state.convo.loaded !== state.chat.version || !state.convo.messages.length) loadChat(); $('#chat-input').focus(); }
  if (tab === 'together') { renderTogether(); loadOverview(); }
  window.scrollTo(0, 0);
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
$('#together').addEventListener('click', async (e) => {
  const d = state.duo, b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.openTg != null) { renderTelegram(); return $('#tg').showModal(); }
  if (b.id === 't-search') return loadDuo();
  if (b.id === 't-vote') {
    b.disabled = true;
    try {
      await api('POST', `/groups/${duoGroup().id}/vote`, { members: duoMembers().map((m) => m.id), titles: d.chosen.map((k) => ({ type: k.split(':')[0], id: +k.split(':')[1] })) });
      d.chosen = []; toast('De stemming staat in jullie Telegram-groep 🗳');
    } catch (err) { toast(err.message, true); }
    return renderTogether();
  }
  const { choose, group, member, mood, type, len } = b.dataset;
  if (choose) { d.chosen = d.chosen.includes(choose) ? d.chosen.filter((x) => x !== choose) : [...d.chosen, choose].slice(0, 6); return renderTogether(); }
  if (b.closest('.card')) return;
  if (group) { Object.assign(d, { group, away: [], overview: null, loaded: null }); resetDuo(); return loadOverview(); }
  if (member) d.away = d.away.includes(+member) ? d.away.filter((x) => x !== +member) : [...d.away, +member];
  else if (mood) d.moods = d.moods.includes(mood) ? d.moods.filter((x) => x !== mood) : [...d.moods, mood];
  else if (type) d.type = type;
  else if (len != null) d.len = +len;
  else return;
  resetDuo();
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
    if (action === 'logout') { await api('POST', '/logout'); location.replace('/'); }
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

// --- inloggen ---
async function showLogin() {
  if (!$('#login').hidden) return;
  document.body.className = 'locked';
  $('#login').hidden = false;
  $('#login-code').focus();
  const { bot } = await fetch('/api/login').then((r) => r.json()).catch(() => ({}));
  if (bot) { $('#login-bot').href = `https://t.me/${encodeURIComponent(bot)}`; $('#login-bot').hidden = false; }
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('POST', '/login', { code: $('#login-code').value }); location.replace('/'); } catch (err) { $('#login-error').textContent = err.message; }
});
/** Binnen Telegram geopend (Mini App): Telegram geeft mee wie je bent, dus inloggen gaat vanzelf. */
async function telegramLogin() {
  const initData = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
  if (!initData) return;
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.onload = () => { window.Telegram?.WebApp?.ready(); window.Telegram?.WebApp?.expand(); };
  document.head.append(script);
  await api('POST', '/login/telegram', { initData });
}
/** Link uit /web: ?login=CODE. De code verdwijnt meteen uit de adresbalk. */
async function linkLogin() {
  const code = new URLSearchParams(location.search).get('login');
  if (!code) return;
  history.replaceState(null, '', '/');
  await api('POST', '/login', { code });
  toast('Je bent ingelogd 👋');
}

let problem = null;
await linkLogin().catch((err) => { problem = err.message; });
await telegramLogin().catch((err) => { problem = err.message; });
const inside = await refresh();
document.body.classList.remove('starting');
if (problem) { $('#login-error').textContent = problem; if (inside) toast(problem, true); }
// Synchronisatie met Telegram en je vrienden: peil de server zolang het tabblad zichtbaar is.
setInterval(() => { if (!document.hidden && $('#login').hidden) { refresh(); if ($('#tg').open) renderTelegram(); } }, 4000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#login').hidden) refresh(); });
if (inside) { loadFeed(); runSearch(); }
