// Een geplakte lijst met titels herkennen en in het archief zetten.
import * as db from './db.js';
import { searchRaw, normalize, details } from './tmdb.js';

const YEAR = '(?:19|20)\\d{2}';
const squash = (s) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** Haalt een oordeel uit tekens in de regel (❤️ 👍 👎, sterren, 8/10, 4/5). Geeft [score of undefined, regel zonder die tekens]. */
function readScore(line) {
  let score, rest = line;
  const take = (re, fn) => { const m = re.exec(rest); if (m && score === undefined) { score = fn(m); rest = rest.replace(m[0], ' '); } };
  take(/(?:❤️|❤|♥️|♥|😍)/u, () => 2);
  take(/👍/u, () => 1);
  take(/👎/u, () => -1);
  take(/(?:😐|🤷‍♂️|🤷‍♀️|🤷|\bmeh\b)/iu, () => 0);
  take(/([★⭐]+)(½)?\s*[☆]*/u, (m) => { const n = [...m[1].replace(/️/g, '')].length + (m[2] ? 0.5 : 0); return n >= 4 ? 2 : n >= 3 ? 1 : n >= 2 ? 0 : -1; });
  take(/(?:^|[\s(\-–:])(\d{1,2}(?:[.,]\d)?)\s*\/\s*(5|10)\b\)?/, (m) => { const f = Number(m[1].replace(',', '.')) / Number(m[2]); return f >= 0.8 ? 2 : f >= 0.6 ? 1 : f >= 0.45 ? 0 : -1; });
  return [score, rest];
}

/** Splitst vrije tekst in regels met titel, eventueel jaartal en eventueel oordeel. */
export function parseList(text) {
  let lines = String(text || '').split(/[\r\n;]+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && (lines[0].match(/,/g) || []).length >= 3) lines = lines[0].split(',').map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const raw of lines.slice(0, 400)) {
    let [score, rest] = readScore(raw);
    rest = rest.replace(/^\s*(?:[-*•–·▪]+|\(?\d{1,3}[.)]|\[[ x✓]?\])\s+/i, '').replace(/\s+/g, ' ').trim();
    let year = null, title = rest;
    const m = new RegExp(`^(.+?)\\s*[\\[(](${YEAR})[\\])]\\s*$`).exec(rest) || new RegExp(`^(.+?)\\s*[,\\-–]\\s*(${YEAR})$`).exec(rest) || new RegExp(`^(.+?)\\s+(${YEAR})$`).exec(rest);
    if (m && m[1].replace(/[^\p{L}\p{N}]/gu, '').length >= 1) { title = m[1]; year = m[2]; }
    title = title.replace(/[\s,\-–:]+$/, '').replace(/^["“'‘]+|["”'’]+$/g, '').trim();
    if (title.length < 1 || title.length > 120 || !/[\p{L}\p{N}]/u.test(title)) continue;
    out.push({ raw: raw.slice(0, 160), title, year, score, full: rest.replace(/^["“'‘]+|["”'’]+$/g, '') });
  }
  return out;
}

/** Zoekt de best passende film of serie bij een regel. Geeft { match, sure } of null. */
async function resolve(item) {
  const judge = (results, title, year) => {
    const want = squash(title);
    let best = null;
    results.forEach((r, idx) => {
      const names = [r.title, r.name, r.original_title, r.original_name].filter(Boolean).map(squash);
      const y = (r.release_date || r.first_air_date || '').slice(0, 4);
      const exact = names.includes(want), close = !exact && names.some((n) => n.startsWith(want) || want.startsWith(n));
      const yearHit = year && y ? Math.abs(Number(y) - Number(year)) : null;
      const points = (exact ? 4 : close ? 1.5 : 0) + (yearHit === 0 ? 4 : yearHit === 1 ? 2.5 : year ? -2 : 0)
        + Math.min(2, Math.log10(1 + (r.vote_count || 0)) / 2) - idx * 0.15;
      if (!best || points > best.points) best = { r, points, sure: (exact && (year ? yearHit != null && yearHit <= 1 : true)) || (close && yearHit === 0) };
    });
    return best;
  };
  let best = judge(await searchRaw(item.title).catch(() => []), item.title, item.year);
  // "Wonder Woman 1984" of "Blade Runner 2049": het getal hoorde bij de titel.
  if (item.year && (!best || !best.sure) && item.full !== item.title) {
    const alt = judge(await searchRaw(item.full).catch(() => []), item.full, null);
    if (alt && (!best || alt.sure || alt.points > best.points)) best = alt;
  }
  if (!best) return null;
  const m = normalize(best.r);
  return { match: { type: m.type, id: m.id, title: m.title, year: m.year, poster: m.poster, rating: m.rating }, sure: !!best.sure };
}

async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]).catch(() => null); }
  }));
  return out;
}

/** Herkent alle regels. Geeft per regel { raw, score, match, sure, known } – known = staat al in je archief. */
export async function preview(user, text) {
  const parsed = parseList(text);
  const found = await mapPool(parsed, 6, resolve);
  const have = new Set(db.getArchive(user.id).map((r) => `${r.type}:${r.id}`));
  const seen = new Set();
  return parsed.map((p, i) => {
    const hit = found[i];
    const k = hit && `${hit.match.type}:${hit.match.id}`;
    const dup = k && seen.has(k);
    if (k) seen.add(k);
    return { raw: p.raw, score: p.score ?? null, hasScore: p.score !== undefined, match: dup ? null : hit?.match || null, sure: !!hit?.sure && !dup, known: !!k && have.has(k), dup: !!dup };
  });
}

/**
 * Zet titels in het archief. items: [{ type, id, score }] met score 2/1/0/-1 of null (gezien zonder oordeel).
 * Wat al in het archief staat houdt zijn oordeel, tenzij de import er zelf een meegeeft.
 */
export async function commit(user, items, source = 'import') {
  const valid = items.filter((x) => ['movie', 'tv'].includes(x?.type) && Number.isInteger(x.id) && [2, 1, 0, -1, null].includes(x.score ?? null)).slice(0, 400);
  const infos = await mapPool(valid, 8, (x) => details(x.type, x.id));
  let added = 0, updated = 0, failed = 0;
  const now = Date.now();
  valid.forEach((x, i) => {
    if (!infos[i]) { failed++; return; }
    // Volgorde van de lijst bewaren: de eerste regel wordt de "recentste" in het archief.
    const r = db.archiveItem(user.id, infos[i], x.score == null ? undefined : x.score, source, now - i);
    if (r.added) added++; else updated++;
  });
  return { added, updated, failed };
}
