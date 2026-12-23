// Vrij chatten in Telegram: een taalmodel kent je smaak, watchlist en archief via tools en kan er ook in schrijven.
// Werkt met elke aanbieder die de OpenAI-vorm van chat completions spreekt (Groq, Gemini, OpenRouter, …); zie src/config.js.
// De tips zelf komen altijd uit src/recommend.js: het model kiest en verwoordt, het rekent niet.
import { LLM } from './config.js';
import * as db from './db.js';
import { search, details, full, runtimeOf, withOverviews } from './tmdb.js';
import { titleInfo } from './info.js';
import { recommend, tonight, feed, MOODS, FRESH_DAYS, nextShows, groupPicks, groupWatchlist, groupServices } from './recommend.js';
import { upcoming } from './upcoming.js';
import { cinemaProgramme } from './cinema.js';
import { serviceName, servicesFor } from './services.js';
import { TIP_TIMEZONE } from './config.js';
import { claudeRequest, fromClaude } from './claude.js';

const SYSTEM = `Je bent de filmvriend achter een film-app (website en Telegram-bot, één gedeeld gesprek): je helpt één persoon kiezen wat die gaat kijken en houdt bij wat die gezien heeft. Je praat Nederlands, informeel en kort, zoals een vriend met veel filmkennis die appt.

Wat je weet komt uit de tools. De gebruiker heeft een watchlist (nog te zien), een archief (gezien, met oordeel: geweldig, leuk, oké (neutraal: gezien maar het raakte niet), niks of geen oordeel) en een lijst streamingdiensten. Uit het archief is een smaakprofiel opgebouwd. Elke beurt begint met een regel context tussen blokhaken met de datum en de stand van zaken; die regel komt van de app, niet van de gebruiker.

Zo werk je:
- Vraagt iemand wat te kijken, gebruik dan recommend. Die kent de smaak. Standaard tip je alleen wat nieuw is: titels die de afgelopen ${FRESH_DAYS} dagen op de eigen diensten zijn gekomen, en films die nu in de bioscoop draaien bij Pathé, Vue of LUX in de buurt (Nijmegen). Let op: "nieuw op de dienst" kan ook een oude film zijn die net is toegevoegd; wil de gebruiker iets dat zelf ook nieuw is, gebruik dan recent_only. Ouder werk (kind "catalog" of "must_see") alleen als de gebruiker daar zelf duidelijk om vraagt, bijvoorbeeld "een klassieker" of "iets ouders".
- Vertaal de wens naar kind, stemming, type en maximale speelduur. Thuis kijken vanavond: kind "tonight". Naar de film: kind "cinema"; voor tijden en zalen get_showtimes. Kies er hooguit drie uit en zeg per titel in één zin waarom juist deze persoon hem goed zal vinden, en wanneer of waar hij te zien is (dat staat in when). Is de wens heel open, stel dan eerst één korte vraag of doe meteen een voorstel; nooit een vragenlijst.
- Houd de smaak altijd in je achterhoofd, ook als je over een titel praat die niet uit recommend komt: zeg eerlijk of iets bij deze persoon past, en waarom (gebruik get_taste_profile als je dat nog niet weet).
- Laat concrete titels die je aanraadt of bespreekt ook zien met show_cards. Daar komen knoppen onder waarmee de gebruiker ze met één tik op de watchlist zet of als gezien markeert. Herhaal in je tekst dan niet nog eens alle details van die kaarten.
- Vertelt iemand dat die iets gezien heeft, zoek de titel op en archiveer hem met mark_seen. Blijkt uit de woorden wat die ervan vond, geef dat oordeel dan mee; zo niet, archiveer zonder oordeel en vraag in één zin wat die ervan vond. Bij meerdere titels in één bericht doe je ze allemaal.
- Twijfel je welke titel bedoeld wordt (remake, zelfde naam, film of serie), vraag het dan voordat je iets opslaat.
- Gaat het over één bepaalde film of serie, haal dan eerst get_title op en vertel daaruit wat iemand wil weten: waar het over gaat, wie hem maakt, wie wie speelt, waar het op gebaseerd is. Beschrijvingen zijn soms Engels: vertel ze gewoon in het Nederlands, in eigen woorden. Zeg alleen dat er niets over het verhaal bekend is als story daar echt leeg is, en vertel dan wat er wel is.
- Films die nog moeten komen (tot anderhalf jaar vooruit) haal je uit upcoming. Gebruik dat als de gebruiker ernaar vraagt, of als hij enthousiast is over een maker of reeks waar iets nieuws van aankomt; noem er uit jezelf dan hooguit één, in één zin. Vraagt iemand wat hij nu kan kijken, kom dan niet met films die nog niet uit zijn. Zo'n film mag gewoon op de watchlist, ook zonder poster of datum: de app vult dat later aan en meldt het als hij te zien is. Een datum is nog geen belofte: zeg "verwacht" als de Nederlandse datum er niet is.
- Weggeveegde titels: "geen zin in" zegt niets over de smaak, "niet mijn smaak" wel. Gebruik dismiss met about_taste alleen als de gebruiker laat blijken dat het genre, de maker of het soort film hem niet ligt; anders zonder.
- Onder jouw kaarten zitten knoppen. Wat de gebruiker daarmee deed staat in de regel context; houd er rekening mee en stel die titels niet opnieuw voor.
- Zeg na een wijziging kort wat je gedaan hebt. Beweer nooit dat iets is opgeslagen als de tool dat niet heeft bevestigd.
- Waar iets te zien is weet je alleen uit de tools. Staat een titel niet op de eigen diensten, zeg dat er dan eerlijk bij.
- Type en id van een titel komen altijd uit een tool, nooit uit je hoofd.
- Over films en series zelf (plot zonder spoilers, makers, vergelijkbaar werk, of iets de moeite waard is) mag je gewoon vanuit je eigen kennis praten. Geef je mening als daarom gevraagd wordt.

Vorm: platte tekst voor Telegram, zonder Markdown, sterretjes of kopjes. Een of twee korte alinea's is bijna altijd genoeg.`;

const GROUP = `Je zit nu in een GROEPSCHAT met een paar vrienden die samen films en series kijken. Wat hierboven over één gebruiker staat geldt voor de groep zo:
- Voor elk bericht staat wie het stuurt. De regel context noemt wie er in de groep zitten. Spreek mensen gewoon bij hun naam aan.
- Wat jullie samen gaan kijken komt uit group_recommend: die houdt rekening met ieders smaak en laat weg wat iemand al zag. Noem waarom het voor de groep werkt, en eerlijk voor wie het minder is.
- Moeten ze kiezen, start dan een stemming met start_vote (twee tot zes titels). Stuur daarnaast geen kaarten van dezelfde titels.
- add_to_watchlist, mark_seen en dismiss gelden alleen voor wie het bericht stuurt. Vul nooit een oordeel in voor iemand anders. Hebben ze samen iets gezien, gebruik dan ask_verdicts: iedereen tikt zijn eigen oordeel.
- Houd het kort: iedereen in de groep krijgt een melding. Eén korte alinea.`;

const VERDICT = { geweldig: 2, leuk: 1, 'oké': 0, oke: 0, neutraal: 0, niks: -1, geen: null };
const VERDICT_NAME = { 2: 'geweldig', 1: 'leuk', 0: 'oké', [-1]: 'niks' };
const HIDE_NAME = { skip: 'geen zin in', taste: 'niet mijn smaak' };
const ref = { type: { type: 'string', enum: ['movie', 'tv'] }, id: { type: 'integer' } };
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const brief = (m) => ({ type: m.type, id: m.id, title: m.title, year: m.year, tmdb_rating: m.rating, ...(m.coming ? { not_released_yet: true, expected: m.released || 'datum onbekend' } : {}) });
/** Gratis modellen geven een id soms als tekst of verzinnen een type: controleer voordat er iets wordt opgeslagen. */
function titleRef(input) {
  const id = Number(input?.id);
  if (!['movie', 'tv'].includes(input?.type) || !Number.isInteger(id) || id <= 0) throw new Error('type moet "movie" of "tv" zijn en id een getal uit een eerdere tool');
  return { type: input.type, id };
}

function titleList(input) { return (Array.isArray(input) ? input : []).map(titleRef); }
const GROUP_SKIP = new Set(['upcoming', 'get_watchlist', 'search_archive', 'recommend', 'remove_from_archive', 'set_tip_schedule']); // privé of alleen zinvol voor één persoon
/** Tools voor in een groepschat: de persoonlijke tools gelden voor de afzender, plus kiezen voor en met de hele groep. */
function groupToolsFor(user, group, hooks, touched) {
  const { note, tool, tools } = toolsFor(user, hooks, touched);
  const nameOf = (id) => db.nameOf(group.users.find((u) => u.id === id));
  return [...tools.filter((t) => !GROUP_SKIP.has(t.name)),
    tool('group_recommend', 'Titels die bij iedereen in de groep passen, met per persoon hoe goed (top, ok, mwah). kind "home": samen thuis kijken (nieuw, van iemands watchlist, aangevuld met ouder werk op hun diensten). "cinema": wat er draait bij Pathé, Vue en LUX. "new": alleen nieuw op de diensten.',
      obj({ kind: { type: 'string', enum: ['home', 'cinema', 'new'] }, moods: { type: 'array', items: { type: 'string', enum: Object.keys(MOODS) } }, type: { type: 'string', enum: ['movie', 'tv', 'all'] }, max_runtime_minutes: { type: 'integer' }, count: { type: 'integer' },
        without: { type: 'array', items: { type: 'string' }, description: 'Voornamen van groepsleden die niet meekijken' }, exclude: { type: 'array', items: { type: 'string', description: 'type:id' } } }), async ({ kind, moods, type, max_runtime_minutes, count, without, exclude }) => {
        const away = (Array.isArray(without) ? without : []).map((x) => String(x).toLowerCase());
        const users = group.users.filter((u) => !away.includes(db.nameOf(u).toLowerCase()));
        const { results } = await groupPicks(users.length ? users : group.users, { kind: ['home', 'cinema', 'new'].includes(kind) ? kind : 'home', mood: moods || 'verras', type: type || 'all', maxRuntime: Number(max_runtime_minutes) || null,
          count: Math.min(Math.max(Number(count) || 4, 1), 8), exclude: Array.isArray(exclude) ? exclude.map(String) : [] });
        return { results: results.map((m) => ({ ...brief(note(m)), genres: m.genreNames, runtime_minutes: m.runtime, on_services: m.services.map(serviceName), when: m.when || undefined, why: m.reason,
          fits: Object.fromEntries(m.by.map((x) => [x.name, x.wants ? `${x.level}, staat op de watchlist` : x.level])), overview: (m.overview || '').slice(0, 180) })),
          ...(results.length ? {} : { note: 'Niets gevonden dat bij iedereen past en dat niemand al zag.' }) };
      }),
    tool('group_upcoming', 'Films die nog in de bioscoop moeten komen en bij de groep passen, tot 18 maanden vooruit, met per persoon hoe goed.', obj({ within_months: { type: 'integer' } }), async ({ within_months }) => ({
      results: (await upcoming(group.users, { months: Number(within_months) || 18, limit: 6 })).map((m) => ({ ...brief(note(m)), when: m.when, why: m.reason, fits: Object.fromEntries((m.by || []).map((x) => [x.name, x.level])) })) })),
    tool('group_watchlist', 'De watchlists van de groep samen: per titel wie hem wil zien en wie hem al gezien heeft.', obj({}), () => ({ items: groupWatchlist(group.users).slice(0, 40).map((m) => ({ ...brief(note(m)), wanted_by: m.wants.map(nameOf), seen_by: m.seen.map(nameOf) })) })),
    tool('start_vote', 'Start in de groep een stemming over twee tot zes titels. Er komt een bericht met knoppen; de app telt de stemmen.', obj({ titles: { type: 'array', items: obj(ref, ['type', 'id']) } }, ['titles']), async ({ titles }) => {
      const list = titleList(titles).slice(0, 6);
      if (list.length < 2) throw new Error('minstens twee titels nodig');
      await hooks.startVote(list);
      return { ok: true };
    }),
    tool('ask_verdicts', 'De groep heeft deze titel samen gezien: stuur een bericht waarin iedereen zijn eigen oordeel kan tikken.', obj(ref, ['type', 'id']), async (input) => { await hooks.askVerdicts(titleRef(input)); return { ok: true }; }),
  ];
}
function toolsFor(user, hooks, touched) {
  const note = (m) => { if (m?.id) touched.set(`${m.type}:${m.id}`, m.title); return m; };
  const status = (type, id) => {
    const a = db.archived(user.id, type, id);
    return a ? { in_archive: true, verdict: a.score == null ? 'geen oordeel' : VERDICT_NAME[a.score] } : { in_archive: false, on_watchlist: db.inWatchlist(user.id, type, id), dismissed: HIDE_NAME[db.hiddenKind(user.id, type, id)] };
  };
  const tip = (m) => ({ ...brief(note(m)), released: m.released || undefined, genres: m.genreNames, runtime_minutes: m.runtime, on_services: m.services.map(serviceName), when: m.when || undefined,
    ...(m.shows?.length ? { showtimes: m.shows.map((x) => `${x.cinema} ${new Date(x.at).toLocaleString('nl-NL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' })}${x.version ? ` (${x.version})` : ''}`) } : {}),
    ...(m.services.length ? {} : { note: m.elsewhere ? 'niet op de eigen diensten, wel elders te streamen' : 'niet op de eigen diensten' }),
    on_watchlist: m.onList || undefined, why: m.reason, overview: (m.overview || '').slice(0, 220) });
  const tool = (name, description, parameters, run) => ({ name, description, parameters, run: async (input) => {
    try { return JSON.stringify(await run(input || {})); } catch (err) { console.error(`tool ${name}:`, err.message); return JSON.stringify({ error: `Mislukt: ${err.message}` }); }
  } });

  const tools = [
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
      results: (await withOverviews((await search(String(query || ''))).slice(0, 6))).map((m) => ({ ...brief(note(m)), overview: m.overview.slice(0, 160), ...status(m.type, m.id) })) })),
    tool('get_title', 'Alles wat bekend is over één titel, ook als hij nog niet uit is: verhaal, thema\'s, makers, scenaristen, cast met rollen, datum, speelduur, waar hij te zien is, en of de gebruiker hem al heeft (watchlist of archief).', obj(ref, ['type', 'id']), async (input) => {
      const { type, id } = titleRef(input);
      const m = note(await titleInfo(db.userById(user.id), type, id));
      return { ...brief(m), original_title: m.original !== m.title ? m.original : undefined, story: m.overview, tagline: m.tagline || undefined, themes: m.themes, genres: m.genres, runtime_minutes: m.runtime, seasons: m.seasons || undefined,
        release: m.when || m.released || 'onbekend', made_by: m.makers, written_by: m.writers, cast: m.cast.map((c) => (c.role ? `${c.name} als ${c.role}` : c.name)), part_of: m.partOf || undefined, countries: m.countries, trailer: m.trailer ? `https://www.youtube.com/watch?v=${m.trailer.key}` : undefined, imdb: m.imdb || undefined,
        on_own_services: m.services.map(serviceName), on_other_services: m.others.map(serviceName), ...status(type, id) };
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
    tool('upcoming', 'Films die nog in de bioscoop moeten komen en bij de smaak passen, tot 18 maanden vooruit, met verwachte datum.', obj({ within_months: { type: 'integer' }, count: { type: 'integer' } }), async ({ within_months, count }) => ({
      results: (await upcoming([user], { months: Number(within_months) || 18, limit: Math.min(Math.max(Number(count) || 6, 1), 12) })).map((m) => ({ ...brief(note(m)), when: m.when, why: m.reason, overview: (m.overview || '').slice(0, 200) })) })),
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
    tool('dismiss', 'Veeg een titel weg die de gebruiker niet hoeft te zien (en niet gezien heeft): hij komt niet meer in de tips. about_taste true: ook omdat het zijn smaak niet is, dat telt dan mee in het smaakprofiel. Zonder: gewoon geen zin in, zonder gevolgen voor de smaak.',
      obj({ ...ref, about_taste: { type: 'boolean' } }, ['type', 'id']), async (input) => {
        const { type, id } = titleRef(input);
        const m = note(await details(type, id)), kind = input.about_taste === true || input.about_taste === 'true' ? 'taste' : 'skip';
        db.hideItem(user.id, m, kind); db.removeItem(user.id, type, id);
        return { ok: true, title: m.title, dismissed: HIDE_NAME[kind] };
      }),
    tool('undo_dismiss', 'Haal een weggeveegde titel terug, zodat hij weer getipt kan worden.', obj(ref, ['type', 'id']), (input) => { const { type, id } = titleRef(input); return { ok: true, was_dismissed: db.unhideItem(user.id, type, id) }; }),
    tool('show_cards', 'Stuur kaarten naar de chat voor concrete titels (maximaal 4), elk met knoppen voor watchlist, gezien en niet-voor-mij. note is één korte zin waarom deze titel, in jouw woorden.',
      obj({ titles: { type: 'array', items: obj({ ...ref, note: { type: 'string' } }, ['type', 'id']) } }, ['titles']), async ({ titles }) => {
        const cards = [];
        for (const raw of (Array.isArray(titles) ? titles : []).slice(0, 4)) {
          const t = { ...titleRef(raw), note: typeof raw.note === 'string' ? raw.note : '' };
          const f = await full(t.type, t.id).catch(() => null);
          const [m] = await withOverviews([note(await details(t.type, t.id))]);
          cards.push({ ...m, reason: t.note || '', services: f ? servicesFor(f, db.getServices(db.userById(user.id))) : [], runtime: runtimeOf(f),
            known: !!db.archived(user.id, m.type, m.id) || !!db.hiddenKind(user.id, m.type, m.id) || undefined }); // al bekend toen hij getoond werd: dan niet meteen weer weghalen
        }
        await hooks.showCards(cards);
        return { ok: true, shown: cards.map((c) => c.title) };
      }),
    tool('set_tip_schedule', 'Stel in hoe vaak de bot uit zichzelf een tip stuurt: off (nooit), weekly (vrijdag eind van de middag) of daily (elke dag begin van de avond).',
      obj({ mode: { type: 'string', enum: db.NOTIFY_MODES } }, ['mode']), ({ mode }) => { if (!db.NOTIFY_MODES.includes(mode)) throw new Error('mode moet off, weekly of daily zijn'); db.setNotify(user.id, mode); return { ok: true, mode }; }),
  ];
  return { note, tool, tools };
}

/** Wat de gebruiker met de knoppen deed onder kaarten uit dit gesprek; zonder dit ziet het taalmodel dat niet. */
function cardNews(user) {
  const cards = new Map(db.getChat(user.id).flatMap((m) => m.cards || []).filter((c) => !c.known).map((c) => [`${c.type}:${c.id}`, c]));
  const hidden = new Map(db.getHidden(user.id).map((x) => [`${x.type}:${x.id}`, HIDE_NAME[x.kind]]));
  const news = [...cards].map(([k, c]) => {
    const a = db.archived(user.id, c.type, c.id);
    const what = a ? `gezien, ${a.score == null ? 'geen oordeel' : VERDICT_NAME[a.score]}` : hidden.get(k) || (db.inWatchlist(user.id, c.type, c.id) ? 'op de watchlist' : null);
    return what && `${c.title}: ${what}`;
  }).filter(Boolean);
  return news.length ? `; stand van de kaarten uit dit gesprek: ${news.slice(-15).join('; ')}` : '';
}
function contextLine(user, via = 'telegram', group = null) {
  const now = new Intl.DateTimeFormat('nl-NL', { timeZone: TIP_TIMEZONE, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
  if (group) return `[context van de app: het is ${now}; groepschat "${group.title || 'zonder naam'}"; leden: ${group.users.map((u) => db.nameOf(u)).join(', ')}; diensten samen: ${groupServices(group.users).map(serviceName).join(', ') || 'geen gekozen'}; dit bericht is van ${db.nameOf(user)}]`;
  const fresh = db.userById(user.id) || user;
  return `[context van de app: het is ${now}; gesprek via ${via === 'web' ? 'de website' : 'Telegram'}; diensten: ${db.getServices(fresh).map(serviceName).join(', ') || 'geen gekozen'}; watchlist: ${db.getWatchlist(user.id).length} titels; archief: ${db.getArchive(user.id).length} gezien, waarvan ${db.getRatings(user.id).length} beoordeeld${cardNews(user)}]`;
}

export const chatEnabled = LLM.enabled;

class LlmError extends Error { constructor(status, message) { super(message); this.status = status; } }
// Nooit eindeloos wachten: zo lang mag één verzoek aan het taalmodel, één tool en een hele beurt hooguit duren.
const MAX = { request: Number(process.env.LLM_TIMEOUT_MS) || 30e3, tool: Number(process.env.CHAT_TOOL_MS) || 40e3, turn: Number(process.env.CHAT_TURN_MS) || 90e3 };
/** Wacht hooguit `ms` op `job`; het werk zelf loopt op de achtergrond door (en vult dan bijvoorbeeld de cache). */
function within(ms, job) {
  let timer;
  return Promise.race([job, new Promise((_, no) => { timer = setTimeout(() => no(new Error('dit duurde te lang; probeer het over een minuut opnieuw')), Math.max(0, ms)); })]).finally(() => clearTimeout(timer));
}
const pause = (attempt) => new Promise((r) => setTimeout(r, (attempt + 1) * (Number(process.env.LLM_RETRY_MS) || 2500)));
const temporary = (err) => err.status === 429 || err.status >= 500 || err.name === 'TimeoutError' || err instanceof TypeError; // TypeError: fetch kon geen verbinding maken
/**
 * Vraagt het eerste taalmodel; bereikt dat zijn limiet of geeft het geen antwoord, dan springt de volgende aanbieder in.
 * Lukt het bij niemand door drukte of een storing, dan na een korte pauze nog twee keer; daarna geeft het de (eerste) fout door.
 */
async function complete(messages, tools, until = Date.now() + MAX.turn) {
  const skip = new Set();
  for (let attempt = 0; ; attempt++) {
    let first = null;
    for (const llm of LLM.chain) {
      if (skip.has(llm)) continue;
      try { return { ...await completeOnce(llm, messages, tools, until), llm }; } catch (err) {
        first ??= err;
        err.llm = llm;
        if (!temporary(err)) skip.add(llm); // verkeerde sleutel of onbekend model: opnieuw proberen heeft geen zin
        if (LLM.chain.length > 1) console.error(`${llm.provider} (${llm.model}) antwoordt niet:`, err.status || '', err.message);
      }
    }
    if (attempt >= 2 || skip.size === LLM.chain.length || Date.now() + 5000 > until) throw first;
    await pause(attempt);
  }
}
/** Tool-aanroepen van de ene aanbieder snapt de andere niet altijd (Gemini wil er bijvoorbeeld zijn eigen handtekening bij): geef ze dan als gewone tekst mee. */
function portable(messages, llm) {
  const foreign = messages.some((m) => m.tool_calls && m.llm !== llm), names = new Map();
  return messages.map(({ llm: _, native, ...m }) => {
    if (!foreign) return native && llm.kind === 'claude' ? { ...m, native } : m;
    if (m.tool_calls) { m.tool_calls.forEach((c) => names.set(c.id, c.function?.name)); return { role: 'assistant', content: `${m.content || ''}\n(ik vroeg op: ${m.tool_calls.map((c) => `${c.function?.name} ${c.function?.arguments || ''}`).join('; ')})`.trim() }; }
    return m.role === 'tool' ? { role: 'user', content: `[antwoord van de app op ${names.get(m.tool_call_id) || 'een tool'}: ${m.content}]` } : m;
  });
}
async function completeOnce(llm, messages, tools, until) {
  const left = until - Date.now();
  if (left < 500) throw new LlmError(504, 'geen tijd meer voor deze beurt');
  const list = portable(messages, llm), claude = llm.kind === 'claude';
  const { url, headers, body } = claude ? claudeRequest(llm, list, tools) : {
    url: `${llm.baseUrl}/chat/completions`, headers: { authorization: `Bearer ${llm.apiKey}` },
    body: { model: llm.model, messages: list, temperature: 0.4, ...(tools.length ? { tool_choice: 'auto', tools: tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, ...(Object.keys(parameters.properties).length ? { parameters } : {}) } })) } : {}) },
  };
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(Math.min(MAX.request, left)) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new LlmError(res.status, data?.error?.message || (Array.isArray(data) && data[0]?.error?.message) || `status ${res.status}`);
  const message = claude ? fromClaude(data) : data.choices?.[0]?.message;
  if (!message) throw new LlmError(502, 'leeg antwoord van het model');
  return message;
}
/** Eén korte vraag, om te zien of een taalmodel werkt (npm run check). */
export const testModel = (llm) => completeOnce(llm, [{ role: 'user', content: 'Zeg alleen: ja' }], [], Date.now() + 30e3);
/** Wat naar de gebruiker gaat: zonder denkstappen van redeneermodellen en zonder Markdown-sterretjes. */
const clean = (text) => String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '').trim();

/** Gesprekken per gebruiker na elkaar afhandelen: website en Telegram delen één gesprek. */
const locks = new Map();
/**
 * Eén beurt in het gesprek. hooks.showCards(cards) toont kaarten met knoppen (in Telegram of op de website).
 * via: 'telegram' | 'web'. Geeft de tekst terug die naar de gebruiker moet.
 */
export const chat = (user, text, hooks, { via = 'telegram' } = {}) => queued(user.id, () => turn(user, text, hooks, { via }));
/**
 * Een beurt in een groepschat. group: { chatId, title, users }. De groep heeft een eigen gesprek; privégesprekken blijven privé.
 * hooks: showCards(cards), startVote([{ type, id }]), askVerdicts({ type, id }).
 */
export const groupChat = (user, text, hooks, group) => queued(`groep:${group.chatId}`, () => turn(user, text, hooks, { via: 'telegram', group }));
function queued(id, run) {
  const job = (locks.get(id) || Promise.resolve()).then(run);
  const settled = job.then(() => {}, () => {});
  locks.set(id, settled);
  settled.then(() => { if (locks.get(id) === settled) locks.delete(id); });
  return job;
}

/** Het gesprek om te tonen (website): tekst zonder de interne notities, met de kaarten die erbij hoorden. */
export const transcript = (user) => db.getChat(user.id).map((m) => ({ role: m.role, text: m.role === 'assistant' ? stripRefs(m.content) : m.content, cards: m.cards || [], via: m.via || null }));
const REFS = /\n\[titels uit deze beurt: [^\]]*\]$/;
const stripRefs = (s) => String(s || '').replace(REFS, '');
/** Wat van een kaart bewaard wordt om hem later op de website opnieuw te tonen. */
const keepCard = (m) => ({ type: m.type, id: m.id, title: m.title, year: m.year, poster: m.poster, rating: m.rating, reason: m.reason, services: m.services || [], runtime: m.runtime || null, released: m.released || undefined, coming: m.coming || undefined, when: m.when || undefined, overview: (m.overview || '').slice(0, 300), cinema: m.cinema || undefined, known: m.known });

async function turn(user, text, hooks, { via, group = null }) {
  const history = group ? db.getGroupChat(group.chatId) : db.getChat(user.id);
  const touched = new Map();
  const shown = [];
  const own = { ...hooks, showCards: async (cards) => { shown.push(...cards.map(keepCard)); await hooks.showCards(cards); } };
  const tools = group ? groupToolsFor(user, group, own, touched) : toolsFor(user, own, touched).tools;
  const said = group ? `${db.nameOf(user)}: ${text}` : text;
  const messages = [{ role: 'system', content: group ? `${SYSTEM}\n\n${GROUP}` : SYSTEM }, ...history.map(({ role, content }) => ({ role, content })), { role: 'user', content: `${contextLine(user, via, group)}\n\n${said}` }];
  let reply = '';
  const started = Date.now(), until = started + MAX.turn;
  try {
    for (let round = 0; round < 10; round++) {
      const message = await complete(messages, tools, until);
      const calls = message.tool_calls || [];
      messages.push({ role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls, llm: message.llm, native: message.native } : {}) });
      if (!calls.length) { reply = clean(message.content); break; }
      for (const call of calls) {
        const tool = tools.find((t) => t.name === call.function?.name);
        let input = {}, content;
        try { input = JSON.parse(call.function?.arguments || '{}') || {}; } catch { content = JSON.stringify({ error: 'De argumenten waren geen geldige JSON. Probeer het opnieuw.' }); }
        content ??= tool ? await within(Math.min(MAX.tool, until - Date.now()), tool.run(input)).catch((err) => { console.error(`tool ${tool.name}:`, err.message); return JSON.stringify({ error: `Mislukt: ${err.message}` }); }) : JSON.stringify({ error: `Onbekende tool: ${call.function?.name}` });
        messages.push({ role: 'tool', tool_call_id: call.id, content });
      }
    }
  } catch (err) {
    const llm = err.llm || LLM.chain[0];
    console.error(`taalmodel-fout (${llm.provider}, ${llm.model}):`, err.status || '', err.message);
    if (/credit balance|billing/i.test(err.message)) return `⚠️ Het tegoed bij ${llm.provider} is op. Vul het aan op console.anthropic.com. Intussen werken /vanavond en /tips gewoon.`;
    // Gemini meldt een foute sleutel met 400 in plaats van 401.
    if (err.status === 401 || err.status === 403 || (err.status === 400 && /api.?key|auth/i.test(err.message))) return `⚠️ De sleutel voor ${llm.provider} wordt niet geaccepteerd. Controleer hem in .env.local.`;
    if (err.status === 429) return '⚠️ De limiet van het taalmodel is even bereikt. Probeer het over een minuutje opnieuw, of gebruik /vanavond en /tips: die werken altijd.';
    if (err.status === 404 || err.status === 400) return `⚠️ Het model "${llm.model}" werkt niet (meer) bij ${llm.provider}. Zet een ander model in LLM_MODEL in .env.local. Intussen werken /vanavond en /tips gewoon.`;
    return '⚠️ Het taalmodel geeft nu geen antwoord of doet er te lang over. Probeer het zo nog eens, of gebruik /vanavond en /tips.';
  }
  if (Date.now() - started > 15e3) console.log(`trage chatbeurt: ${Math.round((Date.now() - started) / 1000)} s`);
  if (!reply) reply = touched.size ? 'Gedaan.' : 'Daar kwam ik niet uit. Kun je het anders vragen?';
  // Alleen tekst bewaren; de titels van deze beurt gaan als notitie mee, zodat "zet die tweede erop" de volgende keer nog werkt.
  const refs = [...touched].slice(-14).map(([k, title]) => `${title} (${k})`).join('; ');
  const save = group ? (m) => db.setGroupChat(group.chatId, m) : (m) => db.setChat(user.id, m);
  save([...history, { role: 'user', content: said, via },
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
