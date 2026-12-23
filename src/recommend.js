// Persoonlijke tips.
// 1. Smaakprofiel uit het archief: per genre, thema (trefwoord), maker/acteur, decennium en taal een voorkeur.
// 2. Kandidaten van TMDb: "lijkt op" wat je goed vond, populair in je genres/thema's, werk van je makers, nieuw, klassiekers, iets anders.
// 3. Score per kandidaat, daarna verdeeld over rijen (feed), een vanavond-keuze of één losse tip.
import * as db from './db.js';
import { withOverviews, full, discover, collection, genreNames, normalize, runtimeOf, peopleOf } from './tmdb.js';
import { key, clamp, confidence, aggregateRec, recScale, popularityPenalty, tasteThreshold, sequelCheck, pick } from './rank.js';
import { SERVICES, providerIds, servicesFor } from './services.js';
import { newOnServices, justWatchStatus } from './justwatch.js';
import { cinemaProgramme, cinemaStatus } from './cinema.js';

/** Hoe lang iets als "nieuw op je dienst" telt. */
export const FRESH_DAYS = 30;
/** "Echt nieuw": film uitgebracht, of (nieuw seizoen van een) serie uitgezonden in het afgelopen jaar. */
export const RECENT_DAYS = 365;

// TV-genres van TMDb wijken af van filmgenres; het profiel rekent in filmgenres.
const TV2MOVIE = { 10759: [28, 12], 10765: [878, 14], 10768: [10752] };
const MOVIE2TV = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768 };
const SHARED = new Set([16, 35, 80, 99, 18, 10751, 9648, 37]);
const ALL_GENRES = [28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 53, 10752, 37];
export const canon = (ids) => [...new Set((ids || []).flatMap((g) => TV2MOVIE[g] || [g]))];
const tvGenre = (g) => (SHARED.has(g) ? g : MOVIE2TV[g]);

const SIGNAL = { 2: 2, 1: 1, 0: -0.2, [-1]: -1.5 }; // 0 = oké: gezien, maar het raakte je niet
const SEEN_ONLY = 0.4, HIDDEN = -0.6;                    // gezien zonder oordeel / "niet mijn smaak" ("geen zin in" telt niet mee)
const PRIOR = { g: 3, k: 2.5, p: 1.5, d: 5, l: 5 };      // hoeveel voorbeelden nodig zijn voor een voorkeur zwaar telt
export const keywordsOf = (f) => f?.keywords?.keywords || f?.keywords?.results || [];
const decadeOf = (year) => (year ? Math.floor(Number(year) / 10) * 10 : null);
const dayNumber = () => Math.floor(Date.now() / 864e5);
const isoDaysAgo = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

export async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]).catch(() => null); }
  }));
  return out;
}
/** Vaste "willekeurige" volgorde per dag, zodat tips binnen een dag stabiel zijn maar wel rouleren. */
function rotate(list, salt = 0) {
  const seed = dayNumber() + salt;
  return list.map((x, i) => [((i + 1) * 2654435761 + seed * 40503) % 9973, x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}

// --- 1. smaakprofiel ---
async function buildProfile(user) {
  const archive = db.getArchive(user.id);
  const signals = [
    ...archive.map((r) => ({ ...r, w: r.score == null ? SEEN_ONLY : SIGNAL[r.score] })),
    ...db.getHidden(user.id).filter((r) => r.kind === 'taste').map((r) => ({ ...r, score: undefined, hidden: true, w: HIDDEN })),
  ].slice(0, 500);
  const fulls = await mapPool(signals, 8, (r) => full(r.type, r.id, { stale: true }));
  const feat = new Map();
  const bump = (k, name, w) => {
    const f = feat.get(k) || feat.set(k, { sum: 0, n: 0, name }).get(k);
    f.sum += w; f.n += 1;
  };
  signals.forEach((r, i) => {
    const f = fulls[i];
    if (!f) return;
    for (const g of canon((f.genres || []).map((x) => x.id))) bump(`g:${g}`, null, r.w);
    for (const k of keywordsOf(f)) bump(`k:${k.id}`, k.name, r.w);
    for (const p of peopleOf(f)) bump(`p:${p.id}`, p.name, r.w * (p.role === 'maker' ? 1 : 0.6));
    if (r.hidden) return; // verborgen tips zeggen niets over tijdperk of taal
    const d = decadeOf((f.release_date || f.first_air_date || '').slice(0, 4));
    if (d) bump(`d:${d}`, `jaren ${String(d).slice(2)}`, r.w);
    if (f.original_language) bump(`l:${f.original_language}`, f.original_language, r.w);
  });
  /** Voorkeur tussen ongeveer -0,75 en 1; weinig voorbeelden tellen minder zwaar. */
  const aff = (k) => { const f = feat.get(k); return f ? f.sum / (f.n + PRIOR[k[0]]) / 2 : 0; };
  const top = (kind, { min = 0.15, minN = 1, limit = 5 } = {}) => [...feat]
    .filter(([k, f]) => k[0] === kind && f.n >= minN && aff(k) >= min)
    .sort((a, b) => aff(b[0]) - aff(a[0])).slice(0, limit).map(([k, f]) => ({ id: Number(k.slice(2)) || k.slice(2), name: f.name, n: f.n, aff: aff(k) }));

  const rated = archive.filter((r) => r.score != null);
  const liked = signals.map((r, i) => ({ r, f: fulls[i] })).filter((x) => x.f && x.r.score > 0);
  const loved = liked.filter((x) => x.r.score === 2), nice = liked.filter((x) => x.r.score === 1);
  // Uitgangspunten voor "lijkt op": je recentste favorieten plus een roulerende greep uit de rest.
  const seeds = [...loved.slice(0, 10), ...rotate(loved.slice(10), 1).slice(0, 12), ...nice.slice(0, 4), ...rotate(nice.slice(4), 2).slice(0, 6)];
  // Weinig oordelen maar wel veel gezien (bv. een geïmporteerde lijst)? Dan dient ook "gezien" als zwak uitgangspunt.
  if (seeds.length < 12) {
    const seenOnly = signals.map((r, i) => ({ r, f: fulls[i] })).filter((x) => x.f && x.r.score == null && x.r.w > 0);
    seeds.push(...rotate(seenOnly, 4).slice(0, 12 - seeds.length));
  }
  const antiSeeds = signals.map((r, i) => ({ r, f: fulls[i] })).filter((x) => x.f && x.r.score === -1).slice(0, 10);
  const conf = confidence(rated.length, archive.length - rated.length);
  const seenMovies = new Map(archive.filter((r) => r.type === 'movie').map((r) => [r.id, r.score ?? null]));
  return { count: rated.length, seen: archive.length, conf, feat, aff, top, seeds, antiSeeds, seenMovies };
}

// --- 2. kandidaten + 3. score ---
/** services: andere diensten dan die van de gebruiker zelf; extra: titels die sowieso bekeken moeten worden (allebei voor een groep). */
async function buildPool(user, { services = null, extra = [] } = {}) {
  const selected = services || db.getServices(user);
  const warn = (what) => (err) => { console.error(`${what} mislukt:`, err.message); return null; };
  const [p, names, freshList, cinemaList] = await Promise.all([buildProfile(user), genreNames().catch(() => ({})),
    newOnServices(selected, { days: FRESH_DAYS }).catch(warn('nieuw-op-diensten (JustWatch)')), cinemaProgramme().catch(warn('bioscoopprogramma'))]);
  const ids = providerIds(selected);
  const watchlist = db.getWatchlist(user.id);
  const onList = new Set(watchlist.map(key));
  // Voor een groep valt "geen zin in" niet weg (een ander kan je overhalen), "niet mijn smaak" wel.
  const hidden = db.getHidden(user.id), skipped = new Set(hidden.filter((x) => x.kind === 'skip').map(key));
  const exclude = new Set([...db.getArchive(user.id), ...(services ? hidden.filter((x) => x.kind === 'taste') : hidden)].map(key));

  const cands = new Map();
  const add = (m, { rec = 0, seed = null, tag = null, person = null, extra = null, force = false } = {}) => {
    if (!m.id || (exclude.has(key(m)) && !force)) return;
    const c = cands.get(key(m)) || cands.set(key(m), { m, rec: 0, contribs: [], seed: null, seedW: 0, tags: new Set(), person: null }).get(key(m));
    if (extra) Object.assign(c, extra);
    if (rec) c.contribs.push(rec);
    if (seed && rec > c.seedW) { c.seed = seed; c.seedW = rec; }
    if (tag) c.tags.add(tag);
    if (person && !c.person) c.person = person;
  };
  // a. "Lijkt op"-titels van wat je goed (of juist slecht) vond.
  for (const { r, f } of p.seeds) (f.recommendations?.results || []).forEach((x, idx) => add(normalize(x, r.type), { rec: (r.score ?? SEEN_ONLY) * (1 - idx / 30), seed: r, tag: 'similar' }));
  for (const { r, f } of p.antiSeeds) (f.recommendations?.results || []).forEach((x, idx) => add(normalize(x, r.type), { rec: -0.6 * (1 - idx / 30) }));
  // b. Gerichte zoektochten via TMDb discover.
  const onServices = ids.length ? { watch_region: 'NL', with_watch_providers: ids.join('|'), with_watch_monetization_types: 'flatrate|free|ads' } : {};
  const good = { sort_by: 'popularity.desc', 'vote_count.gte': '150', 'vote_average.gte': '6.5' };
  const topGenres = p.top('g', { limit: 3 }).map((g) => g.id);
  const wildGenres = rotate(ALL_GENRES.filter((g) => !topGenres.includes(g) && Math.abs(p.aff(`g:${g}`)) < 0.12), 3).slice(0, 2);
  const jobs = []; // [type, params, tag, person]
  for (const t of ['movie', 'tv']) {
    const date = t === 'movie' ? 'primary_release_date' : 'first_air_date';
    jobs.push([t, { ...good, ...onServices }, 'popular']);
    for (const g of topGenres) { const id = t === 'movie' ? g : tvGenre(g); if (id) jobs.push([t, { ...good, ...onServices, with_genres: String(id) }, 'genre']); }
    for (const k of p.top('k', { min: 0.2, minN: 2, limit: 4 })) jobs.push([t, { ...good, 'vote_count.gte': '60', ...onServices, with_keywords: String(k.id) }, 'theme']);
    jobs.push([t, { ...good, 'vote_count.gte': '80', 'vote_average.gte': '6.5', ...onServices, [`${date}.gte`]: isoDaysAgo(300) }, 'new']);
    for (const page of ['1', '2']) jobs.push([t, { sort_by: 'vote_average.desc', 'vote_count.gte': t === 'movie' ? '4000' : '1500', page }, 'classic']);
    for (const g of topGenres.slice(0, 2)) { const id = t === 'movie' ? g : tvGenre(g); if (id) jobs.push([t, { sort_by: 'vote_average.desc', 'vote_count.gte': t === 'movie' ? '2500' : '800', with_genres: String(id) }, 'classic']); }
    for (const g of wildGenres) { const id = t === 'movie' ? g : tvGenre(g); if (id) jobs.push([t, { ...good, 'vote_count.gte': '300', 'vote_average.gte': '7.4', ...onServices, with_genres: String(id) }, 'wild']); }
  }
  for (const person of p.top('p', { min: 0.22, minN: 2, limit: 5 })) jobs.push(['movie', { sort_by: 'vote_count.desc', 'vote_count.gte': '80', with_people: String(person.id) }, 'person', person.name]);
  const pages = await mapPool(jobs, 6, ([t, params]) => discover(t, params));
  pages.forEach((d, i) => (d?.results || []).forEach((x) => add(normalize(x, jobs[i][0]), { tag: jobs[i][2], person: jobs[i][3] })));
  // c. Nieuw op je diensten (JustWatch: met de datum waarop het erbij kwam) en wat er in de bioscoop draait.
  //    Nieuwe seizoenen van series die je goed vond tellen ook mee, ook al staat de serie in je archief.
  const archived = new Map(db.getArchive(user.id).map((r) => [key(r), r]));
  if (freshList) {
    for (const x of freshList) {
      const seen = archived.get(key(x));
      if (seen && !(x.season && seen.score > 0)) continue;
      add({ type: x.type, id: x.id, title: x.title, year: x.year, genres: [], votes: null, overview: '' },
        { tag: 'fresh', force: !!seen, extra: { addedAt: x.addedAt, freshOn: x.services, season: x.season || null, seenBefore: seen || null } });
    }
  } else {
    // Geen JustWatch? Dan wat de afgelopen maand verscheen en nu op je diensten staat (de datum waarop het erbij kwam is dan onbekend).
    for (const t of ['movie', 'tv']) {
      const date = t === 'movie' ? 'primary_release_date' : 'first_air_date';
      jobs.push([t, { sort_by: 'popularity.desc', ...onServices, [`${date}.gte`]: isoDaysAgo(FRESH_DAYS) }, 'fresh']);
    }
    const more = await mapPool(jobs.slice(-2), 2, ([t, params]) => discover(t, params));
    more.forEach((d, i) => (d?.results || []).forEach((x) => add(normalize(x, jobs.at(-2 + i)[0]), { tag: 'fresh' })));
  }
  for (const x of cinemaList || []) {
    add({ type: 'movie', id: x.id, title: x.title, year: x.year, genres: [], votes: null, overview: '' }, { tag: 'cinema', extra: { cinema: x.cinemas, soon: x.soon || false } });
  }
  for (const m of watchlist) { const c = cands.get(key(m)); if (c) c.tags.add('watchlist'); else cands.set(key(m), { m: { ...m, genres: [], votes: null, overview: '' }, rec: 0, seed: null, seedW: 0, tags: new Set(['watchlist']), person: null, contribs: [] }); }

  for (const m of extra) add({ ...m, genres: [], votes: null, overview: '' }, { tag: 'want' });

  // Voorselectie op lijstgegevens; alleen voor de kanshebbers halen we details op (diensten, thema's, makers, speelduur).
  // "Lijkt op": meerdere seeds tellen met afnemende meerwaarde; schaal op het 90e percentiel i.p.v. de uitschieter.
  for (const c of cands.values()) c.rec = aggregateRec(c.contribs);
  const maxRec = recScale([...cands.values()].map((c) => c.rec));
  const popPen = (m) => popularityPenalty(m.votes, p.conf);
  const genreScore = (genres) => { const gs = canon(genres); return gs.length ? gs.reduce((s, g) => s + p.aff(`g:${g}`), 0) / gs.length : 0; };
  // Een 8,8 met 60 stemmen zegt minder dan een 8,1 met 9000: trek het cijfer naar het gemiddelde zolang er weinig stemmen zijn.
  const solid = (m) => (m.rating ? (m.votes == null ? m.rating : (m.votes * m.rating + 200 * 6.7) / (m.votes + 200)) : null);
  const quality = (m) => { const r = solid(m); return r == null ? -0.5 : clamp((r - 7) / 1.2, -1.5, 1); };
  const readable = (m) => { const letters = m.title.match(/\p{L}/gu) || []; return letters.length === 0 || letters.filter((ch) => /[A-Za-zÀ-ÿ]/.test(ch)).length / letters.length > 0.6; }; // niet-vertaalde titels in een ander schrift overslaan
  const all = [...cands.values()].filter((c) => c.tags.has('watchlist') || c.tags.has('want') || c.tags.has('fresh') || c.tags.has('cinema') || ((c.m.votes == null || c.m.votes >= 60) && (solid(c.m) ?? 0) >= 6.3 && readable(c.m)));
  for (const c of all) c.pre = 1.3 * clamp(c.rec / maxRec) + genreScore(c.m.genres) + 0.8 * quality(c.m) + 0.25 * p.aff(`d:${decadeOf(c.m.year)}`) - popPen(c.m);
  all.sort((a, b) => b.pre - a.pre);
  const chosen = new Set(all.slice(0, 110));
  for (const tag of ['new', 'classic', 'wild', 'person', 'theme', 'watchlist']) all.filter((c) => c.tags.has(tag)).slice(0, tag === 'watchlist' ? 40 : 16).forEach((c) => chosen.add(c));
  // Alles wat nieuw is op je diensten of in de bioscoop draait wordt altijd volledig bekeken: daar gaan de tips over.
  all.filter((c) => c.tags.has('fresh')).slice(0, 250).forEach((c) => chosen.add(c));
  all.filter((c) => c.tags.has('cinema')).slice(0, 80).forEach((c) => chosen.add(c));
  all.filter((c) => c.tags.has('want')).slice(0, 120).forEach((c) => chosen.add(c));
  const picked = [...chosen];
  const fulls = await mapPool(picked, 8, (c) => full(c.m.type, c.m.id));
  const allKeys = SERVICES.map((s) => s.key);
  // Filmreeksen: delen ophalen (gecachet) om vervolgen op de juiste plek te zetten.
  const collIds = [...new Set(fulls.map((f) => f?.belongs_to_collection?.id).filter(Boolean))];
  const collParts = new Map((await mapPool(collIds, 6, (id) => collection(id))).map((x, i) => [collIds[i], x?.parts || []]));
  // Trefwoorden als "based on novel" hangen aan bijna alles en zeggen niets over smaak: hoe vaker in de pool, hoe lichter ze wegen.
  const df = new Map();
  for (const f of fulls) for (const k of keywordsOf(f)) df.set(k.id, (df.get(k.id) || 0) + 1);
  const rare = (id) => clamp(1.5 - (df.get(id) || 0) / Math.max(3, 0.04 * picked.length), 0.1, 1);
  const items = [];
  picked.forEach((c, i) => {
    const f = fulls[i];
    if (!f) return;
    const m = normalize(f, c.m.type);
    const people = peopleOf(f).map((x) => ({ ...x, a: p.aff(`p:${x.id}`), n: p.feat.get(`p:${x.id}`)?.n || 0 })).filter((x) => x.a > 0 && x.n >= 2).sort((a, b) => b.a - a.a);
    const kScore = clamp(keywordsOf(f).reduce((s, k) => s + p.aff(`k:${k.id}`) * rare(k.id), 0) / 2);
    const pScore = clamp(people.slice(0, 3).reduce((s, x) => s + x.a, 0) * 1.4);
    const gScore = genreScore(m.genres);
    // Is het nieuwe seizoen echt nieuw, of is een oude serie alleen (opnieuw) op een dienst gezet? Kijk naar de uitzenddatum.
    const seasonAired = c.season ? (f.seasons || []).find((x) => x.season_number === c.season)?.air_date || null : null;
    const season = c.season && seasonAired && seasonAired >= isoDaysAgo(RECENT_DAYS) ? c.season : null;
    if (c.seenBefore && !season) return; // al gezien en niets echt nieuws aan
    const released = m.type === 'movie' ? f.release_date || null : seasonAired && season ? seasonAired : f.last_episode_to_air?.air_date || f.first_air_date || null;
    if (m.coming && !c.cinema && !c.freshOn) return; // nog niet uit: die staan apart, zie upcoming.js
    const coll = m.type === 'movie' ? f.belongs_to_collection?.id || null : null;
    const sequel = coll ? sequelCheck(m.id, collParts.get(coll), p.seenMovies) : { adjust: 0, reason: null };
    const seasonReason = season && c.seenBefore ? `Nieuw seizoen van een serie die je ${c.seenBefore.score === 2 ? 'geweldig' : 'leuk'} vond` : null;
    const score = (seasonReason ? 1.2 * (c.seenBefore.score / 2) : 0) + 1.3 * clamp(c.rec / maxRec) + gScore + 0.8 * quality(m) + 0.9 * kScore + 0.8 * pScore
      + 0.25 * p.aff(`d:${decadeOf(m.year)}`) + 0.2 * p.aff(`l:${f.original_language}`) - popPen(m) + sequel.adjust;
    // JustWatch weet het eerder dan TMDb: staat iets volgens JustWatch net op je dienst, dan telt dat.
    const services = [...new Set([...servicesFor(f, selected), ...(c.freshOn || []).filter((k) => selected.includes(k))])];
    const likedGenres = canon(m.genres).filter((g) => p.aff(`g:${g}`) > 0.15).sort((a, b) => p.aff(`g:${b}`) - p.aff(`g:${a}`)).slice(0, 2).map((g) => names[g]).filter(Boolean);
    const maker = people.find((x) => x.role === 'maker'), actor = people.find((x) => x.role === 'cast');
    const peopleReason = maker ? `Van ${maker.name}, van wie je meer goed vond` : actor ? `Met ${actor.name}, die je vaker goed vond` : null;
    const reason = seasonReason ?? sequel.reason ?? (c.seed && c.rec > 0 && c.seedW / maxRec > 0.25 ? (c.seed.score == null ? `Omdat je ${c.seed.title} zag` : `Omdat je ${c.seed.title} ${c.seed.score === 2 ? 'geweldig' : 'leuk'} vond`)
      : maker || (actor && pScore > 0.25) ? peopleReason
      : likedGenres.length ? `Past bij je smaak: ${likedGenres.join(', ')}`
      : c.tags.has('new') ? 'Nieuw en goed ontvangen'
      : (m.rating || 0) >= 8 ? 'Zeer hoog gewaardeerd' : selected.length ? 'Populair op jouw diensten' : 'Populair en goed beoordeeld');
    items.push({
      type: m.type, id: m.id, title: m.title, year: m.year, poster: m.poster, rating: m.rating, votes: m.votes, overview: m.overview,
      genres: canon(m.genres), genreNames: m.genres.map((g) => names[g]).filter(Boolean).slice(0, 3), runtime: runtimeOf(f),
      services, elsewhere: !services.length && servicesFor(f, allKeys).length > 0, available: !selected.length || services.length > 0,
      skipped: skipped.has(key(m)), reason, personal: !!(seasonReason || sequel.reason || (c.seed && c.rec > 0 && c.seedW / maxRec > 0.25) || maker || likedGenres.length), peopleReason, score, collection: coll, gScore, pScore, tags: c.tags, seed: c.seed && c.rec > 0 ? c.seed : null, onList: onList.has(key(m)),
      addedAt: c.addedAt || null, season, released, recent: !!released && released >= isoDaysAgo(RECENT_DAYS), followUp: !!seasonReason, cinema: c.cinema || null, soon: c.soon || false,
    });
  });
  items.sort((a, b) => b.score - a.score);
  const profile = {
    count: p.count, seen: p.seen, conf: p.conf,
    genres: p.top('g', { limit: 5 }).map((g) => names[g.id]).filter(Boolean),
    avoid: [...p.feat].filter(([k, f]) => k[0] === 'g' && f.n >= 2 && p.aff(k) < -0.12).map(([k]) => names[k.slice(2)]).filter(Boolean).slice(0, 3),
    people: p.top('p', { min: 0.22, minN: 2, limit: 5 }).map((x) => x.name),
    themes: p.top('k', { min: 0.2, minN: 3, limit: 14 }).filter((x) => rare(x.id) >= 0.6).slice(0, 6).map((x) => x.name),
    decades: p.top('d', { min: 0.2, minN: 2, limit: 2 }).map((x) => x.name),
  };
  return { items, profile, selected, freshSource: freshList ? 'justwatch' : 'tmdb', taste: p, names };
}

// De pool is duur om te bouwen en verandert alleen als je archief, watchlist of diensten veranderen.
const pools = new Map();
function pool(user, opts = {}) {
  const fresh = db.userById(user.id) || user;
  const slot = `${fresh.id}${opts.services ? ':groep' : ''}`;
  const sig = JSON.stringify([opts.services, opts.extra?.map(key), db.getArchive(fresh.id).map((r) => [r.type, r.id, r.score]), db.getHidden(fresh.id).map((x) => key(x) + x.kind), db.getWatchlist(fresh.id).map(key), db.getServices(fresh), dayNumber(), justWatchStatus().at, justWatchStatus().days, Object.values(cinemaStatus()).map((x) => x.at)]);
  const hit = pools.get(slot);
  if (hit && hit.sig === sig && hit.at > Date.now() - 20 * 60e3) return hit.promise;
  const promise = buildPool(fresh, opts);
  pools.set(slot, { sig, at: Date.now(), promise });
  promise.catch(() => pools.delete(slot));
  if (pools.size > 40) pools.delete(pools.keys().next().value);
  return promise;
}

const card = ({ score, personal, skipped, gScore, pScore, tags, seed, genres, votes, peopleReason, followUp, collection, ...m }) => m;
const byType = (items, type) => (type === 'movie' || type === 'tv' ? items.filter((c) => c.type === type) : items);

const fmtDay = (iso) => new Date(iso).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', timeZone: 'Europe/Amsterdam' });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
const ymd = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
/** Eerstvolgende voorstellingen (vanaf nu), over alle bioscopen heen. */
export function nextShows(cinema, { limit = 3, day = null } = {}) {
  const now = Date.now();
  return (cinema || []).flatMap((c) => c.times.map((t) => ({ cinema: c.name, at: t.at, url: t.url || c.url, version: t.version || null })))
    .filter((x) => Date.parse(x.at) > now && (!day || ymd(x.at) === day)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, limit);
}
/** Korte regel "wanneer/waar" voor op een kaart. */
function whenLine(c) {
  if (c.cinema) {
    const shows = nextShows(c.cinema, { limit: 1 });
    const where = [...new Set(c.cinema.map((x) => x.name))].join(', ');
    if (!shows.length) {
      const day = c.cinema.flatMap((x) => x.days || []).filter((d) => d > ymd(Date.now())).sort()[0];
      return day ? `${where} · vanaf ${fmtDay(`${day}T12:00:00Z`)}` : c.soon ? `Binnenkort in de bioscoop · ${where}` : where;
    }
    const s = shows[0], today = ymd(Date.now()) === ymd(s.at);
    return `${where} · ${today ? 'vandaag' : fmtDay(s.at)} ${fmtTime(s.at)}`;
  }
  if (c.tags?.has('fresh')) {
    const on = c.services.length ? ` op ${c.services.map((k) => SERVICES.find((x) => x.key === k)?.name || k).join(', ')}` : '';
    return `${c.season ? `Seizoen ${c.season} ` : 'Nieuw '}${c.addedAt ? `sinds ${fmtDay(c.addedAt)}` : 'deze maand'}${on}`;
  }
  return null;
}
const withWhen = (c) => ({ ...card(c), when: whenLine(c) });
/**
 * Past een titel bij je smaak? De lat gaat geleidelijk omhoog naarmate we je smaak beter kennen; met weinig oordelen telt vooral kwaliteit.
 * Tips gaan alleen over wat hierdoor komt, zodat je niet alles krijgt wat er nieuw is.
 */
const fitsTaste = (profile, strict = false) => (c) => c.followUp ? true
  : c.score >= tasteThreshold(profile.conf ?? 0, strict) && ((profile.conf ?? 0) < 0.25 || c.gScore >= -0.1);
const isFresh = (c) => c.tags.has('fresh') && c.available;
const isCinema = (c) => !!c.cinema;
/** Draait de komende week (voorstellingen met tijd, of dagen waarop hij draait). */
export const nowPlaying = (c) => isCinema(c) && (nextShows(c.cinema, { limit: 1 }).length > 0 || c.cinema.some((x) => (x.days || []).some((d) => d > ymd(Date.now())))); // vandaag telt alleen met een voorstelling die nog moet komen

/** De feed voor de website: nieuw op je diensten en in de bioscoop, op je smaak. Geeft { sections, profile }. */
export async function feed(user, { type = 'all', recent = false } = {}) {
  const { items, profile, selected, freshSource } = await pool(user);
  const list = byType(items, type).filter((c) => !recent || c.recent);
  const fits = fitsTaste(profile);
  const used = new Set();
  const sections = [];
  const push = (id, title, subtitle, picked, min = 1) => { if (picked.length >= min) sections.push({ key: id, title, subtitle, items: picked.map(withWhen) }); };

  push('watchlist', 'Van je watchlist, nu te zien', 'Stond al op je lijst en staat op een van je diensten of draait in de bios.',
    pick(list.filter((c) => c.onList && (c.services.length || nowPlaying(c))), 12, used, { perGenre: 12, perSeed: 12 }));
  const fresh = list.filter((c) => isFresh(c) && !c.onList && fits(c));
  push('fresh', selected.length ? 'Nieuw op je diensten' : 'Nieuw op streamingdiensten',
    `De afgelopen ${FRESH_DAYS} dagen erbij gekomen${freshSource === 'tmdb' ? ' (JustWatch was niet bereikbaar: dit zijn nieuwe releases)' : ''}, alleen wat bij je smaak past.`,
    pick(fresh, 18, used, { perGenre: 9, perSeed: 4 }));
  const cinema = list.filter((c) => nowPlaying(c) && !c.onList && fits(c));
  push('cinema', 'In de bioscoop', 'Nu bij Pathé, Vue en LUX, op je smaak.', pick(cinema, 14, used, { perGenre: 7, perSeed: 4 }));
  const soon = list.filter((c) => isCinema(c) && c.soon && !nowPlaying(c) && fits(c));
  push('soon', 'Binnenkort in de bioscoop', null, pick(soon, 10, used, { perGenre: 5, perSeed: 4 }));
  return { sections, profile };
}

/**
 * Platte lijst met tips (voor /tips in Telegram en voor de chat).
 * recent: alleen wat zelf ook nieuw is (afgelopen jaar uitgebracht of uitgezonden), niet een oude film die net op een dienst kwam.
 * kind: 'all' (nieuw + bioscoop, standaard) | 'new' | 'cinema' | 'catalog' (ouder werk op je diensten) | 'must_see' (ook buiten je diensten).
 */
export async function recommend(user, { type = 'all', limit = 12, kind = 'all', mustSee = false, recent = false } = {}) {
  const { items, profile } = await pool(user);
  if (mustSee) kind = 'must_see';
  const list = byType(items, type).filter((c) => !c.onList && (!recent || c.recent));
  const fits = fitsTaste(profile);
  const pools = {
    all: list.filter((c) => (isFresh(c) || nowPlaying(c)) && fits(c)),
    new: list.filter((c) => isFresh(c) && fits(c)),
    cinema: list.filter((c) => nowPlaying(c) && fits(c)),
    catalog: list.filter((c) => c.available && !c.tags.has('fresh') && !c.cinema),
    must_see: list.filter((c) => (c.rating || 0) >= 7.8 && (c.votes || 0) >= 1500 && c.gScore > -0.15),
  };
  const results = pick(pools[kind] || pools.all, limit, null, { perGenre: Math.ceil(limit / 2) + (kind === 'must_see' ? 1 : 0) });
  return { results: await withOverviews(results.map(withWhen)), profile };
}

// Per stemming: welke genres passen (met gewicht) en welke er juist niet bij horen. "bios" kiest uit wat er draait.
export const MOODS = {
  licht: { label: '😄 Licht', fit: { 35: 1, 10751: 1, 16: 0.7, 10402: 0.7, 10749: 0.5 }, avoid: [27, 53, 80, 10752] },
  spannend: { label: '😰 Spannend', fit: { 53: 1, 9648: 1, 27: 1, 80: 0.5 }, avoid: [10751, 16] },
  meeslepend: { label: '🥹 Meeslepend', fit: { 18: 1, 10749: 1, 36: 0.7, 10752: 0.7 }, avoid: [27] },
  episch: { label: '🚀 Avontuur', fit: { 12: 1, 878: 1, 14: 1, 28: 0.7 }, avoid: [] },
  slim: { label: '🧠 Aan het denken', fit: { 99: 1, 9648: 0.8, 36: 0.8, 878: 0.6 }, avoid: [] },
  verras: { label: '🎲 Verras me', fit: null, avoid: [] },
  vers: { label: '🆕 Gloednieuw', fit: null, avoid: [], recentOnly: true },
  bios: { label: '🎟 Naar de bios', fit: null, avoid: [], cinema: true },
};
/** Stemmingen uit tekst ("spannend,vers") of een lijst; onbekende vallen weg, niets gekozen = verras. */
export function parseMoods(mood) {
  const keys = [...new Set((Array.isArray(mood) ? mood : String(mood || '').split(',')).map((k) => String(k).trim()).filter((k) => MOODS[k]))];
  return keys.length ? keys : ['verras'];
}
/**
 * Meerdere stemmingen samen. Genre-stemmingen tellen als "of" (licht óf spannend mag); per genre telt de beste.
 * Vermijden alleen wat elke gekozen genre-stemming vermijdt en geen enkele zoekt. Gloednieuw en bios zijn filters ("en").
 */
function combineMoods(keys) {
  const ms = keys.map((k) => MOODS[k]);
  const genre = ms.filter((m) => m.fit);
  const fit = genre.length ? genre.reduce((all, m) => { for (const [g, w] of Object.entries(m.fit)) all[g] = Math.max(all[g] || 0, w); return all; }, {}) : null;
  const avoid = genre.length ? genre[0].avoid.filter((g) => genre.every((m) => m.avoid.includes(g)) && !fit[g]) : [];
  return { fit, avoid, cinema: ms.some((m) => m.cinema), recentOnly: ms.some((m) => m.recentOnly), surprise: !genre.length };
}
export const moodLabel = (keys) => parseMoods(keys).map((k) => MOODS[k].label).join(' + ');
/**
 * Vanavond-keuze: drie titels die nieuw zijn op je diensten (of op je watchlist staan), afgestemd op waar je zin in hebt.
 * mood: één stemming, meerdere als lijst of "spannend,vers". Met "bios": wat vandaag (of anders eerstdaags) draait.
 * maxRuntime in minuten (alleen films); exclude: ["movie:1", …] om andere te krijgen.
 */
export async function tonight(user, { mood = 'verras', type = 'all', maxRuntime = null, exclude = [], count = 3, recent = false } = {}) {
  const { items, profile } = await pool(user);
  const moods = parseMoods(mood);
  const m = combineMoods(moods);
  const skip = new Set(exclude);
  const fitsMe = fitsTaste(profile);
  const fit = (c) => (m.fit && c.genres.length ? c.genres.reduce((s, g) => s + (m.fit[g] || 0), 0) / c.genres.length : 0);
  const today = ymd(Date.now());
  const source = m.cinema
    ? items.filter((c) => nowPlaying(c) && fitsMe(c))
    : byType(items, type).filter((c) => c.available && ((isFresh(c) && fitsMe(c)) || (c.onList && !m.recentOnly)));
  const recentOnly = recent || m.recentOnly;
  const fits = source.filter((c) => !skip.has(key(c)) && (!recentOnly || c.recent)
    && !(maxRuntime && c.type === 'movie' && (!c.runtime || c.runtime > maxRuntime))
    && !(m.fit && fit(c) < 0.3) && !c.genres.some((g) => m.avoid.includes(g)));
  const rank = (c) => c.score + 2.2 * fit(c) + (c.onList ? 0.5 : 0) + (m.cinema && nextShows(c.cinema, { limit: 1, day: today }).length ? 0.8 : 0);
  const results = pick(fits.sort((a, b) => rank(b) - rank(a)), count, null, { perGenre: Math.max(1, count - 1), perSeed: 1 })
    .map((c) => ({ ...withWhen(c), reason: c.onList ? `Staat al op je watchlist · ${c.reason.replace(/^./, (x) => x.toLowerCase())}` : c.reason,
      ...(m.cinema ? { shows: nextShows(c.cinema, { limit: 4, day: nextShows(c.cinema, { limit: 1, day: today }).length ? today : null }) } : {}) }));
  return { results: await withOverviews(results), profile, mood: moods.join(','), moods };
}

/**
 * Wat de bot uit zichzelf meldt: nieuw op je diensten of in de bioscoop, sterk passend bij je smaak en nog niet eerder gemeld.
 * Geeft hooguit `limit` titels, beste eerst.
 */
export async function digest(user, { limit = 3 } = {}) {
  const { items, profile } = await pool(user);
  const done = new Set(db.getTipped(user.id).map(key));
  const strict = fitsTaste(profile, true);
  const ok = items.filter((c) => !c.onList && !done.has(key(c)) && (isFresh(c) || nowPlaying(c)) && strict(c));
  return { results: await withOverviews(pick(ok, limit, null, { perGenre: 2, perSeed: 1 }).map(withWhen)), profile };
}
/** Eén tip op verzoek (/tip): de beste nieuwe titel of bioscoopfilm die nog niet eerder is getipt. */
export async function nextTip(user) {
  const { items, profile } = await pool(user);
  const done = new Set(db.getTipped(user.id).map(key));
  const fits = fitsTaste(profile);
  const c = items.find((x) => !x.onList && !done.has(key(x)) && (isFresh(x) || nowPlaying(x)) && fits(x)) || null;
  return c && withWhen(c);
}

/** Bekende titels om je smaak mee af te stemmen (wat je al gezien of verborgen hebt valt weg). */
export async function calibrate(user) {
  const jobs = ['movie', 'tv'].flatMap((t) => [1, 2, 3, 4].map((page) => [t, page]));
  const pages = await mapPool(jobs, 6, ([t, page]) => discover(t, { sort_by: 'vote_count.desc', page: String(page) }));
  const lists = { movie: [], tv: [] };
  pages.forEach((d, i) => lists[jobs[i][0]].push(...(d?.results || []).map((x) => normalize(x, jobs[i][0]))));
  const known = new Set([...db.getArchive(user.id), ...db.getHidden(user.id)].map(key));
  const out = [];
  for (let i = 0; i < Math.max(lists.movie.length, lists.tv.length); i++) for (const t of ['movie', 'tv']) if (lists[t][i]) out.push(lists[t][i]);
  return out.filter((m) => !known.has(key(m))).slice(0, 80);
}

// --- samen: een groep vrienden ---
/** Diensten van iedereen bij elkaar: heeft één van jullie hem, dan kunnen jullie daar kijken. */
export const groupServices = (users) => { const have = new Set(users.flatMap((u) => db.getServices(u))); return SERVICES.map((s) => s.key).filter((k) => have.has(k)); };

/** Watchlists van iedereen samen: per titel wie hem wil zien en wie hem al zag; wat de meesten willen eerst. */
export function groupWatchlist(users) {
  const out = new Map();
  for (const u of users) for (const m of db.getWatchlist(u.id)) {
    const x = out.get(key(m)) || out.set(key(m), { ...m, wants: [], seen: [] }).get(key(m));
    x.wants.push(u.id);
    x.added_at = Math.max(x.added_at, m.added_at);
  }
  for (const u of users) for (const r of db.getArchive(u.id)) out.get(key(r))?.seen.push(u.id);
  return [...out.values()].sort((a, b) => a.seen.length - b.seen.length || b.wants.length - a.wants.length || b.added_at - a.added_at);
}

/**
 * Titels gescoord voor iedereen tegelijk. Alleen wat niemand zag of verborg blijft over. De score is het gemiddelde met extra gewicht
 * voor wie er het minst mee heeft: liever drie keer "leuk" dan één keer "geweldig" en twee keer zuchten.
 */
async function groupPool(users) {
  const services = groupServices(users);
  const extra = [...new Map(users.flatMap((u) => db.getWatchlist(u.id)).map(({ type, id, title, year, poster, rating }) => [`${type}:${id}`, { type, id, title, year, poster, rating }])).values()]
    .sort((a, b) => a.id - b.id);
  const pools = [];
  for (const u of users) pools.push(await pool(u, { services, extra })); // na elkaar: de details van de titels komen dan uit de cache van de vorige
  const rest = pools.slice(1).map((p) => new Map(p.items.map((c) => [key(c), c])));
  const items = [];
  for (const first of pools[0]?.items || []) {
    const each = [first, ...rest.map((m) => m.get(key(first)))];
    if (each.some((c) => !c)) continue;                                               // iemand zag hem al of wil hem niet
    if (each.some((c) => c.followUp) && !each.every((c) => c.followUp)) continue;     // seizoen 5 is niets voor wie seizoen 1 nog moet zien
    const by = each.map((c, i) => {
      const raw = c.score - tasteThreshold(pools[i].profile.conf ?? 0), above = c.skipped ? Math.min(raw, -0.25) : raw; // weggeveegd: hooguit 😐
      return { user: users[i].id, name: db.nameOf(users[i]), wants: c.onList, above, level: above >= 0.7 ? 'top' : above >= 0 ? 'ok' : above >= -0.5 ? 'mwah' : 'nee' };
    });
    const above = by.map((x) => x.above), wants = by.filter((x) => x.wants).length;
    const best = by.map((x, i) => [x.above + (each[i].personal ? 1 : 0), i]).sort((a, b) => b[0] - a[0])[0][1];
    items.push({ ...first, tags: new Set(each.flatMap((c) => [...c.tags])), onList: wants > 0, by, wants,
      score: 0.65 * above.reduce((s, x) => s + x, 0) / above.length + 0.35 * Math.min(...above) + 0.6 * (wants / users.length),
      gScore: Math.min(...each.map((c) => c.gScore)), seed: each[best].seed, forUser: each[best].personal ? by[best].name : null, reason: each[best].reason });
  }
  items.sort((a, b) => b.score - a.score);
  return { items, services };
}
/** Goed genoeg om samen te kijken: voor niemand een straf, en gemiddeld boven ieders lat (of iemand zette hem zelf op de lijst). */
const fitsGroup = (c) => c.by.every((x) => x.level !== 'nee') && (c.wants > 0 || c.by.reduce((s, x) => s + x.above, 0) >= 0);
/** "Omdat je Heat geweldig vond" → "Bors vond Heat geweldig". */
const reasonFor = (reason, name) => reason.replace(/^Omdat je (.+) (geweldig|leuk) vond$/, (_, t, v) => `${name} vond ${t} ${v}`).replace(/^Omdat je (.+) zag$/, (_, t) => `${name} zag ${t}`)
  .replace(/^Past bij je smaak: /, () => `Past bij ${name}: `).replace(/ (die|van wie) je /, (_, w) => ` ${w} ${name} `);
const groupCard = ({ forUser, by, wants, ...c }) => ({ ...withWhen(c), reason: forUser && by.length > 1 ? reasonFor(c.reason, forUser) : c.reason,
  by: by.map(({ above, ...x }) => x) });

/**
 * Tips voor een groep. kind: 'home' (vanavond op de bank: nieuw, van iemands watchlist, aangevuld met ouder werk dat bij iedereen past),
 * 'all' (nieuw + bioscoop), 'new', 'cinema'. Stemmingen werken als bij `tonight`; bios en gloednieuw zijn filters.
 */
export async function groupPicks(users, { kind = 'home', mood = 'verras', type = 'all', maxRuntime = null, exclude = [], count = 4, recent = false } = {}) {
  if (!users.length) return { results: [], services: [] };
  const { items, services } = await groupPool(users);
  const m = combineMoods(parseMoods(mood));
  if (m.cinema) kind = 'cinema';
  const recentOnly = recent || m.recentOnly, skip = new Set(exclude), today = ymd(Date.now());
  const fit = (c) => (m.fit && c.genres.length ? c.genres.reduce((s, g) => s + (m.fit[g] || 0), 0) / c.genres.length : 0);
  const ok = (kind === 'cinema' ? items : byType(items, type)).filter((c) => !skip.has(key(c)) && fitsGroup(c) && (!recentOnly || c.recent)
    && !(maxRuntime && c.type === 'movie' && (!c.runtime || c.runtime > maxRuntime)) && !(m.fit && fit(c) < 0.3) && !c.genres.some((g) => m.avoid.includes(g)));
  const rank = (c) => c.score + 2.2 * fit(c) + (kind === 'cinema' && nextShows(c.cinema, { limit: 1, day: today }).length ? 0.5 : 0);
  const sorted = [...ok].sort((a, b) => rank(b) - rank(a));
  const at = { home: (c) => c.available && (isFresh(c) || c.wants > 0), all: (c) => isFresh(c) || nowPlaying(c) || (c.wants > 0 && c.available), new: isFresh, cinema: nowPlaying }[kind];
  const used = new Set(), limits = { perGenre: Math.max(2, count - 1), perSeed: 2 };
  const results = pick(sorted.filter(at), count, used, limits);
  // Drie mensen die veel gezien hebben houden weinig nieuws over: vul dan aan met ouder werk op jullie diensten.
  if (kind === 'home' && results.length < count) results.push(...pick(sorted.filter((c) => c.available), count - results.length, used, limits));
  return { results: await withOverviews(results.map(groupCard)), services };
}
/** Wat de bot uit zichzelf aan de groep meldt: nieuw, voor iedereen boven de lat en nog niet eerder gemeld. */
export async function groupDigest(users, tipped, { limit = 3 } = {}) {
  const { items } = await groupPool(users);
  const done = new Set(tipped.map(key));
  const ok = items.filter((c) => !done.has(key(c)) && (isFresh(c) || nowPlaying(c)) && c.by.every((x) => x.above >= 0) && c.by.some((x) => x.level === 'top'));
  return pick(ok, limit, null, { perGenre: 2, perSeed: 1 }).map(groupCard);
}
/** Een zelfgekozen titel als kaart voor de groep (voor een eigen stemming). */
export async function groupTitle(users, type, id) {
  const f = await full(type, id), m = normalize(f, type);
  const hit = type === 'movie' ? (await cinemaProgramme().catch(() => []))?.find((x) => x.id === id) : null;
  return { ...m, overview: m.overview, runtime: runtimeOf(f), services: servicesFor(f, groupServices(users)), cinema: hit?.cinemas || null, when: hit ? whenLine({ cinema: hit.cinemas, soon: hit.soon }) : null, reason: '', by: [] };
}
/** Waar zijn jullie het over eens, en waarover niet? Alleen titels die minstens twee van jullie beoordeelden. */
export function groupTaste(users) {
  const all = new Map();
  for (const u of users) for (const r of db.getRatings(u.id)) (all.get(key(r)) || all.set(key(r), { type: r.type, id: r.id, title: r.title, year: r.year, poster: r.poster, votes: [] }).get(key(r))).votes.push({ user: u.id, name: db.nameOf(u), score: r.score });
  const shared = [...all.values()].filter((x) => x.votes.length >= 2);
  const sum = (x) => x.votes.reduce((s, v) => s + v.score, 0), low = (x) => Math.min(...x.votes.map((v) => v.score)), high = (x) => Math.max(...x.votes.map((v) => v.score));
  const pairs = users.flatMap((a, i) => users.slice(i + 1).map((b) => {
    const both = shared.map((x) => [x.votes.find((v) => v.user === a.id), x.votes.find((v) => v.user === b.id)]).filter(([x, y]) => x && y);
    return { names: [db.nameOf(a), db.nameOf(b)], count: both.length, match: both.length ? Math.round(100 * (1 - both.reduce((s, [x, y]) => s + Math.abs(x.score - y.score), 0) / (3 * both.length))) : null };
  }));
  return { shared: shared.length, pairs, loved: shared.filter((x) => low(x) >= 1).sort((a, b) => sum(b) - sum(a) || b.votes.length - a.votes.length).slice(0, 8),
    split: shared.filter((x) => high(x) - low(x) >= 2).sort((a, b) => (high(b) - low(b)) - (high(a) - low(a))).slice(0, 5) };
}
/** Het smaakprofiel zelf (voor upcoming.js), uit dezelfde bewaarde pool als de tips. */
export const tasteOf = async (user) => { const { taste, names, profile } = await pool(user); return { p: taste, names, profile }; };
