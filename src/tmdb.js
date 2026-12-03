import { TMDB_BASE, TMDB_KEY } from './config.js';
import { cacheGet, cacheSet } from './db.js';

const HOUR = 36e5;
const inflight = new Map(); // voorkomt dubbele gelijktijdige requests voor dezelfde key

/** GET naar TMDb met SQLite-cache: vers → cache, anders ophalen; bij storing terugvallen op oude cache. */
async function tmdb(path, params, ttl) {
  const qs = new URLSearchParams({ language: 'nl-NL', ...params });
  qs.sort();
  const key = `${path}?${qs}`;
  const hit = cacheGet(key);
  if (hit && hit.expires_at > Date.now()) return JSON.parse(hit.json);
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      if (!TMDB_KEY) throw new Error('TMDb-key ontbreekt (zet TMDB_API_KEY in .env.local)');
      const bearer = TMDB_KEY.startsWith('eyJ'); // v4-token is een JWT, v3-key gaat als query-param
      if (!bearer) qs.set('api_key', TMDB_KEY);
      const res = await fetch(`${TMDB_BASE}${path}?${qs}`, {
        headers: bearer ? { authorization: `Bearer ${TMDB_KEY}` } : {},
        signal: AbortSignal.timeout(8000),
      });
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
});
const list = (data) => (data.results || []).filter((r) => r.media_type === 'movie' || r.media_type === 'tv').map((r) => normalize(r));

export const search = async (query) =>
  list(await tmdb('/search/multi', { query: query.trim().toLowerCase().replace(/\s+/g, ' '), include_adult: 'false' }, 6 * HOUR));
export const trending = async () => list(await tmdb('/trending/all/week', {}, 3 * HOUR));
export const details = async (type, id) => normalize(await tmdb(`/${type}/${id}`, {}, 7 * 24 * HOUR), type);

/** Details inclusief trefwoorden, vergelijkbare titels en streamingaanbod (ruwe TMDb-vorm). */
export const full = (type, id) => tmdb(`/${type}/${id}`, { append_to_response: 'keywords,recommendations,watch/providers' }, 48 * HOUR);
export const discover = (type, params) => tmdb(`/discover/${type}`, params, 12 * HOUR);
/** Genre-id → naam, voor films en series samen. */
export async function genreNames() {
  const lists = await Promise.all(['tv', 'movie'].map((t) => tmdb(`/genre/${t}/list`, {}, 7 * 24 * HOUR)));
  return Object.fromEntries(lists.flatMap((l) => (l.genres || []).map((g) => [g.id, g.name])));
}
