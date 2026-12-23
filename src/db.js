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
    token TEXT UNIQUE,                 -- overblijfsel: websessies staan nu in "sessions"
    telegram_chat_id INTEGER UNIQUE,   -- Telegram-id van de persoon (gelijk aan de id van de privéchat), nooit van een groep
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
  -- Alleen nog voor weggeveegde titels (score 0; kind: skip of taste).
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
  -- Een persoon kan op meer apparaten tegelijk ingelogd zijn.
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS login_codes (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  -- Telegram-groepen. Leden staan op Telegram-id, zodat koppelen of samenvoegen van accounts niets breekt.
  CREATE TABLE IF NOT EXISTS groups (
    chat_id INTEGER PRIMARY KEY,
    title TEXT,
    enabled INTEGER NOT NULL DEFAULT 0, -- 1 zodra een lid van de app de bot hier gebruikt
    notify TEXT, last_tip_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS group_members (
    chat_id INTEGER NOT NULL REFERENCES groups(chat_id) ON DELETE CASCADE ON UPDATE CASCADE,
    tg_id INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, tg_id)
  );
  CREATE TABLE IF NOT EXISTS group_tipped (
    chat_id INTEGER NOT NULL REFERENCES groups(chat_id) ON DELETE CASCADE ON UPDATE CASCADE,
    type TEXT NOT NULL, id INTEGER NOT NULL, tipped_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, type, id)
  );
  CREATE TABLE IF NOT EXISTS group_chat (
    chat_id INTEGER PRIMARY KEY REFERENCES groups(chat_id) ON DELETE CASCADE ON UPDATE CASCADE,
    json TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
  -- Samen kiezen: van "wie kijkt er mee" tot de winnaar van de stemming.
  CREATE TABLE IF NOT EXISTS rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL REFERENCES groups(chat_id) ON DELETE CASCADE ON UPDATE CASCADE,
    message_id INTEGER,
    status TEXT NOT NULL,              -- setup | vote | done | closed (closed = ook al nagevraagd)
    json TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tmdb_cache (
    key TEXT PRIMARY KEY, json TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
`);
// first_name: hoe we iemand in een groep noemen. member: toegelaten (alleen van belang met ACCESS_CODE).
// dm: heeft de bot zelf een privébericht gestuurd; pas dan mag een bot van Telegram uit zichzelf iets sturen.
for (const col of ['services TEXT', 'notify TEXT', 'last_tip_at INTEGER', 'first_name TEXT', 'member INTEGER NOT NULL DEFAULT 0', 'dm INTEGER']) {
  try { db.exec(`ALTER TABLE users ADD COLUMN ${col}`); } catch { /* kolom bestaat al */ }
}
// Wat vóór deze kolom is weggeklikt heeft geen soort en telt als "geen zin in".
try { db.exec('ALTER TABLE taste ADD COLUMN kind TEXT'); } catch { /* kolom bestaat al */ }
// Verhuizing: één sessie per gebruiker (users.token) → de tabel sessions; en een groep telt niet meer als persoon
// (vroeger kreeg een groepschat, met een negatieve id, één gedeelde "gebruiker"; een webaccount dat daaraan hing komt weer vrij).
db.exec(`
  BEGIN IMMEDIATE;
  INSERT OR IGNORE INTO sessions (token, user_id, created_at) SELECT token, id, created_at FROM users WHERE token IS NOT NULL;
  UPDATE users SET token = NULL WHERE token IS NOT NULL;
  UPDATE users SET dm = 1 WHERE dm IS NULL AND telegram_chat_id > 0;
  UPDATE users SET telegram_chat_id = NULL, telegram_name = NULL WHERE telegram_chat_id < 0;
  COMMIT;
`);
// released: (Nederlandse) releasedatum. checked_at: wanneer we de gegevens voor het laatst ophaalden. awaited: was nog niet uit toen hij op de lijst stond.
// announced: wat we al gemeld hebben (1 = draait in de bios, 2 = staat op een dienst).
for (const col of ['asked_at INTEGER', 'released TEXT', 'checked_at INTEGER', 'awaited INTEGER NOT NULL DEFAULT 0', 'announced INTEGER NOT NULL DEFAULT 0']) {
  try { db.exec(`ALTER TABLE watchlist ADD COLUMN ${col}`); } catch { /* kolom bestaat al */ }
}
try { db.exec('ALTER TABLE users ADD COLUMN last_ahead_at INTEGER'); } catch { /* kolom bestaat al */ }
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
db.prepare('DELETE FROM login_codes WHERE expires_at < ?').run(Date.now());
db.prepare('DELETE FROM rounds WHERE updated_at < ?').run(Date.now() - 90 * 864e5);
db.prepare('DELETE FROM pending_import WHERE created_at < ?').run(Date.now() - 864e5);

const statements = new Map();
const q = (sql) => statements.get(sql) || (statements.set(sql, db.prepare(sql)), statements.get(sql));
const tx = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};

// --- gebruikers ---
export const userByToken = (token) => q('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token);
export const userByChat = (tgId) => q('SELECT * FROM users WHERE telegram_chat_id = ?').get(tgId);
export const userById = (id) => q('SELECT * FROM users WHERE id = ?').get(id);
export function createSession(userId) {
  const token = randomBytes(24).toString('base64url');
  q('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, Date.now());
  return token;
}
export const deleteSession = (token) => q('DELETE FROM sessions WHERE token = ?').run(token);
/** Nieuwe webgebruiker met een sessie. Geeft { user, token }. */
export function createWebUser() {
  const id = Number(q('INSERT INTO users (created_at) VALUES (?)').run(Date.now()).lastInsertRowid);
  return { user: userById(id), token: createSession(id) };
}
/** De persoon achter een Telegram-account (`from` uit een bericht of knop); maakt hem aan bij het eerste contact en houdt de naam bij. */
export function userForTelegram(from) {
  const name = from.username ? `@${from.username}` : from.first_name || null, first = from.first_name || from.username || null;
  const user = userByChat(from.id);
  if (!user) q('INSERT INTO users (telegram_chat_id, telegram_name, first_name, created_at) VALUES (?, ?, ?, ?)').run(from.id, name, first, Date.now());
  else if (user.telegram_name !== name || user.first_name !== first) q('UPDATE users SET telegram_name = ?, first_name = ? WHERE id = ?').run(name, first, user.id);
  else return user;
  return userByChat(from.id);
}
export const nameOf = (user) => user?.first_name || user?.telegram_name || 'iemand';
export const setMember = (userId) => q('UPDATE users SET member = 1 WHERE id = ?').run(userId);
export const setDm = (userId, on) => q('UPDATE users SET dm = ? WHERE id = ? AND dm IS NOT ?').run(on ? 1 : 0, userId, on ? 1 : 0);
export const unlinkTelegram = (userId) =>
  q('UPDATE users SET telegram_chat_id = NULL, telegram_name = NULL, dm = NULL WHERE id = ?').run(userId);
/** Iedereen die de bot uit zichzelf een privébericht mag sturen. */
export const telegramUsers = () => q('SELECT * FROM users WHERE telegram_chat_id > 0 AND dm = 1').all();

/**
 * Voegt account `from` samen in `to` en verwijdert `from`: watchlist, archief, verborgen titels, instellingen en ingelogde apparaten.
 * Bij dubbele titels wint `to`, behalve als alleen `from` er een oordeel over had. Geeft terug hoeveel titels erbij kwamen.
 */
function merge(from, to) {
  let merged = Number(q(`INSERT OR IGNORE INTO archive (user_id, type, id, title, year, poster, rating, score, seen_at, source)
    SELECT ?, type, id, title, year, poster, rating, score, seen_at, source FROM archive WHERE user_id = ?`).run(to, from).changes);
  q(`UPDATE archive SET score = (SELECT f.score FROM archive f WHERE f.user_id = ? AND f.type = archive.type AND f.id = archive.id)
    WHERE user_id = ? AND score IS NULL AND EXISTS (SELECT 1 FROM archive f WHERE f.user_id = ? AND f.type = archive.type AND f.id = archive.id)`).run(from, to, from);
  merged += Number(q(`INSERT OR IGNORE INTO watchlist (user_id, type, id, title, year, poster, rating, added_at, asked_at, released, checked_at, awaited, announced)
    SELECT ?, type, id, title, year, poster, rating, added_at, asked_at, released, checked_at, awaited, announced FROM watchlist w WHERE user_id = ?
      AND NOT EXISTS (SELECT 1 FROM archive a WHERE a.user_id = ? AND a.type = w.type AND a.id = w.id)`).run(to, from, to).changes);
  q(`DELETE FROM watchlist WHERE user_id = ? AND EXISTS (SELECT 1 FROM archive a WHERE a.user_id = ? AND a.type = watchlist.type AND a.id = watchlist.id)`).run(to, to);
  q(`INSERT OR IGNORE INTO taste (user_id, type, id, title, year, poster, score, rated_at, kind)
    SELECT ?, type, id, title, year, poster, score, rated_at, kind FROM taste t WHERE user_id = ?
      AND NOT EXISTS (SELECT 1 FROM archive a WHERE a.user_id = ? AND a.type = t.type AND a.id = t.id)`).run(to, from, to);
  q('INSERT OR IGNORE INTO tipped (user_id, type, id, tipped_at) SELECT ?, type, id, tipped_at FROM tipped WHERE user_id = ?').run(to, from);
  q('INSERT OR IGNORE INTO chat_history (user_id, json, updated_at) SELECT ?, json, updated_at FROM chat_history WHERE user_id = ?').run(to, from);
  q('UPDATE sessions SET user_id = ? WHERE user_id = ?').run(to, from);
  const f = userById(from), t = userById(to);
  q('UPDATE users SET services = ?, notify = ?, last_tip_at = ?, member = ?, first_name = ? WHERE id = ?')
    .run(t.services ?? f.services, t.notify ?? f.notify, Math.max(t.last_tip_at || 0, f.last_tip_at || 0) || null, Math.max(t.member, f.member), t.first_name ?? f.first_name, to);
  q('DELETE FROM users WHERE id = ?').run(from);
  return merged;
}
export const mergeUsers = (from, to) => tx(() => merge(from, to));

// --- koppelcodes ---
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // zonder 0/O/1/I
export const CODE_TTL = 10 * 60e3;
const makeCode = (n) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export function createLinkCode(userId) {
  const code = makeCode(6);
  const expiresAt = Date.now() + CODE_TTL;
  q('INSERT OR REPLACE INTO link_codes (code, user_id, expires_at) VALUES (?, ?, ?)').run(code, userId, expiresAt);
  return { code, expiresAt };
}
/** Eenmalige code waarmee iemand vanuit Telegram op de website inlogt (als link of overgetypt). */
export function createLoginCode(userId) {
  const code = makeCode(8);
  q('INSERT OR REPLACE INTO login_codes (code, user_id, expires_at) VALUES (?, ?, ?)').run(code, userId, Date.now() + CODE_TTL);
  return code;
}
export function redeemLoginCode(code) {
  const row = q('DELETE FROM login_codes WHERE code = ? AND expires_at > ? RETURNING user_id').get(String(code).trim().toUpperCase(), Date.now());
  return row ? userById(row.user_id) : null;
}
/** Koppelt het Telegram-account `from` aan het webaccount achter `code`; voegt de lijsten uit de chat samen. */
export function redeemLinkCode(code, from) {
  return tx(() => {
    const row = q('SELECT user_id FROM link_codes WHERE code = ? AND expires_at > ?')
      .get(String(code).trim().toUpperCase(), Date.now());
    if (!row) return null;
    const old = userByChat(from.id);
    const merged = old && old.id !== row.user_id ? merge(old.id, row.user_id) : 0;
    q('UPDATE users SET telegram_chat_id = ?, telegram_name = ?, first_name = ?, dm = 1 WHERE id = ?')
      .run(from.id, from.username ? `@${from.username}` : from.first_name || null, from.first_name || from.username || null, row.user_id);
    q('DELETE FROM link_codes WHERE user_id = ?').run(row.user_id);
    return { user: userById(row.user_id), merged };
  });
}

// --- groepen ---
export const getGroup = (chatId) => q('SELECT * FROM groups WHERE chat_id = ?').get(chatId);
export function touchGroup(chatId, title) {
  q('INSERT INTO groups (chat_id, title, created_at) VALUES (?, ?, ?) ON CONFLICT (chat_id) DO UPDATE SET title = excluded.title WHERE title IS NOT excluded.title').run(chatId, title ?? null, Date.now());
  return getGroup(chatId);
}
export const enableGroup = (chatId, on = true) => q('UPDATE groups SET enabled = ? WHERE chat_id = ?').run(on ? 1 : 0, chatId);
export const enabledGroups = () => q('SELECT * FROM groups WHERE enabled = 1').all();
/** Geeft true als iemand nieuw (of terug) is in de groep. */
export const joinGroup = (chatId, tgId) => q(`INSERT INTO group_members (chat_id, tg_id, joined_at) VALUES (?, ?, ?)
  ON CONFLICT (chat_id, tg_id) DO UPDATE SET active = 1 WHERE active = 0`).run(chatId, tgId, Date.now()).changes > 0;
export const leaveGroup = (chatId, tgId) => q('UPDATE group_members SET active = 0 WHERE chat_id = ? AND tg_id = ?').run(chatId, tgId);
export const groupUsers = (chatId) => q(`SELECT u.* FROM group_members m JOIN users u ON u.telegram_chat_id = m.tg_id
  WHERE m.chat_id = ? AND m.active = 1 ORDER BY m.joined_at, m.rowid`).all(chatId);
export const groupsOf = (user) => (user.telegram_chat_id ? q(`SELECT g.* FROM groups g JOIN group_members m ON m.chat_id = g.chat_id
  WHERE m.tg_id = ? AND m.active = 1 AND g.enabled = 1 ORDER BY g.created_at`).all(user.telegram_chat_id) : []);
/** Een groep krijgt een nieuwe id als Telegram er een supergroep van maakt (bijvoorbeeld bij het wijzigen van instellingen). */
export const moveGroup = (from, to) => tx(() => {
  if (!getGroup(from)) return;
  q('DELETE FROM groups WHERE chat_id = ?').run(to);
  q('UPDATE groups SET chat_id = ? WHERE chat_id = ?').run(to, from);
});
export const groupNotify = (group) => (NOTIFY_MODES.includes(group.notify) ? group.notify : 'weekly');
export const setGroupNotify = (chatId, mode) => q('UPDATE groups SET notify = ? WHERE chat_id = ?').run(mode, chatId);
export const touchGroupTip = (chatId) => q('UPDATE groups SET last_tip_at = ? WHERE chat_id = ?').run(Date.now(), chatId);
export const groupTipped = (chatId) => q('SELECT type, id FROM group_tipped WHERE chat_id = ?').all(chatId);
export const markGroupTipped = (chatId, m) => q('INSERT OR REPLACE INTO group_tipped (chat_id, type, id, tipped_at) VALUES (?, ?, ?, ?)').run(chatId, m.type, m.id, Date.now());

const roundOf = (row) => (row ? { ...JSON.parse(row.json), id: row.id, chatId: row.chat_id, messageId: row.message_id, status: row.status } : null);
export const getRound = (id) => roundOf(q('SELECT * FROM rounds WHERE id = ?').get(id));
export function createRound(chatId, status, data) {
  const now = Date.now();
  return getRound(Number(q('INSERT INTO rounds (chat_id, status, json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(chatId, status, JSON.stringify(data), now, now).lastInsertRowid));
}
export function saveRound({ id, chatId, messageId, status, ...data }) {
  q('UPDATE rounds SET message_id = ?, status = ?, json = ?, updated_at = ? WHERE id = ?').run(messageId ?? null, status, JSON.stringify(data), Date.now(), id);
}
/** Gekozen titels van gisteren of eergisteren waar nog niet naar gevraagd is ("hoe was hij?"). */
export const roundsToAsk = (now = Date.now()) => q("SELECT * FROM rounds WHERE status = 'done' AND updated_at BETWEEN ? AND ? ORDER BY id").all(now - 3 * 864e5, now - 14 * 36e5).map(roundOf);

// --- watchlist (nog te zien) ---
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
/** `coming`: nog niet uit (datum in de toekomst, of nog helemaal geen datum bekend). */
export const getWatchlist = (userId) =>
  q('SELECT type, id, title, year, poster, rating, added_at, released, checked_at FROM watchlist WHERE user_id = ? ORDER BY added_at DESC, rowid DESC').all(userId)
    .map(({ checked_at: checked, ...m }) => ({ ...m, coming: m.type === 'movie' && (m.released ? m.released > today() : !!checked) }));
/** Wat bijgewerkt moet worden: nooit gecontroleerd, of (bijna) nieuw en dus nog niet compleet: poster, datum en cijfer komen vaak pas later. */
export const staleWatchlist = (limit = 60) => q(`SELECT DISTINCT type, id FROM watchlist WHERE checked_at IS NULL
  OR (checked_at < ? AND (poster IS NULL OR released IS NULL OR released > ?)) LIMIT ?`).all(Date.now() - 20 * 36e5, new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10), limit);
export const updateWatchlist = (m) => q(`UPDATE watchlist SET title = ?, year = ?, poster = COALESCE(?, poster), rating = ?, released = ?, checked_at = ?, awaited = MAX(awaited, ?) WHERE type = ? AND id = ?`)
  .run(m.title, m.year ?? null, m.poster ?? null, m.rating ?? null, m.released ?? null, Date.now(), m.coming ? 1 : 0, m.type, m.id);
/** Films waar iemand op wacht en waarvan nog niet alles gemeld is. */
export const awaitedBy = (userId) => q("SELECT type, id, title, year, poster, rating, announced FROM watchlist WHERE user_id = ? AND awaited = 1 AND announced < 3 AND type = 'movie'").all(userId);
export const markAnnounced = (userId, id, bit) => q("UPDATE watchlist SET announced = announced | ? WHERE user_id = ? AND type = 'movie' AND id = ?").run(bit, userId, id);
export const touchAhead = (userId) => q('UPDATE users SET last_ahead_at = ? WHERE id = ?').run(Date.now(), userId);
export const inWatchlist = (userId, type, id) =>
  !!q('SELECT 1 FROM watchlist WHERE user_id = ? AND type = ? AND id = ?').get(userId, type, id);
/** Oudste watchlist-titel die al minstens `days` dagen op de lijst staat en waarover we nog niet gevraagd hebben of je hem gezien hebt. */
export const nextToAsk = (userId, days = 7) =>
  q(`SELECT * FROM watchlist WHERE user_id = ? AND asked_at IS NULL AND added_at < ?
    AND (checked_at IS NULL OR type = 'tv' OR released <= ?) ORDER BY added_at LIMIT 1`).get(userId, Date.now() - days * 864e5, new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)); // niet vragen naar iets dat nog niet (of net) uit is
export const markAsked = (userId, type, id) => q('UPDATE watchlist SET asked_at = ? WHERE user_id = ? AND type = ? AND id = ?').run(Date.now(), userId, type, id);
/** Zet een titel op de watchlist. Geeft false als hij er al op stond. Staat hij in het archief, dan blijft hij daar ook staan. */
export const addItem = (userId, m) =>
  q(`INSERT OR IGNORE INTO watchlist (user_id, type, id, title, year, poster, rating, added_at, released, checked_at, awaited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, m.rating ?? null, Date.now(), m.released ?? null, m.released === undefined ? null : Date.now(), m.coming ? 1 : 0).changes > 0;
export const removeItem = (userId, type, id) =>
  q('DELETE FROM watchlist WHERE user_id = ? AND type = ? AND id = ?').run(userId, type, id).changes > 0;

// --- archief (gezien) ---
export const getArchive = (userId) =>
  q('SELECT type, id, title, year, poster, rating, score, seen_at, source FROM archive WHERE user_id = ? ORDER BY seen_at DESC, rowid DESC').all(userId);
export const archived = (userId, type, id) =>
  q('SELECT type, id, title, year, poster, rating, score, seen_at FROM archive WHERE user_id = ? AND type = ? AND id = ?').get(userId, type, id);
/**
 * Archiveert een titel als gezien: haalt hem van de watchlist en uit de weggeveegde titels.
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

// --- weggeveegd ---
// 'skip' = geen zin in: zegt niets over je smaak en mag na een halfjaar nog eens langskomen. 'taste' = niet mijn smaak: telt licht mee en blijft weg.
export const HIDE_KINDS = ['skip', 'taste'];
const SKIP_DAYS = 182;
export const getHidden = (userId) =>
  q(`SELECT type, id, title, year, poster, rated_at, COALESCE(kind, 'skip') AS kind FROM taste
    WHERE user_id = ? AND score = 0 AND (kind = 'taste' OR rated_at > ?) ORDER BY rated_at DESC, rowid DESC`).all(userId, Date.now() - SKIP_DAYS * 864e5);
export const hiddenKind = (userId, type, id) => getHidden(userId).find((x) => x.type === type && x.id === id)?.kind || null;
export const hideItem = (userId, m, kind = 'skip') =>
  q(`INSERT INTO taste (user_id, type, id, title, year, poster, score, rated_at, kind) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (user_id, type, id) DO UPDATE SET rated_at = excluded.rated_at, kind = excluded.kind`)
    .run(userId, m.type, m.id, m.title, m.year ?? null, m.poster ?? null, Date.now(), kind);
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

export function getGroupChat(chatId) {
  const row = q('SELECT json, updated_at FROM group_chat WHERE chat_id = ?').get(chatId);
  if (!row || row.updated_at < Date.now() - CHAT_TTL) return [];
  try { return JSON.parse(row.json); } catch { return []; }
}
export const setGroupChat = (chatId, messages) =>
  q('INSERT OR REPLACE INTO group_chat (chat_id, json, updated_at) VALUES (?, ?, ?)').run(chatId, JSON.stringify(messages), Date.now());
export const clearGroupChat = (chatId) => q('DELETE FROM group_chat WHERE chat_id = ?').run(chatId);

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
