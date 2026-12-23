// Films die nog in de bioscoop moeten komen, tot anderhalf jaar vooruit. Bewust los van de gewone tips: die gaan over wat je nu kunt zien.
// 1. Kandidaten: aangekondigd in Nederland, wereldwijd verwacht, nieuw werk van je makers en acteurs, en vervolgen op wat je goed vond.
// 2. Score op smaak (genres, thema's, mensen); er zijn nog geen cijfers, dus hoe goed hij wordt telt niet mee.
// 3. Wat op een watchlist staat wordt dagelijks bijgewerkt (poster, datum) en gemeld zodra hij echt te zien is.
import * as db from './db.js';
import { discover, collection, comingDetails, titleDetails, englishOverview, normalize, peopleOf, runtimeOf, isComing, dutchRelease, full } from './tmdb.js';
import { tasteOf, canon, keywordsOf, mapPool, nowPlaying, nextShows } from './recommend.js';
import { clamp } from './rank.js';
import { servicesFor } from './services.js';
import { cinemaProgramme } from './cinema.js';

const AHEAD_DAYS = 540;
const day = (plus) => new Date(Date.now() + plus * 864e5).toISOString().slice(0, 10);
const fmt = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', ...(d.slice(0, 4) === day(0).slice(0, 4) ? {} : { year: 'numeric' }), timeZone: 'Europe/Amsterdam' });
/** "Vanaf 18 dec in de bios", of eerlijk zeggen dat de Nederlandse datum er nog niet is. */
export function comingLine(date, dutch) {
  if (dutch) return `Vanaf ${fmt(dutch)} in de bios`;
  if (!date) return 'Datum nog niet bekend';
  return /-12-31$|-01-01$/.test(date) ? `Verwacht in ${date.slice(0, 4)}` : `Verwacht rond ${fmt(date)}, Nederlandse datum nog niet bekend`; // 31 december is bij TMDb meestal "ergens dat jaar"
}
/** Eén film uit TMDb → kaart met wanneer hij komt. */
function comingCard(f) {
  const m = normalize(f, 'movie'), dutch = dutchRelease(f), released = dutch || m.released;
  return { ...m, rating: null, released, coming: isComing('movie', released), when: comingLine(m.released, dutch), runtime: runtimeOf(f), services: [] };
}

async function candidates(tastes) {
  const jobs = [];
  for (const page of ['1', '2', '3']) jobs.push({ region: 'NL', with_release_type: '2|3', 'release_date.gte': day(1), 'release_date.lte': day(AHEAD_DAYS), sort_by: 'popularity.desc', page });
  for (const page of ['1', '2']) jobs.push({ 'primary_release_date.gte': day(14), 'primary_release_date.lte': day(AHEAD_DAYS), sort_by: 'popularity.desc', page });
  const people = [...new Set(tastes.flatMap(({ p }) => p.top('p', { min: 0.18, minN: 2, limit: 6 }).map((x) => x.id)))].slice(0, 12);
  for (const id of people) jobs.push({ 'primary_release_date.gte': day(1), with_people: String(id), sort_by: 'popularity.desc' });
  const colls = [...new Set(tastes.flatMap(({ p }) => p.seeds.filter((x) => x.r.score > 0).map((x) => x.f.belongs_to_collection?.id)).filter(Boolean))].slice(0, 25);
  const [pages, series] = await Promise.all([mapPool(jobs, 6, (q) => discover('movie', q)), mapPool(colls, 6, (id) => collection(id))]);
  const found = new Map(), add = (x, bonus) => { if (isComing('movie', x.release_date)) found.set(x.id, Math.max(found.get(x.id) || 0, bonus + Math.min(1, (x.popularity || 0) / 100))); };
  series.forEach((c) => (c?.parts || []).forEach((x) => add(x, 3)));                              // vervolg op iets goeds
  pages.forEach((d, i) => (d?.results || []).forEach((x) => add(x, jobs[i].with_people ? 2 : 0))); // nieuw werk van je mensen
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, 90).map(([id]) => id);
}
function scoreFor({ p, names }, f, hype) {
  const gs = canon((f.genres || []).map((g) => g.id)), aff = (g) => p.aff(`g:${g}`);
  const genre = gs.length ? gs.reduce((s, g) => s + aff(g), 0) / gs.length : 0;
  const theme = clamp(keywordsOf(f).reduce((s, k) => s + Math.min(0.5, p.aff(`k:${k.id}`)), 0) / 2);
  const people = peopleOf(f).map((x) => ({ ...x, a: p.aff(`p:${x.id}`), n: p.feat.get(`p:${x.id}`)?.n || 0 })).filter((x) => x.a > 0 && x.n >= 2).sort((a, b) => b.a - a.a);
  const seen = f.belongs_to_collection ? p.seeds.concat(p.antiSeeds).filter((x) => x.f.belongs_to_collection?.id === f.belongs_to_collection.id && x.r.score != null) : [];
  const best = seen.filter((x) => x.r.score > 0).sort((a, b) => b.r.score - a.r.score || String(b.f.release_date).localeCompare(String(a.f.release_date)))[0], bad = seen.some((x) => x.r.score < 0);
  const maker = people.find((x) => x.role === 'maker'), actor = people[0], liked = gs.filter((g) => aff(g) > 0.15).sort((a, b) => aff(b) - aff(a)).slice(0, 2).map((g) => names[g]).filter(Boolean);
  const score = genre + 0.9 * theme + 1.2 * clamp(people.slice(0, 3).reduce((s, x) => s + x.a, 0) * 1.4) + (bad ? -1 : best ? 0.45 * best.r.score : 0) + 0.3 * hype;
  const reason = bad ? null : best ? `Vervolg op ${best.r.title}, die je ${best.r.score === 2 ? 'geweldig' : 'leuk'} vond` : maker ? `Van ${maker.name}, van wie je meer goed vond` : actor ? `Met ${actor.name}, die je vaker goed vond` : liked.length ? `Past bij je smaak: ${liked.join(', ')}` : null;
  // Kennen we je smaak nog nauwelijks, dan mag ook waar iedereen naar uitkijkt.
  const fits = !bad && genre >= -0.1 && ((best || people.length) ? score >= 0.3 : p.conf < 0.25 ? hype >= 0.3 : score >= 0.35);
  return { score, fits, strong: !!(best || people.length) && score >= 0.6, reason: reason || 'Hier wordt veel naar uitgekeken' };
}

const LEVEL = (x) => (x.strong ? 'top' : x.fits ? 'ok' : x.score > -0.1 ? 'mwah' : 'nee');
/**
 * Verwachte films, beste eerst. Voor één persoon of een groep (dan met `by`: voor wie is dit iets).
 * Wat al op je eigen watchlist staat of weggeveegd is valt weg; in een groep telt een watchlist juist mee.
 */
export async function upcoming(users, { limit = 12, months = 18 } = {}) {
  const tastes = await Promise.all(users.map((u) => tasteOf(u)));
  const ids = await candidates(tastes);
  const solo = users.length === 1, until = day(Math.min(18, Math.max(1, months)) * 31);
  const drop = users.map((u) => new Set([...db.getArchive(u.id), ...db.getHidden(u.id).filter((x) => solo || x.kind === 'taste')].filter((x) => x.type === 'movie').map((x) => x.id)));
  const lists = users.map((u) => new Set(db.getWatchlist(u.id).filter((x) => x.type === 'movie').map((x) => x.id)));
  const keep = ids.filter((id) => !drop.some((s) => s.has(id)) && !(solo && lists[0].has(id)));
  const playing = new Set(((await cinemaProgramme().catch(() => [])) || []).filter((x) => nowPlaying({ cinema: x.cinemas })).map((x) => x.id));
  const fulls = await mapPool(keep.filter((id) => !playing.has(id)), 8, (id) => comingDetails(id));
  const out = [];
  for (const f of fulls) {
    if (!f || f.status === 'Canceled') continue;
    const m = comingCard(f);
    if (!m.coming || !m.released || m.released > until) continue; // zonder datum is het nog maar een plan: niet zelf tippen (op je watchlist mag het wel)
    const hype = clamp(Math.log10(1 + (f.popularity || 0)) / 2.5, 0, 1);
    const each = tastes.map((t) => scoreFor(t, f, hype)), wants = lists.filter((l) => l.has(m.id)).length;
    if (each.some((x) => LEVEL(x) === 'nee') || !(each.filter((x) => x.fits).length * 2 >= users.length || wants)) continue;
    const top = each.map((x, i) => [x.score, i]).sort((a, b) => b[0] - a[0])[0][1];
    out.push({ ...m, score: each.reduce((s, x) => s + x.score, 0) / each.length + 0.4 * wants, strong: each[0].strong, reason: solo ? each[0].reason : each[top].reason.replace(/^Past bij je smaak: /, `Past bij ${db.nameOf(users[top])}: `).replace(/ (die|van wie) je /, (_, w) => ` ${w} ${db.nameOf(users[top])} `),
      ...(solo ? {} : { by: each.map((x, i) => ({ user: users[i].id, name: db.nameOf(users[i]), level: LEVEL(x), wants: lists[i].has(m.id) })) }) });
  }
  const results = out.sort((a, b) => b.score - a.score).slice(0, Math.min(limit, 30));
  await mapPool(results.filter((m) => !m.overview), 4, async (m) => { m.overview = await englishOverview('movie', m.id); });
  return results.map(({ score, genres, votes, ...m }) => m);
}

/** Werkt watchlists bij: een film die ver vooruit op de lijst kwam krijgt zo later alsnog zijn poster, datum en cijfer. */
export async function refreshWatchlists() {
  const rows = db.staleWatchlist();
  await mapPool(rows, 4, async ({ type, id }) => {
    if (type === 'movie') { const f = await comingDetails(id), m = comingCard(f); db.updateWatchlist({ ...m, rating: normalize(f, 'movie').rating }); } else db.updateWatchlist(normalize(await titleDetails(type, id), type));
  });
  return rows.length;
}
/** Films waar iemand op wachtte en die nu te zien zijn: eerst in de bios, later op een dienst. Geeft [{ m, bit, where }]. */
export async function arrivals(user) {
  const rows = db.awaitedBy(user.id);
  if (!rows.length) return [];
  const programme = new Map(((await cinemaProgramme().catch(() => [])) || []).map((x) => [x.id, x])), own = db.getServices(user), out = [];
  for (const r of rows) {
    const hit = programme.get(r.id);
    if (!(r.announced & 1) && hit && nowPlaying({ cinema: hit.cinemas })) { out.push({ bit: 1, m: { ...r, cinema: hit.cinemas, shows: nextShows(hit.cinemas, { limit: 3 }), services: [] } }); continue; }
    const services = r.announced & 2 ? [] : servicesFor(await full('movie', r.id).catch(() => null), own);
    if (services.length) out.push({ bit: 3, m: { ...r, services } });
  }
  return out.slice(0, 3);
}
