// Praten met Telegram: verzoeken, tekst en kleine hulpjes die de privéchat (bot.js) en de groep (group.js) delen,
// en het ontvangen van berichten via een webhook of door ze zelf op te halen (polling).
import { TG_BASE, TG_TOKEN, TG_SECRET, PUBLIC_URL, TELEGRAM_MODE } from './config.js';
import { serviceName } from './services.js';
import { nextShows } from './recommend.js';

export class TelegramError extends Error { constructor(method, code, description, parameters) { super(`Telegram ${method}: ${description || code}`); this.code = code; this.parameters = parameters || {}; } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function tg(method, body = {}, { timeout = 10000, signal } = {}) {
  if (!TG_TOKEN) throw new Error('Telegram-token ontbreekt (zet TELEGRAM_BOT_TOKEN in .env.local)');
  for (let attempt = 0; ; attempt++) {
    const limit = AbortSignal.timeout(timeout);
    const res = await fetch(`${TG_BASE}/bot${TG_TOKEN}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    const json = await res.json().catch(() => ({}));
    if (json.ok) return json.result;
    const err = new TelegramError(method, json.error_code || res.status, json.description, json.parameters);
    // Te veel berichten in korte tijd (in een groep hooguit twintig per minuut): zo lang wachten als Telegram vraagt.
    if (err.code === 429 && attempt < 2 && (err.parameters.retry_after || 1) <= 30) { await sleep((err.parameters.retry_after || 1) * 1000); continue; }
    throw err;
  }
}

// --- tekst ---
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const icon = (type) => (type === 'tv' ? '📺' : '🎬');
export const label = (m) => `${m.title}${m.year ? ` (${m.year})` : ''}`;
export const joinNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} en ${names.at(-1)}`);
export const SCORES = { 2: '❤️ Geweldig', 1: '👍 Leuk', 0: '😐 Oké', [-1]: '👎 Niks' };
export const VERDICT_ICON = { 2: '❤️', 1: '👍', 0: '😐', [-1]: '👎' };
export const NOTIFY_LABEL = { off: '🔕 Uit', weekly: '📅 Elke vrijdag', daily: '🌙 Elke avond' };
const TZ = 'Europe/Amsterdam';
export const timeOf = (iso) => new Date(iso).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const dayOf = (iso) => new Date(iso).toLocaleDateString('nl-NL', { timeZone: TZ });
/** Eerstvolgende voorstellingen van een kaart (uit vanavond: m.shows; uit de tips: het bioscoopprogramma). */
export const showsOf = (m, limit = 3) => (m.shows?.length ? m.shows : m.cinema ? nextShows(m.cinema, { limit }) : []).slice(0, limit);
/** Boekknop: "🎟 Pathé 20:15", of met dag erbij als het niet vandaag is. */
export const bookButton = (s) => {
  const today = dayOf(s.at) === dayOf(Date.now());
  const when = today ? timeOf(s.at) : `${new Date(s.at).toLocaleDateString('nl-NL', { weekday: 'short', timeZone: TZ })} ${timeOf(s.at)}`;
  return { text: `🎟 ${String(s.cinema).replace(/\s+Nijmegen$/i, '')} ${when}${s.version ? ` ${s.version === 'OV' ? 'OV' : 'NL'}` : ''}`, url: s.url };
};
export const bookButtons = (m, limit = 3) => showsOf(m, limit).filter((x) => /^https?:/.test(x.url || '')).map(bookButton);
/** Waar je meer over een titel leest: IMDb, of TMDb als we dat nummer niet hebben. */
export const infoUrl = (m) => m.imdb || `https://www.themoviedb.org/${m.type}/${m.id}`;
export const infoRow = (m) => [...(m.trailer ? [{ text: '▶️ Trailer', url: `https://www.youtube.com/watch?v=${m.trailer}` }] : []), { text: m.imdb ? 'ℹ️ IMDb' : 'ℹ️ Meer info', url: infoUrl(m) }];
export const facts = (m) => [m.rating && `⭐ ${m.rating}`, m.runtime && `${m.runtime} min${m.type === 'tv' ? ' per afl.' : ''}`, m.services?.length ? m.services.map(serviceName).join(', ') : null].filter(Boolean).join(' · ');
/** De poster als voorvertoning boven de tekst: het blijft een gewoon tekstbericht, dus knoppen en bewerken werken als altijd. */
export function posterPreview(m) {
  const url = m.poster && (/^https?:/.test(m.poster) ? m.poster : `https://image.tmdb.org/t/p/w500${m.poster}`);
  return url ? { link_preview_options: { url, show_above_text: true } } : {};
}

/** "📅 17 jul 2027" achter een titel die nog moet komen. */
export const comingShort = (m) => (m.coming ? ` · 🔭 ${m.released ? new Date(`${m.released}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' }) : 'datum onbekend'}` : '');
// --- versturen ---
// Met link_preview_options (poster boven een kaart) geen disable_web_page_preview meesturen: die twee bijten elkaar.
export const send = (chatId, text, extra = {}) =>
  tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...(extra.link_preview_options ? {} : { disable_web_page_preview: true }), ...extra });
export const sendView = (chatId, { text, ...rest }, extra = {}) => send(chatId, text, { ...rest, ...extra });
/** Tekst van het taalmodel: zonder opmaak versturen (dan kan een los <-teken nooit misgaan), in stukken van hooguit 4000 tekens. */
export async function sendPlain(chatId, text, extra = {}) {
  for (let rest = text; rest; ) {
    let at = rest.length <= 4000 ? rest.length : rest.lastIndexOf('\n', 4000);
    if (at < 1000) at = Math.min(rest.length, 4000);
    await tg('sendMessage', { chat_id: chatId, text: rest.slice(0, at), disable_web_page_preview: true, ...extra });
    rest = rest.slice(at).trimStart();
    extra = {};
  }
}
export const ignoreUnchanged = (err) => { if (!/not modified/i.test(err.message)) throw err; };
export const editView = (chatId, messageId, view) =>
  tg('editMessageText', { chat_id: chatId, message_id: messageId, parse_mode: 'HTML', ...(view.link_preview_options ? {} : { disable_web_page_preview: true }), ...view }).catch(ignoreUnchanged);
export const typing = (chatId) => tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
/** Laat "aan het typen" zien zolang `job` loopt. */
export async function whileTyping(chatId, job) {
  typing(chatId);
  const timer = setInterval(() => typing(chatId), 4500);
  try { return await job(); } finally { clearInterval(timer); }
}

// --- wie is de bot ---
let me = null, meAt = 0; // mislukt? dan pas na een minuut opnieuw
export async function botInfo() {
  if (!me && TG_TOKEN && Date.now() - meAt > 60e3) {
    meAt = Date.now();
    me = await tg('getMe').catch(() => null);
  }
  return me;
}
export const botUsername = async () => (await botInfo())?.username ?? null;

// --- berichten ontvangen ---
export const ALLOWED_UPDATES = ['message', 'callback_query', 'my_chat_member'];
export const setWebhook = (base) => tg('setWebhook', { url: `${base}/api/telegram/webhook`, secret_token: TG_SECRET, allowed_updates: ALLOWED_UPDATES });

const stopper = new AbortController();
export const stopPolling = () => stopper.abort();
async function poll(onUpdate) {
  let offset, wait = 1000;
  while (!stopper.signal.aborted) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ALLOWED_UPDATES }, { timeout: 65000, signal: stopper.signal });
      for (const u of updates || []) { offset = u.update_id + 1; onUpdate(u); }
      wait = 1000;
    } catch (err) {
      if (stopper.signal.aborted) return;
      if (err.code === 401 || err.code === 404) return console.error('❌ Telegram weigert het bot-token. Controleer TELEGRAM_BOT_TOKEN in .env.local en start opnieuw.');
      console.error(err.code === 409 ? 'Telegram: de bot draait nog ergens anders met hetzelfde token (of er staat een webhook). Stop die eerst; ik blijf het proberen.' : `Berichten ophalen mislukt: ${err.message}`);
      await sleep(wait);
      wait = Math.min(wait * 2, 60e3);
    }
  }
}
/** Start met ontvangen. Geeft terug hoe: 'webhook', 'polling', 'bestaande webhook' of 'uit'. */
export async function startReceiving(onUpdate) {
  if (!TG_TOKEN || TELEGRAM_MODE === 'off') return 'uit';
  const https = /^https:\/\//.test(PUBLIC_URL);
  if (TELEGRAM_MODE === 'webhook' || (TELEGRAM_MODE === 'auto' && https)) {
    if (!https) throw new Error('TELEGRAM_MODE=webhook heeft een https-adres nodig in PUBLIC_URL');
    await setWebhook(PUBLIC_URL);
    return 'webhook';
  }
  const url = (await tg('getWebhookInfo'))?.url;
  // Een webhook die iemand zelf heeft ingesteld niet stilletjes afpakken: misschien draait de app daar live.
  if (url && TELEGRAM_MODE === 'auto') {
    console.warn(`⚠️  Telegram stuurt berichten nu naar ${url}. Is dat deze app niet (meer)? Zet dan TELEGRAM_MODE=polling in .env.local.`);
    return 'bestaande webhook';
  }
  if (url) await tg('deleteWebhook');
  poll(onUpdate);
  return 'polling';
}
