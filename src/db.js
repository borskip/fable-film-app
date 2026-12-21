import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { DATABASE_PATH } from './config.js';
import { DEFAULT_SERVICES, validServices } from './services.js';

mkdirSync(dirname(DATABASE_PATH), { recursive: true });
export const db = new DatabaseSync(DATABASE_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    token TEXT UNIQUE,                 -- websessie (NULL = alleen-Telegram gebruiker)
    telegram_chat_id INTEGER UNIQUE,
    telegram_name TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS link_codes (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  -- Nog te zien. (De kolom "watched" is een overblijfsel: gezien titels staan nu in "archive".)
  CREATE TABLE IF NOT EXISTS watchlist (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('movie','tv')),
    id INTEGER NOT NULL,
    title TEXT NOT NULL, year TEXT, poster TEXT, rating REAL,
    watched INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, type, id)
  );
  -- Archief: alles wat je gezien hebt, met je oordeel. Dit voedt het smaakprofiel.
  CREATE TABLE IF NOT EXISTS archive (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('movie','tv')),
    id INTEGER NOT NULL,
    title TEXT NOT NULL, year TEXT, poster TEXT, rating REAL,
    score INTEGER,                     -- 2 geweldig, 1 leuk, 0 oké, -1 niks, NULL = gezien zonder oordeel
    seen_at INTEGER NOT NULL,
    source TEXT,                       -- web | telegram | chat | import
    PRIMARY KEY (user_id, type, id)
  );
  -- Alleen nog voor "niet voor mij" (score 0): titels die je niet als tip wilt zien.
  CREATE TABLE IF NOT EXISTS taste (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('movie','tv')),
    id INTEGER NOT NULL,
    title TEXT NOT NULL, year TEXT, poster TEXT,
    score INTEGER NOT NULL,
    rated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, type, id)
  );
  -- Titels die de bot al uit zichzelf heeft getipt (niet twee keer dezelfde).
  CREATE TABLE IF NOT EXISTS tipped (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL, id INTEGER NOT NULL, tipped_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, type, id)
  );
  CREATE TABLE IF NOT EXISTS chat_history (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    json TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pending_import (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    json TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tmdb_cache (
    key TEXT PRIMARY KEY, json TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
`);
for (const col of ['services TEXT', 'notify TEXT', 'last_tip_at INTEGER']) {
  try { db.exec(`ALTER TABLE users ADD COLUMN ${col}`); } catch { /* kolom bestaat al */ }
}
try { db.exec('ALTER TABLE watchlist ADD COLUMN asked_at INTEGER'); } catch { /* kolom bestaat al */ }
// Eenmalige verhuizing van het oude model (beoordelingen in "taste", gezien-vinkje op de watchlist) naar het archief.
db.exec(`
  BEGIN IMMEDIATE;
  INSERT OR IGNORE INTO archive (user_id, type, id, title, year, poster, rating, score, seen_at, source)
    SELECT user_id, type, id, title, year, poster, NULL, score, rated_at, 'web' FROM taste WHERE score != 0;
  DELETE FROM taste WHERE score != 0;
  INSERT OR IGNORE INTO archive (user_id, type, id, title, year, poster, rating, score, seen_at, source)
    SELECT user_id, type, id, title, year, poster, rating, NULL, added_at, 'web' FROM watchlist WHERE watched = 1;
  DELETE FROM watchlist WHERE watched = 1
    OR EXISTS (SELECT 1 FROM archive a WHERE a.user_id = watchlist.user_id AND a.type = watchlist.type AND a.id = watchlist.id);
  COMMIT;
`);
// Verlopen cache blijft 30 dagen bruikbaar als noodvoorraad wanneer TMDb onbereikbaar is.
db.prepare('DELETE FROM tmdb_cache WHERE expires_at < ?').run(Date.now() - 30 * 864e5);
db.prepare('DELETE FROM link_codes WHERE expires_at < ?').run(Date.now());
db.prepare('DELETE FROM pending_import WHERE created_at < ?').run(Date.now() - 864e5);

const statements = new Map();
const q = (sql) => statements.get(sql) || (statements.set(sql, db.prepare(sql)), statements.get(sql));
const tx = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};

// --- gebruikers ---
export const userByToken = (token) => q('SELECT * FROM users WHERE token = ?').get(token);
export const userByChat = (chatId) => q('SELECT * FROM users WHERE telegram_chat_id = ?').get(chatId);
export const userById = (id) => q('SELECT * FROM users WHERE id = ?').get(id);
export function createWebUser() {
  const token = randomBytes(24).toString('base64url');
  q('INSERT INTO users (token, created_at) VALUES (?, ?)').run(token, Date.now());
  return userByToken(token);
}
export function userForChat(chatId, name) {
  return userByChat(chatId) || (q('INSERT INTO users (telegram_chat_id, telegram_name, created_at) VALUES (?, ?, ?)')
    .run(chatId, name ?? null, Date.now()), userByChat(chatId));
}
export const unlinkTelegram = (userId) =>
  q('UPDATE users SET telegram_chat_id = NULL, telegram_name = NULL WHERE id = ?').run(userId);
export const telegramUsers = () => q('SELECT * FROM users WHERE telegram_chat_id IS NOT NULL').all();

// --- koppelcodes ---
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // zonder 0/O/1/I
export const CODE_TTL = 10 * 60e3;
export function createLinkCode(userId) {
  const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const expiresAt = Date.now() + CODE_TTL;
  q('INSERT OR REPLACE INTO link_codes (code, user_id, expires_at) VALUES (?, ?, ?)').run(code, userId, expiresAt);
  return { code, expiresAt };
}
/** Koppelt een Telegram-chat aan het webaccount achter `code`; voegt watchlist, archief en verborgen titels uit de chat samen. */
export function redeemLinkCode(code, chatId, name) {
  return tx(() => {
    const row = q('SELECT user_id FROM link_codes WHERE code = ? AND expires_at > ?')
      .get(String(code).trim().toUpperCase(), Date.now());
    if (!row) return null;
    const old = userByChat(chatId);
    let merged = 0;
    if (old && old.id !== row.user_id) {
      const to = row.user_id, from = old.id;
      merged += Number(q(`INSERT OR IGNORE INTO archive (user_id, type, id, title, year, poster, rating, score, seen_at, source)
        SELECT ?, type, id, title, year, poster, rating, score, seen_at, source FROM archive WHERE user_id = ?`).run(to, from).changes);
      merged += Number(q(`INSERT OR IGNORE INTO watchlist (user_id, type, id, title, year, poster, rating, added_at)
        SELECT ?, type, id, title, year, poster, rating, added_at FROM watchlist w WHERE user_id = ?
          AND NOT EXISTS (SELECT 1 FROM archive a WHERE a.user_id = ? AND a.type = w.type AND a.id = w.id)`).run(to, from, to).changes);
      q(`DELETE FROM watchlist WHERE user_id = ? AND EXISTS (SELECT 1 FROM archive a WHERE a.user_id = ? AND a.type = watchlist.type AND a.id = watchlist.id)`).run(to, to);
      q(`INSERT OR IGNORE INTO taste (user_id, type, id, title, year, poster, score, rated_at)
        SELECT ?, type, id, title, year, poster, score, rated_at FROM taste WHERE user_id = ?`).run(to, from);
      q(`INSERT OR IGNORE INTO tipped (user_id, type, id, tipped_at) SELECT ?, type, id, tipped_at FROM tipped WHERE user_id = ?`).run(to, from);
      if (old.token) unlinkTelegram(from); else q('DELETE FROM users WHERE id = ?').run(from);
    }
    q('UPDATE users SET telegram_chat_id = ?, telegram_name = ? WHERE id = ?').run(chatId, name ?? null, row.user_id);
    q('DELETE FROM link_codes WHERE user_id = ?').run(row.user_id);
    return { user: userById(row.user_id), merged };
  });
}

// --- watchlist (nog te zien) ---
export const getWatchlist = (userId) =>
  q('SELECT type, id, title, year, poster, rating, added_at FROM watchlist WHERE user_id = ? ORDER BY added_at DESC, rowid DESC').all(userId);
export const inWatchlist = (userId, type, id) =>
  !!q('SELECT 1 FROM watchlist WHERE user_id = ? AND type = ? AND id = ?').get(userId, type, id);
/** Zet een titel op de watchlist. Geeft false als hij er al op stond. Staat hij in het archief, dan blijft hij daar ook staan. */
/** Oudste watchlist-titel die al minstens `days` dagen op de lijst staat en waarover we nog niet gevraagd hebben of je hem gezien hebt. */
export const nextToAsk = (userId, days = 7) =>
  q('SELECT * FROM watchlist WHERE user_id = ? AND asked_at IS NULL AND added_at < ? ORDER BY added_at LIMIT 1').get(userId, Date.now() - days * 864e5);
export const markAsked = (userId, type, id) => q('UPDATE watchlist SET asked_at = ? WHERE user_id = ? AND type = ? AND id = ?').run(Date.now(), userId, type, id);
export const addItem = (userId, m) =>
  q(`INSERT OR IGNORE INTO watchlist (user_id, type, id, title, year, poster, rating, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, m.rating ?? null, Date.now()).changes > 0;
export const removeItem = (userId, type, id) =>
  q('DELETE FROM watchlist WHERE user_id = ? AND type = ? AND id = ?').run(userId, type, id).changes > 0;

// --- archief (gezien) ---
export const getArchive = (userId) =>
  q('SELECT type, id, title, year, poster, rating, score, seen_at, source FROM archive WHERE user_id = ? ORDER BY seen_at DESC, rowid DESC').all(userId);
export const archived = (userId, type, id) =>
  q('SELECT type, id, title, year, poster, rating, score, seen_at FROM archive WHERE user_id = ? AND type = ? AND id = ?').get(userId, type, id);
/**
 * Archiveert een titel als gezien: haalt hem van de watchlist en uit "niet voor mij".
 * `score` undefined = bestaand oordeel laten staan; null = oordeel wissen; 2/1/0/-1 = oordeel zetten.
 * Geeft { added } terug: true als de titel nieuw in het archief kwam.
 */
export function archiveItem(userId, m, score, source = 'web', seenAt = Date.now()) {
  return tx(() => {
    const had = archived(userId, m.type, m.id);
    if (!had) {
      q(`INSERT INTO archive (user_id, type, id, title, year, poster, rating, score, seen_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, m.rating ?? null, score ?? null, seenAt, source);
    } else if (score !== undefined) {
      q('UPDATE archive SET score = ? WHERE user_id = ? AND type = ? AND id = ?').run(score, userId, m.type, m.id);
    }
    removeItem(userId, m.type, m.id);
    q('DELETE FROM taste WHERE user_id = ? AND type = ? AND id = ?').run(userId, m.type, m.id);
    return { added: !had };
  });
}
export const unarchive = (userId, type, id) =>
  q('DELETE FROM archive WHERE user_id = ? AND type = ? AND id = ?').run(userId, type, id).changes > 0;
/** Beoordeelde titels (voor het smaakprofiel), nieuwste eerst. */
export const getRatings = (userId) => getArchive(userId).filter((r) => r.score != null);

// --- niet voor mij ---
export const getHidden = (userId) =>
  q('SELECT type, id, title, year, poster, rated_at FROM taste WHERE user_id = ? AND score = 0 ORDER BY rated_at DESC').all(userId);
export const hideItem = (userId, m) =>
  q(`INSERT INTO taste (user_id, type, id, title, year, poster, score, rated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (user_id, type, id) DO UPDATE SET rated_at = excluded.rated_at`)
    .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, Date.now());
export const unhideItem = (userId, type, id) =>
  q('DELETE FROM taste WHERE user_id = ? AND type = ? AND id = ?').run(userId, type, id).changes > 0;

// --- instellingen ---
export function getServices(user) {
  try { const s = JSON.parse(user.services); if (validServices(s)) return s; } catch { /* niet ingesteld */ }
  return DEFAULT_SERVICES;
}
export const setServices = (userId, keys) => q('UPDATE users SET services = ? WHERE id = ?').run(JSON.stringify(keys), userId);
export const NOTIFY_MODES = ['off', 'weekly', 'daily'];
export const getNotify = (user) => (NOTIFY_MODES.includes(user.notify) ? user.notify : 'weekly');
export const setNotify = (userId, mode) => q('UPDATE users SET notify = ? WHERE id = ?').run(mode, userId);

// --- tips uit zichzelf ---
export const getTipped = (userId) => q('SELECT type, id FROM tipped WHERE user_id = ?').all(userId);
export function markTipped(userId, m, scheduled = false) {
  q('INSERT OR REPLACE INTO tipped (user_id, type, id, tipped_at) VALUES (?, ?, ?, ?)').run(userId, m.type, m.id, Date.now());
  if (scheduled) q('UPDATE users SET last_tip_at = ? WHERE id = ?').run(Date.now(), userId);
}
export const touchLastTip = (userId) => q('UPDATE users SET last_tip_at = ? WHERE id = ?').run(Date.now(), userId);

// --- gesprek met het taalmodel (alleen de tekst van de laatste beurten) ---
const CHAT_TTL = 12 * 36e5;
export function getChat(userId) {
  const row = q('SELECT json, updated_at FROM chat_history WHERE user_id = ?').get(userId);
  if (!row || row.updated_at < Date.now() - CHAT_TTL) return [];
  try { return JSON.parse(row.json); } catch { return []; }
}
export const setChat = (userId, messages) =>
  q('INSERT OR REPLACE INTO chat_history (user_id, json, updated_at) VALUES (?, ?, ?)').run(userId, JSON.stringify(messages), Date.now());
export const clearChat = (userId) => q('DELETE FROM chat_history WHERE user_id = ?').run(userId);
/** Wanneer het gesprek voor het laatst veranderde (0 = geen gesprek): zo ziet de website dat er in Telegram verder is gepraat. */
export const chatVersion = (userId) => { const row = q('SELECT updated_at FROM chat_history WHERE user_id = ?').get(userId); return row && row.updated_at >= Date.now() - CHAT_TTL ? row.updated_at : 0; };

// --- import die op bevestiging wacht (Telegram) ---
export const setPendingImport = (userId, items) =>
  q('INSERT OR REPLACE INTO pending_import (user_id, json, created_at) VALUES (?, ?, ?)').run(userId, JSON.stringify(items), Date.now());
export function takePendingImport(userId) {
  const row = q('SELECT json FROM pending_import WHERE user_id = ?').get(userId);
  q('DELETE FROM pending_import WHERE user_id = ?').run(userId);
  try { return row ? JSON.parse(row.json) : null; } catch { return null; }
}

// --- TMDb-cache ---
export const cacheGet = (key) => q('SELECT json, expires_at FROM tmdb_cache WHERE key = ?').get(key);
export const cacheSet = (key, json, ttl) =>
  q('INSERT OR REPLACE INTO tmdb_cache (key, json, expires_at) VALUES (?, ?, ?)').run(key, json, Date.now() + ttl);

// --- algemene cache voor externe bronnen (bioscopen, JustWatch) in dezelfde tabel ---
/** Haalt `key` uit de cache of berekent hem met `fn`. Bij een fout valt hij terug op een verlopen waarde. */
export async function cached(key, ttl, fn) {
  const hit = cacheGet(key);
  if (hit && hit.expires_at > Date.now()) return JSON.parse(hit.json);
  try {
    const value = await fn();
    cacheSet(key, JSON.stringify(value), ttl);
    return value;
  } catch (err) {
    if (hit) return JSON.parse(hit.json);
    throw err;
  }
}
