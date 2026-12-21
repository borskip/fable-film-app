// Vrij chatten in Telegram: een taalmodel kent je smaak, watchlist en archief via tools en kan er ook in schrijven.
// Werkt met elke aanbieder die de OpenAI-vorm van chat completions spreekt (Groq, Gemini, OpenRouter, …); zie src/config.js.
// De tips zelf komen altijd uit src/recommend.js: het model kiest en verwoordt, het rekent niet.
import { LLM } from './config.js';
import * as db from './db.js';
import { search, details, full, runtimeOf, peopleOf } from './tmdb.js';
import { recommend, tonight, feed, MOODS, FRESH_DAYS, nextShows } from './recommend.js';
import { cinemaProgramme } from './cinema.js';
import { SERVICES, serviceName, servicesFor } from './services.js';
import { TIP_TIMEZONE } from './config.js';

const SYSTEM = `Je bent de filmvriend achter een film-app (website en Telegram-bot, één gedeeld gesprek): je helpt één persoon kiezen wat die gaat kijken en houdt bij wat die gezien heeft. Je praat Nederlands, informeel en kort, zoals een vriend met veel filmkennis die appt.

Wat je weet komt uit de tools. De gebruiker heeft een watchlist (nog te zien), een archief (gezien, met oordeel: geweldig, leuk, oké (neutraal: gezien maar het raakte niet), niks of geen oordeel) en een lijst streamingdiensten. Uit het archief is een smaakprofiel opgebouwd. Elke beurt begint met een regel context tussen blokhaken met de datum en de stand van zaken; die regel komt van de app, niet van de gebruiker.

Zo werk je:
- Vraagt iemand wat te kijken, gebruik dan recommend. Die kent de smaak. Standaard tip je alleen wat nieuw is: titels die de afgelopen ${FRESH_DAYS} dagen op de eigen diensten zijn gekomen, en films die nu in de bioscoop draaien bij Pathé, Vue of LUX in de buurt (Nijmegen). Let op: "nieuw op de dienst" kan ook een oude film zijn die net is toegevoegd; wil de gebruiker iets dat zelf ook nieuw is, gebruik dan recent_only. Ouder werk (kind "catalog" of "must_see") alleen als de gebruiker daar zelf duidelijk om vraagt, bijvoorbeeld "een klassieker" of "iets ouders".
- Vertaal de wens naar kind, stemming, type en maximale speelduur. Thuis kijken vanavond: kind "tonight". Naar de film: kind "cinema"; voor tijden en zalen get_showtimes. Kies er hooguit drie uit en zeg per titel in één zin waarom juist deze persoon hem goed zal vinden, en wanneer of waar hij te zien is (dat staat in when). Is de wens heel open, stel dan eerst één korte vraag of doe meteen een voorstel; nooit een vragenlijst.
- Houd de smaak altijd in je achterhoofd, ook als je over een titel praat die niet uit recommend komt: zeg eerlijk of iets bij deze persoon past, en waarom (gebruik get_taste_profile als je dat nog niet weet).
- Laat concrete titels die je aanraadt of bespreekt ook zien met show_cards. Daar komen knoppen onder waarmee de gebruiker ze met één tik op de watchlist zet of als gezien markeert. Herhaal in je tekst dan niet nog eens alle details van die kaarten.
- Vertelt iemand dat die iets gezien heeft, zoek de titel op en archiveer hem met mark_seen. Blijkt uit de woorden wat die ervan vond, geef dat oordeel dan mee; zo niet, archiveer zonder oordeel en vraag in één zin wat die ervan vond. Bij meerdere titels in één bericht doe je ze allemaal.
- Twijfel je welke titel bedoeld wordt (remake, zelfde naam, film of serie), vraag het dan voordat je iets opslaat.
- Zeg na een wijziging kort wat je gedaan hebt. Beweer nooit dat iets is opgeslagen als de tool dat niet heeft bevestigd.
- Waar iets te zien is weet je alleen uit de tools. Staat een titel niet op de eigen diensten, zeg dat er dan eerlijk bij.
- Type en id van een titel komen altijd uit een tool, nooit uit je hoofd.
- Over films en series zelf (plot zonder spoilers, makers, vergelijkbaar werk, of iets de moeite waard is) mag je gewoon vanuit je eigen kennis praten. Geef je mening als daarom gevraagd wordt.

Vorm: platte tekst voor Telegram, zonder Markdown, sterretjes of kopjes. Een of twee korte alinea's is bijna altijd genoeg.`;

const VERDICT = { geweldig: 2, leuk: 1, 'oké': 0, oke: 0, neutraal: 0, niks: -1, geen: null };
const VERDICT_NAME = { 2: 'geweldig', 1: 'leuk', 0: 'oké', [-1]: 'niks' };
const ref = { type: { type: 'string', enum: ['movie', 'tv'] }, id: { type: 'integer' } };
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const brief = (m) => ({ type: m.type, id: m.id, title: m.title, year: m.year, tmdb_rating: m.rating });
/** Gratis modellen geven een id soms als tekst of verzinnen een type: controleer voordat er iets wordt opgeslagen. */
function titleRef(input) {
  const id = Number(input?.id);
  if (!['movie', 'tv'].includes(input?.type) || !Number.isInteger(id) || id <= 0) throw new Error('type moet "movie" of "tv" zijn en id een getal uit een eerdere tool');
  return { type: input.type, id };
}

function toolsFor(user, hooks, touched) {
  const note = (m) => { if (m?.id) touched.set(`${m.type}:${m.id}`, m.title); return m; };
  const status = (type, id) => {
    const a = db.archived(user.id, type, id);
    return a ? { in_archive: true, verdict: a.score == null ? 'geen oordeel' : VERDICT_NAME[a.score] } : { in_archive: false, on_watchlist: db.inWatchlist(user.id, type, id) };
  };
  const tip = (m) => ({ ...brief(note(m)), released: m.released || undefined, genres: m.genreNames, runtime_minutes: m.runtime, on_services: m.services.map(serviceName), when: m.when || undefined,
    ...(m.shows?.length ? { showtimes: m.shows.map((x) => `${x.cinema} ${new Date(x.at).toLocaleString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' })}${x.version ? ` (${x.version})` : ''}`) } : {}),
    ...(m.services.length ? {} : { note: m.elsewhere ? 'niet op de eigen diensten, wel elders te streamen' : 'niet op de eigen diensten' }),
    on_watchlist: m.onList || undefined, why: m.reason, overview: (m.overview || '').slice(0, 220) });
  const tool = (name, description, parameters, run) => ({ name, description, parameters, run: async (input) => {
    try { return JSON.stringify(await run(input || {})); } catch (err) { console.error(`tool ${name}:`, err.message); return JSON.stringify({ error: `Mislukt: ${err.message}` }); }
  } });

  return [
    tool('get_taste_profile', 'Het smaakprofiel van de gebruiker: favoriete genres, thema\'s, makers en acteurs, plus recente favorieten en afknappers en de gekozen streamingdiensten. Gebruik dit als je wilt uitleggen of beredeneren wat bij deze persoon past.', obj({}), async () => {
      const { profile } = await feed(user);
      const rated = db.getRatings(user.id);
      const pickTitles = (score) => rated.filter((r) => r.score === score).slice(0, 15).map((r) => `${r.title}${r.year ? ` (${r.year})` : ''}`);
      return { rated_titles: profile.count, seen_titles: profile.seen, favourite_genres: profile.genres, avoids_genres: profile.avoid, themes: profile.themes, people: profile.people, eras: profile.decades,
        recently_loved: pickTitles(2), recently_liked: pickTitles(1), recently_meh: pickTitles(0), recently_disliked: pickTitles(-1), services: db.getServices(db.userById(user.id)).map(serviceName) };
    }),
    tool('get_watchlist', 'De watchlist van de gebruiker (nog te zien), nieuwste eerst.', obj({}), () => ({ items: db.getWatchlist(user.id).slice(0, 60).map((m) => brief(note(m))) })),
    tool('search_archive', 'Zoek in het archief van geziene titels. Zonder query krijg je de recentste. Gebruik dit om te checken of de gebruiker iets al gezien heeft en wat die ervan vond.',
      obj({ query: { type: 'string', description: 'Deel van de titel' }, verdict: { type: 'string', enum: ['geweldig', 'leuk', 'oké', 'niks', 'geen'] }, limit: { type: 'integer' } }), ({ query, verdict, limit }) => {
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
        const all = db.getArchive(user.id);
        const hits = all.filter((r) => words.every((w) => r.title.toLowerCase().includes(w)) && (!(verdict in VERDICT) || r.score === VERDICT[verdict]));
        return { total_in_archive: all.length, matches: hits.length, items: hits.slice(0, Math.min(limit || 20, 50)).map((r) => ({ ...brief(note(r)), verdict: r.score == null ? 'geen oordeel' : VERDICT_NAME[r.score], seen: new Date(r.seen_at).toISOString().slice(0, 10) })) };
      }),
    tool('search_titles', 'Zoek een film of serie op titel in TMDb. Geeft type en id die je voor de andere tools nodig hebt.', obj({ query: { type: 'string' } }, ['query']), async ({ query }) => ({
      results: (await search(String(query || ''))).slice(0, 6).map((m) => ({ ...brief(note(m)), overview: m.overview.slice(0, 160), ...status(m.type, m.id) })) })),
    tool('get_title', 'Details van één titel: beschrijving, genres, speelduur, makers, acteurs, op welke diensten hij staat en of de gebruiker hem al heeft (watchlist of archief).', obj(ref, ['type', 'id']), async (input) => {
      const { type, id } = titleRef(input);
      const f = await full(type, id);
      const m = note(await details(type, id));
      const mine = servicesFor(f, db.getServices(db.userById(user.id)));
      const people = peopleOf(f);
      return { ...brief(m), overview: m.overview, genres: (f.genres || []).map((g) => g.name), runtime_minutes: runtimeOf(f), seasons: f.number_of_seasons,
        made_by: people.filter((p) => p.role === 'maker').map((p) => p.name), cast: people.filter((p) => p.role === 'cast').map((p) => p.name),
        on_own_services: mine.map(serviceName), on_other_services: servicesFor(f, SERVICES.map((s) => s.key)).filter((k) => !mine.includes(k)).map(serviceName), ...status(type, id) };
    }),
    tool('recommend', `Persoonlijke kijktips op basis van het smaakprofiel. kind "tips" (standaard): wat nieuw is op de eigen diensten (afgelopen ${FRESH_DAYS} dagen) én wat in de bioscoop draait. "new": alleen nieuw op de diensten. "cinema": alleen bioscoop (Pathé, Vue, LUX). "tonight": iets om vanavond thuis te kijken (nieuw op de diensten of van de watchlist), eventueel met stemming en maximale speelduur. "catalog": ouder werk op de eigen diensten, alleen als de gebruiker daar om vraagt. "must_see": hoog aangeschreven klassiekers, ook buiten de diensten, alleen op verzoek. Geef in exclude de titels mee die je al hebt voorgesteld als de gebruiker om andere vraagt.`,
      obj({ kind: { type: 'string', enum: ['tips', 'new', 'cinema', 'tonight', 'catalog', 'must_see'] }, moods: { type: 'array', items: { type: 'string', enum: Object.keys(MOODS) }, description: 'Een of meer stemmingen (genre-stemmingen tellen als "of", vers en bios als extra filter). licht = luchtig/grappig, spannend = thriller/misdaad, meeslepend = drama/romantiek, episch = avontuur/sciencefiction/actie, slim = documentaire/aan het denken, verras = geen voorkeur, vers = alleen gloednieuwe releases, bios = naar de bioscoop' },
        type: { type: 'string', enum: ['movie', 'tv', 'all'] }, recent_only: { type: 'boolean', description: 'Alleen titels die zelf ook nieuw zijn (afgelopen jaar uitgebracht of uitgezonden), geen oude films of series die net op een dienst kwamen. Gebruik dit als de gebruiker "echt nieuw", "recent" of "van dit jaar" wil.' }, max_runtime_minutes: { type: 'integer', description: 'Alleen voor films' }, count: { type: 'integer' },
        exclude: { type: 'array', items: { type: 'string', description: 'type:id, bijvoorbeeld movie:603' } } }), async ({ kind = 'tips', moods, mood, type = 'all', max_runtime_minutes, count, exclude, recent_only }) => {
        const recent = recent_only === true || recent_only === 'true';
        const n = Math.min(Math.max(Number(count) || 5, 1), 10);
        exclude = Array.isArray(exclude) ? exclude.map(String) : [];
        max_runtime_minutes = Number(max_runtime_minutes) || null;
        const chosen = [...(Array.isArray(moods) ? moods : []), ...(mood ? [mood] : [])].map(String).filter((k) => k in MOODS);
        mood = chosen.length ? chosen : undefined;
        if (kind === 'tonight' || (kind === 'cinema' && mood) || ((kind === 'tips' || kind === 'new') && (mood || max_runtime_minutes))) {
          return { results: (await tonight(user, { mood: kind === 'cinema' ? [...new Set([...(mood || []), 'bios'])] : mood, type, maxRuntime: max_runtime_minutes || null, exclude, count: n, recent })).results.map(tip) };
        }
        const skip = new Set(exclude);
        const results = (await recommend(user, { type, limit: n + exclude.length, kind: { tips: 'all', best: 'all' }[kind] || kind, recent })).results.filter((m) => !skip.has(`${m.type}:${m.id}`)).slice(0, n).map(tip);
        return { results, ...(results.length ? {} : { note: 'Niets gevonden dat bij de smaak past. Zeg dat eerlijk; stel eventueel een andere soort tip voor.' }) };
      }),
    tool('get_showtimes', 'Voorstellingen van een film in de bioscopen in de buurt (Pathé, Vue, LUX Nijmegen) voor de komende dagen, met link om te boeken. Geeft ook aan als de film daar niet draait.', obj({ id: { type: 'integer', description: 'TMDb-id van de film' }, day: { type: 'string', description: 'Optioneel: datum JJJJ-MM-DD' } }, ['id']), async ({ id, day }) => {
      const { id: movieId } = titleRef({ type: 'movie', id });
      const hit = (await cinemaProgramme()).find((x) => x.id === movieId);
      if (!hit) return { playing: false, note: 'Draait de komende dagen niet bij Pathé, Vue of LUX in de buurt (voor zover bekend).' };
      note({ type: 'movie', id: movieId, title: hit.title });
      const shows = nextShows(hit.cinemas, { limit: 30, day: /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? day : null });
      return { playing: true, title: hit.title, soon: hit.soon || false, shows: shows.map((x) => ({ cinema: x.cinema, at: new Date(x.at).toLocaleString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' }), version: x.version || undefined, book: x.url || undefined })) };
    }),
    tool('add_to_watchlist', 'Zet een titel op de watchlist.', obj(ref, ['type', 'id']), async (input) => {
      const { type, id } = titleRef(input);
      const m = note(await details(type, id));
      return { ok: true, title: m.title, already_on_watchlist: !db.addItem(user.id, m), ...(db.archived(user.id, type, id) ? { note: 'Staat ook al in het archief (eerder gezien).' } : {}) };
    }),
    tool('remove_from_watchlist', 'Haal een titel van de watchlist.', obj(ref, ['type', 'id']), (input) => { const { type, id } = titleRef(input); return { ok: true, was_on_watchlist: db.removeItem(user.id, type, id) }; }),
    tool('mark_seen', 'Archiveer een titel als gezien; hij verdwijnt daarmee van de watchlist. verdict: geweldig, leuk, oké (neutraal, "ging wel", "prima", "meh") of niks als de gebruiker dat heeft laten blijken; laat weg als je het niet weet (een bestaand oordeel blijft dan staan); "geen" wist het oordeel.',
      obj({ ...ref, verdict: { type: 'string', enum: ['geweldig', 'leuk', 'oké', 'niks', 'geen'] } }, ['type', 'id']), async (input) => {
        const { type, id } = titleRef(input);
        const verdict = input.verdict in VERDICT ? input.verdict : undefined;
        const m = note(await details(type, id));
        const { added } = db.archiveItem(user.id, m, verdict === undefined ? undefined : VERDICT[verdict], 'chat');
        return { ok: true, title: m.title, year: m.year, newly_archived: added, ...status(type, id) };
      }),
    tool('remove_from_archive', 'Haal een titel uit het archief (toch niet gezien, of per ongeluk toegevoegd).', obj(ref, ['type', 'id']), (input) => { const { type, id } = titleRef(input); return { ok: true, was_in_archive: db.unarchive(user.id, type, id) }; }),
    tool('not_for_me', 'Markeer een titel als "niet voor mij": hij komt niet meer terug in tips en telt licht mee als afkeur. Alleen voor titels die de gebruiker niet gezien heeft en ook niet wil zien.', obj(ref, ['type', 'id']), async (input) => {
      const { type, id } = titleRef(input);
      const m = note(await details(type, id));
      db.hideItem(user.id, m); db.removeItem(user.id, type, id);
      return { ok: true, title: m.title };
    }),
    tool('show_cards', 'Stuur kaarten naar de chat voor concrete titels (maximaal 4), elk met knoppen voor watchlist, gezien en niet-voor-mij. note is één korte zin waarom deze titel, in jouw woorden.',
      obj({ titles: { type: 'array', items: obj({ ...ref, note: { type: 'string' } }, ['type', 'id']) } }, ['titles']), async ({ titles }) => {
        const cards = [];
        for (const raw of (Array.isArray(titles) ? titles : []).slice(0, 4)) {
          const t = { ...titleRef(raw), note: typeof raw.note === 'string' ? raw.note : '' };
          const f = await full(t.type, t.id).catch(() => null);
          const m = note(await details(t.type, t.id));
          cards.push({ ...m, reason: t.note || '', services: f ? servicesFor(f, db.getServices(db.userById(user.id))) : [], runtime: runtimeOf(f) });
        }
        await hooks.showCards(cards);
        return { ok: true, shown: cards.map((c) => c.title) };
      }),
    tool('set_tip_schedule', 'Stel in hoe vaak de bot uit zichzelf een tip stuurt: off (nooit), weekly (vrijdag eind van de middag) of daily (elke dag begin van de avond).',
      obj({ mode: { type: 'string', enum: db.NOTIFY_MODES } }, ['mode']), ({ mode }) => { if (!db.NOTIFY_MODES.includes(mode)) throw new Error('mode moet off, weekly of daily zijn'); db.setNotify(user.id, mode); return { ok: true, mode }; }),
  ];
}

function contextLine(user, via = 'telegram') {
  const now = new Intl.DateTimeFormat('nl-NL', { timeZone: TIP_TIMEZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  const fresh = db.userById(user.id) || user;
  return `[context van de app: het is ${now}; gesprek via ${via === 'web' ? 'de website' : 'Telegram'}; diensten: ${db.getServices(fresh).map(serviceName).join(', ') || 'geen gekozen'}; watchlist: ${db.getWatchlist(user.id).length} titels; archief: ${db.getArchive(user.id).length} gezien, waarvan ${db.getRatings(user.id).length} beoordeeld]`;
}

export const chatEnabled = LLM.enabled;

class LlmError extends Error { constructor(status, message) { super(message); this.status = status; } }
/** Bij drukte (429) of een storing (5xx) twee keer opnieuw proberen, met een korte pauze; daarna geeft complete de fout door. */
async function complete(messages, tools) {
  for (let attempt = 0; ; attempt++) {
    try { return await completeOnce(messages, tools); } catch (err) {
      const retry = (err.status === 429 || err.status >= 500 || err.name === 'TimeoutError') && attempt < 2;
      if (!retry) throw err;
      await new Promise((r) => setTimeout(r, (attempt + 1) * (Number(process.env.LLM_RETRY_MS) || 2500)));
    }
  }
}
async function completeOnce(messages, tools) {
  const res = await fetch(`${LLM.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${LLM.apiKey}` },
    body: JSON.stringify({ model: LLM.model, messages, temperature: 0.4, ...(tools.length ? { tool_choice: 'auto', tools: tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, ...(Object.keys(parameters.properties).length ? { parameters } : {}) } })) } : {}) }),
    signal: AbortSignal.timeout(60e3),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new LlmError(res.status, data?.error?.message || (Array.isArray(data) && data[0]?.error?.message) || `status ${res.status}`);
  const message = data.choices?.[0]?.message;
  if (!message) throw new LlmError(502, 'leeg antwoord van het model');
  return message;
}
/** Wat naar de gebruiker gaat: zonder denkstappen van redeneermodellen en zonder Markdown-sterretjes. */
const clean = (text) => String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '').trim();

/** Gesprekken per gebruiker na elkaar afhandelen: website en Telegram delen één gesprek. */
const locks = new Map();
/**
 * Eén beurt in het gesprek. hooks.showCards(cards) toont kaarten met knoppen (in Telegram of op de website).
 * via: 'telegram' | 'web'. Geeft de tekst terug die naar de gebruiker moet.
 */
export function chat(user, text, hooks, { via = 'telegram' } = {}) {
  const job = (locks.get(user.id) || Promise.resolve()).then(() => turn(user, text, hooks, via));
  const settled = job.then(() => {}, () => {});
  locks.set(user.id, settled);
  settled.then(() => { if (locks.get(user.id) === settled) locks.delete(user.id); });
  return job;
}

/** Het gesprek om te tonen (website): tekst zonder de interne notities, met de kaarten die erbij hoorden. */
export const transcript = (user) => db.getChat(user.id).map((m) => ({ role: m.role, text: m.role === 'assistant' ? stripRefs(m.content) : m.content, cards: m.cards || [], via: m.via || null }));
const REFS = /\n\[titels uit deze beurt: [^\]]*\]$/;
const stripRefs = (s) => String(s || '').replace(REFS, '');
/** Wat van een kaart bewaard wordt om hem later op de website opnieuw te tonen. */
const keepCard = (m) => ({ type: m.type, id: m.id, title: m.title, year: m.year, poster: m.poster, rating: m.rating, reason: m.reason, services: m.services || [], runtime: m.runtime || null, overview: (m.overview || '').slice(0, 300), cinema: m.cinema || undefined });

async function turn(user, text, hooks, via) {
  const history = db.getChat(user.id);
  const touched = new Map();
  const shown = [];
  const tools = toolsFor(user, { showCards: async (cards) => { shown.push(...cards.map(keepCard)); await hooks.showCards(cards); } }, touched);
  const messages = [{ role: 'system', content: SYSTEM }, ...history.map(({ role, content }) => ({ role, content })), { role: 'user', content: `${contextLine(user, via)}\n\n${text}` }];
  let reply = '';
  try {
    for (let round = 0; round < 10; round++) {
      const message = await complete(messages, tools);
      const calls = message.tool_calls || [];
      messages.push({ role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
      if (!calls.length) { reply = clean(message.content); break; }
      for (const call of calls) {
        const tool = tools.find((t) => t.name === call.function?.name);
        let input = {}, content;
        try { input = JSON.parse(call.function?.arguments || '{}') || {}; } catch { content = JSON.stringify({ error: 'De argumenten waren geen geldige JSON. Probeer het opnieuw.' }); }
        content ??= tool ? await tool.run(input) : JSON.stringify({ error: `Onbekende tool: ${call.function?.name}` });
        messages.push({ role: 'tool', tool_call_id: call.id, content });
      }
    }
  } catch (err) {
    console.error(`taalmodel-fout (${LLM.provider}, ${LLM.model}):`, err.status || '', err.message);
    // Gemini meldt een foute sleutel met 400 in plaats van 401.
    if (err.status === 401 || err.status === 403 || (err.status === 400 && /api.?key|auth/i.test(err.message))) return `⚠️ De sleutel voor ${LLM.provider} wordt niet geaccepteerd. Controleer hem in .env.local.`;
    if (err.status === 429) return '⚠️ De gratis limiet van het taalmodel is even bereikt. Probeer het over een minuutje opnieuw, of gebruik /vanavond en /tips: die werken altijd.';
    if (err.status === 404 || err.status === 400) return `⚠️ Het model "${LLM.model}" werkt niet (meer) bij ${LLM.provider}. Zet een ander model in LLM_MODEL in .env.local. Intussen werken /vanavond en /tips gewoon.`;
    return '⚠️ Het taalmodel geeft nu geen antwoord. Probeer het zo nog eens, of gebruik /vanavond en /tips.';
  }
  if (!reply) reply = touched.size ? 'Gedaan.' : 'Daar kwam ik niet uit. Kun je het anders vragen?';
  // Alleen tekst bewaren; de titels van deze beurt gaan als notitie mee, zodat "zet die tweede erop" de volgende keer nog werkt.
  const refs = [...touched].slice(-14).map(([k, title]) => `${title} (${k})`).join('; ');
  db.setChat(user.id, [...history, { role: 'user', content: text, via },
    { role: 'assistant', content: refs ? `${reply}\n[titels uit deze beurt: ${refs}]` : reply, via, ...(shown.length ? { cards: shown } : {}) }].slice(-16));
  return reply;
}

/**
 * Een bericht dat de bot uit zichzelf stuurt over nieuwe titels of bioscoopfilms die goed bij iemand passen.
 * Het taalmodel schrijft alleen de tekst; de titels komen uit de tip-engine. Het bericht komt in het gesprek,
 * zodat "zet die eerste op mijn lijst" daarna gewoon werkt. Geeft null als het taalmodel niet bereikbaar is.
 */
export async function announce(user, items, profile) {
  if (!chatEnabled || !items.length) return null;
  const facts = items.map((m) => ({ title: m.title, year: m.year, type: m.type === 'tv' ? 'serie' : 'film', when_where: m.when, why: m.reason, genres: m.genreNames, overview: (m.overview || '').slice(0, 200) }));
  const ask = `Schrijf één kort Telegram-bericht (hooguit vijf zinnen, platte tekst, geen opsomming met sterretjes) waarin je uit jezelf deze titels tipt. Ze zijn net nieuw op de diensten van de gebruiker of draaien nu in de bioscoop, en passen goed bij de smaak. Zeg per titel in een halve zin waarom juist deze persoon hem goed zal vinden en wanneer/waar te zien. Begin niet met "Hoi" of een begroeting die je elke keer zou gebruiken. De kaarten met knoppen komen direct na je bericht.

Smaak: houdt van ${profile.genres.join(', ') || 'nog onbekend'}${profile.people.length ? `; makers/acteurs: ${profile.people.join(', ')}` : ''}${profile.themes.length ? `; thema's: ${profile.themes.join(', ')}` : ''}${profile.avoid.length ? `; minder: ${profile.avoid.join(', ')}` : ''}.
Titels: ${JSON.stringify(facts)}`;
  let text;
  try {
    text = clean((await complete([{ role: 'system', content: SYSTEM }, { role: 'user', content: ask }], [])).content);
  } catch (err) {
    console.error(`melding schrijven mislukt (${LLM.provider}):`, err.status || '', err.message);
    return null;
  }
  if (!text) return null;
  const refs = items.map((m) => `${m.title} (${m.type}:${m.id})`).join('; ');
  db.setChat(user.id, [...db.getChat(user.id), { role: 'assistant', content: `${text}\n[titels uit deze beurt: ${refs}]`, via: 'telegram', cards: items.map(keepCard) }].slice(-16));
  return text;
}
