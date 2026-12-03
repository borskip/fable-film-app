// End-to-end test: start de echte server met een echte SQLite-database en speelt web + Telegram-webhook scenario's af.
// Telegram wordt altijd opgevangen door een lokale stand-in (anders gaan er echte berichten uit).
// TMDb is echt als er een key in .env.local staat, anders ook een lokale stand-in.
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const liveTmdb = Object.keys(process.env).some((k) => /tmdb/i.test(k) && !/base|url/i.test(k) && process.env[k]);
const DB = 'data/e2e.db', PORT = 3987, SECRET = 'e2e-secret', CHAT = 4242;
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) rmSync(f, { force: true });

// --- stand-in voor api.telegram.org en api.themoviedb.org ---
const G = { scifi: { id: 878, name: 'Sciencefiction' }, action: { id: 28, name: 'Actie' }, drama: { id: 18, name: 'Drama' }, war: { id: 10752, name: 'Oorlog' } };
const MOVIES = [
  { id: 27205, media_type: 'movie', title: 'Inception', release_date: '2010-07-15', poster_path: '/inception.jpg', vote_average: 8.37, vote_count: 9000, genres: [G.scifi, G.action], provider: 8 },
  { id: 157336, media_type: 'movie', title: 'Interstellar', release_date: '2014-11-05', poster_path: '/interstellar.jpg', vote_average: 8.45, vote_count: 9000, genres: [G.scifi, G.drama], provider: 119 },
  { id: 577922, media_type: 'movie', title: 'Tenet', release_date: '2020-08-22', poster_path: null, vote_average: 7.2, vote_count: 9000, genres: [G.scifi, G.action], provider: 1899 },
  { id: 374720, media_type: 'movie', title: 'Dunkirk', release_date: '2017-07-19', poster_path: null, vote_average: 7.5, vote_count: 9000, genres: [G.war, G.drama], provider: 72 }, // alleen Videoland
  { id: 1396, media_type: 'tv', name: 'Breaking Bad <&>', first_air_date: '2008-01-20', poster_path: null, vote_average: 8.9, vote_count: 9000, genres: [G.drama], provider: 8 },
  { id: 500, media_type: 'person', name: 'Iemand' },
];
const brief = (m) => ({ ...m, genre_ids: (m.genres || []).map((g) => g.id), genres: undefined, provider: undefined });
const sent = [];       // alle Telegram-API calls van de bot
const tmdbHits = [];   // alle TMDb-requests (om caching te controleren)
const mock = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = ''; for await (const c of req) body += c;
  let out;
  if (url.pathname.startsWith('/bot')) {
    const method = url.pathname.split('/').pop();
    sent.push({ method, ...JSON.parse(body || '{}') });
    out = { ok: true, result: method === 'getMe' ? { username: 'e2e_film_bot' } : { message_id: 100 + sent.length } };
  } else {
    tmdbHits.push(url.pathname + url.search);
    const p = url.pathname.replace('/3', '');
    const one = /^\/(movie|tv)\/(\d+)$/.exec(p);
    const ofType = (t) => MOVIES.filter((m) => m.media_type === t).map(brief);
    if (one) {
      const m = MOVIES.find((x) => x.id === +one[2] && x.media_type === one[1]);
      out = m && { ...m, keywords: { keywords: [{ id: 1, name: 'tijd' }] }, recommendations: { results: ofType(m.media_type).filter((x) => x.id !== m.id) },
        'watch/providers': { results: { NL: { flatrate: [{ provider_id: m.provider }] } } } };
    } else if (/^\/discover\/(movie|tv)$/.test(p)) out = { results: +url.searchParams.get('page') > 1 ? [] : ofType(p.split('/')[2]) };
    else if (/^\/genre\/(movie|tv)\/list$/.test(p)) out = { genres: Object.values(G) };
    else if (p === '/search/multi') out = { results: MOVIES.filter((m) => (m.title || m.name).toLowerCase().includes(url.searchParams.get('query'))).map(brief) };
    else if (p === '/trending/all/week') out = { results: MOVIES.map(brief) };
  }
  res.writeHead(out ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(out || { status_message: 'not found' }));
});
await new Promise((r) => mock.listen(0, r));
const mockUrl = `http://localhost:${mock.address().port}`;

// --- echte server starten ---
const env = { ...process.env, PORT, DATABASE_PATH: DB, TELEGRAM_API_BASE: mockUrl, TELEGRAM_BOT_TOKEN: '123:e2e', TELEGRAM_WEBHOOK_SECRET: SECRET };
if (!liveTmdb) Object.assign(env, { TMDB_API_BASE: `${mockUrl}/3`, TMDB_API_KEY: 'e2e' });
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
  message: { message_id: message.id, chat: { id: CHAT, type: 'private' }, reply_markup: message.reply_markup } } });
const show = (label) => {
  console.log(`\n── ${label}`);
  for (const s of sent) {
    console.log(`   [${s.method}] ${(s.text || '').replace(/\n/g, '\n     ')}`);
    for (const row of s.reply_markup?.inline_keyboard || []) console.log(`     ⌨  ${row.map((b) => `[${b.text} → ${b.callback_data}]`).join(' ')}`);
  }
};
const last = (method) => sent.findLast((s) => s.method === method);
const titles = (r) => r.data.watchlist.map((w) => w.title);
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log(`✔ ${name}`); };

try {
  await step('website en statische bestanden laden', async () => {
    for (const p of ['/', '/app.js', '/style.css']) assert.equal((await fetch(base + p)).status, 200, p);
    assert.equal((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 403);
    assert.equal((await fetch(`${base}/nope.js`)).status, 404);
  });

  await step('web: sessie-cookie, lege watchlist, niet gekoppeld', async () => {
    const r = await web('GET', '/api/state');
    assert.match(r.set, /uid=.+HttpOnly; SameSite=Lax/);
    assert.deepEqual(r.data.watchlist, []);
    assert.equal(r.data.telegram.linked, false);
    assert.equal(r.data.telegram.bot, 'e2e_film_bot');
    assert.equal((await web('GET', '/api/state')).set, null, 'tweede request mag geen nieuwe gebruiker maken');
  });

  let interstellar;
  await step(`web: zoeken via TMDb (${liveTmdb ? 'ECHTE API' : 'stand-in'}) + cache`, async () => {
    const r = await web('GET', '/api/search?q=Interstellar');
    assert.equal(r.status, 200);
    interstellar = r.data.results.find((m) => m.title === 'Interstellar' && m.type === 'movie');
    assert.ok(interstellar, 'Interstellar gevonden');
    assert.ok(r.data.results.every((m) => ['movie', 'tv'].includes(m.type)), 'geen personen in resultaten');
    console.log('   eerste resultaat:', JSON.stringify({ ...interstellar, overview: undefined }));
    const before = tmdbHits.length;
    await web('GET', '/api/search?q=%20interstellar%20'); // andere schrijfwijze, zelfde cache-key
    assert.equal(tmdbHits.length, before, 'tweede zoekopdracht komt uit de cache');
    const cached = new DatabaseSync(DB, { readOnly: true }).prepare('SELECT count(*) n FROM tmdb_cache').get().n;
    assert.ok(cached >= 1, 'cache-rij in SQLite');
    assert.ok((await web('GET', '/api/search?q=')).data.results.length > 0, 'trending');
  });

  await step('web: toevoegen, gezien-vinkje, validatie', async () => {
    const r = await web('POST', '/api/watchlist', { type: 'movie', id: interstellar.id });
    assert.deepEqual(titles(r), ['Interstellar']);
    await web('POST', '/api/watchlist', { type: 'movie', id: interstellar.id });
    assert.equal(titles(await web('GET', '/api/state')).length, 1, 'geen dubbele');
    assert.equal((await web('PATCH', `/api/watchlist/movie/${interstellar.id}`, { watched: true })).data.watchlist[0].watched, 1);
    assert.equal((await web('POST', '/api/watchlist', { type: 'person', id: 1 })).status, 400);
    assert.equal((await web('POST', '/api/watchlist', { type: 'movie', id: '1; DROP' })).status, 400);
    assert.equal((await web('GET', '/api/nope')).status, 404);
  });

  await step('webhook: geweigerd zonder juist secret', async () => {
    assert.equal(await hook({ message: { chat: { id: CHAT }, from, text: '/start' } }, 'verkeerd'), 401);
    assert.equal(sent.length, 0, 'geen antwoord verstuurd bij fout secret');
  });

  await step('bot: /start', async () => {
    assert.equal(await say('/start'), 200);
    show('/start');
    assert.match(last('sendMessage').text, /Welkom, Bors/);
    assert.equal(last('sendMessage').chat_id, CHAT);
  });

  let searchMsg, inception;
  await step('bot: titel zoeken geeft resultaten met knoppen', async () => {
    await say('Inception');
    show('"Inception"');
    const m = last('sendMessage');
    assert.match(m.text, /Inception<\/b> \(2010\)/);
    const buttons = m.reply_markup.inline_keyboard.flat();
    inception = buttons.find((b) => /^➕ Inception \(2010\)/.test(b.text));
    assert.ok(inception, 'knop voor Inception');
    assert.ok(buttons.every((b) => Buffer.byteLength(b.callback_data) <= 64));
    searchMsg = { id: 555, reply_markup: m.reply_markup };
  });

  await step('bot: knop zet film op watchlist (nog ongekoppelde chat)', async () => {
    await press(searchMsg, inception.callback_data);
    show(`knop ${inception.callback_data}`);
    const edit = last('editMessageReplyMarkup');
    assert.equal(edit.message_id, 555);
    assert.match(edit.reply_markup.inline_keyboard.flat().find((b) => b.callback_data === inception.callback_data).text, /^✅ Inception/);
    assert.match(last('answerCallbackQuery').text, /Inception staat op je watchlist/);
    searchMsg.reply_markup = edit.reply_markup;
    assert.deepEqual(titles(await web('GET', '/api/state')), ['Interstellar'], 'web ziet dit nog niet: niet gekoppeld');
  });

  await step('bot: /koppel met foute en lege code', async () => {
    await say('/koppel ZZZZZZ'); show('/koppel ZZZZZZ');
    assert.match(last('sendMessage').text, /ongeldig of verlopen/);
    await say('/koppel');
    assert.match(last('sendMessage').text, /Gebruik: <code>\/koppel CODE/);
  });

  await step('koppelen: code van website → /koppel → watchlists samengevoegd', async () => {
    const old = (await web('POST', '/api/link-code')).data.code;
    const { code, expiresAt } = (await web('POST', '/api/link-code')).data;
    assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
    assert.ok(expiresAt > Date.now());
    if (old !== code) { await say(`/koppel ${old}`); assert.match(last('sendMessage').text, /ongeldig/, 'oude code vervalt'); }
    await say(`/koppel ${code.toLowerCase()}`); show(`/koppel ${code.toLowerCase()}`);
    assert.match(last('sendMessage').text, /Gekoppeld!.*1 titel\(s\)/s);
    const r = await web('GET', '/api/state');
    assert.deepEqual(r.data.telegram, { linked: true, name: '@borskip', bot: 'e2e_film_bot' });
    assert.deepEqual(titles(r).sort(), ['Inception', 'Interstellar']);
    await say(`/koppel ${code}`);
    assert.match(last('sendMessage').text, /ongeldig/, 'code is eenmalig');
  });

  await step('sync bot → web: knop nogmaals haalt film van de lijst', async () => {
    await press(searchMsg, inception.callback_data); show(`knop ${inception.callback_data} (2e keer)`);
    assert.match(last('editMessageReplyMarkup').reply_markup.inline_keyboard.flat()[0].text, /^➕/);
    assert.deepEqual(titles(await web('GET', '/api/state')), ['Interstellar']);
  });

  await step('sync web → bot: /watchlist toont web-toevoeging; gezien & verwijderen via knoppen', async () => {
    const bb = (await web('GET', '/api/search?q=breaking')).data.results.find((m) => m.type === 'tv');
    await web('POST', '/api/watchlist', bb);
    await say('/watchlist'); show('/watchlist');
    const m = last('sendMessage');
    assert.match(m.text, /Je watchlist<\/b> \(2\)/);
    assert.match(m.text, /📺 <b>Breaking Bad/);
    assert.match(m.text, /<s>Interstellar \(2014\)<\/s> ✅/, 'gezien-status van web zichtbaar');
    if (!liveTmdb) assert.match(m.text, /Breaking Bad &lt;&amp;&gt;/, 'HTML ge-escaped');
    const msg = { id: 777, reply_markup: m.reply_markup };

    await press(msg, `w:tv:${bb.id}`); show(`knop w:tv:${bb.id}`);
    assert.match(last('editMessageText').text, /<s>Breaking Bad.*<\/s> ✅/);
    assert.equal((await web('GET', '/api/state')).data.watchlist.find((w) => w.type === 'tv').watched, 1);

    await press(msg, `r:movie:${interstellar.id}`); show(`knop r:movie:${interstellar.id}`);
    assert.match(last('editMessageText').text, /Je watchlist<\/b> \(1\)/);
    assert.match(last('answerCallbackQuery').text, /Verwijderd/);
    assert.equal(titles(await web('GET', '/api/state')).length, 1);
  });

  await step('bot: randgevallen (geen resultaat, onbekend commando, kapotte knop, lege update)', async () => {
    await say('qqqzzzxxxqqq geen film'); show('onzin-zoekopdracht');
    assert.match(last('sendMessage').text, /Niets gevonden/);
    await say('/foobar');
    assert.match(last('sendMessage').text, /\/watchlist/);
    await press({ id: 1 }, 'x:y:z');
    assert.match(last('answerCallbackQuery').text, /werkt niet meer/);
    assert.equal(await hook({ edited_message: {} }), 200);
    assert.equal(await hook({ message: { chat: { id: CHAT }, from, photo: [] } }), 200);
  });

  await step('web: ontkoppelen', async () => {
    const r = await web('DELETE', '/api/link');
    assert.equal(r.data.telegram.linked, false);
    assert.equal(r.data.watchlist.length, 1, 'watchlist blijft bij webaccount');
    await say('/watchlist');
    assert.match(last('sendMessage').text, /nog leeg/);
  });

  const DEFAULTS = ['netflix', 'prime', 'disney', 'hbo', 'npo'];
  const recs = async (q = '') => (await web('GET', `/api/recommendations${q}`)).data;
  await step('smaak: beoordelen en diensten kiezen', async () => {
    const s = (await web('GET', '/api/state')).data;
    assert.deepEqual(s.services, DEFAULTS, 'standaarddiensten');
    assert.ok(s.allServices.some((x) => x.key === 'videoland'));
    const r = await web('POST', '/api/rating', { type: 'movie', id: 27205, score: 2 });
    assert.equal(r.data.ratings['movie:27205'], 2);
    assert.equal((await web('POST', '/api/rating', { type: 'movie', id: 27205, score: 5 })).status, 400);
    assert.equal((await web('PUT', '/api/services', { services: ['bogus'] })).status, 400);
    await web('POST', '/api/rating', { type: 'movie', id: 27205, score: null });
    assert.equal((await web('GET', '/api/state')).data.ratings['movie:27205'], undefined, 'beoordeling gewist');
    await web('POST', '/api/rating', { type: 'movie', id: 27205, score: 2 });
  });

  await step('tips: afgestemd op smaak, alleen op eigen diensten, zonder wat je al kent', async () => {
    const { results, profile } = await recs();
    console.log('   smaak:', profile.genres.join(' · '));
    for (const m of results.slice(0, 6)) console.log(`   ${m.type === 'tv' ? '📺' : '🎬'} ${m.title} (${m.year}) [${m.services.join(', ')}] – ${m.reason}`);
    assert.ok(results.length > 0, 'er zijn tips');
    assert.equal(profile.count, 1);
    assert.ok(profile.genres.length > 0, 'smaakprofiel heeft genres');
    const known = new Set(['movie:27205', ...(await web('GET', '/api/state')).data.watchlist.map((w) => `${w.type}:${w.id}`)]);
    for (const m of results) {
      assert.ok(!known.has(`${m.type}:${m.id}`), `${m.title} is al bekend`);
      assert.ok(m.services.length && m.services.every((x) => DEFAULTS.includes(x)), `${m.title} staat op een eigen dienst`);
      assert.ok(m.reason, 'reden aanwezig');
    }
    assert.ok(results.some((m) => /Omdat je Inception geweldig vond/.test(m.reason)), 'tip verwijst naar beoordeelde titel');
    if (!liveTmdb) assert.deepEqual(results.map((m) => m.title).sort(), ['Interstellar', 'Tenet'], 'Dunkirk valt af: alleen op Videoland');
    assert.ok((await recs('?type=tv')).results.every((m) => m.type === 'tv'));
  });

  await step('tips: dienst wisselen, verbergen en afkeuren werken door', async () => {
    assert.deepEqual((await web('PUT', '/api/services', { services: ['netflix'] })).data.services, ['netflix']);
    const only = (await recs()).results;
    assert.ok(only.every((m) => m.services.join() === 'netflix'), 'alleen Netflix-titels');
    await web('PUT', '/api/services', { services: liveTmdb ? DEFAULTS : [...DEFAULTS, 'videoland'] });
    const first = (await recs('?type=movie')).results[0];
    await web('POST', '/api/rating', { type: first.type, id: first.id, score: 0 });
    const after = (await recs('?type=movie')).results;
    assert.ok(!after.some((m) => m.id === first.id), 'verborgen titel komt niet terug');
    if (!liveTmdb) assert.ok(after.some((m) => m.title === 'Dunkirk'), 'Dunkirk verschijnt nu Videoland aan staat');
    const cal = (await web('GET', '/api/calibrate')).data.results;
    assert.ok(cal.length > 0 && !cal.some((m) => m.type === 'movie' && m.id === 27205), 'afstemlijst zonder beoordeelde titels');
  });

  await step('bot: /tips en beoordelen na "gezien"', async () => {
    await say('/tips'); show('/tips');
    const tips = last('sendMessage');
    assert.match(tips.text, /Tips voor jou/);
    assert.ok(tips.reply_markup.inline_keyboard.length > 0);
    const pick = tips.reply_markup.inline_keyboard[0][0];
    await press({ id: 900, reply_markup: tips.reply_markup }, pick.callback_data);
    assert.match(last('editMessageReplyMarkup').reply_markup.inline_keyboard[0][0].text, /^✅/);
    const [, type, id] = pick.callback_data.split(':');
    await say('/watchlist');
    await press({ id: 901, reply_markup: last('sendMessage').reply_markup }, `w:${type}:${id}`); show('gezien → vraag om oordeel');
    const ask = last('sendMessage');
    assert.match(ask.text, /Wat vond je van/);
    const love = ask.reply_markup.inline_keyboard[0][0];
    assert.match(love.callback_data, new RegExp(`^s:${type}:${id}:2$`));
    await press({ id: 902, reply_markup: ask.reply_markup }, love.callback_data); show('oordeel');
    assert.match(last('editMessageText').text, /Geweldig.*Opgeslagen/s);
    await say('/tips'); show('/tips na oordeel');
    assert.ok(!last('sendMessage').reply_markup.inline_keyboard.flat().some((b) => b.callback_data === pick.callback_data), 'beoordeelde titel niet meer in tips');
  });

  console.log(`\n✅ ${passed} scenario's geslaagd (TMDb: ${liveTmdb ? 'echte API' : 'lokale stand-in'}, Telegram: lokale stand-in, database: ${DB})`);
} catch (err) {
  show('laatste bot-uitvoer vóór de fout');
  console.error('\n❌ MISLUKT:', err.message);
  process.exitCode = 1;
} finally {
  server.kill();
  mock.close();
}
