// Wat er nieuw op je streamingdiensten staat, met de datum waarop het erbij kwam, via de (onofficiële) GraphQL-API van JustWatch.
// TMDb kent die datum niet. JustWatch geeft per verzoek één dag en verdraagt ongeveer één verzoek per vijf seconden,
// dus we vullen de afgelopen dagen rustig op de achtergrond en bewaren ze; daarna is het per dag één verzoek.
import { cacheGet, cacheSet } from './db.js';
import { SERVICES } from './services.js';

const URL = process.env.JUSTWATCH_API || 'https://apis.justwatch.com/graphql';
const HOUR = 36e5, KEEP_DAYS = 35;
const GAP = Number(process.env.JUSTWATCH_GAP_MS ?? 8000); // JustWatch geeft al snel 429; rustig aan
const PACKAGES = SERVICES.flatMap((s) => s.jw || []);
const SERVICE_OF = new Map(SERVICES.flatMap((s) => (s.jw || []).map((p) => [p, s.key])));
const QUERY = `query GetNewTitles($country: Country!, $date: Date!, $language: Language!, $filter: TitleFilter, $after: String, $first: Int! = 100, $priceDrops: Boolean!, $platform: Platform!, $pageType: NewPageType! = NEW) {
  newTitles(country: $country, date: $date, filter: $filter, after: $after, first: $first, priceDrops: $priceDrops, pageType: $pageType) {
    pageInfo { endCursor hasNextPage }
    edges {
      newOffer(platform: $platform) { monetizationType dateCreated package { shortName } }
      node {
        objectType
        content(country: $country, language: $language) { title originalReleaseYear externalIds { tmdbId } }
        ... on Season { show { content(country: $country, language: $language) { title originalReleaseYear externalIds { tmdbId } } } }
      }
    }
  }
}`;

const ymd = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
/** Eén verzoek, met minstens vijf seconden ertussen; bij 429 even wachten en opnieuw. */
async function call(variables) {
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(0, lastCall + GAP - Date.now()));
    lastCall = Date.now();
    const res = await fetch(URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: QUERY, variables }), signal: AbortSignal.timeout(20000) });
    if (res.status === 429 && attempt < 3) { await sleep(30000 * (attempt + 1)); continue; }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) throw new Error(`JustWatch gaf status ${res.status}`);
    if (json.errors?.length) throw new Error(`JustWatch: ${json.errors[0].message}`);
    return json.data.newTitles;
  }
}

/** Alles wat op `date` (JJJJ-MM-DD) nieuw kwam op een van de diensten, in abonnement of gratis. */
async function fetchDay(date) {
  const rows = [];
  for (let after = null, page = 0; page < 5; page++) {
    const data = await call({ country: 'NL', language: 'nl', platform: 'WEB', date, first: 100, priceDrops: false, pageType: 'NEW', after,
      filter: { packages: PACKAGES, monetizationTypes: ['FLATRATE', 'FREE', 'ADS'] } });
    for (const { newOffer: o, node: n } of data.edges || []) {
      if (!o || !['FLATRATE', 'FREE', 'ADS'].includes(o.monetizationType)) continue;
      const service = SERVICE_OF.get(o.package?.shortName);
      const isSeason = n?.objectType === 'SHOW_SEASON';
      const c = isSeason ? n.show?.content : n?.content;
      const tmdb = String(c?.externalIds?.tmdbId || '');
      if (!service || !/^\d+$/.test(tmdb)) continue; // zonder TMDb-id kunnen we hem niet op smaak scoren
      const season = isSeason ? Number(String(n.content?.externalIds?.tmdbId || '').split(':')[1]) || null : null;
      rows.push({ type: n.objectType === 'MOVIE' ? 'movie' : 'tv', id: Number(tmdb), title: c.title, year: c.originalReleaseYear ? String(c.originalReleaseYear) : null, addedAt: o.dateCreated || date, service, season });
    }
    if (!data.pageInfo?.hasNextPage) break;
    after = data.pageInfo.endCursor;
  }
  return rows;
}

// Per dag bewaard: afgelopen dagen veranderen niet meer, vandaag (en gisteren) wel nog.
const dayKey = (date) => `justwatch:new:${date}`;
const stored = (date) => { const hit = cacheGet(dayKey(date)); return hit && hit.expires_at > Date.now() ? JSON.parse(hit.json) : null; };
const store = (date, rows) => cacheSet(dayKey(date), JSON.stringify(rows), date >= ymd(Date.now() - 864e5) ? 3 * HOUR : KEEP_DAYS * 24 * HOUR);
const lastDays = (n) => Array.from({ length: n }, (_, i) => ymd(Date.now() - i * 864e5));

let filling = null, retry = null;
const status = { ok: null, days: 0, error: null, at: null };
/** Vult ontbrekende dagen aan, nieuwste eerst. Draait op de achtergrond; één tegelijk. */
export function refreshJustWatch(days = 31) {
  if (process.env.JUSTWATCH_DISABLED || filling) return filling;
  filling = (async () => {
    for (const date of lastDays(days)) {
      if (stored(date)) continue;
      try { store(date, await fetchDay(date)); status.ok = true; status.error = null; } catch (err) {
        status.ok = false; status.error = err.message;
        console.error(`JustWatch ${date} mislukt:`, err.message, '– over 10 minuten verder');
        if (!retry) retry = setTimeout(() => { retry = null; refreshJustWatch(days); }, 10 * 60e3).unref();
        break;
      }
    }
    status.at = Date.now();
  })().finally(() => { filling = null; });
  return filling;
}

/**
 * Wat er de afgelopen `days` dagen nieuw kwam op de gekozen diensten (zonder keuze: op alle).
 * [{ type, id, title, year, addedAt, services: [key], season }]. Geeft null zolang er nog niets is opgehaald
 * (dan valt de app terug op TMDb); ontbrekende dagen worden intussen op de achtergrond aangevuld.
 */
export async function newOnServices(serviceKeys, { days = 30 } = {}) {
  if (process.env.JUSTWATCH_DISABLED) return null;
  const dates = lastDays(days);
  const have = dates.map(stored);
  if (have.some((x) => !x)) refreshJustWatch(days + 1);
  status.days = have.filter(Boolean).length;
  if (!have.some(Boolean)) return null;
  const wanted = new Set(serviceKeys.length ? serviceKeys : SERVICES.map((s) => s.key));
  const out = new Map();
  for (const r of have.flat().filter(Boolean)) {
    if (!wanted.has(r.service)) continue;
    const k = `${r.type}:${r.id}`;
    const x = out.get(k) || out.set(k, { type: r.type, id: r.id, title: r.title, year: r.year, addedAt: r.addedAt, services: [], season: null }).get(k);
    if (!x.services.includes(r.service)) x.services.push(r.service);
    if (r.addedAt > x.addedAt) x.addedAt = r.addedAt;
    if (r.season && (!x.season || r.season > x.season)) x.season = r.season;
  }
  // Seizoen 1 is gewoon een nieuwe serie.
  return [...out.values()].map((x) => (x.season === 1 ? { ...x, season: null } : x));
}
export const justWatchStatus = () => status;
