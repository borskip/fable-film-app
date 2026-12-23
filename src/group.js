// De bot in een groepschat: samen kiezen, stemmen en oordelen. Iedereen in de groep houdt zijn eigen watchlist, archief en smaak;
// een knop geldt altijd voor wie hem indrukt. De bot reageert alleen op commando's, op @vermeldingen en op antwoorden op zijn berichten.
import { TG_TOKEN } from './config.js';
import * as db from './db.js';
import { search, details } from './tmdb.js';
import { groupPicks, groupDigest, groupTitle, groupWatchlist, groupTaste, groupServices, MOODS, FRESH_DAYS, moodLabel } from './recommend.js';
import { preview } from './import.js';
import { groupChat, chatEnabled } from './chat.js';
import { isMember } from './auth.js';
import { serviceName } from './services.js';
import { withLinks } from './info.js';
import { upcoming } from './upcoming.js';
import { tg, send, sendView, sendPlain, editView, whileTyping, typing, esc, cut, icon, label, joinNames, facts, showsOf, bookButtons, infoUrl, infoRow, posterPreview, comingShort, SCORES, VERDICT_ICON, NOTIFY_LABEL, botUsername, ignoreUnchanged } from './telegram.js';

export const GROUP_COMMANDS = [
  ['samen', 'Samen kiezen: wie kijkt er mee en waar hebben jullie zin in?'],
  ['stem', 'Stemmen over eigen titels: /stem Dune, Heat, Paddington'],
  ['tips', 'Nieuw en iets voor jullie allemaal'],
  ['bios', 'Wat er draait dat bij jullie past'],
  ['binnenkort', 'Films om samen naar uit te kijken'],
  ['watchlist', 'Wat jullie allemaal nog willen zien'],
  ['gezien', 'Samen iets gezien? /gezien Titel'],
  ['wanneer', 'Peilen welke avond iedereen kan'],
  ['smaak', 'Waar zijn jullie het (on)eens?'],
  ['vraag', 'Vraag me iets: /vraag wat is de kortste?'],
  ['meedoen', 'Laat me weten dat je meedoet'],
  ['help', 'Wat kan ik in deze groep?'],
];
const help = async () => `🍿 <b>Samen kijken</b>
/samen – ik zoek titels die bij jullie allemaal passen en die niemand al zag; daarna stemmen jullie
/stem Dune, Heat, Paddington – stemmen over eigen titels (zonder titels: over jullie watchlists)
/tips en /bios – nieuw op jullie diensten of in de bioscoop, voor iedereen
/binnenkort – films om samen naar uit te kijken
/watchlist – wat jullie willen zien, en wie
/gezien Titel – iedereen tikt zijn eigen oordeel
/wanneer – peilen welke avond iedereen kan
/smaak – waar zijn jullie het over eens?
/meldingen – tips uit mezelf in deze groep
${chatEnabled ? `\n💬 Praten kan ook: noem me (@${esc(await botUsername() || 'bot')}), antwoord op een bericht van mij of gebruik <code>/vraag …</code>` : ''}
Knoppen gelden altijd voor wie ze indrukt. Je eigen lijst en tips regel je in een privéchat met mij.`;

const J = (rows) => ({ reply_markup: { inline_keyboard: rows } });
const byTg = (users, ids) => users.filter((u) => ids.includes(u.telegram_chat_id));
const names = (users) => joinNames(users.map((u) => esc(db.nameOf(u))));
const LEVEL = { top: '🔥', ok: '👍', mwah: '😐', nee: '👎' };
const byLine = (m) => (m.by?.length ? m.by.map((x) => `${LEVEL[x.level]} ${esc(x.name)}${x.wants ? ' 📌' : ''}`).join(' · ') : '');
const link = (m) => `<a href="${esc(infoUrl(m))}">${esc(label(m))}</a>`;

/** Meldt de afzender aan bij de groep. Geeft { chat, user, users } of null als de bot hier (nog) niet mag werken. */
function enter(chat, from) {
  const group = db.touchGroup(chat.id, chat.title);
  const user = db.userForTelegram(from);
  if (!group.enabled) { if (!isMember(user)) return null; db.enableGroup(chat.id); }
  db.joinGroup(chat.id, from.id);
  db.setMember(user.id);
  return { chat: chat.id, title: chat.title, user, users: db.groupUsers(chat.id) };
}

// --- weergaven ---
const joinRow = [{ text: '✋ Ik doe mee', callback_data: 'G:0:j' }];
const welcomed = new Map();
/** Wie de bot via de knop toevoegt, veroorzaakt twee berichten (toegevoegd én /start): stel je dan maar één keer voor. */
async function welcome(ctx) {
  if (welcomed.get(ctx.chat) > Date.now() - 60e3) return null;
  welcomed.set(ctx.chat, Date.now());
  return sendView(ctx.chat, await welcomeView(ctx));
}
async function welcomeView(ctx) {
  return { text: `👋 <b>Hoi! Ik help jullie kiezen wat jullie samen gaan kijken.</b>

1. Tik allemaal op <b>Ik doe mee</b>, dan weet ik wie erbij horen.
2. Laat me in een privéchat weten wat je goed vindt (een lijstje met titels plakken is genoeg). Hoe meer ik weet, hoe beter de tips.
3. Typ /samen.

Doen mee: <b>${names(ctx.users) || 'nog niemand'}</b>`,
  ...J([joinRow, ...(await botUsername() ? [[{ text: '🔒 Mijn smaak instellen (privé)', url: `https://t.me/${await botUsername()}?start=hoi` }]] : [])]) };
}
const LENGTHS = [0, 105, 135], TYPES = { all: '🎬📺 Film of serie', movie: '🎬 Film', tv: '📺 Serie' };
const lengthLabel = (n) => (n ? `⏱ Korter dan ${Math.floor(n / 60)}u${n % 60}` : '⏱ Lengte maakt niet uit');
function setupView(round, users, note = '') {
  const b = (text, op) => ({ text, callback_data: `G:${round.id}:${op}` });
  const pairs = (list) => list.reduce((r, x, i) => { (i % 2 ? r.at(-1) : r[r.push([]) - 1]).push(x); return r; }, []);
  return { text: `${note ? `${note}\n\n` : ''}🍿 <b>Samen kijken</b>\nTik wie er meekijkt en waar jullie zin in hebben (meer mag), en dan op <b>Zoek</b>. Iedereen mag aan de knoppen zitten.`,
    ...J([...pairs(users.map((u) => b(`${round.who.includes(u.telegram_chat_id) ? '✅' : '⬜️'} ${cut(db.nameOf(u), 20)}`, `p:${u.telegram_chat_id}`))),
      ...pairs(Object.entries(MOODS).filter(([k]) => k !== 'verras').map(([k, m]) => b(`${round.moods.includes(k) ? '✅ ' : ''}${m.label}`, `m:${k}`))),
      [b(TYPES[round.type], 'y'), b(lengthLabel(round.len), 'l')], [b('🔎 Zoek titels voor ons', 's')]]) };
}
const tally = (round) => round.titles.map((m, i) => {
  const all = Object.entries(round.votes).map(([id, v]) => [Number(id), v[i]]);
  return { m, i, up: all.filter(([, v]) => v === 1).map(([id]) => id), down: all.filter(([, v]) => v === -1).map(([id]) => id) };
});
function voteView(round, users) {
  const rows = tally(round), who = byTg(users, round.who);
  const waiting = who.filter((u) => !Object.keys(round.votes[u.telegram_chat_id] || {}).length);
  const lines = rows.map(({ m, i, up, down }) => [`${i + 1}. ${icon(m.type)} <b>${link(m)}</b>${facts(m) ? ` · ${esc(facts(m))}` : ''}`, m.when && `📅 ${esc(m.when)}`, byLine(m), m.reason && `<i>${esc(m.reason)}</i>`,
    (up.length || down.length) && `➡️ ${[up.length && `👍 ${names(byTg(users, up))}`, down.length && `👎 ${names(byTg(users, down))}`].filter(Boolean).join(' · ')}`].filter(Boolean).join('\n    '));
  return { text: `🗳 <b>Wat gaan we kijken?</b>${round.moods?.length ? ` ${esc(moodLabel(round.moods))}` : ''}\n\n${lines.join('\n\n')}\n\n${waiting.length ? `Nog niet gestemd: ${names(waiting)}` : 'Iedereen heeft gestemd. Tik op 🏁 voor de uitslag.'}`,
    ...J([...rows.map(({ m, i, up, down }) => [{ text: `👍${up.length ? ` ${up.length}` : ''} ${i + 1}. ${cut(m.title, 26)}`, callback_data: `G:${round.id}:u:${i}` }, { text: `👎${down.length ? ` ${down.length}` : ''}`, callback_data: `G:${round.id}:d:${i}` }]),
      [...(round.own ? [] : [{ text: '🔄 Andere titels', callback_data: `G:${round.id}:n` }]), { text: '🏁 Uitslag', callback_data: `G:${round.id}:k` }]]) };
}
function resultView(round, users, winner) {
  const rows = tally(round).map(({ m, up, down }) => `${m === winner ? '🏆' : '▫️'} ${link(m)} – 👍 ${up.length} · 👎 ${down.length}`);
  return { text: `🗳 <b>Uitslag</b> (${names(byTg(users, Object.keys(round.votes).map(Number)))})\n\n${rows.join('\n')}`, ...J([[{ text: '↩️ Toch verder stemmen', callback_data: `G:${round.id}:o` }]]) };
}
/** Wie wil hem zien, wie zag hem al? */
function statusLine(users, m) {
  const wants = users.filter((u) => db.inWatchlist(u.id, m.type, m.id));
  const seen = users.map((u) => [u, db.archived(u.id, m.type, m.id)]).filter(([, a]) => a);
  return [wants.length && `📌 ${names(wants)}`, seen.length && `👁 ${seen.map(([u, a]) => `${esc(db.nameOf(u))}${VERDICT_ICON[a.score] ? ` ${VERDICT_ICON[a.score]}` : ''}`).join(', ')}`].filter(Boolean).join(' · ');
}
/** Eén gedeelde watchlist-knop: hij toont hoeveel mensen de titel willen zien, want in een groep ziet iedereen dezelfde knop. */
const listText = (users, type, id, text) => { const n = users.filter((u) => db.inWatchlist(u.id, type, id)).length; return `${n ? `📌 ${n}` : '➕'} ${text}`; };
const listButton = (users, m, text = cut(label(m), 34)) => ({ text: listText(users, m.type, m.id, text), callback_data: `t:${m.type}:${m.id}` });
function cardView(users, m, { head = '', seenText = '👁 Gezien' } = {}) {
  const k = `${m.type}:${m.id}`, book = bookButtons(m);
  const text = [head, `${icon(m.type)} <b>${esc(label(m))}</b>`, esc(facts(m)), m.when && `📅 ${esc(m.when)}`, byLine(m) || statusLine(users, m), m.reason && `<i>${esc(m.reason)}</i>`, m.overview && `\n${esc(cut(m.overview, 320))}`].filter(Boolean).join('\n');
  return { text, ...J([[listButton(users, m, 'Watchlist'), { text: seenText, callback_data: `a:${k}` }], ...(book.length ? [book] : []), infoRow(m)]), ...posterPreview(m) };
}
function tipsView(users, results, title) {
  const lines = results.map((m, i) => [`${i + 1}. ${icon(m.type)} <b>${link(m)}</b>${facts(m) ? ` · ${esc(facts(m))}` : ''}`, m.when && `📅 ${esc(m.when)}`, byLine(m), m.reason && `<i>${esc(m.reason)}</i>`].filter(Boolean).join('\n    '));
  return { text: `${title}\n\n${lines.join('\n\n')}\n\n<i>🔥 helemaal iets voor · 👍 past · 😐 mwah · 📌 staat op de watchlist</i>`,
    ...J([...results.map((m) => [listButton(users, m), { text: '👁', callback_data: `a:${m.type}:${m.id}` }]), ...(results.length > 1 ? [[{ text: `🗳 Stem over ${results.length > 4 ? 'de eerste vier' : 'deze titels'}`, callback_data: 'G:0:v' }]] : [])]) };
}
function verdictView(users, m, question = 'wat vonden jullie?') {
  const rows = users.map((u) => [u, db.archived(u.id, m.type, m.id)]);
  const seen = rows.filter(([, a]) => a).map(([u, a]) => `${VERDICT_ICON[a.score] || '👁'} ${esc(db.nameOf(u))}`);
  const buttons = Object.entries(SCORES).sort((a, b) => b[0] - a[0]).map(([score, text]) => ({ text, callback_data: `s:${m.type}:${m.id}:${score}` }));
  return { text: `🗄 <b>${esc(label(m))}</b> – ${question}\n\n${seen.join('\n') || 'Nog geen oordelen.'}\n\nTik je eigen oordeel: het komt in je eigen archief en maakt de tips beter.`, ...J([buttons.slice(0, 2), buttons.slice(2)]) };
}
async function watchlistView(users) {
  const all = groupWatchlist(users);
  if (!all.length) return { text: '📋 Jullie watchlists zijn nog leeg. Zet iets op je lijst met ➕ onder een tip, of zoek met <code>/zoek Titel</code>.' };
  const who = (ids) => names(users.filter((u) => ids.includes(u.id)));
  const items = await withLinks(all.slice(0, 20));
  const open = items.filter((m) => !m.seen.length && !m.coming);
  const line = (m) => `${icon(m.type)} <b>${link(m)}</b> – ${who(m.wants)}${esc(comingShort(m))}${m.seen.length ? ` <i>(al gezien: ${who(m.seen)})</i>` : ''}`;
  const both = open.filter((m) => m.wants.length > 1), one = items.filter((m) => !both.includes(m));
  return { text: `📋 <b>Jullie watchlists</b> (${all.length})${both.length ? `\n\n<b>Willen jullie allebei of allemaal</b>\n${both.map(line).join('\n')}` : ''}${one.length ? `\n\n<b>${both.length ? 'Ook op een lijst' : 'Op een lijst'}</b>\n${one.map(line).join('\n')}` : ''}${all.length > items.length ? `\n…en nog ${all.length - items.length}.` : ''}`,
    ...J(open.length > 1 ? [[{ text: `🗳 Stem over de bovenste ${Math.min(open.length, 4)}`, callback_data: 'G:0:w' }]] : []) };
}
function tasteView(users) {
  const t = groupTaste(users);
  if (!t.shared) return { text: '🤷 Er is nog geen titel die minstens twee van jullie beoordeeld hebben. Stuur me privé een lijstje met wat je gezien hebt, dan kan ik jullie smaak vergelijken.' };
  const votes = (x) => x.votes.map((v) => `${VERDICT_ICON[v.score]} ${esc(v.name)}`).join(' ');
  return { text: [`🎭 <b>Jullie smaak</b> (${t.shared} titel${t.shared === 1 ? '' : 's'} die minstens twee van jullie beoordeelden)`,
    t.pairs.filter((p) => p.match != null).sort((a, b) => b.match - a.match).map((p) => `${esc(p.names[0])} &amp; ${esc(p.names[1])}: <b>${p.match}%</b> eens (${p.count})`).join('\n'),
    t.loved.length && `<b>Vonden jullie allemaal goed</b>\n${t.loved.map((x) => `${esc(label(x))} – ${votes(x)}`).join('\n')}`,
    t.split.length && `<b>Hier komen jullie niet uit</b>\n${t.split.map((x) => `${esc(label(x))} – ${votes(x)}`).join('\n')}`].filter(Boolean).join('\n\n') };
}
const notifyView = (chatId) => {
  const mode = db.groupNotify(db.getGroup(chatId));
  return { text: `🔔 <b>Tips in deze groep</b>\nNu: <b>${NOTIFY_LABEL[mode].slice(3).trim()}</b>.\nDan kijk ik wat er nieuw is op jullie diensten en in de bios. Past er iets bij iedereen, dan zet ik het hier neer; anders hoor je niets van me.`,
    ...J([db.NOTIFY_MODES.map((m) => ({ text: `${m === mode ? '● ' : ''}${NOTIFY_LABEL[m]}`, callback_data: `G:0:o:${m}` }))]) };
};

// --- stemronde ---
const slim = (m) => ({ type: m.type, id: m.id, title: m.title, year: m.year, poster: m.poster, rating: m.rating, runtime: m.runtime || null, services: m.services || [], when: m.when || null, reason: m.reason || '', by: m.by || [], overview: cut(m.overview || '', 320), shows: showsOf(m), imdb: m.imdb || null, trailer: m.trailer || null });
async function post(round, view) {
  round.messageId = (await sendView(round.chatId, view)).message_id;
  db.saveRound(round);
  return round;
}
export async function startSetup(ctx, moods = []) {
  const round = db.createRound(ctx.chat, 'setup', { who: ctx.users.map((u) => u.telegram_chat_id), moods, type: 'all', len: 0, shown: [], titles: [], votes: {} });
  return post(round, setupView(round, ctx.users));
}
/** Stemming over zelfgekozen titels ([{ type, id }]), gestart met /stem, door het taalmodel of vanaf de website. */
export async function startVote(chatId, refs, who = null) {
  const users = db.groupUsers(chatId);
  const unique = [...new Map(refs.map((r) => [`${r.type}:${r.id}`, r])).values()].slice(0, 6);
  const titles = (await withLinks((await Promise.all(unique.map((r) => groupTitle(users, r.type, r.id).catch(() => null)))).filter(Boolean))).map(slim);
  if (titles.length < 2) throw new Error('minstens twee verschillende titels nodig');
  const round = db.createRound(chatId, 'vote', { who: who || users.map((u) => u.telegram_chat_id), moods: [], type: 'all', len: 0, shown: [], titles, votes: {}, own: true });
  return post(round, voteView(round, users));
}
async function searchTitles(round, users) {
  const who = byTg(users, round.who);
  const { results } = await groupPicks(who, { mood: round.moods, type: round.type, maxRuntime: round.len || null, exclude: round.shown, count: 4 });
  if (!results.length) {
    const again = round.shown.length;
    Object.assign(round, { status: 'setup', shown: [], titles: [], votes: {} });
    db.saveRound(round);
    return setupView(round, users, again ? '🤔 Meer heb ik hier niet voor. Kies een andere stemming.' : '🤔 Ik vind hier niets voor dat bij iedereen past en dat niemand al zag. Probeer andere of minder stemmingen.');
  }
  Object.assign(round, { status: 'vote', titles: (await withLinks(results)).map(slim), votes: {}, shown: [...round.shown, ...results.map((m) => `${m.type}:${m.id}`)].slice(-60) });
  db.saveRound(round);
  return voteView(round, users);
}
async function finish(round, users, unanimous = null) {
  const best = unanimous || tally(round).sort((a, b) => (b.up.length - 1.5 * b.down.length) - (a.up.length - 1.5 * a.down.length) || a.i - b.i)[0];
  round.status = 'done';
  round.winner = { type: best.m.type, id: best.m.id };
  db.saveRound(round);
  await editView(round.chatId, round.messageId, resultView(round, users, best.m));
  await sendView(round.chatId, cardView(byTg(users, round.who), best.m, { head: `🏆 <b>${unanimous ? 'Iedereen wil deze!' : 'Het wordt:'}</b>`, seenText: '👁 Gezien: geef je oordeel' }));
}
async function onRound(ctx, op, arg, round, answer) {
  const { user, users } = ctx, me = user.telegram_chat_id;
  const show = (view) => editView(round.chatId, round.messageId, view);
  if (round.status === 'setup') {
    if (op === 's') {
      await answer('Even zoeken wat bij jullie past…');
      typing(ctx.chat);
      return show(await searchTitles(round, users));
    }
    if (op === 'p') {
      const id = Number(arg);
      const who = round.who.includes(id) ? round.who.filter((x) => x !== id) : [...round.who, id];
      if (!who.length) return answer('Er moet wel iemand kijken 🙂');
      round.who = who;
    } else if (op === 'm' && MOODS[arg]) round.moods = round.moods.includes(arg) ? round.moods.filter((x) => x !== arg) : [...round.moods, arg];
    else if (op === 'y') round.type = { all: 'movie', movie: 'tv', tv: 'all' }[round.type];
    else if (op === 'l') round.len = LENGTHS[(LENGTHS.indexOf(round.len) + 1) % LENGTHS.length];
    else return answer('Kies eerst een stemming en tik op Zoek.');
    db.saveRound(round);
    await answer();
    return show(setupView(round, users));
  }
  if (op === 'o' && ['done', 'closed'].includes(round.status)) {
    Object.assign(round, { status: 'vote', reopened: true });
    db.saveRound(round);
    await answer('De stemming is weer open');
    return show(voteView(round, users));
  }
  if (round.status !== 'vote') return answer('Deze stemming is al klaar.');
  if (op === 'n') {
    await answer('Even zoeken…');
    return show(await searchTitles(round, users));
  }
  if (op === 'k') {
    const top = Math.max(...tally(round).map((x) => x.up.length - 1.5 * x.down.length));
    if (!Object.values(round.votes).some((v) => Object.keys(v).length)) return answer('Nog niemand heeft gestemd.');
    if (top <= 0) return answer('Nog geen titel met genoeg 👍. Stem door of vraag andere titels.');
    await answer('🏆');
    return finish(round, users);
  }
  if (op !== 'u' && op !== 'd') return answer('Deze knop werkt niet meer.');
  const i = Number(arg), value = op === 'u' ? 1 : -1;
  if (!round.titles[i]) return answer('Deze knop werkt niet meer.');
  if (!round.who.includes(me)) round.who.push(me); // wie stemt, kijkt mee
  const mine = (round.votes[me] ||= {});
  const off = mine[i] === value;
  if (off) delete mine[i]; else mine[i] = value;
  if (!Object.keys(mine).length) delete round.votes[me];
  db.saveRound(round);
  await answer(off ? 'Stem ingetrokken' : `${value === 1 ? '👍' : '👎'} ${cut(round.titles[i].title, 40)}`);
  // Wil iedereen dezelfde titel? Dan zijn jullie eruit (tenzij de stemming bewust is heropend).
  const watching = byTg(users, round.who).map((u) => u.telegram_chat_id);
  const all = !round.reopened && watching.length > 1 && tally(round).find((x) => watching.every((id) => x.up.includes(id)));
  return all ? finish(round, users, all) : show(voteView(round, users));
}

// --- oordelen ---
const verdictCards = new Map(); // één oordeelbericht per titel per avond, ook als drie mensen op 👁 tikken
async function askVerdicts(chatId, users, m, question) {
  const k = `${chatId}:${m.type}:${m.id}`, open = verdictCards.get(k);
  if (open && open.at > Date.now() - 6 * 36e5) return editView(chatId, open.message, verdictView(users, m));
  const sent = await sendView(chatId, verdictView(users, m, question));
  if (verdictCards.size > 200) verdictCards.delete(verdictCards.keys().next().value);
  verdictCards.set(k, { message: sent.message_id, at: Date.now() });
}

// --- berichten ---
async function findAndShow(ctx, query, { seen = false } = {}) {
  let results;
  try { results = await withLinks((await search(query)).slice(0, 5)); } catch (err) {
    console.error('zoeken mislukt:', err.message);
    return send(ctx.chat, '⚠️ Zoeken lukt nu even niet. Probeer het zo nog eens.');
  }
  if (!results.length) return send(ctx.chat, `Niets gevonden voor <b>${esc(query)}</b>. Probeer een andere schrijfwijze.`);
  if (seen) return send(ctx.chat, '👁 Welke hebben jullie gezien?', J(results.map((m) => [{ text: `${icon(m.type)} ${cut(label(m), 48)}`, callback_data: `a:${m.type}:${m.id}` }])));
  const lines = results.map((m, i) => `${i + 1}. ${icon(m.type)} <b>${link(m)}</b>${m.rating ? ` · ⭐ ${m.rating}` : ''}${statusLine(ctx.users, m) ? `\n    ${statusLine(ctx.users, m)}` : ''}`);
  return send(ctx.chat, `🔎 <b>${esc(query)}</b>\n\n${lines.join('\n')}`, J(results.map((m) => [listButton(ctx.users, m), { text: '👁', callback_data: `a:${m.type}:${m.id}` }])));
}
async function voteOwn(ctx, text) {
  if (!text) {
    const top = groupWatchlist(ctx.users).filter((m) => !m.seen.length && !m.coming).slice(0, 4);
    if (top.length < 2) return send(ctx.chat, 'Noem titels, met komma’s ertussen: <code>/stem Dune, Heat, Paddington</code>. Staan er genoeg titels op jullie watchlists, dan kan het ook zonder.');
    return startVote(ctx.chat, top);
  }
  typing(ctx.chat);
  const lines = text.includes('\n') ? text : text.replace(/\s*[,;]\s*/g, '\n');
  const items = await preview(ctx.user, lines);
  const found = items.filter((x) => x.match).map((x) => x.match), missing = items.filter((x) => !x.match && !x.dup).map((x) => x.raw);
  if (missing.length) await send(ctx.chat, `✖️ Niet gevonden: ${esc(missing.slice(0, 6).join(', '))}`);
  if (found.length < 2) return send(ctx.chat, 'Ik heb minstens twee titels nodig: <code>/stem Dune, Heat</code>.');
  return startVote(ctx.chat, found);
}
/** Een echte Telegram-poll met de komende zeven avonden: iedereen vinkt aan wanneer hij kan. */
function whenPoll(ctx) {
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.now() + i * 864e5).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Europe/Amsterdam' }));
  return tg('sendPoll', { chat_id: ctx.chat, question: '📅 Welke avond kun je? (meer mag)', options: [...days, 'Ik kan deze week niet'].map((text, i) => ({ text: i ? text : `Vanavond (${text})` })), is_anonymous: false, allows_multiple_answers: true });
}
async function talk(ctx, text, msg) {
  const reply = { reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } };
  if (!text) return send(ctx.chat, await help());
  if (!chatEnabled) return findAndShow(ctx, text);
  const quoted = msg.reply_to_message?.text ? `(reactie op ${msg.reply_to_message.from?.is_bot ? 'jouw bericht' : `een bericht van ${msg.reply_to_message.from?.first_name || 'iemand'}`}: "${cut(msg.reply_to_message.text, 300)}")\n` : '';
  const hooks = {
    showCards: async (cards) => { for (const m of await withLinks(cards)) await sendView(ctx.chat, cardView(ctx.users, m)); },
    startVote: (refs) => startVote(ctx.chat, refs),
    askVerdicts: async ({ type, id }) => askVerdicts(ctx.chat, ctx.users, await details(type, id)),
  };
  return sendPlain(ctx.chat, await whileTyping(ctx.chat, () => groupChat(ctx.user, `${quoted}${text}`, hooks, { chatId: ctx.chat, title: ctx.title, users: ctx.users })), reply);
}

export async function onGroupMessage(msg) {
  const { chat, from } = msg;
  if (msg.migrate_to_chat_id) return db.moveGroup(chat.id, msg.migrate_to_chat_id);
  if (msg.left_chat_member) return db.leaveGroup(chat.id, msg.left_chat_member.id);
  if (msg.new_chat_members) {
    if (db.getGroup(chat.id)?.enabled) for (const p of msg.new_chat_members) if (!p.is_bot) enter(chat, p);
    return null;
  }
  const text = (msg.text || '').trim();
  if (!text || !from) return null;
  const bot = await botUsername();
  const [, rawCmd, at, arg = ''] = text.match(/^\/([a-z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i) || [];
  if (at && bot && at.toLowerCase() !== bot.toLowerCase()) return null; // voor een andere bot
  const cmd = rawCmd?.toLowerCase();
  if (from.is_bot || msg.sender_chat) return cmd ? send(chat.id, 'Je stuurt berichten als anonieme beheerder of als kanaal; dan weet ik niet wie je bent. Zet dat uit om mee te doen.') : null;
  const mention = bot && new RegExp(`@${bot}\\b`, 'i');
  const toMe = (mention && mention.test(text)) || String(msg.reply_to_message?.from?.id) === TG_TOKEN.split(':')[0];
  const ctx = enter(chat, from);
  if (!ctx) return cmd || toMe ? send(chat.id, '🔒 Ik werk alleen voor een vriendengroep met toegangscode. Stuur me eerst privé de code.') : null;
  if (!cmd) return toMe ? talk(ctx, text.replace(mention || /$^/, ' ').replace(/\s+/g, ' ').trim(), msg) : null;

  const wanted = arg.toLowerCase();
  const moods = Object.entries(MOODS).filter(([k, m]) => k !== 'verras' && (wanted.split(/[\s,+]+/).includes(k) || (wanted && wanted.includes(m.label.replace(/^\S+ /, '').toLowerCase())))).map(([k]) => k);
  switch (cmd) {
    case 'start': return welcome(ctx);
    case 'meedoen': return sendView(chat.id, await welcomeView(ctx));
    case 'help': return send(chat.id, await help());
    case 'samen': case 'vanavond': return startSetup(ctx, moods);
    case 'stem': case 'stemmen': return voteOwn(ctx, arg.trim());
    case 'tips': case 'tip': case 'nieuw': case 'bios': case 'bioscoop': {
      const kind = { tips: 'all', tip: 'all', nieuw: 'new' }[cmd] || 'cinema';
      const { results } = await whileTyping(chat.id, () => groupPicks(ctx.users, { kind, count: 6, mood: moods }));
      const title = { all: '✨ <b>Nieuw voor jullie samen</b>', new: `📺 <b>Nieuw op jullie diensten</b> – afgelopen ${FRESH_DAYS} dagen`, cinema: '🎟 <b>In de bioscoop, voor jullie samen</b>' }[kind];
      return results.length ? sendView(chat.id, tipsView(ctx.users, await withLinks(results), title))
        : send(chat.id, '🤔 Ik vind nu niets nieuws dat bij iedereen past en dat niemand al zag. Probeer /samen: daar kijk ik ook naar ouder werk en jullie watchlists.');
    }
    case 'binnenkort': case 'verwacht': {
      const results = await whileTyping(chat.id, () => upcoming(ctx.users, { limit: 6 }));
      if (!results.length) return send(chat.id, '🔭 Ik zie nog niets aankomen dat bij jullie samen past.');
      const { text, reply_markup: markup } = tipsView(ctx.users, await withLinks(results), '🔭 <b>Om samen naar uit te kijken</b>');
      return sendView(chat.id, { text, reply_markup: { inline_keyboard: markup.inline_keyboard.filter((r) => r[0].callback_data !== 'G:0:v').map((r) => [r[0]]) } }); // nog niet uit: geen "gezien" en geen stemming
    }
    case 'watchlist': case 'lijst': return sendView(chat.id, await watchlistView(ctx.users));
    case 'gezien': return arg ? findAndShow(ctx, arg.trim(), { seen: true }) : send(chat.id, 'Wat hebben jullie gezien? <code>/gezien Titel</code>');
    case 'zoek': return arg ? findAndShow(ctx, arg.trim()) : send(chat.id, 'Gebruik: <code>/zoek Titel</code>');
    case 'wanneer': return whenPoll(ctx);
    case 'smaak': return sendView(chat.id, tasteView(ctx.users));
    case 'leden': return send(chat.id, `👥 Doen mee: <b>${names(ctx.users)}</b>\nJullie diensten samen: ${groupServices(ctx.users).map(serviceName).join(', ') || 'geen'}\n\nMist er iemand? Laat diegene op de knop tikken.`, J([joinRow]));
    case 'vraag': return talk(ctx, arg.trim(), msg);
    case 'meldingen': return sendView(chat.id, notifyView(chat.id));
    case 'reset': db.clearGroupChat(chat.id); return send(chat.id, '🧹 Ons gesprek in deze groep is gewist. Ieders lijsten blijven staan.');
    case 'koppel': case 'web': case 'archief': case 'uitnodigen': case 'importeer':
      return send(chat.id, '🔒 Dat is persoonlijk: doe het in een privéchat met mij.', bot ? J([[{ text: 'Open privéchat', url: `https://t.me/${bot}?start=hoi` }]]) : {});
    default: return at ? send(chat.id, await help()) : null; // misschien voor een andere bot bedoeld
  }
}

/** De bot is aan een groep toegevoegd of eruit gehaald. */
export async function onGroupMembership({ chat, from, old_chat_member: old, new_chat_member: now }) {
  const inside = (m) => ['member', 'administrator', 'creator'].includes(m?.status) || (m?.status === 'restricted' && m.is_member);
  if (!inside(now)) { if (db.getGroup(chat.id)) db.enableGroup(chat.id, false); return null; }
  if (inside(old)) return null; // alleen van rol veranderd
  const ctx = from && !from.is_bot ? enter(chat, from) : null;
  if (!ctx) return send(chat.id, '🔒 Ik werk alleen voor een vriendengroep met toegangscode. Laat iemand die de code heeft hier /start typen.');
  return welcome(ctx);
}

export async function onGroupCallback(cb, answer) {
  const { chat, message_id: messageId, reply_markup: markup } = cb.message;
  const ctx = enter(chat, cb.from);
  if (!ctx) return answer('Deze knop is alleen voor leden.');
  const { user, users } = ctx, [action, a1, a2, a3] = (cb.data || '').split(':');
  const rows = markup?.inline_keyboard || [];

  if (action === 'G') {
    if (a1 !== '0') {
      const round = db.getRound(Number(a1));
      if (!round || round.chatId !== chat.id) return answer('Deze stemming is verlopen.');
      round.messageId ??= messageId;
      return onRound(ctx, a2, a3, round, answer);
    }
    if (a2 === 'j') { await answer(`Leuk, ${db.nameOf(user)}! Je doet mee.`); return editView(chat.id, messageId, await welcomeView(ctx)); }
    if (a2 === 'w') {
      const top = groupWatchlist(users).filter((m) => !m.seen.length && !m.coming).slice(0, 4);
      if (top.length < 2) return answer('Er staan niet genoeg titels meer op jullie lijsten.');
      await answer(); return startVote(chat.id, top);
    }
    if (a2 === 'v') {
      const refs = rows.flat().map((b) => (b.callback_data || '').split(':')).filter(([x]) => x === 't').map(([, type, id]) => ({ type, id: Number(id) })).slice(0, 4);
      if (refs.length < 2) return answer('Deze knop werkt niet meer.');
      await answer(); return startVote(chat.id, refs);
    }
    if (a2 === 'o' && db.NOTIFY_MODES.includes(a3)) {
      db.setGroupNotify(chat.id, a3);
      await editView(chat.id, messageId, notifyView(chat.id));
      return answer('Opgeslagen');
    }
    return answer('Deze knop werkt niet meer.');
  }

  const type = a1, id = Number(a2);
  if (!['movie', 'tv'].includes(type) || !Number.isInteger(id) || id <= 0) return answer('Deze knop werkt niet meer.');
  const m = await details(type, id);
  if (action === 't') {
    const off = db.removeItem(user.id, type, id);
    if (!off) db.addItem(user.id, m);
    await tg('editMessageReplyMarkup', { chat_id: chat.id, message_id: messageId, reply_markup: { inline_keyboard: rows.map((row) => row.map((b) => {
      const [a, t, i] = (b.callback_data || '').split(':');
      return a === 't' ? { ...b, text: listText(users, t, Number(i), b.text.replace(/^(?:➕|📌 \d+) /u, '')) } : b;
    })) } }).catch(ignoreUnchanged);
    return answer(off ? `Van jouw watchlist gehaald` : `📌 ${cut(m.title, 40)} staat op jouw watchlist`);
  }
  if (action === 'a') {
    db.archiveItem(user.id, m, undefined, 'telegram');
    await answer('🗄 In jouw archief. Wat vond je ervan?');
    return askVerdicts(chat.id, users, m);
  }
  if (action === 's' && SCORES[a3]) {
    db.archiveItem(user.id, m, Number(a3), 'telegram');
    await answer(`${SCORES[a3]}: opgeslagen in jouw archief`);
    return editView(chat.id, messageId, verdictView(users, m));
  }
  return answer('Deze knop werkt niet meer.');
}

// --- uit zichzelf (aangeroepen door de planner) ---
/** Nieuwe titels die bij iedereen passen. Is er niets, dan blijft het stil. */
export async function sendGroupTips(group) {
  const users = db.groupUsers(group.chat_id);
  if (users.length < 2) return false;
  const results = await groupDigest(users, db.groupTipped(group.chat_id));
  if (!results.length) return false;
  await sendView(group.chat_id, tipsView(users, await withLinks(results), '💡 <b>Nieuw, en iets voor jullie allemaal</b>'));
  for (const m of results) db.markGroupTipped(group.chat_id, m);
  return true;
}
/** De dag na de stemming: hoe was hij? Alleen als nog niet iedereen een oordeel gaf. */
export async function askAfterwards(round) {
  db.saveRound({ ...round, status: 'closed' });
  const all = db.groupUsers(round.chatId), users = byTg(all, round.who);
  const { type, id } = round.winner;
  if (!users.length || !db.getGroup(round.chatId)?.enabled || users.every((u) => db.archived(u.id, type, id)?.score != null)) return false;
  await askVerdicts(round.chatId, all, await details(type, id), 'hoe was hij? Niet gekeken? Dan hoef je niets te doen.');
  return true;
}
