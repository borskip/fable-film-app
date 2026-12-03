import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { PORT, TG_SECRET, TG_TOKEN, TMDB_KEY } from './src/config.js';
import * as db from './src/db.js';
import { search, trending, details } from './src/tmdb.js';
import { handleUpdate, botUsername } from './src/bot.js';
import { recommend, calibrate } from './src/recommend.js';
import { SERVICES, validServices } from './src/services.js';

const PUBLIC = resolve(import.meta.dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
async function readJson(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 1e6) throw new HttpError(413, 'Te groot'); }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, 'Ongeldige JSON'); }
}
const safeEqual = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Anonieme websessie via HttpOnly-cookie; maakt automatisch een gebruiker aan. */
function sessionUser(req, res) {
  const token = /(?:^|;\s*)uid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
  let user = token && db.userByToken(token);
  if (!user) {
    user = db.createWebUser();
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('set-cookie', `uid=${user.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`);
  }
  return user;
}
function mediaRef(type, id) {
  if (!['movie', 'tv'].includes(type) || !/^\d{1,10}$/.test(String(id))) throw new HttpError(400, 'Ongeldige titel');
  return [type, Number(id)];
}
const state = async (user) => ({
  watchlist: db.getWatchlist(user.id),
  telegram: { linked: user.telegram_chat_id != null, name: user.telegram_name, bot: await botUsername() },
  ratings: Object.fromEntries(db.getRatings(user.id).map((r) => [`${r.type}:${r.id}`, r.score])),
  services: db.getServices(user),
  allServices: SERVICES.map(({ key, name }) => ({ key, name })),
});
const fresh = (user) => state(db.userByToken(user.token));

async function api(req, res, url) {
  const path = url.pathname.slice(4);
  const route = `${req.method} ${path}`;

  if (route === 'POST /telegram/webhook') {
    if (!TG_SECRET || !safeEqual(String(req.headers['x-telegram-bot-api-secret-token'] || ''), TG_SECRET)) throw new HttpError(401, 'Geen toegang');
    const update = await readJson(req);
    // Altijd 200 teruggeven: anders blijft Telegram dezelfde update opnieuw sturen.
    await handleUpdate(update).catch((err) => console.error('webhook-fout:', err.message));
    return json(res, 200, { ok: true });
  }

  const user = sessionUser(req, res);
  if (route === 'GET /state') return json(res, 200, await state(user));
  if (route === 'GET /search') {
    const query = (url.searchParams.get('q') || '').trim().slice(0, 100);
    return json(res, 200, { results: query ? await search(query) : await trending() });
  }
  if (route === 'POST /watchlist') {
    const body = await readJson(req);
    db.addItem(user.id, await details(...mediaRef(body.type, body.id))); // titelgegevens komen van TMDb, niet van de client
    return json(res, 200, await state(user));
  }
  const item = /^\/watchlist\/(\w+)\/(\d+)$/.exec(path);
  if (item && req.method === 'DELETE') {
    db.removeItem(user.id, ...mediaRef(item[1], item[2]));
    return json(res, 200, await state(user));
  }
  if (item && req.method === 'PATCH') {
    db.setWatched(user.id, ...mediaRef(item[1], item[2]), !!(await readJson(req)).watched);
    return json(res, 200, await state(user));
  }
  if (route === 'POST /rating') { // score: 2 geweldig, 1 leuk, -1 niks, 0 verbergen, null wissen
    const body = await readJson(req);
    const [type, id] = mediaRef(body.type, body.id);
    if (body.score == null) db.clearRating(user.id, type, id);
    else {
      if (![2, 1, 0, -1].includes(body.score)) throw new HttpError(400, 'Ongeldige beoordeling');
      db.setRating(user.id, await details(type, id), body.score);
      if (body.score !== 0) db.setWatched(user.id, type, id, true); // beoordeeld = gezien
    }
    return json(res, 200, await state(user));
  }
  if (route === 'PUT /services') {
    const { services } = await readJson(req);
    if (!validServices(services)) throw new HttpError(400, 'Onbekende dienst');
    db.setServices(user.id, [...new Set(services)]);
    return json(res, 200, await fresh(user));
  }
  if (route === 'GET /recommendations') return json(res, 200, await recommend(user, { type: url.searchParams.get('type') || 'all' }));
  if (route === 'GET /calibrate') return json(res, 200, { results: await calibrate(user) });
  if (route === 'POST /link-code') return json(res, 200, db.createLinkCode(user.id));
  if (route === 'DELETE /link') { db.unlinkTelegram(user.id); return json(res, 200, await state(db.userByToken(user.token))); }
  throw new HttpError(404, 'Niet gevonden');
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Niet toegestaan');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Ongeldige URL'); }
  const file = join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(PUBLIC + sep)) throw new HttpError(403, 'Geen toegang');
  const data = await readFile(file).catch(() => { throw new HttpError(404, 'Niet gevonden'); });
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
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
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => { db.db.close(); process.exit(0); }));
