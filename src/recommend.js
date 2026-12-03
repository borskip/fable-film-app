// Persoonlijke tips: smaakprofiel uit beoordelingen → kandidaten van TMDb → score → filter op eigen streamingdiensten.
import * as db from './db.js';
import { full, discover, genreNames, normalize } from './tmdb.js';
import { providerIds, servicesFor } from './services.js';

// TV-genres van TMDb wijken af van filmgenres; het profiel rekent in filmgenres.
const TV2MOVIE = { 10759: [28, 12], 10765: [878, 14], 10768: [10752] };
const MOVIE2TV = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768 };
const SHARED = new Set([16, 35, 80, 99, 18, 10751, 9648, 37]);
const canon = (ids) => [...new Set((ids || []).flatMap((g) => TV2MOVIE[g] || [g]))];
const WEIGHT = { 2: 2, 1: 1, [-1]: -1.5 };
const key = (m) => `${m.type}:${m.id}`;
const clamp = (x) => Math.max(-1, Math.min(1, x));
const bump = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
const keywordsOf = (f) => (f?.keywords?.keywords || f?.keywords?.results || []).map((k) => k.id);

async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]).catch(() => null); }
  }));
  return out;
}

async function tasteProfile(user) {
  const rated = db.getRatings(user.id).filter((r) => r.score !== 0);
  const sources = [...rated.filter((r) => r.score > 0).slice(0, 25), ...rated.filter((r) => r.score < 0).slice(0, 10)];
  const fulls = await mapPool(sources, 8, (r) => full(r.type, r.id));
  const genre = new Map(), keyword = new Map();
  sources.forEach((r, i) => {
    if (!fulls[i]) return;
    const w = WEIGHT[r.score];
    const gs = canon((fulls[i].genres || []).map((g) => g.id));
    for (const g of gs) bump(genre, g, w / Math.sqrt(gs.length));
    for (const k of keywordsOf(fulls[i])) bump(keyword, k, w > 0 ? w : w / 2);
  });
  const max = Math.max(0, ...[...genre.values()].map(Math.abs));
  if (max) for (const [g, v] of genre) genre.set(g, v / max);
  return { count: rated.length, sources, fulls, genre, keyword };
}

/** Geeft { results, profile } – results gesorteerd op hoe goed ze bij de smaak passen. */
export async function recommend(user, { type = 'all', limit = 24 } = {}) {
  const types = type === 'movie' || type === 'tv' ? [type] : ['movie', 'tv'];
  const [p, names] = await Promise.all([tasteProfile(user), genreNames().catch(() => ({}))]);
  const selected = db.getServices(user);
  const ids = providerIds(selected);
  const exclude = new Set([...db.getRatings(user.id), ...db.getWatchlist(user.id)].map(key));

  const cands = new Map();
  const add = (m, w, src) => {
    if (!types.includes(m.type) || exclude.has(key(m))) return;
    let c = cands.get(key(m));
    if (!c) cands.set(key(m), c = { m, rec: 0, src: null, srcW: 0 });
    c.rec += w;
    if (src && w > c.srcW) { c.src = src; c.srcW = w; }
  };
  // 1. "Lijkt op"-titels van wat je goed (of juist slecht) vond.
  p.sources.forEach((r, i) => (p.fulls[i]?.recommendations?.results || []).forEach((x, idx) =>
    add(normalize(x, r.type), (r.score > 0 ? r.score : -0.6) * (1 - idx / 30), r.score > 0 ? r : null)));
  // 2. Populair en goed beoordeeld op je eigen diensten, algemeen en binnen je favoriete genres.
  const top = [...p.genre].filter(([, v]) => v > 0.25).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g);
  const base = { sort_by: 'popularity.desc', 'vote_count.gte': '150', 'vote_average.gte': '6.5',
    ...(ids.length && { watch_region: 'NL', with_watch_providers: ids.join('|'), with_watch_monetization_types: 'flatrate|free|ads' }) };
  const jobs = [];
  for (const t of types) {
    jobs.push([t, {}]);
    for (const g of top) {
      const tg = t === 'movie' || SHARED.has(g) ? g : MOVIE2TV[g];
      if (tg) jobs.push([t, { with_genres: String(tg) }]);
    }
  }
  const pages = await mapPool(jobs, 6, ([t, extra]) => discover(t, { ...base, ...extra }));
  pages.forEach((d, i) => (d?.results || []).forEach((x) => add(normalize(x, jobs[i][0]), 0, null)));

  // Voorselectie op lijstgegevens; daarna per titel details ophalen (diensten + trefwoorden).
  const maxRec = Math.max(1e-9, ...[...cands.values()].map((c) => c.rec));
  const genreScore = (m) => { const gs = canon(m.genres); return gs.length ? gs.reduce((s, g) => s + (p.genre.get(g) || 0), 0) / gs.length : 0; };
  const ranked = [...cands.values()].filter((c) => c.m.votes == null || c.m.votes >= 50).map((c) => ({
    ...c, score: 1.2 * (c.rec / maxRec) + genreScore(c.m) + 0.7 * (c.m.rating ? clamp((c.m.rating - 7) / 1.5) : -0.5),
  })).sort((a, b) => b.score - a.score);

  const results = [];
  for (let i = 0; i < Math.min(ranked.length, 160) && results.length < limit; i += 40) {
    const chunk = ranked.slice(i, i + 40);
    const fulls = await mapPool(chunk, 8, (c) => full(c.m.type, c.m.id));
    chunk.forEach((c, j) => {
      const f = fulls[j];
      if (!f) return;
      const services = servicesFor(f, selected);
      if (selected.length && !services.length) return;
      const kw = clamp(keywordsOf(f).reduce((s, k) => s + (p.keyword.get(k) || 0), 0) / 4);
      const m = normalize(f, c.m.type);
      const liked = canon(m.genres).filter((g) => p.genre.get(g) > 0.25).sort((a, b) => p.genre.get(b) - p.genre.get(a)).slice(0, 2).map((g) => names[g]).filter(Boolean);
      const reason = c.src && c.rec > 0 ? `Omdat je ${c.src.title} ${c.src.score === 2 ? 'geweldig' : 'leuk'} vond`
        : liked.length ? `Past bij je smaak: ${liked.join(', ')}`
        : selected.length ? 'Populair op jouw diensten' : 'Populair en goed beoordeeld';
      results.push({ type: m.type, id: m.id, title: m.title, year: m.year, poster: m.poster, rating: m.rating, overview: m.overview, services, reason, score: c.score + 0.8 * kw });
    });
  }
  results.sort((a, b) => b.score - a.score);
  const genres = [...p.genre].filter(([, v]) => v > 0.25).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([g]) => names[g]).filter(Boolean);
  return { results: results.slice(0, limit).map(({ score, ...m }) => m), profile: { count: p.count, genres } };
}

/** Bekende titels om je smaak mee af te stemmen (wat je al beoordeeld hebt valt weg). */
export async function calibrate(user) {
  const jobs = ['movie', 'tv'].flatMap((t) => [1, 2, 3].map((page) => [t, page]));
  const pages = await mapPool(jobs, 6, ([t, page]) => discover(t, { sort_by: 'vote_count.desc', page: String(page) }));
  const lists = { movie: [], tv: [] };
  pages.forEach((d, i) => lists[jobs[i][0]].push(...(d?.results || []).map((x) => normalize(x, jobs[i][0]))));
  const rated = new Set(db.getRatings(user.id).map(key));
  const out = [];
  for (let i = 0; i < Math.max(lists.movie.length, lists.tv.length); i++) for (const t of ['movie', 'tv']) if (lists[t][i]) out.push(lists[t][i]);
  return out.filter((m) => !rated.has(key(m))).slice(0, 60);
}
