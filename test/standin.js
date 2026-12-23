// Lokale stand-in voor Telegram, TMDb, JustWatch, de bioscopen en het taalmodel. Gedeeld door de tests.
import http from 'node:http';

// --- stand-in voor api.telegram.org, api.themoviedb.org en api.anthropic.com ---
const G = { scifi: { id: 878, name: 'Sciencefiction' }, action: { id: 28, name: 'Actie' }, drama: { id: 18, name: 'Drama' }, war: { id: 10752, name: 'Oorlog' },
  crime: { id: 80, name: 'Misdaad' }, comedy: { id: 35, name: 'Komedie' }, family: { id: 10751, name: 'Familie' }, tvscifi: { id: 10765, name: 'Sci-Fi & Fantasy' }, mystery: { id: 9648, name: 'Mysterie' } };
const P = { nolan: { id: 525, name: 'Christopher Nolan' }, mann: { id: 638, name: 'Michael Mann' }, king: { id: 900, name: 'Paul King' }, wach: { id: 901, name: 'Lana Wachowski' },
  tarantino: { id: 138, name: 'Quentin Tarantino' }, zemeckis: { id: 24, name: 'Robert Zemeckis' }, gilligan: { id: 66633, name: 'Vince Gilligan' } };
const film = (id, title, date, genres, provider, runtime, director, extra = {}) =>
  ({ id, media_type: 'movie', title, release_date: date, poster_path: `/${id}.jpg`, vote_average: 8.1, vote_count: 9000, genres, provider, runtime, director, kw: director === P.nolan ? 1 : 2, overview: `Beschrijving van ${title}.`, ...extra });
export const MOVIES = [
  film(27205, 'Inception', '2010-07-15', [G.scifi, G.action], 8, 148, P.nolan, { vote_average: 8.37 }),
  film(157336, 'Interstellar', '2014-11-05', [G.scifi, G.drama], 119, 169, P.nolan, { vote_average: 8.45 }),
  film(577922, 'Tenet', '2020-08-22', [G.scifi, G.action], 1899, 150, P.nolan, { vote_average: 7.2 }),
  film(872585, 'Oppenheimer', '2023-07-19', [G.drama, G.war], 0, 180, P.nolan, { vote_average: 8.0 }), // op geen enkele dienst, wel in de bioscoop
  film(374720, 'Dunkirk', '2017-07-19', [G.war, G.drama], 72, 106, P.nolan, { vote_average: 7.5 }), // alleen Videoland
  film(949, 'Heat', '1995-12-15', [G.crime, G.drama], 119, 170, P.mann),
  film(116149, 'Paddington', '2014-11-24', [G.comedy, G.family], 8, 95, P.king, { vote_average: 7.1 }),
  film(603, 'The Matrix', '1999-03-31', [G.scifi, G.action], 8, 136, P.wach),
  film(680, 'Pulp Fiction', '1994-09-10', [G.crime], 337, 154, P.tarantino, { vote_average: 8.5 }),
  film(13, 'Forrest Gump', '1994-06-23', [G.drama, G.comedy], 337, 142, P.zemeckis, { vote_average: 8.5 }),
  { id: 1396, media_type: 'tv', name: 'Breaking Bad <&>', first_air_date: '2008-01-20', poster_path: null, vote_average: 8.9, vote_count: 9000, genres: [G.drama, G.crime], provider: 8, episode_run_time: [47], creator: P.gilligan, kw: 2, overview: 'Scheikundeleraar wordt drugsbaron.' },
  { id: 1399, media_type: 'tv', name: 'Game of Thrones', first_air_date: '2011-04-17', poster_path: null, vote_average: 8.4, vote_count: 9000, genres: [G.drama, G.tvscifi], provider: 1899, episode_run_time: [60], kw: 2, overview: 'Strijd om de troon.', seasons: [{ season_number: 8, air_date: '2019-04-14' }] },
  { id: 66732, media_type: 'tv', name: 'Stranger Things', first_air_date: '2016-07-15', poster_path: null, vote_average: 8.6, vote_count: 9000, genres: [G.tvscifi, G.mystery], provider: 8, episode_run_time: [50], kw: 2, overview: 'Kinderen en het ondersteboven.', seasons: [{ season_number: 5, air_date: new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10) }] },
  { id: 500, media_type: 'person', name: 'Iemand' },
  // Nog niet uit: met Nederlandse datum, zonder poster en zonder Nederlandse datum, en helemaal zonder datum.
  ...[[9001, 'Nolans Volgende', 200, P.nolan, '/9001.jpg', 200], [9002, 'Verre Toekomst', 400, P.nolan, null, null]].map(([id, title, d, dir, poster, nl]) => film(id, title, new Date(Date.now() + d * 864e5).toISOString().slice(0, 10), [G.scifi, G.action], 0, null, dir, { future: true, poster_path: poster, ...(poster ? {} : { overview: '', english: 'An astronaut finds a door.' }), vote_average: 0, vote_count: 0, popularity: 40, release_dates: { results: nl ? [{ iso_3166_1: 'NL', release_dates: [{ type: 3, release_date: new Date(Date.now() + nl * 864e5).toISOString() }] }] : [] } })),
  film(9003, 'Ooit Misschien', '', [G.scifi], 0, null, P.nolan, { future: true, poster_path: null, vote_average: 0, vote_count: 0 }),
];
const brief = ({ genres, provider, director, creator, kw, runtime, episode_run_time, ...m }) => ({ ...m, genre_ids: (genres || []).map((g) => g.id) });
export const sent = [];       // alle Telegram-API calls van de bot
export const tmdbHits = [];   // alle TMDb-requests (om caching te controleren)
export const aiHits = [];     // alle requests naar het taalmodel
export const ai = { script: [], down: new Set() }; // antwoorden die de stand-in voor het taalmodel achter elkaar geeft
export const jwHits = [];     // opgevraagde dagen bij JustWatch
export const today = (plus = 0) => new Date(Date.now() + plus * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
// Wat er vandaag "nieuw" is op de diensten volgens de JustWatch-stand-in.
const JW_TODAY = [{ id: 577922, title: 'Tenet', pkg: 'mxx' }, { id: 374720, title: 'Dunkirk', pkg: 'vil' }, { id: 116149, title: 'Paddington', pkg: 'nfx' },
  { id: 13, title: 'Forrest Gump', pkg: 'dnp' }, { id: 680, title: 'Pulp Fiction', pkg: 'dnp' }, { id: 66732, title: 'Stranger Things', pkg: 'nfx', season: 5 },
  { id: 1399, title: 'Game of Thrones', pkg: 'mxx', season: 8 }]; // GoT: oude serie die net op HBO Max kwam; Stranger Things: echt nieuw seizoen
export const aiText = (content) => ({ role: 'assistant', content });
export const aiTool = (name, input) => ({ role: 'assistant', content: null, tool_calls: [{ id: `call_${aiHits.length}_${name}`, type: 'function', function: { name, arguments: JSON.stringify(input) } }] });
export const claudeHits = [], claudeScript = [];
export const updates = [];   // wat getUpdates teruggeeft (polling)
export const problems = [];  // berichten die het echte Telegram zou weigeren
function validate(method, m) {
  const bad = (why) => problems.push(`${method}: ${why}: ${(m.text || '').slice(0, 80)}`);
  if (m.text != null && (!m.text.trim() || m.text.length > 4096)) bad('lege of te lange tekst');
  if (m.parse_mode === 'HTML') {
    const open = [];
    for (const [tag, close, name] of m.text.matchAll(/<(\/?)([a-z]+)(?:\s[^<>]*)?>/g)) { if (!['b', 'i', 'a', 'code'].includes(name)) bad(`onbekende tag ${tag}`); if (!close) open.push(name); else if (open.pop() !== name) bad(`tag niet goed gesloten ${tag}`); }
    if (open.length || /<(?!\/?(?:b|i|a|code)\b)/.test(m.text) || /&(?!amp;|lt;|gt;|quot;)/.test(m.text)) bad('ongeldige HTML');
  }
  for (const b of (m.reply_markup?.inline_keyboard || []).flat()) {
    if (!b.text) bad('knop zonder tekst');
    if (b.callback_data != null && Buffer.byteLength(b.callback_data) > 64) bad('callback_data te lang');
    if (['callback_data', 'url', 'web_app'].filter((k) => b[k]).length !== 1) bad(`knop zonder (één) actie: ${b.text}`);
  }
  if ((m.reply_markup?.inline_keyboard || []).some((r) => !r.length)) bad('lege rij knoppen');
}
export const mock = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = ''; for await (const c of req) body += c;
  let out, status = 200;
  if (url.pathname.startsWith('/bot')) {
    const method = url.pathname.split('/').pop();
    const call = JSON.parse(body || '{}');
    if (method === 'getUpdates') {
      if (!updates.length) await new Promise((r) => setTimeout(r, 40));
      out = { ok: true, result: updates.splice(0) };
    } else {
      sent.push({ method, ...call });
      validate(method, call);
    }
    out ??= { ok: true, result: method === 'getMe' ? { id: 123, username: 'e2e_film_bot' } : { message_id: 100 + sent.length } };
  } else if (url.pathname === '/llm/v1/chat/completions') {
    const request = JSON.parse(body);
    if (ai.down.has(request.model)) { aiHits.push({ ...request, refused: true }); res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":{"message":"limiet"}}'); return; }
    aiHits.push({ ...request, key: req.headers.authorization });
    if (ai.slow) await new Promise((r) => setTimeout(r, ai.slow));
    const next = ai.script.shift() || aiText('Oké.');
    if (next.error) { status = next.error; out = { error: { message: 'Invalid API Key' } }; }
    else out = { id: `chatcmpl_${aiHits.length}`, object: 'chat.completion', model: request.model, choices: [{ index: 0, finish_reason: 'stop', message: typeof next === 'function' ? next(request) : next }] };
  } else if (url.pathname === '/claude/v1/messages') {
    // Zo streng als de echte API: geen temperature, afwisselende rollen, en elk tool_result hoort bij de tool_use ervoor.
    const q = JSON.parse(body), bad = q.temperature != null || !q.max_tokens || q.messages[0].role !== 'user' || q.messages.some((m, i) => !m.content.length || m.role === q.messages[i - 1]?.role
      || m.content.some((b) => b.type === 'tool_result' && !q.messages[i - 1].content.some((u) => u.type === 'tool_use' && u.id === b.tool_use_id)));
    claudeHits.push({ ...q, key: req.headers['x-api-key'], version: req.headers['anthropic-version'] });
    const next = bad ? { status: 400, message: 'invalid request' } : claudeScript.shift();
    if (next.status) { status = next.status; out = { type: 'error', error: { type: 'x', message: next.message } }; } else out = next;
  } else if (url.pathname === '/justwatch/graphql') {
    // JustWatch: vandaag kwamen er een paar titels bij; andere dagen niets.
    const { variables } = JSON.parse(body);
    jwHits.push(variables.date);
    const edges = variables.date === today() ? JW_TODAY.filter((x) => variables.filter.packages.includes(x.pkg)).map((x) => ({
      newOffer: { monetizationType: 'FLATRATE', dateCreated: variables.date, package: { shortName: x.pkg } },
      node: x.season ? { objectType: 'SHOW_SEASON', content: { title: `Season ${x.season}`, externalIds: { tmdbId: `${x.id}:${x.season}` } }, show: { content: { title: x.title, originalReleaseYear: 2016, externalIds: { tmdbId: String(x.id) } } } }
        : { objectType: 'MOVIE', content: { title: x.title, originalReleaseYear: 2000, externalIds: { tmdbId: String(x.id) } } } })) : [];
    out = { data: { newTitles: { pageInfo: { endCursor: null, hasNextPage: false }, edges } } };
  } else if (url.pathname === '/vue/api/microservice/auth/token') {
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'microservicesToken=vue-e2e; Path=/' }).end('{}');
    return;
  } else if (url.pathname === '/vue/api/microservice/showings/cinemas/1008/films') {
    if (req.headers.authorization !== 'Bearer vue-e2e') status = 401;
    out = { result: [{ filmTitle: 'Oppenheimer (OV)', originalTitle: 'Oppenheimer', releaseDate: '2026-11-26T00:00:00', runningTime: 180, director: 'Christopher Nolan', filmUrl: '/films/oppenheimer',
      showingGroups: [0, 1].map((d) => ({ date: `${today(d)}T00:00:00`, sessions: [{ showTimeWithTimeZone: `${today(d)}T23:30:00+01:00`, bookingUrl: '/kopen/1', isSoldOut: false, attributes: [] }] })) }] };
  } else if (url.pathname === '/pathe/api/cinema/pathe-nijmegen/shows') {
    out = { days: {}, shows: {} };
  } else if (url.pathname === '/lux/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<div class="agenda-item-small " data-id="1"><a class="agenda-item-small__permalink" href="/lux/programma/inception/"></a>
      <li class="tag tag--type" data-name="Film">Film</li><p class="agenda-item-small__status" data-room="LUX 1" data-session-start-time="23:45"></p>
      <div class="agenda-item-small__title"><h2 class="title">Inception</h2></div></div>`);
    return;
  } else {
    tmdbHits.push(url.pathname + url.search);
    const p = url.pathname.replace('/3', '');
    const one = /^\/(movie|tv)\/(\d+)$/.exec(p);
    const ofType = (t, future = false) => MOVIES.filter((m) => m.media_type === t && !!m.future === future).map(brief);
    if (one) {
      const hit = MOVIES.find((x) => x.id === +one[2] && x.media_type === one[1]);
      const m = hit?.english && url.searchParams.get('language') === 'en-US' ? { ...hit, overview: hit.english } : hit;
      out = m && { ...m, keywords: { keywords: [{ id: m.kw, name: m.kw === 1 ? 'tijd' : 'overig' }] }, recommendations: { results: ofType(m.media_type).filter((x) => x.id !== m.id) },
        credits: { crew: m.director ? [{ ...m.director, job: 'Director' }] : [], cast: [{ id: 1, name: 'Acteur Een', character: 'Held' }] }, created_by: m.creator ? [m.creator] : [],
        videos: { results: [{ site: 'YouTube', key: 'teaser12345', type: 'Teaser', official: true, iso_639_1: 'en' }, { site: 'YouTube', key: 'trailer1234', type: 'Trailer', iso_639_1: 'en' }] }, external_ids: { imdb_id: `tt${1000000 + m.id}` }, backdrop_path: `/b${m.id}.jpg`,
        'watch/providers': { results: { NL: { flatrate: [{ provider_id: m.provider }] } } } };
    } else if (/^\/discover\/(movie|tv)$/.test(p)) out = { results: +url.searchParams.get('page') > 1 ? [] : ofType(p.split('/')[2], (url.searchParams.get('release_date.gte') || url.searchParams.get('primary_release_date.gte') || '') > today()) };
    else if (/^\/genre\/(movie|tv)\/list$/.test(p)) out = { genres: Object.values(G) };
    else if (p === '/search/multi') out = { results: MOVIES.filter((m) => (m.title || m.name).toLowerCase().includes(url.searchParams.get('query'))).map(brief) };
    else if (p === '/trending/all/week') out = { results: MOVIES.filter((m) => !m.future).map(brief) };
    else if (p === '/search/movie') out = { results: MOVIES.filter((m) => m.media_type === 'movie' && m.title.toLowerCase().includes(url.searchParams.get('query'))).map(brief) };
  }
  res.writeHead(out ? status : 404, { 'content-type': 'application/json' }).end(JSON.stringify(out || { status_message: 'not found' }));
});
await new Promise((r) => mock.listen(0, r));
export const mockUrl = `http://localhost:${mock.address().port}`;
export const apiEnv = { TELEGRAM_API_BASE: mockUrl, LLM_RETRY_MS: '10', TELEGRAM_BOT_TOKEN: '123:e2e', ACCESS_CODE: '', PUBLIC_URL: '', FLY_APP_NAME: '', RENDER_EXTERNAL_URL: '',
  TMDB_API_BASE: `${mockUrl}/3`, TMDB_API_KEY: 'e2e', LLM_API_KEY: 'sk-e2e', LLM_BASE_URL: `${mockUrl}/llm/v1/`, LLM_MODEL: 'e2e-model', GROQ_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '',
  JUSTWATCH_API: `${mockUrl}/justwatch/graphql`, JUSTWATCH_GAP_MS: '0', PATHE_BASE: `${mockUrl}/pathe`, VUE_BASE: `${mockUrl}/vue`, LUX_BASE: `${mockUrl}/lux`, VUE_TOKEN_WAIT_MS: '0' };
