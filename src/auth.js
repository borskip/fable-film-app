// Wie mag erin? Met ACCESS_CODE is de app alleen voor jou en je vrienden; zonder code is hij open (handig om te proberen).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ACCESS_CODE, TG_TOKEN } from './config.js';
import * as db from './db.js';

export const safeEqual = (a, b) => { const h = (x) => createHash('sha256').update(String(x)).digest(); return timingSafeEqual(h(a), h(b)); };
export const isAccessCode = (text) => !!ACCESS_CODE && safeEqual(String(text || '').trim().toLowerCase(), ACCESS_CODE.toLowerCase());

/** Toegelaten: geen code ingesteld, code ooit goed ingevuld, of lid van een groep waar de bot al meedoet. */
export function isMember(user) {
  if (!ACCESS_CODE || user?.member) return true;
  if (!user || !db.groupsOf(user).length) return false;
  db.setMember(user.id);
  return true;
}

// Codes raden heeft geen zin: na tien missers per afzender (en honderd in totaal) is het tien minuten stil.
const misses = new Map(), WINDOW = 10 * 60e3;
const count = (k) => { const x = misses.get(k); return x && x.until > Date.now() ? x.n : 0; };
export const tooManyTries = (who) => count(who) >= 10 || count('*') >= 100;
export function missed(who) {
  if (misses.size > 5000) misses.clear();
  for (const k of [who, '*']) misses.set(k, count(k) ? { ...misses.get(k), n: count(k) + 1 } : { n: 1, until: Date.now() + WINDOW });
}

/**
 * Controleert de initData waarmee Telegram de website als Mini App opent, en geeft de Telegram-gebruiker terug (of null).
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function telegramUser(initData, maxAge = 24 * 36e5) {
  if (!TG_TOKEN || typeof initData !== 'string' || initData.length > 8000) return null;
  const params = new URLSearchParams(initData), hash = params.get('hash') || '';
  params.delete('hash');
  const text = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TG_TOKEN).digest();
  if (!safeEqual(createHmac('sha256', secret).update(text).digest('hex'), hash)) return null;
  if (Number(params.get('auth_date')) * 1000 < Date.now() - maxAge) return null;
  try { const u = JSON.parse(params.get('user')); return Number.isInteger(u?.id) && u.id > 0 && !u.is_bot ? u : null; } catch { return null; }
}
