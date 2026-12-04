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

// Taalmodel voor het chatten in Telegram. Elke aanbieder met een OpenAI-compatibele API werkt; deze drie hebben een gratis laag.
// Zet één van de sleutels in .env.local. Model of adres aanpassen kan met LLM_MODEL en LLM_BASE_URL.
const PROVIDERS = [
  { env: 'GROQ_API_KEY', provider: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
  { env: 'GEMINI_API_KEY', provider: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.6-flash' },
  { env: 'OPENROUTER_API_KEY', provider: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
];
const preset = PROVIDERS.find((p) => process.env[p.env]) || {};
const llmKey = process.env.LLM_API_KEY || process.env[preset.env] || '';
const llmBase = (process.env.LLM_BASE_URL || preset.baseUrl || '').replace(/\/+$/, '');
export const LLM = {
  enabled: !!(llmKey && llmBase),
  apiKey: llmKey,
  baseUrl: llmBase,
  model: process.env.LLM_MODEL || preset.model || '',
  provider: preset.provider && !process.env.LLM_BASE_URL ? preset.provider : 'het taalmodel',
};
export const TIP_TIMEZONE = process.env.TIP_TIMEZONE || 'Europe/Amsterdam';
