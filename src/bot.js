// De bot in een privéchat, en de verdeler die berichten en knoppen naar de privéchat of de groep (group.js) stuurt.
import { ACCESS_CODE, PUBLIC_URL, PORT } from './config.js';
import * as db from './db.js';
import { search, details } from './tmdb.js';
import { recommend, tonight, nextTip, digest, MOODS, FRESH_DAYS, parseMoods, moodLabel } from './recommend.js';
import { preview, commit } from './import.js';
import { chat, chatEnabled, announce } from './chat.js';
import { withLinks } from './info.js';
import { upcoming, arrivals } from './upcoming.js';
import { isMember, isAccessCode, tooManyTries, missed } from './auth.js';
import { onGroupMessage, onGroupCallback, onGroupMembership, GROUP_COMMANDS } from './group.js';
import { tg, send, sendView, sendPlain, whileTyping, typing, esc, cut, icon, label, facts as factsOf, showsOf, bookButton, bookButtons, timeOf, infoRow, posterPreview, comingShort, SCORES, VERDICT_ICON, NOTIFY_LABEL, botUsername, ignoreUnchanged } from './telegram.js';

const help = () => `${chatEnabled
  ? 'Praat gewoon tegen me: <i>“iets spannends voor vanavond, niet te lang”</i>, <i>“gisteren Dune gezien, geweldig”</i> of <i>“is The Bear iets voor mij?”</i>. Ik ken je smaak, je watchlist en je archief.'
  : 'Stuur me een <b>film- of serietitel</b> en ik zoek hem op. Met de knoppen zet je hem op je watchlist of in je archief.'}

/tips – nieuw op je diensten en in de bios, op jouw smaak
/nieuw – wat de afgelopen maand op je diensten kwam (/nieuw vers: alleen nieuwe releases)
/bios – wat er bij Pathé, Vue en LUX draait voor jou
/binnenkort – waar je naar uit kunt kijken, tot anderhalf jaar vooruit
/vanavond – drie titels voor nu, op jouw stemming
/tip – één tip, nu meteen
/watchlist – wat je nog wilt zien
/archief – wat je gezien hebt (of /archief titel)
/gezien Titel – iets als gezien archiveren
/zoek Titel – een titel opzoeken
/meldingen – tips uit mezelf aan of uit

👥 /groep – samen kiezen met vrienden in een groepschat
🌐 /web – de website openen, meteen ingelogd
/koppel CODE – koppelen met een website waar je al lijsten hebt${chatEnabled ? '\n/reset – ons gesprek opnieuw beginnen' : ''}

📥 Stuur een lijst met titels (één per regel) en ik zet ze in één keer in je archief.`;

// --- berichten opbouwen ---
const listButton = (user, m) => ({ text: `${db.inWatchlist(user.id, m.type, m.id) ? '✅' : '➕'} ${cut(label(m), 40)}`, callback_data: `t:${m.type}:${m.id}` });

function searchView(user, query, results) {
  const lines = results.map((m, i) =>
    `${i + 1}. ${icon(m.type)} <b>${esc(m.title)}</b>${m.year ? ` (${m.year})` : ''}${m.rating ? ` · ⭐ ${m.rating}` : ''}${db.archived(user.id, m.type, m.id) ? ' · gezien' : ''}`);
  return {
    text: `🔎 Resultaten voor <b>${esc(query)}</b>\n\n${lines.join('\n')}\n\n➕ = op je watchlist · 👁 = al gezien (naar je archief)`,
    reply_markup: { inline_keyboard: results.map((m) => [listButton(user, m), { text: '👁', callback_data: `a:${m.type}:${m.id}` }]) },
  };
}
function watchlistView(user) {
  const all = db.getWatchlist(user.id);
  if (!all.length) return { text: '📋 Je watchlist is leeg. Vraag om /tips of stuur een titel.', reply_markup: { inline_keyboard: [] } };
  const items = all.slice(0, 20);
  const lines = items.map((m, i) => `${i + 1}. ${icon(m.type)} <b>${esc(label(m))}</b>${esc(comingShort(m))}`);
  const more = all.length > items.length ? `\n\n…en nog ${all.length - items.length} op de website.` : '';
  return {
    text: `📋 <b>Je watchlist</b> (${all.length})\n\n${lines.join('\n')}${more}\n\n👁 = gezien (naar je archief) · 🗑 = verwijderen`,
    reply_markup: { inline_keyboard: items.map((m, i) => [
      m.coming ? { text: `🔭 ${i + 1}. ${cut(m.title, 30)}`, url: `https://www.themoviedb.org/movie/${m.id}` } : { text: `👁 ${i + 1}. ${cut(m.title, 30)}`, callback_data: `w:${m.type}:${m.id}` },
      { text: '🗑', callback_data: `r:${m.type}:${m.id}` },
    ]) },
  };
}
function archiveView(user, query) {
  const all = db.getArchive(user.id);
  if (!all.length) return { text: '🗄 Je archief is nog leeg. Markeer iets als gezien (👁), gebruik <code>/gezien Titel</code> of stuur een lijst met titels.' };
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? all.filter((r) => words.every((w) => r.title.toLowerCase().includes(w))) : all;
  const count = (s) => all.filter((r) => r.score === s).length;
  const head = `🗄 <b>Je archief</b> – ${all.length} gezien\n❤️ ${count(2)} · 👍 ${count(1)} · 😐 ${count(0)} · 👎 ${count(-1)} · zonder oordeel ${count(null)}`;
  if (!hits.length) return { text: `${head}\n\nNiets gevonden voor <b>${esc(query)}</b>.` };
  const lines = hits.slice(0, 20).map((r) => `${VERDICT_ICON[r.score] || '▫️'} ${icon(r.type)} ${esc(label(r))}`);
  const more = hits.length > 20 ? `\n…en nog ${hits.length - 20}. Zoek met <code>/archief titel</code> of kijk op de website.` : '';
  return { text: `${head}\n\n${words.length ? `Gevonden voor <b>${esc(query)}</b>:` : 'Laatst toegevoegd:'}\n${lines.join('\n')}${more}` };
}
const actionRow = (user, k) => { const [type, id] = k.split(':'); return [{ text: `${db.inWatchlist(user.id, type, Number(id)) ? '✅' : '➕'} Watchlist`, callback_data: `t:${k}` }, { text: '👁 Gezien', callback_data: `a:${k}` }, { text: '✕ Geen zin in', callback_data: `h:${k}` }]; };
/** Verwachte films als één lijst. */
function upcomingView(user, results) {
  if (!results.length) return { text: '🔭 Ik zie nog niets aankomen dat duidelijk bij je past. Hoe meer je beoordeelt, hoe beter ik het zie aankomen.' };
  const lines = results.map((m, i) => `${i + 1}. 🎬 <b>${esc(label(m))}</b>\n     📅 ${esc(m.when)}\n     <i>${esc(m.reason)}</i>`);
  return { text: `🔭 <b>Om naar uit te kijken</b>\n\n${lines.join('\n')}\n\n➕ = op je watchlist. Ik houd ze bij en laat het je weten zodra ze te zien zijn.`,
    reply_markup: { inline_keyboard: results.map((m) => [listButton(user, m)]) } };
}
/** Films van je watchlist waar je op wachtte en die nu te zien zijn. */
export async function sendArrivals(user) {
  const list = await arrivals(user);
  for (const { m, bit } of list) {
    db.markAnnounced(user.id, m.id, bit);
    const [linked] = await withLinks([m]), view = cardView(user, linked);
    await sendView(user.telegram_chat_id, { ...view, text: `🎉 <b>Je wachtte op deze film: ${bit === 1 ? 'hij draait nu in de bios' : 'je kunt hem nu thuis kijken'}!</b>\n\n${view.text}` });
  }
  return list.length;
}
/** Hooguit eens in de vier weken, bij de gewone tips: één film die nog moet komen en echt bij je past. */
async function sendAhead(user) {
  if ((db.userById(user.id).last_ahead_at || 0) > Date.now() - 28 * 864e5) return false;
  const done = new Set(db.getTipped(user.id).map((x) => `${x.type}:${x.id}`));
  const m = (await upcoming([user], { limit: 10 })).find((x) => x.strong && !done.has(`movie:${x.id}`));
  if (!m) return false;
  db.touchAhead(user.id); db.markTipped(user.id, m);
  const view = cardView(user, (await withLinks([m]))[0]);
  await sendView(user.telegram_chat_id, { ...view, text: `🔭 <b>Alvast voor later</b>\nZet hem op je watchlist, dan laat ik het weten als hij draait.\n\n${view.text}` }, { disable_notification: true });
  return true;
}
/** Eén titel als kaart met knoppen. extraRow: extra knoppenrij (bijvoorbeeld "andere tip"). */
function cardView(user, m, extraRow) {
  const facts = factsOf(m);
  const shows = m.shows?.length ? `🎟 ${m.shows.map((s) => `${esc(s.cinema)} ${timeOf(s.at)}${s.version ? ` (${esc(s.version)})` : ''}`).join(' · ')}` : null;
  const text = [`${icon(m.type)} <b>${esc(label(m))}</b>`, facts && esc(facts), m.when && `📅 ${esc(m.when)}`, shows, m.reason && `<i>${esc(m.reason)}</i>`, m.overview && `\n${esc(cut(m.overview, 320))}`].filter(Boolean).join('\n');
  const k = `${m.type}:${m.id}`;
  const rows = [actionRow(user, k).filter((b) => !(m.coming && b.callback_data.startsWith('a:')))]; // nog niet uit: "gezien" kan niet
  const book = bookButtons(m);
  if (book.length) rows.push(book);
  if (extraRow) rows.push(extraRow);
  rows.push(infoRow(m));
  return { text, reply_markup: { inline_keyboard: rows }, ...posterPreview(m) };
}
const TIP_TITLE = { all: '✨ <b>Nieuw voor jou</b> – op je diensten en in de bios', new: `📺 <b>Nieuw op je diensten</b> – afgelopen ${FRESH_DAYS} dagen`, cinema: '🎟 <b>In de bioscoop</b> – Pathé, Vue en LUX' };
const TIP_EMPTY = { all: 'nu niets nieuws op je diensten of in de bios', new: `de afgelopen ${FRESH_DAYS} dagen niets op je diensten gezien`, cinema: 'nu niets in de bioscoop gevonden' };
function tipsView(user, { results, profile }, kind = 'all', recent = false) {
  // Wisselknop: alles wat nieuw op je dienst/in de bios is, of alleen wat zelf ook nieuw is (geen oude film die net is toegevoegd).
  const toggle = kind === 'cinema' ? [] : [[{ text: recent ? '📚 Ook oudere titels die net op een dienst kwamen' : '🆕 Alleen nieuwe releases', callback_data: `f:${kind}:${recent ? 0 : 1}` }]];
  if (!results.length) return { text: `🤔 Ik heb ${TIP_EMPTY[kind]}${recent ? ' (alleen nieuwe releases)' : ''} dat bij je smaak past. Kies eventueel meer diensten op de website, of vraag me gewoon iets.`, reply_markup: { inline_keyboard: toggle } };
  const lines = results.map((m, i) =>
    `${i + 1}. ${icon(m.type)} <b>${esc(label(m))}</b>${m.rating ? ` · ⭐ ${m.rating}` : ''}${m.when ? `\n     📅 ${esc(m.when)}` : ''}\n     <i>${esc(m.reason)}</i>`);
  const taste = profile.genres.length ? `Jouw smaak: ${esc(profile.genres.join(' · '))}\n\n` : '';
  const hint = profile.count < 5 ? '\n\n💡 Hoe meer je beoordeelt, hoe persoonlijker de tips. Stuur gerust een lijst met films die je goed vond.' : '';
  return {
    text: `${TIP_TITLE[kind]}${recent ? ' · 🆕 alleen nieuwe releases' : ''}\n\n${taste}${lines.join('\n')}\n\n➕ = op je watchlist · 👁 = al gezien${hint}`,
    reply_markup: { inline_keyboard: [...results.map((m) => {
      const s = showsOf(m, 1).find((x) => /^https?:/.test(x.url || ''));
      return [listButton(user, m), { text: '👁', callback_data: `a:${m.type}:${m.id}` }, ...(s ? [{ ...bookButton(s), text: bookButton(s).text.replace(/^🎟 \S+ /, '🎟 ') }] : [])];
    }), ...toggle] },
  };
}
const rateView = (m) => ({
  text: `🗄 <b>${esc(label(m))}</b> staat in je archief. Wat vond je ervan?`,
  reply_markup: { inline_keyboard: (([a, b, c, d]) => [[a, b], [c, d]])(Object.entries(SCORES).sort((a, b) => b[0] - a[0]).map(([score, text]) => ({ text, callback_data: `s:${m.type}:${m.id}:${score}` }))) },
});
/**
 * Stemmingen aanvinken: elke knop draagt de keuze ná het tikken (v:licht,spannend), "Zoek" haalt de tips op (m:licht,spannend:1).
 * Zo hoeft de bot niets te onthouden tussen de tikken door.
 */
const moodView = (chosen = []) => {
  const rows = Object.entries(MOODS).reduce((r, [k, m], i) => {
    const on = chosen.includes(k);
    const next = on ? chosen.filter((x) => x !== k) : [...chosen, k];
    (i % 2 ? r.at(-1) : r[r.push([]) - 1]).push({ text: `${on ? '✅ ' : ''}${m.label}`, callback_data: `v:${next.join(',') || '-'}` });
    return r;
  }, []);
  rows.push([{ text: chosen.length ? `🔎 Zoek (${chosen.length})` : '🔎 Zoek: verras me', callback_data: `m:${chosen.join(',') || 'verras'}:1` }]);
  return {
    text: `🍿 <b>Vanavond</b>\nWaar heb je zin in? Vink er gerust meer aan (licht + spannend, of spannend + 🆕 gloednieuw) en tik op <b>Zoek</b>.${chosen.length ? `\n\nGekozen: ${esc(moodLabel(chosen))}` : ''}`,
    reply_markup: { inline_keyboard: rows },
  };
};
const notifyView = (user) => {
  const mode = db.getNotify(db.userById(user.id));
  return {
    text: `🔔 <b>Tips uit mezelf</b>\nNu: <b>${NOTIFY_LABEL[mode].slice(3)}</b>.\nOp dat moment kijk ik wat er nieuw is op je diensten en in de bios (Pathé, Vue, LUX). Past er iets echt goed bij je, dan stuur ik een berichtje; anders hoor je niets van me. Vrijdag eind van de middag, of elke dag aan het begin van de avond.`,
    reply_markup: { inline_keyboard: [db.NOTIFY_MODES.map((m) => ({ text: `${m === mode ? '● ' : ''}${NOTIFY_LABEL[m]}`, callback_data: `o:${m}` }))] },
  };
};

// --- acties ---
async function link(chat, from, code) {
  if (!code) return send(chat, 'Gebruik: <code>/koppel CODE</code>\nDe code genereer je op de website onder <b>Telegram koppelen</b>.');
  const result = tooManyTries(`tg:${from.id}`) ? null : db.redeemLinkCode(code, from);
  if (!result) { missed(`tg:${from.id}`); return send(chat, '❌ Die code is ongeldig of verlopen. Genereer een nieuwe op de website (10 minuten geldig).'); }
  const merged = result.merged ? ` ${result.merged} titel(s) uit deze chat zijn meegenomen.` : '';
  return send(chat, `✅ <b>Gekoppeld!</b> Je watchlist en archief zijn nu gelijk op de website en hier in Telegram.${merged}\n\nIk stuur je op vrijdag een tip; aanpassen kan met /meldingen.`);
}
/** Inloggen op de website zonder wachtwoord: een link (of code) die één keer werkt en tien minuten geldig is. */
async function webLogin(chat, user) {
  const code = db.createLoginCode(user.id);
  const https = /^https:/.test(PUBLIC_URL);
  return send(chat, `🌐 <b>Jouw website</b>\nDezelfde watchlist, hetzelfde archief en jullie groep.\n\n${https ? 'Tik op een knop. De link werkt één keer, tien minuten lang, en is alleen voor jou.'
    : `Open ${esc(PUBLIC_URL || `http://localhost:${PORT}`)} en vul deze code in: <code>${code}</code>\n(één keer te gebruiken, tien minuten geldig, alleen voor jou)`}`,
  https ? { reply_markup: { inline_keyboard: [[{ text: '📱 Open hier in Telegram', web_app: { url: PUBLIC_URL } }], [{ text: '🌐 Open in je browser', url: `${PUBLIC_URL}/?login=${code}` }]] } } : {});
}
async function groupHelp(chat) {
  const bot = await botUsername();
  return send(chat, `👥 <b>Samen kiezen in een groep</b>\n\n1. Maak een Telegram-groep met je vrienden (of gebruik jullie bestaande).\n2. Voeg mij toe met de knop hieronder.\n3. Iedereen tikt daar op <b>Ik doe mee</b>.\n4. Typ <code>/samen</code>: ik zoek titels die bij jullie allemaal passen en die niemand al zag, en jullie stemmen.\n\nIedereen houdt zijn eigen lijsten en smaak. Wat jij hier privé met me bespreekt, komt niet in de groep.`,
    bot ? { reply_markup: { inline_keyboard: [[{ text: '➕ Zet me in een groep', url: `https://t.me/${bot}?startgroup=start` }]] } } : {});
}
async function invite(chat) {
  const bot = await botUsername();
  return send(chat, `💌 Stuur deze link naar je vrienden${ACCESS_CODE ? ' (en naar niemand anders: de toegangscode zit erin)' : ''}:\n\nhttps://t.me/${esc(bot || 'jouw_bot')}${ACCESS_CODE ? `?start=${esc(ACCESS_CODE)}` : ''}\n\nWie in een groep zit waar ik ook in zit, mag vanzelf meedoen. Zie /groep.`);
}
async function plainSearch(chat, user, query, { seen = false } = {}) {
  let results;
  try { results = (await search(query)).slice(0, 6); } catch (err) {
    console.error('zoeken mislukt:', err.message);
    return send(chat, '⚠️ Zoeken lukt nu even niet. Probeer het zo nog eens.');
  }
  if (!results.length) return send(chat, `Niets gevonden voor <b>${esc(query)}</b>. Probeer een andere schrijfwijze.`);
  if (!seen) return sendView(chat, searchView(user, query, results));
  return send(chat, `👁 Welke heb je gezien? Tik en hij gaat naar je archief.`, { reply_markup: { inline_keyboard: results.map((m) => [{ text: `${icon(m.type)} ${cut(label(m), 48)}`, callback_data: `a:${m.type}:${m.id}` }]) } });
}
async function sendTonight(chat, user, mood, page = 1) {
  const moods = parseMoods(mood);
  const { results } = await tonight(user, { mood: moods, count: 3 * page });
  const picks = results.slice(3 * (page - 1));
  const bios = moods.includes('bios');
  if (!picks.length) return send(chat, page > 1 ? 'Meer heb ik hier niet voor. Probeer een andere stemming met /vanavond.'
    : bios ? '🤔 Ik vind nu niets in de bioscoop dat bij je past. Probeer minder of andere stemmingen.'
    : `🤔 Daar vind ik nu niets voor dat de afgelopen ${FRESH_DAYS} dagen op je diensten kwam of op je watchlist staat. Probeer minder of andere stemmingen.`, { reply_markup: { inline_keyboard: [[{ text: '🎭 Andere stemming', callback_data: `v:${moods.join(',')}` }]] } });
  await send(chat, `🍿 <b>${esc(moodLabel(moods))}</b> – ${page > 1 ? 'nog drie' : bios ? 'hier zou ik heen gaan' : 'dit zou ik vanavond kijken'}:`);
  for (const m of await withLinks(picks)) await sendView(chat, cardView(user, m));
  if (picks.length === 3 && page < 4) await send(chat, 'Niets voor nu?', { reply_markup: { inline_keyboard: [[{ text: '🔄 Andere drie', callback_data: `m:${moods.join(',')}:${page + 1}` }, { text: '🎭 Andere stemming', callback_data: `v:${moods.join(',')}` }]] } });
}
/** Stuurt één tip die nog niet eerder is getipt. scheduled = uit zichzelf verstuurd door de planner. */
export async function sendTip(user, { scheduled = false } = {}) {
  const chat = user.telegram_chat_id;
  if (!chat) return false;
  if (scheduled) {
    const sent = await sendDigest(user).catch((err) => {
      if (err.code !== 403) throw err;
      db.setDm(user.id, false); // bot geblokkeerd: niet blijven proberen tot diegene zelf weer iets stuurt
      return null;
    });
    if (sent == null) return false;
    await sendAhead(user).catch((err) => console.error('vooruitblik mislukt:', err.message));
    await askSeen(user).catch((err) => console.error('gezien-vraag mislukt:', err.message));
    return sent;
  }
  const m = await nextTip(user);
  if (!m) {
    await send(chat, `🤔 Ik heb nu geen nieuwe tip: niets dat de afgelopen ${FRESH_DAYS} dagen op je diensten kwam of in de bios draait past nog bij je. Kies eventueel meer diensten op de website.`);
    return false;
  }
  db.markTipped(user.id, m);
  const view = cardView(user, (await withLinks([m]))[0], [{ text: '🎲 Andere tip', callback_data: 'n:x' }]);
  await sendView(chat, { ...view, text: `💡 <b>Tip</b>\n\n${view.text}` });
  return true;
}
/**
 * Uit zichzelf: alleen als er iets nieuws op je diensten of in de bios is dat echt goed bij je past. Anders zwijgt de bot.
 * Het taalmodel schrijft er een persoonlijk bericht bij (zonder taalmodel een vaste kop).
 */
async function sendDigest(user) {
  const { results, profile } = await digest(user, { limit: 3 });
  if (!results.length) return false;
  for (const m of results) db.markTipped(user.id, m, true);
  const intro = await announce(user, results, profile);
  if (intro) await sendPlain(user.telegram_chat_id, intro);
  else await send(user.telegram_chat_id, `💡 <b>Nieuw en echt iets voor jou</b>`);
  for (const m of await withLinks(results)) await sendView(user.telegram_chat_id, cardView(user, m));
  await send(user.telegram_chat_id, '<i>Minder of vaker? /meldingen</i>', { disable_notification: true });
  return true;
}
/** Staat iets al een week op je watchlist? Eén keer vragen of je het gezien hebt: met één tik gaat het met oordeel naar je archief. */
async function askSeen(user) {
  const m = db.nextToAsk(user.id);
  if (!m) return false;
  db.markAsked(user.id, m.type, m.id);
  const k = `${m.type}:${m.id}`;
  await send(user.telegram_chat_id, `👀 Je zette ${icon(m.type)} <b>${esc(label(m))}</b> op je watchlist. Al gezien?`, { disable_notification: true, reply_markup: { inline_keyboard: [
    [{ text: '❤️ Geweldig', callback_data: `s:${k}:2` }, { text: '👍 Leuk', callback_data: `s:${k}:1` }],
    [{ text: '😐 Oké', callback_data: `s:${k}:0` }, { text: '👎 Niks', callback_data: `s:${k}:-1` }],
    [{ text: '⏳ Nog niet', callback_data: `q:${k}` }],
  ] } });
  return true;
}
const looksLikeList = (text) => { const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean); return lines.length >= 4 && lines.every((l) => l.length <= 90); };
async function startImport(chat, user, text) {
  typing(chat);
  const items = await preview(user, text);
  const found = items.filter((x) => x.match);
  if (!found.length) return send(chat, 'Ik herken hier geen titels in. Zet er één per regel, eventueel met het jaar erachter: <code>Heat (1995)</code>.');
  db.setPendingImport(user.id, found.map((x) => ({ type: x.match.type, id: x.match.id, score: x.hasScore ? x.score : undefined })));
  const missing = items.filter((x) => !x.match && !x.dup).map((x) => x.raw);
  const unsure = found.filter((x) => !x.sure);
  const own = found.filter((x) => x.hasScore).length;
  const lines = [
    `📥 Ik herken <b>${found.length}</b> van de ${items.length} titels.`,
    `Bijvoorbeeld: ${esc(found.slice(0, 6).map((x) => label(x.match)).join(', '))}${found.length > 6 ? '…' : ''}`,
    unsure.length && `\n❓ Niet helemaal zeker (${unsure.length}): ${esc(unsure.slice(0, 8).map((x) => `${x.raw} → ${label(x.match)}`).join('; '))}${unsure.length > 8 ? '…' : ''}`,
    missing.length && `\n✖️ Niet gevonden (${missing.length}): ${esc(missing.slice(0, 10).join(', '))}${missing.length > 10 ? '…' : ''}`,
    `\nHoe zet ik ze in je archief?${own ? ` (${own} hebben al een eigen oordeel in je lijst; dat houd ik aan.)` : ''}`,
  ];
  return send(chat, lines.filter(Boolean).join('\n'), { reply_markup: { inline_keyboard: [
    [{ text: '❤️ Dit zijn favorieten', callback_data: 'i:2' }, { text: '👍 Vond ik leuk', callback_data: 'i:1' }],
    [{ text: '👁 Alleen gezien', callback_data: 'i:n' }, { text: '✕ Annuleren', callback_data: 'i:x' }],
  ] } });
}

// --- updates afhandelen ---
async function onMessage(msg) {
  const chat = msg.chat.id, from = msg.from || { id: chat };
  const user = db.userForTelegram(from);
  db.setDm(user.id, true);
  const text = (msg.text || '').trim();
  const [, cmd, rawArg = ''] = text.match(/^\/([a-z_]+)(?:@\w+)?\s*(.*)$/is) || [];
  const arg = rawArg.trim();

  if (!isMember(user)) {
    const code = cmd ? (/^(start|koppel|link)$/i.test(cmd) ? arg : '') : text;
    if (tooManyTries(`tg:${from.id}`)) return send(chat, '⏳ Te veel pogingen. Probeer het over tien minuten opnieuw.');
    if (isAccessCode(code)) {
      db.setMember(user.id);
      return send(chat, `👋 <b>Welkom${from.first_name ? `, ${esc(from.first_name)}` : ''}!</b> De code klopt.\n\n${help()}`);
    }
    if (code && db.redeemLinkCode(code, from)) return send(chat, `✅ <b>Gekoppeld!</b> Je lijsten zijn nu gelijk op de website en hier.\n\n${help()}`);
    if (code && code !== 'hoi') missed(`tg:${from.id}`);
    return send(chat, `🔒 Deze bot is van een vriendengroep. ${code && code !== 'hoi' ? 'Die code klopt niet. ' : ''}Stuur me de toegangscode, of vraag een van je vrienden om de link uit /uitnodigen.`);
  }
  if (!text) return send(chat, 'Stuur me tekst: een titel, een vraag of een lijst met films. 🙂');
  if (!cmd) {
    if (text.startsWith('/')) return send(chat, help());
    if (looksLikeList(text)) return startImport(chat, user, text);
    if (!chatEnabled) return plainSearch(chat, user, text);
    return sendPlain(chat, await whileTyping(chat, () => chat_(user, text, chat)));
  }
  switch (cmd.toLowerCase()) {
    case 'start':
      if (arg && arg !== 'hoi' && !isAccessCode(arg)) return link(chat, from, arg); // deeplink t.me/<bot>?start=CODE
      return send(chat, `👋 <b>Welkom${from.first_name ? `, ${esc(from.first_name)}` : ''}!</b>\n\n${help()}`);
    case 'help': return send(chat, help());
    case 'koppel': case 'link': return link(chat, from, arg);
    case 'web': case 'website': case 'login': return webLogin(chat, user);
    case 'groep': case 'samen': case 'stem': return groupHelp(chat);
    case 'uitnodigen': return invite(chat);
    case 'tips': case 'nieuw': case 'bios': case 'bioscoop': {
      const kind = { tips: 'all', nieuw: 'new', bios: 'cinema', bioscoop: 'cinema' }[cmd.toLowerCase()];
      typing(chat);
      const recent = /\b(vers|recent|echt|gloednieuw)\b/i.test(arg);
      let recs;
      try { recs = await recommend(user, { kind, recent, type: /\bfilms?\b/i.test(arg) ? 'movie' : /\bseries?\b/i.test(arg) ? 'tv' : 'all', limit: 8 }); } catch (err) {
        console.error('tips mislukt:', err.message);
        return send(chat, '⚠️ Tips ophalen lukt nu even niet. Probeer het zo nog eens.');
      }
      return sendView(chat, tipsView(user, recs, kind, recent));
    }
    case 'tip': return sendTip({ ...user, telegram_chat_id: chat });
    case 'vanavond': return sendView(chat, moodView());
    case 'binnenkort': case 'verwacht': return sendView(chat, upcomingView(user, await whileTyping(chat, () => upcoming([user], { limit: 8 }))));
    case 'watchlist': case 'lijst': return sendView(chat, watchlistView(user));
    case 'archief': case 'gezien_lijst': return sendView(chat, archiveView(user, arg));
    case 'gezien': return arg ? plainSearch(chat, user, arg, { seen: true }) : send(chat, 'Gebruik: <code>/gezien Titel</code>. Of stuur een lijst met titels (één per regel) om er veel tegelijk te archiveren.');
    case 'zoek': return arg ? plainSearch(chat, user, arg) : send(chat, 'Gebruik: <code>/zoek Titel</code>');
    case 'meldingen': return sendView(chat, notifyView(user));
    case 'importeer': case 'import': return arg && looksLikeList(arg) ? startImport(chat, user, arg) : send(chat, '📥 Stuur me je lijst als gewoon bericht: één titel per regel, eventueel met jaar (<code>Heat (1995)</code>) en een oordeel (❤️ 👍 😐 👎 of <code>8/10</code>). Een lange lijst mag in meerdere berichten.');
    case 'reset': case 'opnieuw': db.clearChat(user.id); return send(chat, '🧹 Schone lei: ik ben ons vorige gesprek vergeten. Je watchlist, archief en smaak blijven natuurlijk bewaard.');
    default: return send(chat, help());
  }
}
const chat_ = (user, text, chatId) => chat(user, text, {
  showCards: async (cards) => { for (const m of await withLinks(cards)) await sendView(chatId, cardView(user, m)); },
});

async function onCallback(cb, answer) {
  const chat = cb.message.chat.id;
  const [action, a1, a2, a3] = (cb.data || '').split(':');
  const user = db.userForTelegram(cb.from);
  if (!isMember(user)) return answer('Stuur me eerst de toegangscode.');
  const edit = (view) => tg('editMessageText', { chat_id: chat, message_id: cb.message.message_id, parse_mode: 'HTML', disable_web_page_preview: true, ...view }).catch(ignoreUnchanged);

  // Knoppen zonder titel
  if (action === 'm') { // vanavond: stemming gekozen (of "andere drie")
    if (a1 === 'menu') { await answer(); return sendView(chat, moodView()); }
    if (!String(a1).split(',').every((k) => MOODS[k])) return answer('Deze knop werkt niet meer.');
    await answer('Even kiezen…');
    return sendTonight(chat, user, a1, Math.min(Math.max(Number(a2) || 1, 1), 4));
  }
  if (action === 'v') { // stemming aan- of uitvinken in het menu
    const chosen = a1 === '-' ? [] : String(a1).split(',').filter((k) => MOODS[k]);
    await answer();
    // Vanuit het menu zelf: dat bericht bijwerken; vanuit "andere stemming" onder tips: een nieuw menu.
    return cb.message.text?.startsWith('🍿 Vanavond') ? edit(moodView(chosen)) : sendView(chat, moodView(chosen));
  }
  if (action === 'n') { await answer(); return sendTip({ ...user, telegram_chat_id: chat }); }
  if (action === 'f') { // wisselen tussen alle nieuwe tips en alleen nieuwe releases
    if (!['all', 'new'].includes(a1)) return answer('Deze knop werkt niet meer.');
    await answer('Even kijken…');
    return edit(tipsView(user, await recommend(user, { kind: a1, recent: a2 === '1', limit: 8 }), a1, a2 === '1'));
  }
  if (action === 'o') {
    if (!db.NOTIFY_MODES.includes(a1)) return answer('Deze knop werkt niet meer.');
    db.setNotify(user.id, a1);
    await edit(notifyView(user));
    return answer(a1 === 'off' ? 'Ik stuur geen tips meer uit mezelf' : 'Opgeslagen');
  }
  if (action === 'i') {
    const pending = db.takePendingImport(user.id);
    if (!pending) return answer('Deze import is al verwerkt of verlopen.');
    if (a1 === 'x') { await edit({ text: 'Import geannuleerd. Er is niets opgeslagen.' }); return answer('Geannuleerd'); }
    const fallback = a1 === '2' ? 2 : a1 === '1' ? 1 : null;
    await answer('Bezig met importeren…');
    const r = await commit(user, pending.map((x) => ({ ...x, score: x.score === undefined ? fallback : x.score })), 'import');
    return edit({ text: `✅ <b>${r.added}</b> titel(s) in je archief gezet${r.updated ? `, ${r.updated} stonden er al in` : ''}${r.failed ? `, ${r.failed} mislukt` : ''}.\n\nJe smaakprofiel is bijgewerkt. Probeer /tips of /vanavond.` });
  }

  // Knoppen met een titel: actie:type:id[:extra]
  const type = a1, id = Number(a2);
  if (!['movie', 'tv'].includes(type) || !Number.isInteger(id)) return answer('Deze knop werkt niet meer.');
  const rows = cb.message.reply_markup?.inline_keyboard || [];
  /** Zet de ➕/✅ op alle watchlist-knoppen van dit bericht gelijk aan de database. */
  const refreshButtons = () => tg('editMessageReplyMarkup', { chat_id: chat, message_id: cb.message.message_id, reply_markup: { inline_keyboard: rows.map((row) => row.map((b) => {
    const [a, t, i] = (b.callback_data || '').split(':');
    return a === 't' ? { ...b, text: `${db.inWatchlist(user.id, t, Number(i)) ? '✅' : '➕'} ${b.text.replace(/^(✅|➕) /u, '')}` } : b;
  })) } }).catch(ignoreUnchanged);
  let toast;

  if (action === 't') { // watchlist aan/uit
    if (db.removeItem(user.id, type, id)) toast = '🗑 Van je watchlist gehaald';
    else {
      const m = await details(type, id);
      db.addItem(user.id, m);
      toast = `✅ ${cut(m.title, 40)} staat op je watchlist`;
    }
    await refreshButtons();
  } else if (action === 'a' || action === 'w') { // gezien → archief (w = vanuit het watchlist-bericht)
    const m = await details(type, id);
    const had = db.archived(user.id, type, id);
    db.archiveItem(user.id, m, undefined, 'telegram');
    toast = had ? 'Stond al in je archief' : '🗄 Gearchiveerd als gezien';
    if (action === 'w') await edit(watchlistView(user)); else await refreshButtons();
    if (had?.score == null) await sendView(chat, rateView(m)); // nog geen oordeel? Vraag ernaar: daar worden de tips beter van.
  } else if (action === 'r') {
    toast = db.removeItem(user.id, type, id) ? '🗑 Verwijderd' : 'Stond al niet meer op je lijst';
    await edit(watchlistView(user));
  } else if (action === 'h' || action === 'x') { // wegvegen; daarna desgewenst "niet mijn smaak" (x:…:s) of ongedaan maken (x:…:u, met w als hij op de watchlist stond)
    const m = await details(type, id), k = `${type}:${id}`;
    let row;
    if (action === 'x' && a3?.startsWith('u')) {
      db.unhideItem(user.id, type, id);
      if (a3 === 'uw') db.addItem(user.id, m);
      row = actionRow(user, k); toast = 'Teruggezet';
    } else {
      const listed = action === 'h' ? db.removeItem(user.id, type, id) : a3 === 'sw', undo = { text: '↩️ Ongedaan maken', callback_data: `x:${k}:u${listed ? 'w' : ''}` };
      db.hideItem(user.id, m, action === 'x' ? 'taste' : 'skip');
      row = action === 'x' ? [undo] : [{ text: '🚫 Niet mijn smaak', callback_data: `x:${k}:s${listed ? 'w' : ''}` }, undo];
      toast = action === 'x' ? 'Duidelijk: ik tip minder in deze hoek' : 'Weg. Dit zegt niets over je smaak';
    }
    const mine = (b) => /^[hx]:/.test(b.callback_data || '') && b.callback_data.split(':').slice(1, 3).join(':') === k;
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cb.message.message_id, reply_markup: { inline_keyboard: rows.map((r) => (r.some(mine) ? row : r)) } }).catch(ignoreUnchanged);
  } else if (action === 'q') { // "nog niet" op de gezien-vraag
    toast = 'Prima, hij blijft op je watchlist';
    await edit({ text: `⏳ <b>${esc(cb.message.text?.match(/zette \S+ (.+?) op je/)?.[1] || 'Die titel')}</b> blijft op je watchlist.` });
  } else if (action === 's' && SCORES[a3]) { // oordeel uit "Wat vond je ervan?"
    const m = await details(type, id);
    db.archiveItem(user.id, m, Number(a3), 'telegram');
    toast = 'Opgeslagen';
    await edit({ text: `${SCORES[a3]} – <b>${esc(label(m))}</b>\nOpgeslagen in je archief. Je tips zijn hierop afgestemd.` });
  } else toast = 'Onbekende actie';
  return answer(toast);
}

const isGroup = (chat) => chat?.type === 'group' || chat?.type === 'supergroup';
export async function handleUpdate(update) {
  const { message, callback_query: cb, my_chat_member: membership } = update;
  if (message) {
    if (isGroup(message.chat)) return onGroupMessage(message);
    return message.chat.type === 'channel' ? null : onMessage(message);
  }
  if (membership) {
    if (isGroup(membership.chat)) return onGroupMembership(membership);
    const user = db.userByChat(membership.from?.id); // in een privéchat: de bot geblokkeerd of weer toegelaten
    return user && db.setDm(user.id, membership.new_chat_member?.status === 'member');
  }
  if (cb) {
    let answered = false; // Telegram accepteert één antwoord per druk op de knop
    const answer = (text) => { if (answered) return null; answered = true; return tg('answerCallbackQuery', { callback_query_id: cb.id, ...(text ? { text } : {}) }); };
    if (!cb.message) return answer('Deze knop werkt niet meer.');
    try {
      return await (isGroup(cb.message.chat) ? onGroupCallback : onCallback)(cb, answer);
    } catch (err) {
      const text = '⚠️ Dat lukte niet, probeer opnieuw.';
      if (answered) await send(cb.message.chat.id, text).catch(() => {}); else await answer(text).catch(() => {});
      throw err;
    }
  }
}

/** Het commandomenu achter de /-knop in Telegram. */
export const COMMANDS = [
  ['vanavond', 'Wat kijk ik vanavond? Kies je stemming'],
  ['tips', 'Nieuw op je diensten en in de bios, op jouw smaak'],
  ['tip', 'Eén tip, nu meteen'],
  ['bios', 'Wat er draait bij Pathé, Vue en LUX'],
  ['binnenkort', 'Films om naar uit te kijken'],
  ['nieuw', 'Wat de afgelopen maand op je diensten kwam'],
  ['watchlist', 'Wat je nog wilt zien'],
  ['archief', 'Wat je gezien hebt'],
  ['gezien', 'Iets als gezien archiveren'],
  ['zoek', 'Een titel opzoeken'],
  ['groep', 'Samen kiezen met vrienden in een groep'],
  ['web', 'De website openen, meteen ingelogd'],
  ['meldingen', 'Hoe vaak ik uit mezelf tips stuur'],
  ['uitnodigen', 'Link om vrienden toe te laten'],
  ['help', 'Wat kan ik allemaal?'],
];
const menu = (list) => list.map(([command, description]) => ({ command, description }));
/** Commandomenu's (privé en in groepen verschillend) en de knop die de website binnen Telegram opent. */
export async function setCommands() {
  await tg('setMyCommands', { commands: menu(COMMANDS) });
  await tg('setMyCommands', { commands: menu(COMMANDS), scope: { type: 'all_private_chats' } });
  await tg('setMyCommands', { commands: menu(GROUP_COMMANDS), scope: { type: 'all_group_chats' } });
  if (/^https:/.test(PUBLIC_URL)) await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Website', web_app: { url: PUBLIC_URL } } });
}
