// Alles over één titel voor het infoscherm op de website, en de links (trailer, IMDb) voor Telegram.
import * as db from './db.js';
import { titleDetails, normalize, runtimeOf, dutchRelease, isComing, englishOverview } from './tmdb.js';
import { SERVICES, servicesFor } from './services.js';
import { cinemaProgramme } from './cinema.js';
import { nextShows } from './recommend.js';
import { comingLine } from './upcoming.js';

/** De beste trailer op YouTube: trailer vóór teaser, Nederlands vóór Engels, officieel vóór de rest. */
function trailerOf(f) {
  const points = (v) => (v.type === 'Trailer' ? 8 : v.type === 'Teaser' ? 4 : 0) + (v.iso_639_1 === 'nl' ? 2 : 0) + (v.official ? 1 : 0);
  const best = (f.videos?.results || []).filter((v) => v.site === 'YouTube' && /^[\w-]{5,20}$/.test(v.key) && points(v) >= 4).sort((a, b) => points(b) - points(a))[0];
  return best ? { key: best.key, name: best.name || 'Trailer' } : null;
}
const imdbOf = (f) => { const id = f.imdb_id || f.external_ids?.imdb_id; return /^tt\d+$/.test(id || '') ? `https://www.imdb.com/title/${id}/` : null; };
const names = (list) => [...new Set((list || []).map((p) => p.name))];

export async function titleInfo(user, type, id) {
  const [f, programme] = await Promise.all([titleDetails(type, id), type === 'movie' ? Promise.race([cinemaProgramme().catch(() => []), new Promise((r) => setTimeout(r, 1500, []))]) : []]);
  const own = db.getServices(user), mine = servicesFor(f, own), crew = f.credits?.crew || [];
  const dutch = dutchRelease(f), released = dutch || f.release_date || f.first_air_date || null, coming = isComing(type, released);
  const overview = f.overview || await englishOverview(type, id).catch(() => '');
  const cinema = programme?.find((x) => x.id === id)?.cinemas;
  return { ...normalize(f, type), overview, released, coming, when: coming ? comingLine(f.release_date, dutch) : null, backdrop: f.backdrop_path || null, original: f.original_title || f.original_name || null, tagline: f.tagline || '', genres: (f.genres || []).map((g) => g.name), runtime: runtimeOf(f),
    seasons: f.number_of_seasons || null, makers: (type === 'tv' ? names(f.created_by) : names(crew.filter((c) => c.job === 'Director'))).slice(0, 3), writers: type === 'movie' ? names(crew.filter((c) => ['Screenplay', 'Writer', 'Story', 'Novel', 'Book', 'Author'].includes(c.job))).slice(0, 3) : [],
    cast: (f.credits?.cast || []).slice(0, 12).map((c) => ({ name: c.name, role: c.character || '', photo: c.profile_path || null })), trailer: trailerOf(f), imdb: imdbOf(f),
    themes: (f.keywords?.keywords || f.keywords?.results || []).map((k) => k.name).slice(0, 15), partOf: f.belongs_to_collection?.name || null, countries: (f.production_countries || []).map((c) => c.name),
    services: mine, others: servicesFor(f, SERVICES.map((s) => s.key)).filter((k) => !mine.includes(k)), shows: cinema ? nextShows(cinema, { limit: 6 }) : [] };
}
/** Voegt trailer en IMDb-link toe aan titels voor Telegram. Lukt dat niet snel genoeg, dan blijven ze zoals ze zijn. */
export const withLinks = (list) => Promise.all(list.map(async (m) => {
  const f = await Promise.race([titleDetails(m.type, m.id).catch(() => null), new Promise((r) => setTimeout(r, 4000, null))]);
  return f ? { ...m, imdb: imdbOf(f), trailer: trailerOf(f)?.key || null } : m;
}));
