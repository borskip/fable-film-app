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

// Taalmodel voor het chatten in Telegram. Claude, of elke aanbieder met een OpenAI-compatibele API; Groq, Gemini en OpenRouter hebben een gratis laag.
// Zet minstens één van de sleutels in .env.local; met twee of drie springt de volgende in als de gratis limiet bereikt is. Model of adres aanpassen kan met LLM_MODEL en LLM_BASE_URL.
const PROVIDERS = [
  // Claude is betaald (per gebruik) en praat via zijn eigen API; zie src/claude.js.
  { env: 'ANTHROPIC_API_KEY', provider: 'Claude', kind: 'claude', baseUrl: (process.env.ANTHROPIC_API_BASE || 'https://api.anthropic.com').replace(/\/+$/, ''), model: 'claude-haiku-5-5' },
  { env: 'GROQ_API_KEY', provider: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' },
  { env: 'GEMINI_API_KEY', provider: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.6-flash' },
  { env: 'OPENROUTER_API_KEY', provider: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
];
const found = PROVIDERS.filter((p) => process.env[p.env]).map((p) => ({ provider: p.provider, kind: p.kind, baseUrl: p.baseUrl, model: p.model, apiKey: process.env[p.env] }));
const custom = { apiKey: process.env.LLM_API_KEY || '', baseUrl: (process.env.LLM_BASE_URL || '').replace(/\/+$/, ''), model: process.env.LLM_MODEL || '' };
if (custom.baseUrl) {
  const apiKey = custom.apiKey || found.shift()?.apiKey;
  if (apiKey) found.unshift({ provider: 'het taalmodel', baseUrl: custom.baseUrl, model: custom.model, apiKey });
} else if (found[0]) {
  found[0] = { ...found[0], apiKey: custom.apiKey || found[0].apiKey, model: custom.model || found[0].model };
}
/** De eerste aanbieder is de vaste; de rest springt in als die zijn limiet bereikt of niet antwoordt. */
export const LLM = { enabled: found.length > 0, chain: found, provider: found[0]?.provider || 'het taalmodel', model: found[0]?.model || '' };
export const TIP_TIMEZONE = process.env.TIP_TIMEZONE || 'Europe/Amsterdam';

// Alleen voor jou en je vrienden: met een toegangscode kan niemand anders de bot of de website gebruiken.
export const ACCESS_CODE = (process.env.ACCESS_CODE || '').trim();
/** Het adres van de website. Op Fly.io en in Render vindt de app dat zelf. */
export const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev` : '')).trim().replace(/\/+$/, '');
// auto: webhook als er een https-adres is, anders haalt de app de berichten zelf op (werkt overal, ook thuis zonder open poort).
export const TELEGRAM_MODE = (process.env.TELEGRAM_MODE || 'auto').toLowerCase(); // auto | polling | webhook | off
