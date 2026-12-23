import { TMDB_BASE, TMDB_KEY } from './config.js';
import { cacheGet, cacheSet } from './db.js';

const HOUR = 36e5;
const inflight = new Map(); // voorkomt dubbele gelijktijdige requests voor dezelfde key

/**
 * GET naar TMDb met SQLite-cache: vers → cache, anders ophalen; bij storing terugvallen op oude cache.
 * `stale: true` neemt ook verlopen cache voor lief (voor het smaakprofiel: genres en makers van een film veranderen niet).
 */
async function tmdb(path, params, ttl, { stale = false } = {}) {
  const qs = new URLSearchParams({ language: 'nl-NL', ...params });
  qs.sort();
  const key = `${path}?${qs}`;
  const hit = cacheGet(key);
  if (hit && (stale || hit.expires_at > Date.now())) return JSON.parse(hit.json);
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      if (!TMDB_KEY) throw new Error('TMDb-key ontbreekt (zet TMDB_API_KEY in .env.local)');
      const bearer = TMDB_KEY.startsWith('eyJ'); // v4-token is een JWT, v3-key gaat als query-param
      if (!bearer) qs.set('api_key', TMDB_KEY);
      let res;
      for (let attempt = 0; ; attempt++) {
        res = await fetch(`${TMDB_BASE}${path}?${qs}`, {
          headers: bearer ? { authorization: `Bearer ${TMDB_KEY}` } : {},
          signal: AbortSignal.timeout(8000),
        });
        if (res.status !== 429 || attempt >= 2) break; // even te veel tegelijk gevraagd: kort wachten en opnieuw
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
      if (!res.ok) throw new Error(`TMDb gaf status ${res.status}`);
      const data = await res.json();
      cacheSet(key, JSON.stringify(data), ttl);
      return data;
    } catch (err) {
      if (hit) return JSON.parse(hit.json);
      throw err;
    } finally { inflight.delete(key); }
  })();
  inflight.set(key, job);
  return job;
}

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
/** Een film zonder datum, of met een datum in de toekomst, is nog niet uit. */
export const isComing = (type, date) => type === 'movie' && (!date || date > today());
/** Eerste Nederlandse releasedatum (JJJJ-MM-DD) uit release_dates, zonder festivalpremières; null als die nog niet bekend is. */
export const dutchRelease = (f) => (f?.release_dates?.results || []).find((x) => x.iso_3166_1 === 'NL')?.release_dates?.filter((x) => x.type >= 2).map((x) => x.release_date.slice(0, 10)).sort()[0] || null;

export const normalize = (r, type = r.media_type) => ({
  type,
  id: r.id,
  title: r.title || r.name || 'Onbekend',
  year: (r.release_date || r.first_air_date || '').slice(0, 4) || null,
  poster: r.poster_path || null,
  rating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : null,
  overview: r.overview || '',
  genres: r.genre_ids || (r.genres || []).map((g) => g.id),
  votes: r.vote_count ?? null,
  released: r.release_date || r.first_air_date || null,
  coming: isComing(type, r.release_date),
});
const list = (data) => (data.results || []).filter((r) => r.media_type === 'movie' || r.media_type === 'tv').map((r) => normalize(r));
const cleanQuery = (query) => query.trim().toLowerCase().replace(/\s+/g, ' ');

/** Ruwe zoekresultaten (films en series), voor het herkennen van titels uit een geplakte lijst. */
export const searchRaw = async (query) =>
  ((await tmdb('/search/multi', { query: cleanQuery(query), include_adult: 'false' }, 6 * HOUR)).results || [])
    .filter((r) => r.media_type === 'movie' || r.media_type === 'tv');
export const search = async (query) => (await searchRaw(query)).map((r) => normalize(r));
export const trending = async () => list(await tmdb('/trending/all/week', {}, 3 * HOUR));
export const details = async (type, id) => normalize(await tmdb(`/${type}/${id}`, {}, 7 * 24 * HOUR), type);

/** Details inclusief trefwoorden, makers, vergelijkbare titels en streamingaanbod (ruwe TMDb-vorm). */
export const full = (type, id, opts) =>
  tmdb(`/${type}/${id}`, { append_to_response: 'credits,keywords,recommendations,watch/providers' }, 72 * HOUR, opts);
/** Voor het infoscherm: ook trailers en het IMDb-nummer (los van `full`, dat voor honderden titels tegelijk wordt opgehaald). */
export const titleDetails = (type, id) => tmdb(`/${type}/${id}`, { append_to_response: `credits,keywords,videos,external_ids,watch/providers${type === 'movie' ? ',release_dates' : ''}`, include_video_language: 'nl,en' }, 72 * HOUR);
/** Voor films die nog moeten komen: hun gegevens veranderen nog, dus elke dag vers. */
export const comingDetails = (id) => tmdb(`/movie/${id}`, { append_to_response: 'credits,keywords,release_dates' }, 24 * HOUR);
/** Engelse beschrijving, voor titels die nog geen Nederlandse hebben. */
export const englishOverview = async (type, id) => (await tmdb(`/${type}/${id}`, { language: 'en-US' }, 72 * HOUR)).overview || '';
/** Vult lege beschrijvingen aan met de Engelse. Lukt dat niet, dan blijft de titel zoals hij was. */
export const withOverviews = (list) => Promise.all(list.map(async (m) => (m.overview ? m : { ...m, overview: await englishOverview(m.type, m.id).catch(() => '') })));
export const collection = (id) => tmdb(`/collection/${id}`, {}, 7 * 24 * HOUR);
export const discover = (type, params) => tmdb(`/discover/${type}`, params, 12 * HOUR);
/** Genre-id → naam, voor films en series samen. */
export async function genreNames() {
  const lists = await Promise.all(['tv', 'movie'].map((t) => tmdb(`/genre/${t}/list`, {}, 7 * 24 * HOUR)));
  return Object.fromEntries(lists.flatMap((l) => (l.genres || []).map((g) => [g.id, g.name])));
}

/** Speelduur in minuten (film) of van een aflevering (serie), als TMDb die kent. */
export const runtimeOf = (f) => f?.runtime || f?.episode_run_time?.[0] || f?.last_episode_to_air?.runtime || null;
/** Regisseurs (film) of bedenkers (serie) en de belangrijkste acteurs van een titel in ruwe TMDb-vorm. */
export function peopleOf(f) {
  const makers = [...(f?.credits?.crew || []).filter((c) => c.job === 'Director'), ...(f?.created_by || [])]
    .slice(0, 3).map((p) => ({ id: p.id, name: p.name, role: 'maker' }));
  const cast = (f?.credits?.cast || []).slice(0, 4).map((p) => ({ id: p.id, name: p.name, role: 'cast' }));
  return [...makers, ...cast];
}

/** Films zoeken (zonder series), optioneel met jaar. Voor het herkennen van bioscoopfilms. */
export const searchMovies = async (query, year = null) =>
  ((await tmdb('/search/movie', { query: cleanQuery(query), include_adult: 'false', ...(year ? { year: String(year) } : {}) }, 24 * HOUR)).results || []);
