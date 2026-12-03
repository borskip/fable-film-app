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
  CREATE TABLE IF NOT EXISTS watchlist (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('movie','tv')),
    id INTEGER NOT NULL,
    title TEXT NOT NULL, year TEXT, poster TEXT, rating REAL,
    watched INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, type, id)
  );
  CREATE TABLE IF NOT EXISTS taste (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('movie','tv')),
    id INTEGER NOT NULL,
    title TEXT NOT NULL, year TEXT, poster TEXT,
    score INTEGER NOT NULL,            -- 2 geweldig, 1 leuk, -1 niks, 0 verborgen ("niet voor mij")
    rated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, type, id)
  );
  CREATE TABLE IF NOT EXISTS tmdb_cache (
    key TEXT PRIMARY KEY, json TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
`);
try { db.exec('ALTER TABLE users ADD COLUMN services TEXT'); } catch { /* kolom bestaat al */ } // JSON-lijst met dienst-keys
// Verlopen cache blijft 30 dagen bruikbaar als noodvoorraad wanneer TMDb onbereikbaar is.
db.prepare('DELETE FROM tmdb_cache WHERE expires_at < ?').run(Date.now() - 30 * 864e5);
db.prepare('DELETE FROM link_codes WHERE expires_at < ?').run(Date.now());

const q = (sql) => db.prepare(sql);
const tx = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};

// --- gebruikers ---
export const userByToken = (token) => q('SELECT * FROM users WHERE token = ?').get(token);
export const userByChat = (chatId) => q('SELECT * FROM users WHERE telegram_chat_id = ?').get(chatId);
const userById = (id) => q('SELECT * FROM users WHERE id = ?').get(id);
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

// --- koppelcodes ---
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // zonder 0/O/1/I
export const CODE_TTL = 10 * 60e3;
export function createLinkCode(userId) {
  const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const expiresAt = Date.now() + CODE_TTL;
  q('INSERT OR REPLACE INTO link_codes (code, user_id, expires_at) VALUES (?, ?, ?)').run(code, userId, expiresAt);
  return { code, expiresAt };
}
/** Koppelt een Telegram-chat aan het webaccount achter `code`; voegt een bestaande bot-watchlist samen. */
export function redeemLinkCode(code, chatId, name) {
  return tx(() => {
    const row = q('SELECT user_id FROM link_codes WHERE code = ? AND expires_at > ?')
      .get(String(code).trim().toUpperCase(), Date.now());
    if (!row) return null;
    const old = userByChat(chatId);
    let merged = 0;
    if (old && old.id !== row.user_id) {
      merged = Number(q(`INSERT OR IGNORE INTO watchlist (user_id, type, id, title, year, poster, rating, watched, added_at)
        SELECT ?, type, id, title, year, poster, rating, watched, added_at FROM watchlist WHERE user_id = ?`)
        .run(row.user_id, old.id).changes);
      q(`INSERT OR IGNORE INTO taste (user_id, type, id, title, year, poster, score, rated_at)
        SELECT ?, type, id, title, year, poster, score, rated_at FROM taste WHERE user_id = ?`).run(row.user_id, old.id);
      if (old.token) unlinkTelegram(old.id); else q('DELETE FROM users WHERE id = ?').run(old.id);
    }
    q('UPDATE users SET telegram_chat_id = ?, telegram_name = ? WHERE id = ?').run(chatId, name ?? null, row.user_id);
    q('DELETE FROM link_codes WHERE user_id = ?').run(row.user_id);
    return { user: userById(row.user_id), merged };
  });
}

// --- watchlist ---
export const getWatchlist = (userId) =>
  q('SELECT type, id, title, year, poster, rating, watched, added_at FROM watchlist WHERE user_id = ? ORDER BY added_at DESC, rowid DESC').all(userId);
export const inWatchlist = (userId, type, id) =>
  !!q('SELECT 1 FROM watchlist WHERE user_id = ? AND type = ? AND id = ?').get(userId, type, id);
export const addItem = (userId, m) =>
  q(`INSERT OR IGNORE INTO watchlist (user_id, type, id, title, year, poster, rating, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, m.rating ?? null, Date.now()).changes > 0;
export const removeItem = (userId, type, id) =>
  q('DELETE FROM watchlist WHERE user_id = ? AND type = ? AND id = ?').run(userId, type, id).changes > 0;
/** Zet gezien-status (of wisselt hem als `watched` ontbreekt). Geeft de nieuwe status of null terug. */
export function setWatched(userId, type, id, watched) {
  const row = q(`UPDATE watchlist SET watched = COALESCE(?, 1 - watched) WHERE user_id = ? AND type = ? AND id = ? RETURNING watched`)
    .get(watched == null ? null : +!!watched, userId, type, id);
  return row ? !!row.watched : null;
}

// --- smaak ---
export const getRatings = (userId) =>
  q('SELECT type, id, title, year, poster, score, rated_at FROM taste WHERE user_id = ? ORDER BY rated_at DESC, rowid DESC').all(userId);
export const setRating = (userId, m, score) =>
  q(`INSERT INTO taste (user_id, type, id, title, year, poster, score, rated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, type, id) DO UPDATE SET score = excluded.score, rated_at = excluded.rated_at`)
    .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, score, Date.now());
export const clearRating = (userId, type, id) =>
  q('DELETE FROM taste WHERE user_id = ? AND type = ? AND id = ?').run(userId, type, id);
export function getServices(user) {
  try { const s = JSON.parse(user.services); if (validServices(s)) return s; } catch { /* niet ingesteld */ }
  return DEFAULT_SERVICES;
}
export const setServices = (userId, keys) => q('UPDATE users SET services = ? WHERE id = ?').run(JSON.stringify(keys), userId);

// --- TMDb-cache ---
export const cacheGet = (key) => q('SELECT json, expires_at FROM tmdb_cache WHERE key = ?').get(key);
export const cacheSet = (key, json, ttl) =>
  q('INSERT OR REPLACE INTO tmdb_cache (key, json, expires_at) VALUES (?, ?, ?)').run(key, json, Date.now() + ttl);
