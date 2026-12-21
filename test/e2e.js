// End-to-end test: start de echte server met een echte SQLite-database en speelt web-, bot- en chatscenario's af.
// Telegram, TMDb en het taalmodel worden opgevangen door één lokale stand-in: er gaan geen echte berichten uit en het kost niets.
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const DB = 'data/e2e.db', PORT = 3987, SECRET = 'e2e-secret', CHAT = 4242;
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) rmSync(f, { force: true });

// --- stand-in voor api.telegram.org, api.themoviedb.org en api.anthropic.com ---
const G = { scifi: { id: 878, name: 'Sciencefiction' }, action: { id: 28, name: 'Actie' }, drama: { id: 18, name: 'Drama' }, war: { id: 10752, name: 'Oorlog' },
  crime: { id: 80, name: 'Misdaad' }, comedy: { id: 35, name: 'Komedie' }, family: { id: 10751, name: 'Familie' }, tvscifi: { id: 10765, name: 'Sci-Fi & Fantasy' }, mystery: { id: 9648, name: 'Mysterie' } };
const P = { nolan: { id: 525, name: 'Christopher Nolan' }, mann: { id: 638, name: 'Michael Mann' }, king: { id: 900, name: 'Paul King' }, wach: { id: 901, name: 'Lana Wachowski' },
  tarantino: { id: 138, name: 'Quentin Tarantino' }, zemeckis: { id: 24, name: 'Robert Zemeckis' }, gilligan: { id: 66633, name: 'Vince Gilligan' } };
const film = (id, title, date, genres, provider, runtime, director, extra = {}) =>
  ({ id, media_type: 'movie', title, release_date: date, poster_path: `/${id}.jpg`, vote_average: 8.1, vote_count: 9000, genres, provider, runtime, director, kw: director === P.nolan ? 1 : 2, overview: `Beschrijving van ${title}.`, ...extra });
const MOVIES = [
  film(27205, 'Inception', '2010-07-15', [G.scifi, G.action], 8, 148, P.nolan, { vote_average: 8.37 }),
  film(157336, 'Interstellar', '2014-11-05', [G.scifi, G.drama], 119, 169, P.nolan, { vote_average: 8.45 }),
  film(577922, 'Tenet', '2020-08-22', [G.scifi, G.action], 1899, 150, P.nolan, { vote_average: 7.2 }),
  film(872585, 'Oppenheimer', '2023-07-19', [G.drama, G.war], 0, 180, P.nolan, { vote_average: 8.0 }), // op geen enkele dienst, wel in de bioscoop
  film(374720, 'Dunkirk', '2017-07-19', [G.war, G.drama], 72, 106, P.nolan, { vote_average: 7.5 }), // alleen Videoland
  film(949, 'Heat', '1995-12-15', [G.crime, G.drama], 119, 170, P.mann),
  film(116149, 'Paddington', '2014-11-24', [G.comedy, G.family], 8, 95, P.king, { vote_average: 7.1 }),
  film(603, 'The Matrix', '1999-03-31', [G.scifi, G.action], 8, 136, P.wach),
  film(680, 'Pulp Fiction', '1994-09-10', [G.crime], 337, 154, P.tarantino, { vote_average: 8.5 }),
  film(13, 'Forrest Gump', '1994-06-23', [G.drama, G.comedy], 337, 142, P.zemeckis, { vote_average: 8.5 }),
  { id: 1396, media_type: 'tv', name: 'Breaking Bad <&>', first_air_date: '2008-01-20', poster_path: null, vote_average: 8.9, vote_count: 9000, genres: [G.drama, G.crime], provider: 8, episode_run_time: [47], creator: P.gilligan, kw: 2, overview: 'Scheikundeleraar wordt drugsbaron.' },
  { id: 1399, media_type: 'tv', name: 'Game of Thrones', first_air_date: '2011-04-17', poster_path: null, vote_average: 8.4, vote_count: 9000, genres: [G.drama, G.tvscifi], provider: 1899, episode_run_time: [60], kw: 2, overview: 'Strijd om de troon.', seasons: [{ season_number: 8, air_date: '2019-04-14' }] },
  { id: 66732, media_type: 'tv', name: 'Stranger Things', first_air_date: '2016-07-15', poster_path: null, vote_average: 8.6, vote_count: 9000, genres: [G.tvscifi, G.mystery], provider: 8, episode_run_time: [50], kw: 2, overview: 'Kinderen en het ondersteboven.', seasons: [{ season_number: 5, air_date: new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10) }] },
  { id: 500, media_type: 'person', name: 'Iemand' },
];
const brief = ({ genres, provider, director, creator, kw, runtime, episode_run_time, ...m }) => ({ ...m, genre_ids: (genres || []).map((g) => g.id) });
const sent = [];       // alle Telegram-API calls van de bot
const tmdbHits = [];   // alle TMDb-requests (om caching te controleren)
const aiHits = [];     // alle requests naar het taalmodel
let aiScript = [];
const jwHits = [];     // opgevraagde dagen bij JustWatch
const today = (plus = 0) => new Date(Date.now() + plus * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
// Wat er vandaag "nieuw" is op de diensten volgens de JustWatch-stand-in.
const JW_TODAY = [{ id: 577922, title: 'Tenet', pkg: 'mxx' }, { id: 374720, title: 'Dunkirk', pkg: 'vil' }, { id: 116149, title: 'Paddington', pkg: 'nfx' },
  { id: 13, title: 'Forrest Gump', pkg: 'dnp' }, { id: 680, title: 'Pulp Fiction', pkg: 'dnp' }, { id: 66732, title: 'Stranger Things', pkg: 'nfx', season: 5 },
  { id: 1399, title: 'Game of Thrones', pkg: 'mxx', season: 8 }]; // GoT: oude serie die net op HBO Max kwam; Stranger Things: echt nieuw seizoen     // antwoorden die de stand-in voor het taalmodel achter elkaar geeft
const aiText = (content) => ({ role: 'assistant', content });
const aiTool = (name, input) => ({ role: 'assistant', content: null, tool_calls: [{ id: `call_${aiHits.length}_${name}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] });
const mock = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = ''; for await (const c of req) body += c;
  let out, status = 200;
  if (url.pathname.startsWith('/bot')) {
    const method = url.pathname.split('/').pop();
    sent.push({ method, ...JSON.parse(body || '{}') });
    out = { ok: true, result: method === 'getMe' ? { username: 'e2e_film_bot' } : { message_id: 100 + sent.length } };
  } else if (url.pathname === '/llm/v1/chat/completions') {
    const request = JSON.parse(body);
    aiHits.push({ ...request, key: req.headers.authorization });
    const next = aiScript.shift() || aiText('Oké.');
    if (next.error) { status = next.error; out = { error: { message: 'Invalid API Key' } }; }
    else out = { id: `chatcmpl_${aiHits.length}`, object: 'chat.completion', model: request.model, choices: [{ index: 0, finish_reason: 'stop', message: typeof next === 'function' ? next(request) : next }] };
  } else if (url.pathname === '/justwatch/graphql') {
    // JustWatch: vandaag kwamen er een paar titels bij; andere dagen niets.
    const { variables } = JSON.parse(body);
    jwHits.push(variables.date);
    const edges = variables.date === today() ? JW_TODAY.filter((x) => variables.filter.packages.includes(x.pkg)).map((x) => ({
      newOffer: { monetizationType: 'FLATRATE', dateCreated: variables.date, package: { shortName: x.pkg } },
      node: x.season ? { objectType: 'SHOW_SEASON', content: { title: `Season ${x.season}`, externalIds: { tmdbId: `${x.id}:${x.season}` } }, show: { content: { title: x.title, originalReleaseYear: 2016, externalIds: { tmdbId: String(x.id) } } } }
        : { objectType: 'MOVIE', content: { title: x.title, originalReleaseYear: 2000, externalIds: { tmdbId: String(x.id) } } } })) : [];
    out = { data: { newTitles: { pageInfo: { endCursor: null, hasNextPage: false }, edges } } };
  } else if (url.pathname === '/vue/api/microservice/auth/token') {
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'microservicesToken=vue-e2e; Path=/' }).end('{}');
    return;
  } else if (url.pathname === '/vue/api/microservice/showings/cinemas/1008/films') {
    if (req.headers.authorization !== 'Bearer vue-e2e') status = 401;
    out = { result: [{ filmTitle: 'Oppenheimer (OV)', originalTitle: 'Oppenheimer', releaseDate: '2026-11-26T00:00:00', runningTime: 180, director: 'Christopher Nolan', filmUrl: '/films/oppenheimer',
      showingGroups: [0, 1].map((d) => ({ date: `${today(d)}T00:00:00`, sessions: [{ showTimeWithTimeZone: `${today(d)}T23:30:00+01:00`, bookingUrl: '/kopen/1', isSoldOut: false, attributes: [] }] })) }] };
  } else if (url.pathname === '/pathe/api/cinema/pathe-nijmegen/shows') {
    out = { days: {}, shows: {} };
  } else if (url.pathname === '/lux/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<div class="agenda-item-small " data-id="1"><a class="agenda-item-small__permalink" href="/lux/programma/inception/"></a>
      <li class="tag tag--type" data-name="Film">Film</li><p class="agenda-item-small__status" data-room="LUX 1" data-session-start-time="23:45"></p>
      <div class="agenda-item-small__title"><h2 class="title">Inception</h2></div></div>`);
    return;
  } else {
    tmdbHits.push(url.pathname + url.search);
    const p = url.pathname.replace('/3', '');
    const one = /^\/(movie|tv)\/(\d+)$/.exec(p);
    const ofType = (t) => MOVIES.filter((m) => m.media_type === t).map(brief);
    if (one) {
      const m = MOVIES.find((x) => x.id === +one[2] && x.media_type === one[1]);
      out = m && { ...m, keywords: { keywords: [{ id: m.kw, name: m.kw === 1 ? 'tijd' : 'overig' }] }, recommendations: { results: ofType(m.media_type).filter((x) => x.id !== m.id) },
        credits: { crew: m.director ? [{ ...m.director, job: 'Director' }] : [], cast: [] }, created_by: m.creator ? [m.creator] : [],
        'watch/providers': { results: { NL: { flatrate: [{ provider_id: m.provider }] } } } };
    } else if (/^\/discover\/(movie|tv)$/.test(p)) out = { results: +url.searchParams.get('page') > 1 ? [] : ofType(p.split('/')[2]) };
    else if (/^\/genre\/(movie|tv)\/list$/.test(p)) out = { genres: Object.values(G) };
    else if (p === '/search/multi') out = { results: MOVIES.filter((m) => (m.title || m.name).toLowerCase().includes(url.searchParams.get('query'))).map(brief) };
    else if (p === '/trending/all/week') out = { results: MOVIES.map(brief) };
    else if (p === '/search/movie') out = { results: MOVIES.filter((m) => m.media_type === 'movie' && m.title.toLowerCase().includes(url.searchParams.get('query'))).map(brief) };
  }
  res.writeHead(out ? status : 404, { 'content-type': 'application/json' }).end(JSON.stringify(out || { status_message: 'not found' }));
});
await new Promise((r) => mock.listen(0, r));
const mockUrl = `http://localhost:${mock.address().port}`;

// --- echte server starten ---
const env = { ...process.env, PORT, DATABASE_PATH: DB, TELEGRAM_API_BASE: mockUrl, LLM_RETRY_MS: '10', TELEGRAM_BOT_TOKEN: '123:e2e', TELEGRAM_WEBHOOK_SECRET: SECRET,
  TMDB_API_BASE: `${mockUrl}/3`, TMDB_API_KEY: 'e2e', LLM_API_KEY: 'sk-e2e', LLM_BASE_URL: `${mockUrl}/llm/v1/`, LLM_MODEL: 'e2e-model', GROQ_API_KEY: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '',
  JUSTWATCH_API: `${mockUrl}/justwatch/graphql`, JUSTWATCH_GAP_MS: '0', PATHE_BASE: `${mockUrl}/pathe`, VUE_BASE: `${mockUrl}/vue`, LUX_BASE: `${mockUrl}/lux`, VUE_TOKEN_WAIT_MS: '0' };
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { env, stdio: ['ignore', 'inherit', 'inherit'] });
const base = `http://localhost:${PORT}`;
for (let i = 0; ; i++) {
  if (await fetch(base).then((r) => r.ok, () => false)) break;
  if (i > 50) throw new Error('server startte niet');
  await new Promise((r) => setTimeout(r, 100));
}

// --- hulpjes ---
let cookie = '';
async function web(method, path, body) {
  const res = await fetch(base + path, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, set, data: await res.json().catch(() => null) };
}
let updateId = 1;
async function hook(update, secret = SECRET) {
  sent.length = 0;
  const res = await fetch(`${base}/api/telegram/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify({ update_id: updateId++, ...update }),
  });
  return res.status;
}
const from = { id: CHAT, first_name: 'Bors', username: 'borskip' };
const say = (text) => hook({ message: { message_id: updateId, chat: { id: CHAT, type: 'private' }, from, text } });
const press = (message, data) => hook({ callback_query: { id: `cb${updateId}`, from, data,
  message: { message_id: message.id, chat: { id: CHAT, type: 'private' }, reply_markup: message.reply_markup, text: message.text } } });
const show = (label) => {
  console.log(`\n── ${label}`);
  for (const s of sent) {
    if (s.method === 'sendChatAction') continue;
    console.log(`   [${s.method}] ${(s.text || '').replace(/\n/g, '\n     ')}`);
    for (const row of s.reply_markup?.inline_keyboard || []) console.log(`     ⌨  ${row.map((b) => `[${b.text} → ${b.callback_data}]`).join(' ')}`);
  }
};
const last = (method) => sent.findLast((s) => s.method === method);
const all = (method) => sent.filter((s) => s.method === method);
const buttons = (m) => (m?.reply_markup?.inline_keyboard || []).flat();
const getState = async () => (await web('GET', '/api/state')).data;
const titles = (list) => list.map((w) => w.title);
const inArchive = async (id) => (await getState()).archive.find((a) => a.id === id);
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log(`✔ ${name}`); };

try {
  await step('website en statische bestanden laden', async () => {
    for (const p of ['/', '/app.js', '/style.css']) assert.equal((await fetch(base + p)).status, 200, p);
    assert.equal((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 403);
    assert.equal((await fetch(`${base}/nope.js`)).status, 404);
    assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400, 'kapotte URL');
  });

  await step('web: sessie-cookie, lege watchlist en archief, niet gekoppeld', async () => {
    const r = await web('GET', '/api/state');
    assert.match(r.set, /uid=.+HttpOnly; SameSite=Lax/);
    assert.deepEqual([r.data.watchlist, r.data.archive, r.data.hidden], [[], [], []]);
    assert.deepEqual(r.data.telegram, { linked: false, name: null, bot: 'e2e_film_bot', notify: 'weekly', chat: true });
    assert.ok(r.data.moods.some((m) => m.key === 'spannend'));
    assert.equal((await web('GET', '/api/state')).set, null, 'tweede request mag geen nieuwe gebruiker maken');
  });

  await step('web: zoeken via TMDb + cache', async () => {
    const r = await web('GET', '/api/search?q=Interstellar');
    assert.equal(r.status, 200);
    assert.ok(r.data.results.find((m) => m.title === 'Interstellar' && m.type === 'movie'), 'Interstellar gevonden');
    const before = tmdbHits.length;
    await web('GET', '/api/search?q=%20interstellar%20'); // andere schrijfwijze, zelfde cache-key
    assert.equal(tmdbHits.length, before, 'tweede zoekopdracht komt uit de cache');
    assert.ok(new DatabaseSync(DB, { readOnly: true }).prepare('SELECT count(*) n FROM tmdb_cache').get().n >= 1, 'cache-rij in SQLite');
    const trending = (await web('GET', '/api/search?q=')).data.results;
    assert.ok(trending.length > 0 && trending.every((m) => ['movie', 'tv'].includes(m.type)), 'trending zonder personen');
  });

  await step('web: watchlist toevoegen en validatie', async () => {
    assert.deepEqual(titles((await web('POST', '/api/watchlist', { type: 'movie', id: 157336 })).data.watchlist), ['Interstellar']);
    await web('POST', '/api/watchlist', { type: 'movie', id: 157336 });
    assert.equal((await getState()).watchlist.length, 1, 'geen dubbele');
    assert.equal((await web('POST', '/api/watchlist', { type: 'person', id: 1 })).status, 400);
    assert.equal((await web('POST', '/api/watchlist', { type: 'movie', id: '1; DROP' })).status, 400);
    assert.equal((await web('GET', '/api/nope')).status, 404);
  });

  await step('web: archiveren haalt van de watchlist; oordeel wijzigen, wissen, terugzetten, verwijderen', async () => {
    let s = (await web('POST', '/api/archive', { type: 'movie', id: 157336, score: 2 })).data;
    assert.deepEqual(s.watchlist, [], 'van de watchlist af');
    assert.equal(s.archive[0].title, 'Interstellar');
    assert.equal(s.archive[0].score, 2);
    assert.ok(s.archive[0].seen_at > Date.now() - 5000);
    s = (await web('POST', '/api/archive', { type: 'movie', id: 157336 })).data;
    assert.equal(s.archive[0].score, 2, 'zonder score blijft het oordeel staan');
    assert.equal((await web('POST', '/api/archive', { type: 'movie', id: 157336, score: 1 })).data.archive[0].score, 1);
    assert.equal((await web('POST', '/api/archive', { type: 'movie', id: 157336, score: 0 })).data.archive[0].score, 0, 'oké (neutraal) kan ook');
    assert.equal((await web('POST', '/api/archive', { type: 'movie', id: 157336, score: 1 })).data.archive[0].score, 1);
    assert.equal((await web('POST', '/api/archive', { type: 'movie', id: 157336, score: null })).data.archive[0].score, null, 'oordeel gewist, blijft gezien');
    assert.equal((await web('POST', '/api/archive', { type: 'movie', id: 157336, score: 5 })).status, 400);
    s = (await web('POST', '/api/archive/movie/157336/restore')).data;
    assert.deepEqual([titles(s.watchlist), s.archive], [['Interstellar'], []], 'terug naar watchlist');
    await web('POST', '/api/archive', { type: 'movie', id: 157336 });
    assert.deepEqual((await web('DELETE', '/api/archive/movie/157336')).data.archive, []);
    s = (await web('POST', '/api/hidden', { type: 'movie', id: 116149 })).data;
    assert.deepEqual(s.hidden, ['movie:116149']);
    assert.deepEqual((await web('DELETE', '/api/hidden/movie/116149')).data.hidden, []);
    await web('POST', '/api/watchlist', { type: 'movie', id: 157336 });
  });

  await step('webhook: geweigerd zonder juist secret', async () => {
    assert.equal(await hook({ message: { chat: { id: CHAT }, from, text: '/start' } }, 'verkeerd'), 401);
    assert.equal(sent.length, 0, 'geen antwoord verstuurd bij fout secret');
  });

  await step('bot: /start', async () => {
    assert.equal(await say('/start'), 200);
    show('/start');
    assert.match(last('sendMessage').text, /Welkom, Bors/);
    assert.match(last('sendMessage').text, /Praat gewoon tegen me/);
    assert.match(last('sendMessage').text, /\/vanavond/);
    assert.equal(last('sendMessage').chat_id, CHAT);
  });

  let searchMsg;
  await step('bot: /zoek geeft resultaten met watchlist- en gezien-knoppen', async () => {
    await say('/zoek Inception');
    show('/zoek Inception');
    const m = last('sendMessage');
    assert.match(m.text, /Inception<\/b> \(2010\)/);
    assert.ok(buttons(m).find((b) => b.callback_data === 't:movie:27205' && /^➕ Inception \(2010\)/.test(b.text)));
    assert.ok(buttons(m).find((b) => b.callback_data === 'a:movie:27205'));
    assert.ok(buttons(m).every((b) => Buffer.byteLength(b.callback_data) <= 64));
    searchMsg = { id: 555, reply_markup: m.reply_markup };
    assert.equal(aiHits.length, 0, '/zoek gaat niet via het taalmodel');
  });

  await step('bot: knop zet film op watchlist (nog ongekoppelde chat)', async () => {
    await press(searchMsg, 't:movie:27205');
    const edit = last('editMessageReplyMarkup');
    assert.equal(edit.message_id, 555);
    assert.match(buttons(edit).find((b) => b.callback_data === 't:movie:27205').text, /^✅ Inception/);
    assert.match(last('answerCallbackQuery').text, /Inception staat op je watchlist/);
    searchMsg.reply_markup = edit.reply_markup;
    assert.deepEqual(titles((await getState()).watchlist), ['Interstellar'], 'web ziet dit nog niet: niet gekoppeld');
  });

  await step('bot: /gezien archiveert en vraagt om een oordeel', async () => {
    await say('/gezien pulp'); show('/gezien pulp');
    const pickBtn = buttons(last('sendMessage')).find((b) => b.callback_data === 'a:movie:680');
    assert.ok(pickBtn, 'knop voor Pulp Fiction');
    await press({ id: 600, reply_markup: last('sendMessage').reply_markup }, 'a:movie:680'); show('knop a:movie:680');
    assert.match(last('answerCallbackQuery').text, /Gearchiveerd/);
    const ask = last('sendMessage');
    assert.match(ask.text, /Pulp Fiction \(1994\)<\/b> staat in je archief/);
    assert.deepEqual(buttons(ask).map((b) => b.callback_data), ['s:movie:680:2', 's:movie:680:1', 's:movie:680:0', 's:movie:680:-1']);
    await press({ id: 601, reply_markup: ask.reply_markup }, 's:movie:680:1');
    assert.match(last('editMessageText').text, /👍 Leuk – <b>Pulp Fiction/);
  });

  await step('bot: /koppel met foute en lege code', async () => {
    await say('/koppel ZZZZZZ');
    assert.match(last('sendMessage').text, /ongeldig of verlopen/);
    await say('/koppel');
    assert.match(last('sendMessage').text, /Gebruik: <code>\/koppel CODE/);
  });

  await step('koppelen: watchlist en archief uit de chat worden samengevoegd', async () => {
    const old = (await web('POST', '/api/link-code')).data.code;
    const { code, expiresAt } = (await web('POST', '/api/link-code')).data;
    assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
    assert.ok(expiresAt > Date.now());
    if (old !== code) { await say(`/koppel ${old}`); assert.match(last('sendMessage').text, /ongeldig/, 'oude code vervalt'); }
    await say(`/koppel ${code.toLowerCase()}`); show(`/koppel ${code.toLowerCase()}`);
    assert.match(last('sendMessage').text, /Gekoppeld!.*2 titel\(s\)/s);
    const s = await getState();
    assert.equal(s.telegram.linked, true);
    assert.equal(s.telegram.name, '@borskip');
    assert.deepEqual(titles(s.watchlist).sort(), ['Inception', 'Interstellar']);
    assert.deepEqual(s.archive.map((a) => [a.title, a.score]), [['Pulp Fiction', 1]]);
    await say(`/koppel ${code}`);
    assert.match(last('sendMessage').text, /ongeldig/, 'code is eenmalig');
  });

  await step('sync bot → web: knop nogmaals haalt film van de lijst', async () => {
    await press(searchMsg, 't:movie:27205');
    assert.match(buttons(last('editMessageReplyMarkup'))[0].text, /^➕/);
    assert.deepEqual(titles((await getState()).watchlist), ['Interstellar']);
  });

  await step('sync web → bot: /watchlist; gezien verhuist naar archief en vraagt oordeel; verwijderen', async () => {
    await web('POST', '/api/watchlist', { type: 'tv', id: 1396 });
    await say('/watchlist'); show('/watchlist');
    const m = last('sendMessage');
    assert.match(m.text, /Je watchlist<\/b> \(2\)/);
    assert.match(m.text, /📺 <b>Breaking Bad &lt;&amp;&gt; \(2008\)/, 'HTML ge-escaped');
    const msg = { id: 777, reply_markup: m.reply_markup };

    await press(msg, 'w:tv:1396'); show('knop w:tv:1396');
    assert.match(last('editMessageText').text, /Je watchlist<\/b> \(1\)/);
    const ask = last('sendMessage');
    assert.match(ask.text, /Wat vond je ervan/);
    let s = await getState();
    assert.deepEqual(titles(s.watchlist), ['Interstellar']);
    assert.equal(s.archive.find((a) => a.id === 1396).score, null);
    await press({ id: 778, reply_markup: ask.reply_markup }, 's:tv:1396:2');
    assert.equal((await inArchive(1396)).score, 2);

    await press(msg, 'r:movie:157336');
    assert.match(last('editMessageText').text, /watchlist is leeg/);
    assert.match(last('answerCallbackQuery').text, /Verwijderd/);
    assert.deepEqual((await getState()).watchlist, []);
  });

  await step('import op de website: titels herkennen (jaartal, oordeel, onbekend, dubbel) en archiveren', async () => {
    const text = ['1. Inception (2010) ❤️', '- The Matrix 1999', 'Heat, 1995  7/10', 'Paddington 👎', 'Deze Film Bestaat Niet', 'inception', 'Forrest Gump ★★★★★'].join('\n');
    const items = (await web('POST', '/api/import/preview', { text })).data.items;
    console.log('   ' + items.map((x) => `${x.raw} → ${x.match ? x.match.title : '✖'}${x.hasScore ? ` [${x.score}]` : ''}${x.dup ? ' (dubbel)' : ''}`).join('\n   '));
    assert.deepEqual(items.map((x) => x.match?.id ?? null), [27205, 603, 949, 116149, null, null, 13]);
    assert.deepEqual(items.map((x) => (x.hasScore ? x.score : 'x')), [2, 'x', 1, -1, 'x', 'x', 2]);
    assert.ok(items[5].dup && items.slice(0, 4).every((x) => x.sure));
    const meh = (await web('POST', '/api/import/preview', { text: 'Heat 😐\nInception 5/10\nThe Matrix ★★' })).data.items;
    assert.deepEqual(meh.map((x) => x.score), [0, 0, 0], 'oké (neutraal) uit 😐, 5/10 en twee sterren');
    assert.equal((await web('POST', '/api/import/preview', { text: '  ' })).status, 400);
    const r = (await web('POST', '/api/import', { items: items.filter((x) => x.match && x.match.id !== 13).map((x) => ({ ...x.match, score: x.hasScore ? x.score : 1 })) })).data;
    assert.deepEqual([r.added, r.updated, r.failed], [4, 0, 0]);
    const scores = Object.fromEntries(r.state.archive.map((a) => [a.title, a.score]));
    assert.deepEqual([scores.Inception, scores['The Matrix'], scores.Heat, scores.Paddington], [2, 1, 1, -1]);
    assert.deepEqual(titles(r.state.archive).slice(0, 4), ['Inception', 'The Matrix', 'Heat', 'Paddington'], 'volgorde van de lijst blijft bewaard');
    assert.equal((await web('POST', '/api/import', { items: [] })).status, 400);
  });

  await step('feed: rijen op smaak, alleen eigen diensten, zonder wat je al kent; makers in het profiel', async () => {
    await web('POST', '/api/watchlist', { type: 'movie', id: 157336 });
    const { sections, profile } = (await web('GET', '/api/feed')).data;
    for (const s of sections) console.log(`   ▸ ${s.title}: ${s.items.map((m) => `${m.title} [${m.services.join(',') || (m.elsewhere ? 'elders' : '-')}]`).join(' · ')}`);
    console.log('   profiel:', JSON.stringify(profile));
    assert.equal(profile.count, 6);
    assert.ok(profile.genres.includes('Sciencefiction'), 'smaakprofiel heeft genres');
    const known = new Set((await getState()).archive.map((a) => `${a.type}:${a.id}`));
    const flat = sections.flatMap((s) => s.items);
    assert.equal(new Set(flat.map((m) => `${m.type}:${m.id}`)).size, flat.length, 'geen titel in twee rijen');
    assert.ok(flat.every((m) => !known.has(`${m.type}:${m.id}`)), 'niets wat al in het archief staat');
    const row = (k) => sections.find((s) => s.key === k);
    assert.deepEqual(titles(row('watchlist').items), ['Interstellar'], 'watchlist-titel die op je diensten staat');
    assert.ok(sections.every((s) => ['watchlist', 'fresh', 'cinema', 'soon'].includes(s.key)), 'alleen nieuw en bioscoop, geen oude catalogus');
    assert.ok(row('fresh').items.every((m) => m.services.length && /^(Nieuw|Seizoen \d+) sinds /.test(m.when)), 'nieuw: op eigen dienst, met datum');
    assert.ok(row('fresh').items.some((m) => m.title === 'Tenet' && /Omdat je Inception geweldig vond/.test(m.reason)), 'reden verwijst naar favoriet');
    assert.ok(row('fresh').items.some((m) => m.title === 'Stranger Things' && /^Seizoen 5 sinds .* op Netflix$/.test(m.when)), 'nieuw seizoen met dienst');
    assert.ok(!flat.some((m) => m.title === 'Dunkirk'), 'Dunkirk staat alleen op Videoland');
    assert.ok(row('cinema').items.some((m) => m.title === 'Oppenheimer' && /Vue Nijmegen · (vandaag|\d+ \w+\.?) \d\d:\d\d/.test(m.when)), 'bioscoopfilm met bioscoop en tijd');
    assert.ok(!flat.some((m) => m.title === 'Inception'), 'gezien bij LUX telt niet als tip');
    assert.ok(jwHits.length >= 30 && jwHits.includes(today()), 'JustWatch: een maand terug opgehaald');
    assert.ok((await web('GET', '/api/feed?type=tv')).data.sections.flatMap((s) => s.items).every((m) => m.type === 'tv'));
  });

  await step('feed: dienst wisselen en "niet voor mij" werken door; afstemlijst', async () => {
    assert.deepEqual((await web('PUT', '/api/services', { services: ['netflix'] })).data.services, ['netflix']);
    assert.equal((await web('PUT', '/api/services', { services: ['bogus'] })).status, 400);
    let flat = (await web('GET', '/api/feed')).data.sections.filter((s) => s.key === 'fresh').flatMap((s) => s.items);
    assert.ok(flat.length && flat.every((m) => m.services.join() === 'netflix'), 'alleen wat nieuw is op Netflix');
    await web('PUT', '/api/services', { services: ['netflix', 'prime', 'disney', 'hbo', 'npo', 'videoland'] });
    flat = (await web('GET', '/api/feed')).data.sections.flatMap((s) => s.items);
    const dunkirk = flat.find((m) => m.title === 'Dunkirk');
    assert.ok(dunkirk?.available, 'Dunkirk verschijnt nu Videoland aan staat');
    assert.match(dunkirk.reason, /Christopher Nolan|Omdat je/, 'reden noemt maker of favoriet');
    await web('POST', '/api/hidden', { type: 'movie', id: 374720 });
    flat = (await web('GET', '/api/feed')).data.sections.flatMap((s) => s.items);
    assert.ok(!flat.some((m) => m.id === 374720), 'verborgen titel komt niet terug');
    const cal = (await web('GET', '/api/calibrate')).data.results;
    assert.ok(cal.length > 0 && !cal.some((m) => [27205, 374720].includes(m.id)), 'afstemlijst zonder geziene en verborgen titels');
  });

  await step('vanavond: stemming, speelduur en "andere drie"', async () => {
    const tonight = async (body) => (await web('POST', '/api/tonight', body)).data.results;
    const scifi = await tonight({ mood: 'episch' });
    console.log('   episch:', scifi.map((m) => `${m.title} (${m.runtime} min) – ${m.reason}`).join(' | '));
    assert.ok(scifi.length && scifi.length <= 3);
    assert.equal(scifi[0].title, 'Interstellar', 'watchlist-titel in de juiste stemming gaat voor');
    assert.match(scifi[0].reason, /^Staat al op je watchlist/);
    assert.ok(scifi.every((m) => m.overview && m.available));
    const short = await tonight({ mood: 'verras', type: 'movie', maxRuntime: 145 });
    assert.ok(short.length && short.every((m) => m.type === 'movie' && m.runtime <= 145), 'alleen korte films');
    const other = await tonight({ mood: 'episch', exclude: scifi.map((m) => `${m.type}:${m.id}`) });
    assert.ok(!other.some((m) => scifi.some((x) => x.id === m.id)), 'andere titels dan de eerste keer');
    assert.deepEqual(titles(await tonight({ mood: 'licht', type: 'movie' })), ['Forrest Gump'], 'alleen luchtige films (Paddington is afgekeurd en valt weg)');
    assert.deepEqual(await tonight({ mood: 'licht', type: 'movie', maxRuntime: 100 }), [], 'niets wat aan alles voldoet');
  });

  await step('bot: /tips, /vanavond en /tip met kaarten', async () => {
    await say('/tips'); show('/tips');
    const tips = last('sendMessage');
    assert.match(tips.text, /Nieuw voor jou/);
    assert.match(tips.text, /📅 Nieuw sinds|📅 Vue Nijmegen/, 'wanneer en waar');
    assert.match(tips.text, /Jouw smaak: /);
    assert.ok(buttons(tips).some((b) => /^t:/.test(b.callback_data)) && buttons(tips).some((b) => /^a:/.test(b.callback_data)));

    await say('/vanavond');
    const menu = buttons(last('sendMessage'));
    assert.ok(menu.some((b) => b.callback_data === 'v:spannend'), 'stemming aanvinken');
    assert.ok(menu.some((b) => b.callback_data === 'm:verras:1'), 'zoek zonder keuze');
    await press({ id: 800, reply_markup: last('sendMessage').reply_markup }, 'm:episch:1'); show('vanavond: episch');
    const cards = all('sendMessage').filter((m) => buttons(m).some((b) => /^h:/.test(b.callback_data)));
    assert.ok(cards.length >= 1 && cards.length <= 3);
    assert.match(cards[0].text, /Interstellar \(2014\)<\/b>\n⭐ 8\.5 · 169 min · Prime Video/);
    assert.match(buttons(cards[0])[0].text, /^✅ Watchlist/, 'staat al op de watchlist');

    await say('/tip'); show('/tip');
    const tip = last('sendMessage');
    assert.match(tip.text, /💡 <b>Tip<\/b>/);
    const tipKey = buttons(tip).find((b) => /^h:/.test(b.callback_data)).callback_data.slice(2);
    assert.ok(buttons(tip).some((b) => b.callback_data === 'n:x'), 'knop "andere tip"');
    await press({ id: 801, reply_markup: tip.reply_markup }, 'n:x');
    const second = last('sendMessage');
    assert.ok(!buttons(second).some((b) => b.callback_data === `h:${tipKey}`), 'niet twee keer dezelfde tip');
    await press({ id: 802, reply_markup: tip.reply_markup }, `h:${tipKey}`);
    assert.match(last('answerCallbackQuery').text, /tip ik niet meer/);
    assert.ok((await getState()).hidden.includes(tipKey));
  });

  await step('bot: lijst sturen importeert naar het archief', async () => {
    await say('Forrest Gump\nStranger Things\nGame of Thrones (2011)\nOnzin Titel Xyz'); show('lijst gestuurd');
    const m = last('sendMessage');
    assert.match(m.text, /Ik herken <b>3<\/b> van de 4 titels/);
    assert.match(m.text, /Niet gevonden \(1\): Onzin Titel Xyz/);
    assert.equal(aiHits.length, 0, 'een lijst gaat niet via het taalmodel');
    await press({ id: 810, reply_markup: m.reply_markup }, 'i:2'); show('import bevestigd');
    assert.match(last('editMessageText').text, /<b>3<\/b> titel\(s\) in je archief gezet/);
    assert.equal((await inArchive(13)).score, 2);
    assert.equal((await inArchive(66732)).source, 'import');
    await press({ id: 810, reply_markup: m.reply_markup }, 'i:2');
    assert.match(last('answerCallbackQuery').text, /al verwerkt of verlopen/, 'niet twee keer importeren');
  });

  await step('bot: /archief met telling en zoeken', async () => {
    await say('/archief'); show('/archief');
    assert.match(last('sendMessage').text, /Je archief<\/b> – 9 gezien\n❤️ 5 · 👍 3 · 😐 0 · 👎 1 · zonder oordeel 0/);
    await say('/archief matrix');
    assert.match(last('sendMessage').text, /Gevonden voor <b>matrix<\/b>:\n👍 🎬 The Matrix \(1999\)/);
  });

  await step('meldingen: instellen via bot en website; planner bepaalt wie aan de beurt is', async () => {
    await say('/meldingen');
    assert.match(last('sendMessage').text, /Nu: <b>Elke vrijdag<\/b>/);
    await press({ id: 820, reply_markup: last('sendMessage').reply_markup }, 'o:daily');
    assert.match(last('editMessageText').text, /Nu: <b>Elke avond<\/b>/);
    assert.equal((await getState()).telegram.notify, 'daily');
    assert.equal((await web('PUT', '/api/notify', { mode: 'soms' })).status, 400);
    assert.equal((await web('PUT', '/api/notify', { mode: 'weekly' })).data.telegram.notify, 'weekly');
    const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `
      import { isDue } from './src/notify.js';
      const u = (notify, last) => ({ telegram_chat_id: 1, notify, last_tip_at: last });
      const fri = new Date('2026-12-04T17:30:00+01:00'), thu = new Date('2026-12-03T19:30:00+01:00');
      console.log(JSON.stringify([isDue(u('weekly'), fri), isDue(u('weekly'), thu), isDue(u('weekly', fri.getTime() - 60e3), fri), isDue(u('weekly'), new Date('2026-12-04T16:59:00+01:00')),
        isDue(u('daily'), thu), isDue(u('daily', thu.getTime() - 864e5), thu), isDue(u('off'), fri), isDue({ notify: 'daily' }, thu), isDue(u('daily'), new Date('2026-12-03T23:10:00+01:00'))]));`],
    { env: { ...env, DATABASE_PATH: 'data/e2e-notify.db' }, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out), [true, false, false, false, true, true, false, false, false]);
    for (const f of ['', '-wal', '-shm']) rmSync(`data/e2e-notify.db${f}`, { force: true });
  });

  await step('chat: het taalmodel archiveert via tools, toont kaarten en onthoudt het gesprek', async () => {
    await web('DELETE', '/api/archive/movie/949');
    aiScript = [aiTool('search_titles', { query: 'heat' }), aiTool('mark_seen', { type: 'movie', id: '949', verdict: 'geweldig' }), aiText('<think>even nadenken</think>**Heat** staat in je archief als geweldig. Goeie keuze!')];
    await say('Gisteren Heat gezien, echt geweldig'); show('chat: gezien');
    assert.equal(aiHits.length, 3);
    const first = aiHits[0];
    assert.equal(first.model, 'e2e-model');
    assert.equal(first.key, 'Bearer sk-e2e', 'sleutel uit de omgeving');
    assert.equal(first.messages[0].role, 'system');
    assert.match(first.messages[0].content, /filmvriend/);
    const toolNames = first.tools.map((t) => t.function.name);
    assert.ok(['search_titles', 'mark_seen', 'recommend', 'show_cards', 'get_taste_profile'].every((n) => toolNames.includes(n)));
    assert.ok(first.tools.every((t) => t.type === 'function' && t.function.description), 'tools in OpenAI-vorm');
    assert.equal(first.tools.find((t) => t.function.name === 'get_watchlist').function.parameters, undefined, 'tool zonder argumenten heeft geen leeg schema');
    assert.match(first.messages.at(-1).content, /^\[context van de app: .*archief: \d+ gezien.*\]\n\nGisteren Heat gezien/s);
    const toolMsg = (hit) => hit.messages.at(-1);
    assert.equal(toolMsg(aiHits[1]).role, 'tool');
    assert.equal(toolMsg(aiHits[1]).tool_call_id, aiHits[1].messages.at(-2).tool_calls[0].id, 'antwoord hoort bij de juiste aanroep');
    assert.equal(JSON.parse(toolMsg(aiHits[1]).content).results[0].id, 949, 'zoekresultaat gaat terug naar het model');
    assert.deepEqual(JSON.parse(toolMsg(aiHits[2]).content), { ok: true, title: 'Heat', year: '1995', newly_archived: true, in_archive: true, verdict: 'geweldig' }, 'id als tekst wordt geaccepteerd');
    const reply = last('sendMessage');
    assert.equal(reply.text, 'Heat staat in je archief als geweldig. Goeie keuze!', 'denkstappen en Markdown zijn eruit');
    assert.equal(reply.parse_mode, undefined, 'tekst van het model gaat zonder opmaak');
    assert.ok(sent.some((s) => s.method === 'sendChatAction'), '"aan het typen"');
    const heat = await inArchive(949);
    assert.deepEqual([heat.score, heat.source], [2, 'chat']);

    aiHits.length = 0;
    aiScript = [aiTool('recommend', { kind: 'tonight', type: 'movie' }), (req) => {
      const tips = JSON.parse(req.messages.at(-1).content).results;
      return aiTool('show_cards', { titles: tips.slice(0, 2).map((t) => ({ type: t.type, id: t.id, note: 'Past bij je.' })) });
    }, aiText('Deze twee zou ik pakken.')];
    await say('en wat kijk ik vanavond? iets spannends'); show('chat: tips met kaarten');
    assert.deepEqual(aiHits[0].messages.slice(0, 3).map((m) => m.role), ['system', 'user', 'assistant'], 'vorige beurt gaat mee');
    assert.equal(aiHits[0].messages[1].content, 'Gisteren Heat gezien, echt geweldig');
    assert.match(aiHits[0].messages[2].content, /Goeie keuze!\n\[titels uit deze beurt: .*Heat \(movie:949\)/);
    const cards = all('sendMessage').filter((m) => buttons(m).some((b) => /^t:/.test(b.callback_data)));
    assert.ok(cards.length >= 1, 'kaarten met knoppen');
    assert.match(cards[0].text, /<i>Past bij je\.<\/i>/);
    assert.equal(last('sendMessage').text, 'Deze twee zou ik pakken.');

    aiHits.length = 0;
    const before = (await getState()).archive.length;
    aiScript = [aiTool('mark_seen', { type: 'film', id: 'Heat' }), { role: 'assistant', content: null, tool_calls: [{ id: 'c9', type: 'function', function: { name: 'bestaat_niet', arguments: '{kapot' } }] }, aiText('Dat lukte niet, welke titel bedoel je?')];
    await say('markeer die als gezien');
    assert.match(JSON.parse(aiHits[1].messages.at(-1).content).error, /type moet "movie" of "tv"/, 'verzonnen type en id worden geweigerd');
    assert.match(JSON.parse(aiHits[2].messages.at(-1).content).error, /geen geldige JSON/);
    assert.equal((await getState()).archive.length, before, 'er is niets opgeslagen');

    await say('/reset');
    aiHits.length = 0; aiScript = [{ error: 503 }, aiText('Daar ben ik weer.')];
    await say('hallo');
    assert.equal(aiHits[0].messages.length, 2, '/reset wist het gesprek');
    assert.equal(last('sendMessage').text, 'Daar ben ik weer.', 'na een storing probeert de bot het opnieuw');
    aiScript = [{ error: 429 }, { error: 429 }, { error: 429 }];
    await say('hallo');
    assert.match(last('sendMessage').text, /gratis limiet .* bereikt.*\/vanavond en \/tips/s);
    aiScript = [{ error: 401 }];
    await say('hallo');
    assert.match(last('sendMessage').text, /sleutel voor het taalmodel wordt niet geaccepteerd/);
  });

  await step('bot: /nieuw en /bios; vanavond naar de bios', async () => {
    await say('/nieuw'); show('/nieuw');
    assert.match(last('sendMessage').text, /Nieuw op je diensten<\/b> – afgelopen 30 dagen[\s\S]*📅 (Nieuw|Seizoen)/);
    assert.ok(!/Oppenheimer/.test(last('sendMessage').text), 'bioscoopfilm hoort niet bij /nieuw');
    await web('DELETE', '/api/hidden/movie/872585'); // werd bij /tip als "niet voor mij" verborgen
    await say('/bios'); show('/bios');
    assert.match(last('sendMessage').text, /In de bioscoop[\s\S]*Oppenheimer \(2023\)[\s\S]*📅 Vue Nijmegen/);
    const r = (await web('POST', '/api/tonight', { mood: 'bios' })).data.results;
    assert.deepEqual(titles(r), ['Oppenheimer']);
    assert.ok(r[0].shows.length && r[0].shows.every((x) => x.cinema === 'Vue Nijmegen' && x.url.endsWith('/kopen/1')), 'voorstellingen met boekingslink');
    assert.ok(buttons(last('sendMessage')).some((b) => /^🎟 /.test(b.text) && b.url?.endsWith('/kopen/1')), 'boekknop in /bios');
  });

  await step('nieuwe seizoenen: alleen echt nieuwe; "alleen nieuwe releases"', async () => {
    await web('POST', '/api/archive', { type: 'tv', id: 1399, score: 2 });  // Game of Thrones geweldig, maar seizoen 8 is van 2019
    await web('POST', '/api/archive', { type: 'tv', id: 66732, score: 2 }); // Stranger Things geweldig, seizoen 5 is net uit
    const flat = (await web('GET', '/api/feed')).data.sections.flatMap((s) => s.items);
    assert.ok(!flat.some((m) => m.id === 1399), 'gezien en alleen opnieuw op een dienst gezet: geen tip');
    const st = flat.find((m) => m.id === 66732);
    assert.match(st?.reason || '', /Nieuw seizoen van een serie die je geweldig vond/);
    const recent = (await web('GET', '/api/feed?recent=1')).data.sections.filter((s) => s.key !== 'watchlist').flatMap((s) => s.items);
    assert.deepEqual(titles(recent), ['Stranger Things'], 'alleen wat zelf ook nieuw is (Tenet van 2020 valt weg)');
    assert.deepEqual(titles((await web('POST', '/api/tonight', { mood: 'vers' })).data.results), ['Stranger Things'], 'stemming gloednieuw');
    await say('/nieuw'); show('/nieuw');
    const msg = last('sendMessage');
    const toggle = buttons(msg).find((b) => b.callback_data === 'f:new:1');
    assert.ok(toggle, 'knop "alleen nieuwe releases"');
    await press({ id: 900, reply_markup: msg.reply_markup }, 'f:new:1'); show('alleen nieuwe releases');
    const edited = last('editMessageText');
    assert.match(edited.text, /alleen nieuwe releases[\s\S]*Stranger Things/);
    assert.ok(!/Tenet/.test(edited.text));
    assert.ok(buttons(edited).some((b) => b.callback_data === 'f:new:0'), 'en weer terug');
    await say('/nieuw vers');
    assert.match(last('sendMessage').text, /alleen nieuwe releases/);
  });

  await step('webchat: zelfde gesprek als Telegram, kaarten op de website', async () => {
    aiHits.length = 0;
    aiScript = [aiText('Hoi via Telegram.')];
    await say('ik ben er weer');
    const state = await getState();
    assert.ok(state.chat.enabled && state.chat.version > 0, 'website ziet dat er gepraat is');
    let convo = (await web('GET', '/api/chat')).data.messages;
    assert.deepEqual(convo.slice(-2).map((m) => [m.role, m.text, m.via]), [['user', 'ik ben er weer', 'telegram'], ['assistant', 'Hoi via Telegram.', 'telegram']]);
    aiHits.length = 0;
    aiScript = [aiTool('recommend', { kind: 'cinema' }), (req) => {
      const tips = JSON.parse(req.messages.at(-1).content).results;
      assert.equal(tips[0].title, 'Oppenheimer');
      assert.ok(tips[0].when, 'model krijgt wanneer/waar mee');
      return aiTool('show_cards', { titles: [{ type: 'movie', id: tips[0].id, note: 'Nolan, en je vond Inception geweldig.' }] });
    }, aiText('Ga naar Oppenheimer!')];
    const r = await web('POST', '/api/chat', { text: 'wat moet ik in de bios zien?' });
    assert.equal(r.data.reply, 'Ga naar Oppenheimer!');
    assert.deepEqual(r.data.cards.map((c) => [c.title, c.reason]), [['Oppenheimer', 'Nolan, en je vond Inception geweldig.']]);
    assert.ok(aiHits[0].messages.some((m) => m.content === 'ik ben er weer'), 'Telegram-beurt gaat mee in het webgesprek');
    assert.match(aiHits[0].messages.at(-1).content, /gesprek via de website/);
    assert.match(aiHits[0].messages[0].content, /afgelopen 30 dagen op de eigen diensten/, 'instructie: standaard alleen nieuw en bios');
    convo = (await web('GET', '/api/chat')).data.messages;
    assert.equal(convo.at(-1).cards[0].title, 'Oppenheimer', 'kaarten blijven bewaard');
    assert.ok(!convo.some((m) => /titels uit deze beurt/.test(m.text)), 'interne notities niet zichtbaar');
    aiHits.length = 0; aiScript = [aiText('Oké.')];
    await say('leuk');
    assert.ok(aiHits[0].messages.some((m) => /Ga naar Oppenheimer!/.test(m.content || '')), 'Telegram weet wat er op de website gezegd is');
    assert.equal((await web('POST', '/api/chat', { text: '  ' })).status, 400);
    assert.deepEqual((await web('DELETE', '/api/chat')).data.messages, []);
  });

  await step('meldingen: persoonlijk bericht over wat nieuw is en past, anders niets', async () => {
    const run = (code) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], { env: { ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = ''; child.stdout.on('data', (d) => (out += d));
      child.on('exit', (c) => (c ? reject(new Error(`exit ${c}`)) : resolve(out.trim())));
    });
    const before = sent.length;
    aiHits.length = 0;
    aiScript = [(req) => { assert.ok(!req.tools, 'zonder tools'); return aiText('Tenet staat sinds vandaag op HBO Max – Nolan, dus jouw ding.'); }];
    const code = `import * as db from './src/db.js'; import { sendTip } from './src/bot.js';
      const u = db.userByChat(${CHAT}); console.log(await sendTip(u, { scheduled: true }));`;
    assert.equal(await run(code), 'true');
    const msgs = sent.slice(before).filter((m) => m.method === 'sendMessage');
    assert.match(msgs[0].text, /Tenet staat sinds vandaag op HBO Max/, 'bericht van het taalmodel');
    assert.match(aiHits[0].messages.at(-1).content, /Smaak: houdt van/, 'smaak gaat mee');
    assert.ok(msgs.slice(1, -1).length >= 1 && msgs.slice(1, -1).every((m) => buttons(m).some((b) => /^t:/.test(b.callback_data))), 'kaarten met knoppen');
    assert.ok(msgs.slice(1, -1).every((m) => /📅 /.test(m.text)), 'kaarten zeggen wanneer/waar');
    const convo = (await web('GET', '/api/chat')).data.messages;
    assert.match(convo.at(-1).text, /Tenet staat sinds vandaag/, 'melding staat in het gesprek');
    // Alles al gemeld: dan stuurt de bot niets.
    const n = sent.length;
    for (let i = 0; i < 6 && (await run(code)) === 'true';) i++;
    const mark = sent.length;
    assert.equal(await run(code), 'false');
    assert.equal(sent.length, mark, 'niets meer dat past: geen bericht');
    assert.ok(n <= mark);
    // Staat iets al een week op de watchlist: één keer vragen of het gezien is.
    const ask = `import * as db from './src/db.js'; import { sendTip } from './src/bot.js';
      db.db.prepare('UPDATE watchlist SET added_at = 0').run(); await sendTip(db.userByChat(${CHAT}), { scheduled: true });`;
    await run(ask);
    const q = last('sendMessage');
    assert.match(q.text, /Al gezien\?/);
    assert.ok(buttons(q).some((b) => /^s:.*:2$/.test(b.callback_data)) && buttons(q).some((b) => /^q:/.test(b.callback_data)));
    const k = buttons(q).find((b) => /^q:/.test(b.callback_data)).callback_data;
    await press({ id: 900, text: q.text.replace(/<[^>]+>/g, ''), reply_markup: q.reply_markup }, k);
    assert.match(last('editMessageText').text, /blijft op je watchlist/);
    const asked = sent.length;
    await run(ask);
    assert.ok(!sent.slice(asked).some((m) => m.method === 'sendMessage' && /Al gezien\?/.test(m.text) && m.text === q.text), 'niet twee keer over dezelfde titel');
  });

  await step('bot: randgevallen (onbekend commando, kapotte knop, lege update, dubbele update)', async () => {
    await say('/foobar');
    assert.match(last('sendMessage').text, /\/watchlist/);
    await press({ id: 1 }, 'x:y:z');
    assert.match(last('answerCallbackQuery').text, /werkt niet meer/);
    assert.equal(await hook({ edited_message: {} }), 200);
    assert.equal(await hook({ message: { chat: { id: CHAT }, from, photo: [] } }), 200);
    updateId--; // Telegram stuurt dezelfde update nog eens
    assert.equal(await say('/watchlist'), 200);
    assert.equal(sent.length, 0, 'dubbele update wordt genegeerd');
    updateId++;
  });

  await step('web: ontkoppelen', async () => {
    const r = await web('DELETE', '/api/link');
    assert.equal(r.data.telegram.linked, false);
    assert.ok(r.data.archive.length >= 9, 'archief blijft bij webaccount');
    await say('/watchlist');
    assert.match(last('sendMessage').text, /watchlist is leeg/);
  });

  console.log(`\n✅ ${passed} scenario's geslaagd (TMDb, Telegram en taalmodel: lokale stand-in, database: ${DB})`);
} catch (err) {
  show('laatste bot-uitvoer vóór de fout');
  console.error('\n❌ MISLUKT:', err.stack || err.message);
  process.exitCode = 1;
} finally {
  server.kill();
  mock.close();
}
