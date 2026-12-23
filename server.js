import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { PORT, TG_SECRET, TG_TOKEN, TMDB_KEY, LLM, ACCESS_CODE, PUBLIC_URL } from './src/config.js';
import * as db from './src/db.js';
import { search, trending, details } from './src/tmdb.js';
import { handleUpdate, setCommands } from './src/bot.js';
import { startVote } from './src/group.js';
import { botUsername, startReceiving, stopPolling } from './src/telegram.js';
import { isMember, isAccessCode, telegramUser, tooManyTries, missed, safeEqual } from './src/auth.js';
import { feed, tonight, calibrate, groupPicks, groupWatchlist, groupTaste, groupServices, MOODS } from './src/recommend.js';
import { upcoming, refreshWatchlists } from './src/upcoming.js';
import { titleInfo } from './src/info.js';
import { preview, commit } from './src/import.js';
import { chat, chatEnabled, transcript } from './src/chat.js';
import { startScheduler } from './src/notify.js';
import { refreshJustWatch, justWatchStatus } from './src/justwatch.js';
import { cinemaProgramme, cinemaStatus } from './src/cinema.js';
import { SERVICES, validServices } from './src/services.js';

const PUBLIC = resolve(import.meta.dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 1e6) throw new HttpError(413, 'Te groot'); chunks.push(chunk); }
  const raw = Buffer.concat(chunks).toString('utf8'); // pas aan het eind omzetten: een emoji kan over twee stukken verdeeld zijn
  try { return (raw && JSON.parse(raw)) || {}; } catch { throw new HttpError(400, 'Ongeldige JSON'); }
}

// --- wie is er ingelogd: een sessie in een HttpOnly-cookie ---
const tokenOf = (req) => /(?:^|;\s*)uid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
/** embedded: binnen Telegram (in de webversie is dat een iframe, en daar komt alleen een SameSite=None-cookie doorheen). */
function setSession(req, res, token, { embedded = false } = {}) {
  const secure = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('set-cookie', `uid=${token}; Path=/; HttpOnly; SameSite=${embedded && secure ? 'None; Partitioned' : 'Lax'}; Max-Age=${token ? 31536000 : 0}${secure ? '; Secure' : ''}`);
}
const currentUser = (req) => { const token = tokenOf(req); return (token && db.userByToken(token)) || null; };
/** De ingelogde gebruiker. Zonder toegangscode krijgt een nieuwe bezoeker vanzelf een account; mét code moet hij eerst inloggen. */
function sessionUser(req, res) {
  const user = currentUser(req);
  if (user && isMember(user)) return user;
  if (ACCESS_CODE) throw new HttpError(401, 'Log eerst in.');
  const made = db.createWebUser();
  setSession(req, res, made.token);
  return made.user;
}
/** Logt in als `target`. Stond er in deze browser al een los account met lijsten, dan gaan die mee. */
function loginAs(req, res, target, opts) {
  const old = currentUser(req);
  if (old?.id !== target.id) {
    if (old && !old.telegram_chat_id) db.mergeUsers(old.id, target.id); // de sessie verhuist mee
    else { if (old) db.deleteSession(tokenOf(req)); setSession(req, res, db.createSession(target.id), opts); return; }
  }
  setSession(req, res, tokenOf(req), opts);
}
const visitor = (req) => `web:${req.headers['fly-client-ip'] || req.socket.remoteAddress}`;
/** Een andere website mag niet namens jou iets wijzigen. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return [req.headers.host, req.headers['x-forwarded-host'], PUBLIC_URL && new URL(PUBLIC_URL).host].filter(Boolean).includes(new URL(origin).host); } catch { return false; }
}
function mediaRef(type, id) {
  if (!['movie', 'tv'].includes(type) || !/^\d{1,10}$/.test(String(id))) throw new HttpError(400, 'Ongeldige titel');
  return [type, Number(id)];
}
const state = async (user) => ({
  watchlist: db.getWatchlist(user.id),
  archive: db.getArchive(user.id),
  hidden: db.getHidden(user.id).map((m) => `${m.type}:${m.id}`),
  hiddenItems: db.getHidden(user.id),
  telegram: { linked: user.telegram_chat_id != null, name: user.telegram_name, bot: await botUsername(), notify: db.getNotify(user), chat: chatEnabled },
  chat: { enabled: chatEnabled, version: db.chatVersion(user.id) },
  services: db.getServices(user),
  allServices: SERVICES.map(({ key, name }) => ({ key, name })),
  moods: Object.entries(MOODS).map(([key, m]) => ({ key, label: m.label })),
  groups: db.groupsOf(user).map((g) => ({ id: String(g.chat_id), title: g.title || 'Groep', members: db.groupUsers(g.chat_id).map((u) => ({ id: u.id, name: db.nameOf(u), me: u.id === user.id, rated: db.getRatings(u.id).length })) })),
});
const fresh = (user) => state(db.userById(user.id));
const digestOf = (x) => createHash('sha1').update(JSON.stringify(x)).digest('base64url');

// Telegram-updates: per chat na elkaar afhandelen, en elke update maar één keer (Telegram stuurt opnieuw als het antwoord lang duurt).
const queues = new Map(), seenUpdates = new Set();
function enqueue(update) {
  if (update.update_id != null) {
    if (seenUpdates.has(update.update_id)) return Promise.resolve();
    seenUpdates.add(update.update_id);
    if (seenUpdates.size > 2000) seenUpdates.delete(seenUpdates.values().next().value);
  }
  const chat = (update.message ?? update.callback_query?.message ?? update.my_chat_member)?.chat?.id ?? 0;
  const job = (queues.get(chat) || Promise.resolve()).then(() => handleUpdate(update)).catch((err) => console.error('webhook-fout:', err.message));
  queues.set(chat, job);
  job.finally(() => { if (queues.get(chat) === job) queues.delete(chat); });
  return job;
}

// Chatten op de website: een antwoord kan langer duren dan een verbinding openblijft (zeker op een telefoon).
// Daarom loopt de beurt los van het verzoek; de website haalt het antwoord op met de id die hij zelf meegaf.
const chatJobs = new Map(), CHAT_WAIT = Number(process.env.CHAT_WAIT_MS) || 15e3;
function startChat(user, id, text) {
  const cards = [], job = { result: null };
  job.promise = chat(user, text, { showCards: async (c) => { cards.push(...c); } }, { via: 'web' })
    .catch((err) => { console.error('webchat:', err.message); return '⚠️ Er ging iets mis. Probeer het opnieuw.'; })
    .then((reply) => { job.result = { reply, cards: cards.map(({ genres, votes, ...m }) => m) }; });
  chatJobs.set(id, job);
  if (chatJobs.size > 100) chatJobs.delete(chatJobs.keys().next().value);
  return job;
}
/** Even wachten op het antwoord; is het er nog niet, dan vraagt de website het zo opnieuw. */
async function chatResult(job) {
  if (!job.result) await Promise.race([job.promise, new Promise((r) => setTimeout(r, CHAT_WAIT))]);
  return job.result || { pending: true };
}

async function api(req, res, url) {
  const path = url.pathname.slice(4);
  const route = `${req.method} ${path}`;

  if (route === 'POST /telegram/webhook') {
    if (!TG_SECRET || !safeEqual(String(req.headers['x-telegram-bot-api-secret-token'] || ''), TG_SECRET)) throw new HttpError(401, 'Geen toegang');
    // Altijd 200 teruggeven, en niet langer dan een paar seconden laten wachten: een gesprek met het taalmodel loopt op de achtergrond door.
    await Promise.race([enqueue(await readJson(req)), new Promise((r) => setTimeout(r, 4000))]);
    return json(res, 200, { ok: true });
  }

  if (route === 'GET /health') return json(res, 200, { ok: true });
  if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Geen toegang');

  if (route === 'POST /login') { // toegangscode, of de persoonlijke code/link uit /web
    const { code } = await readJson(req), who = visitor(req);
    if (tooManyTries(who)) throw new HttpError(429, 'Te veel pogingen. Probeer het over tien minuten opnieuw.');
    const target = typeof code === 'string' ? db.redeemLoginCode(code) : null;
    if (target) loginAs(req, res, target);
    else if (isAccessCode(code)) {
      let user = currentUser(req);
      if (!user) { const made = db.createWebUser(); user = made.user; setSession(req, res, made.token); }
      db.setMember(user.id);
    } else { missed(who); throw new HttpError(403, 'Die code klopt niet of is verlopen.'); }
    return json(res, 200, { ok: true });
  }
  if (route === 'POST /login/telegram') { // geopend binnen Telegram: Telegram zelf bewijst wie je bent
    const from = telegramUser((await readJson(req)).initData);
    if (!from) throw new HttpError(403, 'Telegram-aanmelding ongeldig of verlopen. Open de website opnieuw vanuit de bot.');
    const target = db.userForTelegram(from);
    if (!isMember(target)) throw new HttpError(403, 'Stuur de bot eerst de toegangscode.');
    loginAs(req, res, target, { embedded: true });
    return json(res, 200, { ok: true });
  }
  if (route === 'GET /login') return json(res, 200, { bot: await botUsername() });
  if (route === 'POST /logout') {
    if (tokenOf(req)) db.deleteSession(tokenOf(req));
    setSession(req, res, '');
    return json(res, 200, { ok: true });
  }

  const user = sessionUser(req, res);
  if (route === 'GET /state') { // de website peilt dit steeds: is er niets veranderd, dan is een kort antwoord genoeg
    const data = await state(user), version = digestOf(data);
    return json(res, 200, url.searchParams.get('v') === version ? { unchanged: true } : { ...data, version });
  }
  const grp = /^\/groups\/(-?\d{1,20})\/(picks|overview|vote)$/.exec(path);
  if (grp) {
    const group = db.groupsOf(user).find((g) => String(g.chat_id) === grp[1]);
    if (!group) throw new HttpError(404, 'Je zit niet (meer) in deze groep.');
    const users = db.groupUsers(group.chat_id);
    if (grp[2] === 'overview' && req.method === 'GET') return json(res, 200, { watchlist: groupWatchlist(users).slice(0, 200), taste: groupTaste(users), services: groupServices(users) });
    if (req.method !== 'POST') throw new HttpError(405, 'Niet toegestaan');
    const body = await readJson(req);
    const ids = Array.isArray(body.members) ? body.members : users.map((u) => u.id);
    const who = users.filter((u) => ids.includes(u.id));
    if (!who.length) throw new HttpError(400, 'Kies wie er meekijkt.');
    if (grp[2] === 'picks') {
      const { results } = await groupPicks(who, { mood: Array.isArray(body.moods) ? body.moods.map(String).slice(0, 10) : [], type: String(body.type || 'all'), count: 6,
        maxRuntime: Number.isInteger(body.maxRuntime) && body.maxRuntime > 0 ? body.maxRuntime : null, exclude: Array.isArray(body.exclude) ? body.exclude.map(String).slice(0, 100) : [] });
      return json(res, 200, { results });
    }
    const refs = (Array.isArray(body.titles) ? body.titles : []).slice(0, 6).map((t) => mediaRef(t?.type, t?.id)).map(([type, id]) => ({ type, id }));
    if (new Set(refs.map((r) => `${r.type}:${r.id}`)).size < 2) throw new HttpError(400, 'Kies minstens twee titels.');
    await startVote(group.chat_id, refs, who.map((u) => u.telegram_chat_id));
    return json(res, 200, { ok: true });
  }
  if (route === 'GET /search') {
    const query = (url.searchParams.get('q') || '').trim().slice(0, 100);
    return json(res, 200, { results: query ? await search(query) : await trending() });
  }
  if (route === 'POST /watchlist') {
    const body = await readJson(req);
    db.addItem(user.id, await details(...mediaRef(body.type, body.id))); // titelgegevens komen van TMDb, niet van de client
    return json(res, 200, await state(user));
  }
  const item = /^\/(watchlist|archive|hidden)\/(\w+)\/(\d+)(\/restore)?$/.exec(path);
  if (item && req.method === 'DELETE' && !item[4]) {
    const [type, id] = mediaRef(item[2], item[3]);
    ({ watchlist: db.removeItem, archive: db.unarchive, hidden: db.unhideItem })[item[1]](user.id, type, id);
    return json(res, 200, await state(user));
  }
  if (item && item[1] === 'archive' && item[4] && req.method === 'POST') { // toch nog (eens) kijken: van archief terug naar de watchlist
    const [type, id] = mediaRef(item[2], item[3]);
    const m = await details(type, id);
    db.unarchive(user.id, type, id); db.addItem(user.id, m);
    return json(res, 200, await state(user));
  }
  if (route === 'POST /archive') { // gezien. score: 2 geweldig, 1 leuk, -1 niks, null = oordeel wissen; weggelaten = oordeel laten staan
    const body = await readJson(req);
    const [type, id] = mediaRef(body.type, body.id);
    if (body.score !== undefined && ![2, 1, 0, -1, null].includes(body.score)) throw new HttpError(400, 'Ongeldige beoordeling');
    db.archiveItem(user.id, await details(type, id), body.score, 'web');
    return json(res, 200, await state(user));
  }
  if (route === 'POST /hidden') { // wegvegen. kind: 'skip' (geen zin in, standaard) of 'taste' (niet mijn smaak)
    const body = await readJson(req);
    const [type, id] = mediaRef(body.type, body.id);
    const kind = body.kind ?? 'skip';
    if (!db.HIDE_KINDS.includes(kind)) throw new HttpError(400, 'Onbekende keuze');
    db.hideItem(user.id, await details(type, id), kind); db.removeItem(user.id, type, id);
    return json(res, 200, await state(user));
  }
  if (route === 'PUT /services') {
    const { services } = await readJson(req);
    if (!validServices(services)) throw new HttpError(400, 'Onbekende dienst');
    db.setServices(user.id, [...new Set(services)]);
    return json(res, 200, await fresh(user));
  }
  if (route === 'PUT /notify') {
    const { mode } = await readJson(req);
    if (!db.NOTIFY_MODES.includes(mode)) throw new HttpError(400, 'Onbekende instelling');
    db.setNotify(user.id, mode);
    return json(res, 200, await fresh(user));
  }
  if (route === 'GET /feed') return json(res, 200, await feed(user, { type: url.searchParams.get('type') || 'all', recent: url.searchParams.get('recent') === '1' }));
  if (route === 'GET /upcoming') return json(res, 200, { results: await upcoming([user], { limit: 14 }) });
  if (route === 'POST /tonight') {
    const body = await readJson(req);
    const exclude = Array.isArray(body.exclude) ? body.exclude.filter((k) => /^(movie|tv):\d{1,10}$/.test(k)).slice(0, 60) : [];
    const maxRuntime = Number.isInteger(body.maxRuntime) && body.maxRuntime > 0 ? body.maxRuntime : null;
    return json(res, 200, await tonight(user, { mood: Array.isArray(body.moods) ? body.moods.map(String).slice(0, 10) : String(body.mood || 'verras'), type: String(body.type || 'all'), maxRuntime, exclude }));
  }
  const info = /^\/title\/(\w+)\/(\d+)$/.exec(path);
  if (info && req.method === 'GET') return json(res, 200, await titleInfo(user, ...mediaRef(info[1], info[2])));
  if (route === 'GET /calibrate') return json(res, 200, { results: await calibrate(user) });
  if (route === 'POST /import/preview') {
    const { text } = await readJson(req);
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Plak eerst een lijst met titels');
    return json(res, 200, { items: await preview(user, text.slice(0, 40000)) });
  }
  if (route === 'POST /import') {
    const { items } = await readJson(req);
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Geen titels om te importeren');
    const result = await commit(user, items.map((x) => ({ type: x?.type, id: Number(x?.id), score: x?.score ?? null })));
    return json(res, 200, { ...result, state: await state(user) });
  }
  if (route === 'GET /sources') return json(res, 200, { justwatch: justWatchStatus(), cinemas: cinemaStatus() });
  if (route === 'GET /chat') return json(res, 200, { enabled: chatEnabled, messages: transcript(user) });
  if (route === 'POST /chat') {
    if (!chatEnabled) throw new HttpError(503, 'Chatten kan pas met een sleutel voor een taalmodel in .env.local.');
    const { text, id } = await readJson(req);
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Typ eerst een bericht');
    const jobId = typeof id === 'string' && /^[\w-]{8,64}$/.test(id) ? `${user.id}:${id}` : `${user.id}:${Math.random()}`;
    return json(res, 200, await chatResult(chatJobs.get(jobId) || startChat(user, jobId, text.trim().slice(0, 2000))));
  }
  const waiting = /^\/chat\/([\w-]{8,64})$/.exec(path);
  if (waiting && req.method === 'GET') {
    const job = chatJobs.get(`${user.id}:${waiting[1]}`);
    if (!job) throw new HttpError(404, 'Het antwoord is kwijtgeraakt (de app is misschien net opnieuw gestart). Stuur je bericht nog eens.');
    return json(res, 200, await chatResult(job));
  }
  if (route === 'DELETE /chat') { db.clearChat(user.id); return json(res, 200, { messages: [] }); }
  if (route === 'POST /link-code') return json(res, 200, db.createLinkCode(user.id));
  if (route === 'DELETE /link') { db.unlinkTelegram(user.id); return json(res, 200, await fresh(user)); }
  throw new HttpError(404, 'Niet gevonden');
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Niet toegestaan');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Ongeldige URL'); }
  const file = join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(PUBLIC + sep)) throw new HttpError(403, 'Geen toegang');
  const data = await readFile(file).catch(() => { throw new HttpError(404, 'Niet gevonden'); });
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://image.tmdb.org; frame-src https://www.youtube-nocookie.com; frame-ancestors 'self' https://web.telegram.org" });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    await (url.pathname.startsWith('/api/') ? api(req, res, url) : serveStatic(req, res, url));
  } catch (err) {
    if (!err.status) console.error(`${req.method} ${req.url}:`, err.message);
    if (!res.headersSent) json(res, err.status || 502, { error: err.status ? err.message : 'Er ging iets mis bij het ophalen van gegevens. Probeer het opnieuw.' });
    else res.end();
  }
});
server.listen(PORT, () => {
  console.log(`🎬 Film-app draait op http://localhost:${PORT}`);
  if (!TMDB_KEY) console.warn('⚠️  Geen TMDb-key gevonden in .env.local – zoeken werkt niet.');
  if (!TG_TOKEN) console.warn('⚠️  Geen Telegram-token gevonden in .env.local – de bot werkt niet.');
  else if (!LLM.enabled) console.warn('ℹ️  Geen sleutel voor een taalmodel in .env.local (bijv. GROQ_API_KEY) – de bot werkt met commando\'s en knoppen, zonder vrij chatten.');
  else console.log(`💬 Chatten in Telegram via ${LLM.provider}, model ${LLM.model}`);
  if (!ACCESS_CODE) console.warn('⚠️  Geen ACCESS_CODE ingesteld: iedereen die de bot of de website vindt kan hem gebruiken. Zet er een in .env.local voor jou en je vrienden.');
  else if (!/^[\w-]{4,64}$/.test(ACCESS_CODE)) console.warn('⚠️  Gebruik in ACCESS_CODE alleen letters, cijfers, - en _ (4 tot 64 tekens), anders werkt de uitnodigingslink in Telegram niet.');
  startScheduler();
  startReceiving(enqueue).then((how) => { if (TG_TOKEN) console.log(`📨 Telegram-berichten: ${how}`); }).catch((err) => console.error('Telegram-berichten ontvangen lukt niet:', err.message));
  if (TG_TOKEN && process.env.TELEGRAM_MODE !== 'off') setCommands().catch((err) => console.error('commandomenu instellen mislukt:', err.message));
  // Bronnen voor "nieuw op je diensten" en "in de bioscoop" alvast ophalen, en elke drie uur verversen.
  const warm = () => { refreshJustWatch(); cinemaProgramme().catch(() => {}); refreshWatchlists().catch((err) => console.error('watchlist bijwerken mislukt:', err.message)); };
  warm();
  setInterval(warm, 3 * 36e5).unref();
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  stopPolling();
  const done = () => { try { db.db.close(); } catch { /* al dicht */ } process.exit(0); };
  server.close(done);
  server.closeIdleConnections();
  setTimeout(done, 5000).unref(); // een gesprek dat nog loopt krijgt vijf seconden
});
