// Pure rekenregels voor de tips (geen netwerk, geen database), los te testen.
export const key = (m) => `${m.type}:${m.id}`;
export const clamp = (x, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, x));

/**
 * Hoe zeker zijn we van je smaak (0..1)? Beoordelingen tellen vol, "gezien" zonder oordeel (bv. een geïmporteerde lijst) voor een deel.
 * Rond 15 beoordelingen is het de helft, rond 60 zo'n 0,8.
 */
export const confidence = (rated, seenOnly = 0) => { const n = rated + 0.35 * seenOnly; return n / (n + 15); };

/**
 * "Lijkt op"-signaal van één kandidaat uit de bijdragen van verschillende seeds.
 * Positieve bijdragen met afnemende meerwaarde (de 2e telt 70%, de 3e 49%, …): een blockbuster die in de lijst van elke
 * favoriet staat wint dan niet automatisch van iets dat precies bij één favoriet past. Negatieve bijdragen tellen gewoon op.
 */
export function aggregateRec(contribs) {
  const pos = contribs.filter((x) => x > 0).sort((a, b) => b - a);
  const neg = contribs.filter((x) => x < 0).reduce((s, x) => s + x, 0);
  return pos.reduce((s, x, i) => s + x * 0.7 ** i, 0) + neg;
}

/** Schaal voor het "lijkt op"-signaal: het 90e percentiel van de positieve waarden, zodat één uitschieter de rest niet platdrukt. */
export function recScale(values) {
  const pos = values.filter((x) => x > 0).sort((a, b) => a - b);
  if (!pos.length) return 1;
  return Math.max(1e-9, pos[Math.min(pos.length - 1, Math.floor(0.9 * pos.length))]);
}

/**
 * Kleine, begrensde aftrek voor titels die iedereen al kent (veel stemmen). Alleen als we je smaak al kennen:
 * een nieuwe gebruiker heeft juist baat bij bekende, goede titels.
 */
export const popularityPenalty = (votes, conf) => (votes ? 0.2 * conf * clamp((Math.log10(votes) - 3.5) / 1.2, 0, 1) : 0);

/** Drempel voor "past bij je smaak": soepel van mild (weinig bekend) naar streng (veel bekend), geen sprong bij 5 beoordelingen. */
export const tasteThreshold = (conf, strict = false) => (strict ? -0.1 + 1.0 * Math.min(1, conf / 0.5) : -0.2 + 0.55 * Math.min(1, conf / 0.5));

/**
 * Filmreeksen: geeft { adjust, reason } voor een film in een reeks.
 * parts: delen van de reeks (id, release_date); seen: Map film-id → score (null = gezien zonder oordeel, -1 = afgekeurd).
 * - een deel van de reeks afgekeurd → flinke aftrek
 * - vervolg terwijl je een eerder deel nog niet zag → aftrek (begin liever bij het begin)
 * - vervolg op iets dat je goed vond → kleine bonus en een reden
 */
export function sequelCheck(id, parts, seen) {
  const today = new Date().toISOString().slice(0, 10);
  const ordered = (parts || []).filter((x) => x.release_date && x.release_date <= today).sort((a, b) => a.release_date.localeCompare(b.release_date));
  const idx = ordered.findIndex((x) => x.id === id);
  const seenParts = ordered.filter((x) => seen.has(x.id));
  if (seenParts.some((x) => seen.get(x.id) === -1)) return { adjust: -1, reason: null };
  if (idx <= 0) return { adjust: 0, reason: null };
  const earlier = ordered.slice(0, idx);
  if (earlier.some((x) => !seen.has(x.id))) return { adjust: -0.8, reason: null };
  const prev = earlier.at(-1);
  const s = seen.get(prev.id);
  return s > 0 ? { adjust: 0.3 * s, reason: `Vervolg op ${prev.title || prev.name}, die je ${s === 2 ? 'geweldig' : 'leuk'} vond` } : { adjust: 0, reason: null };
}

/**
 * Kiest de beste `n` uit een gesorteerde lijst, maar niet te veel van hetzelfde: per genre (alle genres van een titel tellen),
 * per aanleiding (seed) en hooguit één titel per filmreeks.
 */
export function pick(list, n, used, { perGenre = Math.ceil(n / 2), perSeed = 3 } = {}) {
  const out = [], genreCount = new Map(), seedCount = new Map(), collections = new Set();
  for (const c of list) {
    if (out.length >= n) break;
    if (used?.has(key(c))) continue;
    const gs = (c.genres || []).slice(0, 2), s = c.seed && key(c.seed);
    if (gs.some((g) => (genreCount.get(g) || 0) >= perGenre)) continue;
    if (s && (seedCount.get(s) || 0) >= perSeed) continue;
    if (c.collection && collections.has(c.collection)) continue;
    for (const g of gs) genreCount.set(g, (genreCount.get(g) || 0) + 1);
    if (s) seedCount.set(s, (seedCount.get(s) || 0) + 1);
    if (c.collection) collections.add(c.collection);
    out.push(c);
  }
  out.forEach((c) => used?.add(key(c)));
  return out;
}
