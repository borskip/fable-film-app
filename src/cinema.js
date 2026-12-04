// Bioscoopprogramma in de buurt: Pathé Nijmegen, Vue Nijmegen en LUX Nijmegen.
// Geen van de drie heeft een officiële API; we gebruiken wat hun eigen websites ophalen. Breekt er één, dan gaan de andere gewoon door.
// Films worden aan TMDb gekoppeld via titel, jaar, speelduur en regisseur, zodat ze op je smaak gescoord kunnen worden.
import { cached } from './db.js';
import { searchMovies, full } from './tmdb.js';

const HOUR = 36e5, DAYS_AHEAD = 7, TIMES_DAYS = 3;
const PATHE = { name: 'Pathé Nijmegen', slug: process.env.PATHE_CINEMA || 'pathe-nijmegen', base: process.env.PATHE_BASE || 'https://www.pathe.nl' };
const VUE = { name: 'Vue Nijmegen', id: process.env.VUE_CINEMA || '1008', base: process.env.VUE_BASE || 'https://www.vuecinemas.nl' };
const LUX = { name: 'LUX', base: process.env.LUX_BASE || 'https://www.lux-nijmegen.nl' };

async function get(url, { headers = {}, as = 'json', timeout = 15000 } = {}) {
  const res = await fetch(url, { headers: { accept: as === 'json' ? 'application/json' : 'text/html', ...headers }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw Object.assign(new Error(`${new URL(url).host} gaf status ${res.status}`), { status: res.status });
  return as === 'json' ? res.json() : res.text();
}
async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]).catch((err) => { if (process.env.CINEMA_DEBUG) console.error("cinema:", err.message); return null; }); }
  }));
  return out;
}

// --- tijd: de bioscopen geven lokale tijd (Amsterdam) zonder zone ---
const TZ = 'Europe/Amsterdam';
const ymd = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: TZ });
function offsetMinutes(ms) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'longOffset' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value || 'GMT+01:00';
  const [, sign, h, m] = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name) || [, '+', '01', '00'];
  return (sign === '-' ? -1 : 1) * (Number(h) * 60 + Number(m || 0));
}
/** "2026-12-05 12:00:00" of "2026-12-05T12:00" (Amsterdamse tijd) → ISO in UTC. */
export function amsterdamToIso(local) {
  const guess = Date.parse(`${local.replace(' ', 'T').slice(0, 16)}:00Z`);
  return new Date(guess - offsetMinutes(guess) * 60e3).toISOString();
}
const upcomingDays = () => Array.from({ length: DAYS_AHEAD }, (_, i) => ymd(Date.now() + i * 864e5));

// --- Pathé ---
const EVENT = /^(opera|ballet|concert|nt live|national theatre|met opera|royal ballet|live)\b|:\s*(live|opera|ballet)\b/i;
async function pathe() {
  const days = new Set(upcomingDays()), timeDays = new Set(upcomingDays().slice(0, TIMES_DAYS));
  const { shows = {} } = await get(`${PATHE.base}/api/cinema/${PATHE.slug}/shows?language=nl`);
  const slugs = Object.entries(shows).filter(([, s]) => Object.keys(s.days || {}).some((d) => days.has(d)));
  const films = await mapPool(slugs, 4, async ([slug, s]) => {
    const info = await cached(`cinema:pathe:show:${slug}`, 7 * 24 * HOUR, () => get(`${PATHE.base}/api/show/${slug}?language=nl`));
    if (EVENT.test(info.title || '')) return null; // opera, ballet, concerten (isMovie zegt bij Pathé niets: staat ook bij films op false)
    const dates = Object.keys(s.days).filter((d) => timeDays.has(d));
    const perDay = await mapPool(dates, 3, (d) => cached(`cinema:pathe:times:${slug}:${d}`, 3 * HOUR, () => get(`${PATHE.base}/api/show/${slug}/showtimes/${PATHE.slug}/${d}?language=nl`)));
    const times = perDay.flat().filter(Boolean).filter((t) => t.status !== 'unavailable')
      .map((t) => ({ at: amsterdamToIso(t.time), url: t.refCmd || null, version: t.version === 'nlnl' ? 'NL gesproken' : t.version === 'ov' ? 'OV' : null }));
    return { cinema: PATHE.name, title: info.title, originalTitle: info.originalTitle, release: info.releaseAt?.NL_NL || null, runtime: info.duration || null,
      director: String(info.directors || '').split(',')[0].trim() || null, url: `${PATHE.base}/films/${slug}`, times, playingOn: Object.keys(s.days).filter((d) => days.has(d)) };
  });
  return films.filter(Boolean);
}

// --- Vue (gasttoken uit een cookie, 12 uur geldig) ---
let vueToken = null;
async function vueAuth(fresh = false) {
  if (vueToken && !fresh && vueToken.until > Date.now()) return vueToken.value;
  const res = await fetch(`${VUE.base}/api/microservice/auth/token`, { method: 'POST', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('microservicesToken='));
  if (!cookie) throw new Error(`Vue gaf geen token (status ${res.status})`);
  vueToken = { value: cookie.split(';')[0].split('=').slice(1).join('='), until: Date.now() + 11 * HOUR };
  await new Promise((r) => setTimeout(r, Number(process.env.VUE_TOKEN_WAIT_MS ?? 1000))); // direct na het token gaf Vue soms nog 401
  return vueToken.value;
}
async function vueGet(path) {
  for (let attempt = 0; ; attempt++) {
    try { return await get(`${VUE.base}/api/microservice${path}`, { headers: { authorization: `Bearer ${await vueAuth(attempt > 0)}` }, timeout: 20000 }); } catch (err) {
      if (err.status !== 401 || attempt) throw err;
    }
  }
}
async function vue() {
  const days = new Set(upcomingDays()), timeDays = new Set(upcomingDays().slice(0, TIMES_DAYS));
  const { result = [] } = await vueGet(`/showings/cinemas/${VUE.id}/films`);
  return result.map((f) => {
    const sessions = (f.showingGroups || []).filter((g) => days.has(g.date.slice(0, 10)));
    if (!sessions.length) return null;
    const dubbed = /\(NL\)/.test(f.filmTitle);
    const times = sessions.filter((g) => timeDays.has(g.date.slice(0, 10))).flatMap((g) => g.sessions).filter((x) => !x.isSoldOut)
      .map((x) => ({ at: new Date(x.showTimeWithTimeZone).toISOString(), url: x.bookingUrl ? `${VUE.base}${x.bookingUrl}` : null,
        version: dubbed || (x.attributes || []).some((a) => a.attributeType === 'Language' && /nederlandse versie/i.test(a.name)) ? 'NL gesproken' : /\(OV\)/.test(f.filmTitle) ? 'OV' : null }));
    return { cinema: VUE.name, title: f.filmTitle, originalTitle: f.originalTitle || null, release: f.releaseDate?.slice(0, 10) || null, runtime: f.runningTime || null,
      director: String(f.director || '').split(',')[0].trim() || null, url: f.filmUrl ? new URL(f.filmUrl, VUE.base).href : `${VUE.base}`, times, playingOn: sessions.map((g) => g.date.slice(0, 10)) };
  }).filter(Boolean);
}

// --- LUX: alleen het programma van vandaag (staat op de homepage; de agenda zelf is van buitenaf vaak afgeschermd) ---
const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&rsquo;/g, '’').replace(/&[a-z]+;/g, ' ').trim();
async function lux() {
  const html = await get(`${LUX.base}/`, { as: 'html', headers: { 'user-agent': 'Mozilla/5.0 (compatible; kijklijst/1.0)' } });
  const today = ymd(Date.now());
  const byTitle = new Map();
  for (const block of html.split(/<div class="agenda-item-small[ "]/).slice(1)) {
    const type = /tag--type[^>]*data-name="([^"]+)"/.exec(block)?.[1];
    const title = /agenda-item-small__title[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/.exec(block)?.[1];
    const start = /data-session-start-time="(\d{1,2}:\d{2})"/.exec(block)?.[1];
    const url = /agenda-item-small__permalink" href="([^"]+)"/.exec(block)?.[1];
    if (type !== 'Film' || !title || !start) continue;
    const name = decode(title.replace(/<[^>]+>/g, ''));
    const f = byTitle.get(name) || byTitle.set(name, { cinema: LUX.name, title: name, originalTitle: null, release: null, runtime: null, director: null, url: url || LUX.base, times: [], playingOn: [today] }).get(name);
    f.times.push({ at: amsterdamToIso(`${today}T${start.padStart(5, '0')}`), url: url || null, version: null });
  }
  return [...byTitle.values()];
}

// --- koppelen aan TMDb ---
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Bioscooptitels hebben vaak toevoegingen: "(OV)", "(NL)", "3D", "Disney's", "– Vue Classic". */
const cleanTitle = (s) => String(s || '').replace(/\((ov|nl|3d|imax|4dx|nlnl)\)/gi, '').replace(/\b(3D|IMAX|4DX)\b/g, '').replace(/^disney['’]?s\s+/i, '').replace(/\s[-–]\s.*(classic|opera|voorpremi).*$/i, '').trim();
async function matchTmdb(film) {
  const titles = [...new Set([film.originalTitle, film.title].map(cleanTitle).filter(Boolean))];
  const year = Number(film.release?.slice(0, 4)) || null;
  const key = `cinema:match:${norm(titles.join('|'))}:${year || ''}`;
  return cached(key, 30 * 24 * HOUR, async () => {
    const found = new Map();
    for (const t of titles) for (const r of (await searchMovies(t)).slice(0, 6)) found.set(r.id, r);
    let best = null;
    for (const r of [...found.values()].slice(0, 8)) {
      const ry = Number((r.release_date || '').slice(0, 4)) || null;
      let s = Math.max(...titles.map((t) => (norm(t) === norm(r.title) || norm(t) === norm(r.original_title) ? 3 : norm(r.title).includes(norm(t)) || norm(t).includes(norm(r.title)) ? 1 : 0)));
      if (year && ry) s += Math.abs(year - ry) <= 1 ? 2 : year > ry + 1 ? 0 : -2; // heruitbrengen: Nederlandse premièredatum ligt later
      if (s < 2) continue;
      if (film.runtime || film.director) {
        const f = await full('movie', r.id).catch(() => null);
        if (f?.runtime && film.runtime) s += Math.abs(f.runtime - film.runtime) <= 8 ? 1.5 : -1;
        const dir = (f?.credits?.crew || []).find((c) => c.job === 'Director')?.name;
        if (dir && film.director) s += norm(dir) === norm(film.director) ? 3 : -0.5;
      }
      s += Math.min(1, (r.popularity || 0) / 50);
      if (!best || s > best.s) best = { s, id: r.id, title: r.title, year: (r.release_date || '').slice(0, 4) || null };
    }
    return best && best.s >= 3 ? { id: best.id, title: best.title, year: best.year } : null;
  });
}

const SOURCES = [['Pathé', pathe], ['Vue', vue], ['LUX', lux]];
const status = {};
async function build() {
  const lists = await Promise.all(SOURCES.map(([name, fn]) => fn().then((l) => { status[name] = { ok: true, films: l.length, at: Date.now() }; return l; },
    (err) => { status[name] = { ok: false, error: err.message, at: Date.now() }; console.error(`bioscoop ${name} mislukt:`, err.message); return []; })));
  const films = lists.flat();
  const matches = await mapPool(films, 4, matchTmdb);
  const today = ymd(Date.now());
  const byId = new Map();
  films.forEach((f, i) => {
    const m = matches[i];
    if (!m) return;
    const x = byId.get(m.id) || byId.set(m.id, { id: m.id, title: m.title, year: m.year, soon: false, cinemas: [] }).get(m.id);
    if (f.release && f.release > today) x.soon = true;
    const c = x.cinemas.find((y) => y.name === f.cinema);
    if (c) c.times.push(...f.times); else x.cinemas.push({ name: f.cinema, url: f.url, times: [...f.times], days: f.playingOn });
  });
  for (const x of byId.values()) for (const c of x.cinemas) c.times.sort((a, b) => a.at.localeCompare(b.at));
  if (!films.length) throw new Error('geen enkele bioscoop gaf een programma');
  return [...byId.values()];
}

let current = null, building = null;
/**
 * Wat er de komende dagen draait, gekoppeld aan TMDb: [{ id, title, year, soon, cinemas: [{ name, url, days, times: [{ at, url, version }] }] }].
 * Wordt een paar uur bewaard; is hij verouderd, dan krijg je de oude versie en wordt hij op de achtergrond ververst.
 */
export async function cinemaProgramme() {
  if (process.env.CINEMA_DISABLED) return [];
  const fresh = current && current.at > Date.now() - 3 * HOUR;
  if (!fresh && !building) {
    building = cached(`cinema:programme:${ymd(Date.now())}:${Math.floor(new Date().getHours() / 3)}`, 3 * HOUR, build)
      .then((list) => { current = { at: Date.now(), list }; return list; })
      .finally(() => { building = null; });
    building.catch(() => {}); // fout bij verversen op de achtergrond: de oude lijst blijft gewoon staan
  }
  if (current) return current.list;
  return building;
}
export const cinemaStatus = () => status;
