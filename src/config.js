import { createHash } from 'node:crypto';

// Pakt de eerste gevulde env-variabele die op `re` matcht (tolerant voor afwijkende namen).
const pick = (re, not) => Object.entries(process.env).find(([k, v]) => v && re.test(k) && !not.test(k))?.[1];

export const PORT = Number(process.env.PORT) || 3000;
export const DATABASE_PATH = process.env.DATABASE_PATH || 'data/app.db';
export const TMDB_BASE = process.env.TMDB_API_BASE || 'https://api.themoviedb.org/3';
export const TMDB_KEY = process.env.TMDB_API_KEY || pick(/tmdb/i, /base|url/i) || '';
export const TG_BASE = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';
export const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || pick(/telegram|bot_?token/i, /secret|base|url|webhook/i) || '';
export const TG_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET
  || (TG_TOKEN ? createHash('sha256').update(`webhook:${TG_TOKEN}`).digest('hex').slice(0, 32) : '');
