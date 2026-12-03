import { TG_BASE, TG_TOKEN } from './config.js';
import * as db from './db.js';
import { search, details } from './tmdb.js';
import { recommend } from './recommend.js';
import { serviceName } from './services.js';

export async function tg(method, body = {}) {
  if (!TG_TOKEN) throw new Error('Telegram-token ontbreekt (zet TELEGRAM_BOT_TOKEN in .env.local)');
  const res = await fetch(`${TG_BASE}/bot${TG_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description || res.status}`);
  return json.result;
}

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const icon = (type) => (type === 'tv' ? '📺' : '🎬');
const label = (m) => `${m.title}${m.year ? ` (${m.year})` : ''}`;
const send = (chatId, text, extra = {}) =>
  tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
const sendView = (chatId, v) => send(chatId, v.text, { reply_markup: v.reply_markup });

const HELP = `Stuur me gewoon een <b>film- of serietitel</b> en ik zoek hem op. Met de knoppen zet je hem direct op je watchlist.

/tips – kijktips op jouw smaak en streamingdiensten
/watchlist – je lijst bekijken en bijwerken
/koppel CODE – koppelen met je account op de website
/help – deze uitleg`;

// --- berichten opbouwen ---
function searchView(user, query, results) {
  const lines = results.map((m, i) =>
    `${i + 1}. ${icon(m.type)} <b>${esc(m.title)}</b>${m.year ? ` (${m.year})` : ''}${m.rating ? ` · ⭐ ${m.rating}` : ''}`);
  return {
    text: `🔎 Resultaten voor <b>${esc(query)}</b>\n\n${lines.join('\n')}\n\nTik op een titel om hem op je watchlist te zetten of eraf te halen.`,
    reply_markup: { inline_keyboard: results.map((m) => [{
      text: `${db.inWatchlist(user.id, m.type, m.id) ? '✅' : '➕'} ${cut(label(m), 48)}`,
      callback_data: `t:${m.type}:${m.id}`,
    }]) },
  };
}
function watchlistView(user) {
  const all = db.getWatchlist(user.id);
  if (!all.length) return { text: '📋 Je watchlist is nog leeg. Stuur een titel om te zoeken!', reply_markup: { inline_keyboard: [] } };
  const items = all.slice(0, 20);
  const lines = items.map((m, i) => `${i + 1}. ${icon(m.type)} ${m.watched ? `<s>${esc(label(m))}</s> ✅` : `<b>${esc(label(m))}</b>`}`);
  const more = all.length > items.length ? `\n\n…en nog ${all.length - items.length} op de website.` : '';
  return {
    text: `📋 <b>Je watchlist</b> (${all.length})\n\n${lines.join('\n')}${more}\n\n👁 = gezien aan/uit · 🗑 = verwijderen`,
    reply_markup: { inline_keyboard: items.map((m, i) => [
      { text: `${m.watched ? '✅' : '👁'} ${i + 1}. ${cut(m.title, 30)}`, callback_data: `w:${m.type}:${m.id}` },
      { text: '🗑', callback_data: `r:${m.type}:${m.id}` },
    ]) },
  };
}

function tipsView(user, { results, profile }) {
  if (!results.length) return { text: '🤔 Ik heb nu geen tips op je diensten. Beoordeel wat titels of kies andere diensten op de website.', reply_markup: { inline_keyboard: [] } };
  const lines = results.map((m, i) =>
    `${i + 1}. ${icon(m.type)} <b>${esc(label(m))}</b>${m.rating ? ` · ⭐ ${m.rating}` : ''}${m.services.length ? ` · ${esc(m.services.map(serviceName).join(', '))}` : ''}\n     <i>${esc(m.reason)}</i>`);
  const taste = profile.genres.length ? `Jouw smaak: ${esc(profile.genres.join(' · '))}\n\n` : '';
  const hint = profile.count < 5 ? '\n\n💡 Hoe meer je beoordeelt (👁 in je /watchlist of op de website), hoe persoonlijker de tips.' : '';
  return {
    text: `✨ <b>Tips voor jou</b>\n\n${taste}${lines.join('\n')}\n\nTik op een titel om hem op je watchlist te zetten.${hint}`,
    reply_markup: { inline_keyboard: results.map((m) => [{ text: `➕ ${cut(label(m), 48)}`, callback_data: `t:${m.type}:${m.id}` }]) },
  };
}
const SCORES = { 2: '❤️ Geweldig', 1: '👍 Leuk', [-1]: '👎 Niks voor mij' };
const rateView = (m) => ({
  text: `Wat vond je van <b>${esc(label(m))}</b>? Dan stem ik je tips erop af.`,
  reply_markup: { inline_keyboard: [Object.entries(SCORES).sort((a, b) => b[0] - a[0]).map(([score, text]) => ({ text, callback_data: `s:${m.type}:${m.id}:${score}` }))] },
});

// --- updates afhandelen ---
async function link(chat, name, code) {
  if (!code) return send(chat, 'Gebruik: <code>/koppel CODE</code>\nDe code genereer je op de website onder <b>Telegram koppelen</b>.');
  const result = db.redeemLinkCode(code, chat, name);
  if (!result) return send(chat, '❌ Die code is ongeldig of verlopen. Genereer een nieuwe op de website (10 minuten geldig).');
  const merged = result.merged ? ` ${result.merged} titel(s) uit deze chat zijn meegenomen.` : '';
  return send(chat, `✅ <b>Gekoppeld!</b> Je watchlist is nu gelijk op de website en hier in Telegram.${merged}\n\nStuur een titel om te zoeken of bekijk je /watchlist.`);
}

async function onMessage(msg) {
  const chat = msg.chat.id;
  const text = (msg.text || '').trim();
  if (!text) return send(chat, 'Stuur me een film- of serietitel als tekst. 🙂');
  const name = msg.from?.username ? `@${msg.from.username}` : msg.from?.first_name || null;
  const user = db.userForChat(chat, name);
  const [, cmd, arg = ''] = text.match(/^\/([a-z_]+)(?:@\w+)?\s*(.*)$/is) || [];

  if (!cmd) {
    if (text.startsWith('/')) return send(chat, HELP);
    let results;
    try { results = (await search(text)).slice(0, 6); } catch (err) {
      console.error('zoeken mislukt:', err.message);
      return send(chat, '⚠️ Zoeken lukt nu even niet. Probeer het zo nog eens.');
    }
    if (!results.length) return send(chat, `Niets gevonden voor <b>${esc(text)}</b>. Probeer een andere schrijfwijze.`);
    return sendView(chat, searchView(user, text, results));
  }
  switch (cmd.toLowerCase()) {
    case 'start':
      if (arg) return link(chat, name, arg); // deeplink t.me/<bot>?start=CODE
      return send(chat, `👋 <b>Welkom${msg.from?.first_name ? `, ${esc(msg.from.first_name)}` : ''}!</b>\n\n${HELP}`);
    case 'koppel': case 'link': return link(chat, name, arg);
    case 'tips': case 'tip': {
      let recs;
      try { recs = await recommend(user, { type: /^films?$/i.test(arg) ? 'movie' : /^series?$/i.test(arg) ? 'tv' : 'all', limit: 6 }); } catch (err) {
        console.error('tips mislukt:', err.message);
        return send(chat, '⚠️ Tips ophalen lukt nu even niet. Probeer het zo nog eens.');
      }
      return sendView(chat, tipsView(user, recs));
    }
    case 'watchlist': case 'lijst': return sendView(chat, watchlistView(user));
    default: return send(chat, HELP);
  }
}

async function onCallback(cb) {
  const chat = cb.message?.chat.id;
  const [action, type, rawId, extra] = (cb.data || '').split(':');
  const id = Number(rawId);
  const answer = (text) => tg('answerCallbackQuery', { callback_query_id: cb.id, text });
  if (!chat || !['movie', 'tv'].includes(type) || !Number.isInteger(id)) return answer('Deze knop werkt niet meer.');
  const user = db.userForChat(chat, null);
  let toast, view, watchedNow = false;

  if (action === 't') { // zoekresultaat aan/uit op watchlist
    if (db.removeItem(user.id, type, id)) toast = '🗑 Van je watchlist gehaald';
    else {
      const m = await details(type, id);
      db.addItem(user.id, m);
      toast = `✅ ${cut(m.title, 40)} staat op je watchlist`;
    }
    // Knoppen opnieuw opbouwen vanuit het bestaande bericht, met de actuele status uit de database.
    const rows = cb.message.reply_markup?.inline_keyboard || [];
    view = { reply_markup: { inline_keyboard: rows.map((row) => row.map((b) => {
      const [a, t, i] = b.callback_data.split(':');
      if (a !== 't') return b;
      return { ...b, text: `${db.inWatchlist(user.id, t, Number(i)) ? '✅' : '➕'} ${b.text.replace(/^(✅|➕) /u, '')}` };
    })) } };
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cb.message.message_id, ...view }).catch(ignoreUnchanged);
  } else if (action === 'w' || action === 'r') { // watchlist-bericht: gezien wisselen / verwijderen
    if (action === 'w') {
      const watched = db.setWatched(user.id, type, id);
      watchedNow = watched === true;
      toast = watched == null ? 'Staat niet meer op je lijst' : watched ? '✅ Gemarkeerd als gezien' : '👁 Weer op "nog te zien"';
    } else toast = db.removeItem(user.id, type, id) ? '🗑 Verwijderd' : 'Stond al niet meer op je lijst';
    view = watchlistView(user);
    await tg('editMessageText', { chat_id: chat, message_id: cb.message.message_id, parse_mode: 'HTML', ...view }).catch(ignoreUnchanged);
    // Net als gezien gemarkeerd en nog geen oordeel? Vraag ernaar: daar worden de tips beter van.
    if (action === 'w' && watchedNow && !db.getRatings(user.id).some((r) => r.type === type && r.id === id)) {
      const m = db.getWatchlist(user.id).find((w) => w.type === type && w.id === id);
      if (m) await sendView(chat, rateView(m));
    }
  } else if (action === 's' && SCORES[extra]) { // beoordeling uit "Wat vond je van…"
    const m = await details(type, id);
    db.setRating(user.id, m, Number(extra));
    db.setWatched(user.id, type, id, true);
    toast = 'Opgeslagen';
    await tg('editMessageText', { chat_id: chat, message_id: cb.message.message_id, parse_mode: 'HTML',
      text: `${SCORES[extra]} – <b>${esc(label(m))}</b>\nOpgeslagen. Je /tips zijn hierop afgestemd.` }).catch(ignoreUnchanged);
  } else toast = 'Onbekende actie';
  return answer(toast);
}
const ignoreUnchanged = (err) => { if (!/not modified/i.test(err.message)) throw err; };

export async function handleUpdate(update) {
  if (update.message) return onMessage(update.message);
  if (update.callback_query) {
    return onCallback(update.callback_query).catch(async (err) => {
      await tg('answerCallbackQuery', { callback_query_id: update.callback_query.id, text: '⚠️ Dat lukte niet, probeer opnieuw.' }).catch(() => {});
      throw err;
    });
  }
}

let botName, botNameAt = 0; // gebruikersnaam voor de deeplink op de website (mislukt? dan pas na een minuut opnieuw)
export async function botUsername() {
  if (!botName && TG_TOKEN && Date.now() - botNameAt > 60e3) {
    botNameAt = Date.now();
    botName = await tg('getMe').then((me) => me.username, () => null);
  }
  return botName ?? null;
}
