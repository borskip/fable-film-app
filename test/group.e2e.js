// End-to-end test voor drie vrienden: toegangscode, groepschat, samen kiezen en stemmen, inloggen en het tabblad Samen.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { rmSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { mock, mockUrl, sent, aiHits, ai, claudeHits, claudeScript, aiText, aiTool, updates, problems, apiEnv } from './standin.js';

const DB = 'data/e2e-group.db', OLD = 'data/e2e-old.db', PORT = 3988, SECRET = 'e2e-secret', GROUP = -1001, base = `http://localhost:${PORT}`;
mkdirSync('data', { recursive: true });
const wipe = () => { for (const f of [DB, OLD]) for (const x of ['', '-wal', '-shm']) rmSync(f + x, { force: true }); };
wipe();
const env = { ...process.env, ...apiEnv, PORT, DATABASE_PATH: DB, ACCESS_CODE: 'popcorn-3', PUBLIC_URL: 'https://film.example', TELEGRAM_MODE: 'polling', TELEGRAM_WEBHOOK_SECRET: SECRET, GROQ_API_KEY: '', CHAT_WAIT_MS: '150', LLM_TIMEOUT_MS: '600', CHAT_TURN_MS: '1500' };
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { env, stdio: ['ignore', 'inherit', 'inherit'] });
for (let i = 0; !await fetch(base).then((r) => r.ok, () => false); i++) { if (i > 50) throw new Error('server startte niet'); await new Promise((r) => setTimeout(r, 100)); }

const bors = { id: 11, first_name: 'Bors', username: 'bors' }, lisa = { id: 22, first_name: 'Lisa <3' }, tim = { id: 33, first_name: 'Tim' }, vreemde = { id: 99, first_name: 'Vreemde' };
let n = 1;
async function hook(update) {
  sent.length = 0;
  await fetch(`${base}/api/telegram/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET }, body: JSON.stringify({ update_id: 1e6 + n++, ...update }) });
}
const group = { id: GROUP, type: 'supergroup', title: 'Filmclub' };
const dm = (from, text) => hook({ message: { message_id: n, chat: { id: from.id, type: 'private' }, from, text } });
const say = (from, text, extra = {}) => hook({ message: { message_id: n, chat: group, from, text, ...extra } });
const press = (from, message, data, chat = group) => hook({ callback_query: { id: `cb${n}`, from, data, message: { ...message, chat, text: message.text } } });
const last = (method) => sent.findLast((s) => s.method === method);
const buttons = (m) => (m?.reply_markup?.inline_keyboard || []).flat();
const btn = (m, re) => { const b = buttons(m).find((x) => re.test(x.text)); assert.ok(b, `knop ${re} in ${JSON.stringify(buttons(m).map((x) => x.text))}`); return b.callback_data; };
const show = (label) => { if (!process.env.VERBOSE) return; console.log(`\n── ${label}`); for (const s of sent) { console.log(`   [${s.method}] ${(s.text || s.question || '').replace(/\n/g, '\n     ')}`); for (const r of s.reply_markup?.inline_keyboard || []) console.log(`     ⌨  ${r.map((b) => `[${b.text}]`).join(' ')}`); } };
function browser() {
  let cookie = '';
  return async (method, path, body, headers = {}) => {
    const res = await fetch(`${base}/api${path}`, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, set, data: await res.json().catch(() => null) };
  };
}
const run = (code, db = DB) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], { env: { ...env, DATABASE_PATH: db }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; child.stdout.on('data', (d) => (out += d));
  child.on('exit', (c) => (c ? reject(new Error(`exit ${c}`)) : resolve(out.trim())));
});
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log(`✔ ${name}`); };

try {
  await step('opstarten: polling, commandomenu voor privé en groep, websiteknop', async () => {
    for (let i = 0; i < 40 && !sent.some((s) => s.method === 'setChatMenuButton'); i++) await new Promise((r) => setTimeout(r, 25));
    const scopes = sent.filter((s) => s.method === 'setMyCommands').map((s) => s.scope?.type);
    assert.ok(scopes.includes('all_group_chats') && scopes.includes('all_private_chats'));
    assert.equal(last('setChatMenuButton').menu_button.web_app.url, 'https://film.example');
  });

  await step('toegang: zonder code komt niemand binnen, met code of uitnodigingslink wel', async () => {
    await dm(vreemde, 'iets leuks voor vanavond?');
    assert.match(last('sendMessage').text, /🔒/);
    assert.equal(aiHits.length, 0, 'een vreemde kost je geen tegoed bij het taalmodel');
    await dm(vreemde, '/tips');
    assert.match(last('sendMessage').text, /🔒/);
    await dm(bors, '/start popcorn-3');
    assert.match(last('sendMessage').text, /Welkom, Bors/);
    await dm(bors, '/uitnodigen');
    assert.match(last('sendMessage').text, /t\.me\/e2e_film_bot\?start=popcorn-3/);
    const web = browser();
    assert.equal((await web('GET', '/state')).status, 401);
    assert.equal((await web('POST', '/login', { code: 'fout' })).status, 403);
  });

  await step('polling: berichten komen ook binnen zonder webhook', async () => {
    sent.length = 0;
    updates.push({ update_id: 5, message: { message_id: 1, chat: { id: 11, type: 'private' }, from: bors, text: '/watchlist' } });
    for (let i = 0; i < 60 && !last('sendMessage'); i++) await new Promise((r) => setTimeout(r, 25));
    assert.match(last('sendMessage').text, /watchlist is leeg/);
  });

  let welcome;
  await step('groep: welkom (één keer), leden melden zich met een knop en mogen meteen meedoen', async () => {
    await hook({ my_chat_member: { chat: group, from: vreemde, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member' } } });
    assert.match(last('sendMessage').text, /🔒/, 'een vreemde kan de bot niet in zijn eigen groep gebruiken');
    await hook({ my_chat_member: { chat: group, from: bors, old_chat_member: { status: 'left' }, new_chat_member: { status: 'member' } } });
    show('welkom');
    welcome = last('sendMessage');
    assert.match(welcome.text, /Doen mee: <b>Bors<\/b>/);
    await say(bors, '/start@e2e_film_bot start');
    assert.equal(sent.length, 0, 'niet twee keer hetzelfde welkom');
    await press(lisa, { message_id: 50 }, 'G:0:j');
    await press(tim, { message_id: 50 }, 'G:0:j');
    assert.match(last('editMessageText').text, /Bors, Lisa &lt;3 en Tim/);
    await dm(lisa, '/watchlist');
    assert.match(last('sendMessage').text, /watchlist is leeg/, 'wie in de groep zit heeft de code niet nodig');
  });

  await step('groep: de bot zwijgt bij gewone gesprekken en commando\'s van andere bots', async () => {
    for (const text of ['hoi allemaal', 'Dune\nHeat\nInception\nTenet', '/samen@andere_bot', '/iets_onbekends', '/tipsy']) { await say(lisa, text); assert.equal(sent.length, 0, text); }
    assert.equal(aiHits.length, 0);
    await say(lisa, '/koppel ABCDEF');
    assert.match(last('sendMessage').text, /persoonlijk/);
  });

  await step('ieder zijn eigen lijst en archief, ook met knoppen in de groep', async () => {
    await dm(bors, '/gezien inception'); await press(bors, { message_id: 60 }, 's:movie:27205:2', { id: 11, type: 'private' });
    await say(lisa, '/zoek interstellar'); show('/zoek');
    const m = { message_id: 61, ...last('sendMessage') };
    await press(lisa, m, 't:movie:157336');
    assert.match(btn(last('editMessageReplyMarkup'), /^📌 1 Interstellar/), /^t:/);
    m.reply_markup = last('editMessageReplyMarkup').reply_markup;
    await press(tim, m, 't:movie:157336');
    btn(last('editMessageReplyMarkup'), /^📌 2 Interstellar/);
    assert.match(last('answerCallbackQuery').text, /jouw watchlist/);
    await dm(bors, '/watchlist'); assert.match(last('sendMessage').text, /leeg/, 'Bors heeft niets op zijn lijst gezet');
    await dm(lisa, '/watchlist'); assert.match(last('sendMessage').text, /Interstellar/);
    await say(bors, '/watchlist'); show('/watchlist');
    assert.match(last('sendMessage').text, /Willen jullie allebei of allemaal[\s\S]*Interstellar \(2014\)<\/a><\/b> – Lisa &lt;3 en Tim/);
  });

  let vote;
  await step('/samen: kiezen wie meekijkt, stemming, en titels die niemand al zag', async () => {
    await say(bors, '/samen'); show('/samen');
    const setup = { message_id: 70, ...last('sendMessage') };
    assert.equal(buttons(setup).filter((b) => /^✅/.test(b.text)).length, 3, 'iedereen doet standaard mee');
    await press(lisa, setup, btn(setup, /Avontuur/)); show('stemming');
    const next = last('editMessageText');
    assert.match(btn(next, /✅ 🚀 Avontuur/), /^G:1:m:episch/);
    await press(tim, setup, btn(next, /Zoek titels/)); show('stemronde');
    vote = last('editMessageText');
    assert.match(vote.text, /Wat gaan we kijken/);
    assert.match(vote.text, /1\. 🎬 <b><a href="https:\/\/www\.imdb\.com\/title\/tt1157336\/">Interstellar/, 'wat twee mensen willen staat bovenaan');
    assert.match(vote.text, /Lisa &lt;3 📌/);
    assert.ok(!/>Inception \(/.test(vote.text), 'Bors zag Inception al');
    assert.match(vote.text, /<i>Bors vond Inception geweldig<\/i>/);
    assert.match(vote.text, /Nog niet gestemd: Bors, Lisa &lt;3 en Tim/);
  });

  await step('stemmen: per persoon, intrekbaar, en unaniem is meteen de winnaar', async () => {
    const msg = { message_id: vote.message_id };
    const up = btn(vote, /👍 1\./), down = up.replace(':u:', ':d:');
    await press(bors, msg, down);
    assert.match(last('editMessageText').text, /👎 Bors[\s\S]*Nog niet gestemd: Lisa &lt;3 en Tim/);
    await press(bors, msg, up); assert.match(last('editMessageText').text, /➡️ 👍 Bors(?! ·)/, 'stem gewijzigd, niet dubbel');
    await press(bors, msg, up); assert.match(last('answerCallbackQuery').text, /ingetrokken/);
    await press(bors, msg, vote.reply_markup.inline_keyboard.at(-1).at(-1).callback_data);
    assert.match(last('answerCallbackQuery').text, /Nog niemand/);
    await press(bors, msg, up); await press(lisa, msg, up); await press(tim, msg, up); show('unaniem');
    assert.match(last('editMessageText').text, /Uitslag[\s\S]*🏆 <a[^>]+>Interstellar \(2014\)<\/a> – 👍 3 · 👎 0/);
    assert.match(last('sendMessage').text, /Iedereen wil deze![\s\S]*Interstellar/);
    await press(tim, msg, up); assert.match(last('answerCallbackQuery').text, /al klaar/);
    await press(tim, msg, up.replace(':u:0', ':o')); assert.match(last('editMessageText').text, /Wat gaan we kijken/, 'heropend');
    await press(tim, msg, up.replace(':u:0', ':k')); assert.match(last('sendMessage').text, /Het wordt:/);
  });

  await step('samen gezien: iedereen geeft zijn eigen oordeel in één bericht', async () => {
    await press(lisa, { message_id: 80 }, 'a:movie:157336'); show('gezien');
    const card = last('sendMessage');
    assert.match(card.text, /wat vonden jullie\?[\s\S]*👁 Lisa/);
    await press(tim, { message_id: 80 }, 'a:movie:157336');
    assert.equal(last('sendMessage'), undefined, 'geen tweede bericht');
    assert.match(last('editMessageText').text, /👁 Lisa &lt;3\n👁 Tim/);
    await press(lisa, { message_id: 81 }, 's:movie:157336:2'); await press(tim, { message_id: 81 }, 's:movie:157336:-1');
    assert.match(last('editMessageText').text, /❤️ Lisa &lt;3\n👎 Tim/);
    await say(bors, '/smaak'); show('/smaak');
    assert.match(last('sendMessage').text, /Lisa &lt;3 &amp; Tim: <b>0%<\/b> eens \(1\)[\s\S]*niet uit[\s\S]*Interstellar/);
  });

  await step('/stem met eigen titels, /tips, /bios, /wanneer, /leden en /meldingen', async () => {
    await say(tim, '/stem Heat, Paddington, Bestaat Niet Echt'); show('/stem');
    assert.match(sent.find((s) => /Niet gevonden/.test(s.text)).text, /Bestaat Niet Echt/);
    assert.match(last('sendMessage').text, /1\. 🎬 <b>.*Heat[\s\S]*2\. 🎬 <b>.*Paddington/);
    assert.ok(!buttons(last('sendMessage')).some((b) => /Andere titels/.test(b.text)));
    await say(tim, '/stem Heat'); assert.match(last('sendMessage').text, /minstens twee/);
    await say(lisa, '/tips'); show('/tips');
    const tips = last('sendMessage');
    assert.match(tips.text, /Nieuw voor jullie samen/);
    await press(bors, { message_id: 90, ...tips }, btn(tips, /Stem over/));
    assert.match(last('sendMessage').text, /Wat gaan we kijken/);
    await say(lisa, '/bios'); show('/bios'); assert.match(last('sendMessage').text, /Oppenheimer[\s\S]*Vue Nijmegen/);
    await say(lisa, '/wanneer');
    assert.equal(last('sendPoll').options.length, 8); assert.equal(last('sendPoll').is_anonymous, false);
    await say(lisa, '/leden'); assert.match(last('sendMessage').text, /Bors, Lisa &lt;3 en Tim/);
    await say(lisa, '/meldingen'); await press(lisa, { message_id: 91 }, 'G:0:o:off'); assert.match(last('editMessageText').text, /Nu: <b>Uit/);
    await say(lisa, '/help'); assert.match(last('sendMessage').text, /\/samen/);
  });

  await step('groepsgesprek: bij @naam, antwoord of /vraag; eigen geheugen; privégesprek blijft privé', async () => {
    ai.script = [aiText('Privé antwoord.')]; await dm(bors, 'mijn geheim'); aiHits.length = 0;
    ai.script = [aiTool('group_recommend', { kind: 'home', without: ['Tim'] }), aiTool('start_vote', { titles: [{ type: 'movie', id: 949 }, { type: 'movie', id: 116149 }] }), aiText('Stem maar!')];
    await say(lisa, '@e2e_film_bot wat kijken wij zonder Tim?'); show('gesprek');
    assert.match(aiHits[0].messages[0].content, /GROEPSCHAT/);
    assert.match(aiHits[0].messages.at(-1).content, /leden: Bors, Lisa <3, Tim;.*dit bericht is van Lisa <3\]\n\nLisa <3: wat kijken wij zonder Tim\?$/);
    assert.ok(!JSON.stringify(aiHits).includes('mijn geheim'), 'privégesprek komt niet in de groep');
    const tools = aiHits[0].tools.map((t) => t.function.name);
    assert.ok(tools.includes('start_vote') && !tools.includes('search_archive') && !tools.includes('set_tip_schedule'));
    const fits = JSON.parse(aiHits[1].messages.at(-1).content).results[0].fits;
    assert.deepEqual(Object.keys(fits), ['Bors', 'Lisa <3']);
    assert.ok(sent.some((s) => /Wat gaan we kijken/.test(s.text || '')));
    assert.equal(last('sendMessage').text, 'Stem maar!'); assert.ok(last('sendMessage').reply_parameters.message_id);
    ai.script = [aiText('Graag gedaan.')]; aiHits.length = 0;
    await say(tim, 'dankje!', { reply_to_message: { from: { id: 123, is_bot: true }, text: 'Stem maar!' } });
    assert.ok(aiHits[0].messages.some((m) => m.content === 'Stem maar!' || /^Stem maar!/.test(m.content || '')), 'de groep heeft één gesprek');
    ai.script = [aiText('Heat.')]; await say(tim, '/vraag langste film?'); assert.equal(last('sendMessage').text, 'Heat.');
  });

  await step('inloggen: link uit /web, meerdere apparaten tegelijk, Telegram Mini App', async () => {
    await dm(lisa, '/web'); show('/web');
    const url = buttons(last('sendMessage')).find((b) => b.url).url, code = new URL(url).searchParams.get('login');
    const laptop = browser(), phone = browser();
    assert.equal((await laptop('POST', '/login', { code })).status, 200);
    assert.equal((await phone('POST', '/login', { code })).status, 403, 'de link werkt één keer');
    await dm(lisa, '/web');
    await phone('POST', '/login', { code: new URL(buttons(last('sendMessage')).find((b) => b.url).url).searchParams.get('login') });
    for (const b of [laptop, phone]) assert.equal((await b('GET', '/state')).data.telegram.name, 'Lisa <3', 'beide apparaten blijven ingelogd');
    const s = (await laptop('GET', '/state')).data;
    assert.deepEqual((await laptop('GET', `/state?v=${s.version}`)).data, { unchanged: true });
    await phone('POST', '/logout'); assert.equal((await phone('GET', '/state')).status, 401);

    const sign = (user, date = Math.floor(Date.now() / 1000)) => { const p = { auth_date: String(date), query_id: 'x', user: JSON.stringify(user) };
      const secret = createHmac('sha256', 'WebAppData').update('123:e2e').digest();
      return new URLSearchParams({ ...p, hash: createHmac('sha256', secret).update(Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join('\n')).digest('hex') }).toString(); };
    const app = browser();
    assert.equal((await app('POST', '/login/telegram', { initData: sign(tim).replace('Tim', 'Bob') })).status, 403, 'vervalst');
    assert.equal((await app('POST', '/login/telegram', { initData: sign(tim, 1000) })).status, 403, 'verlopen');
    assert.equal((await app('POST', '/login/telegram', { initData: sign(vreemde) })).status, 403, 'geen lid');
    const r = await app('POST', '/login/telegram', { initData: sign(tim) }, { 'x-forwarded-proto': 'https' });
    assert.match(r.set, /SameSite=None; Partitioned; .*Secure/);
    assert.equal((await app('GET', '/state')).data.telegram.name, 'Tim');
    assert.equal((await app('POST', '/watchlist', { type: 'movie', id: 949 }, { origin: 'https://kwaad.example' })).status, 403, 'andere site mag niets wijzigen');
  });

  await step('website: tabblad Samen, stemming naar de groep, en groepen van anderen blijven dicht', async () => {
    const web = browser();
    await web('POST', '/login', { code: 'POPCORN-3' });
    await web('POST', '/watchlist', { type: 'movie', id: 949 });
    assert.deepEqual((await web('GET', '/state')).data.groups, []);
    assert.equal((await web('GET', `/groups/${GROUP}/overview`)).status, 404);
    const { code } = (await web('POST', '/link-code')).data;
    await dm(bors, `/koppel ${code}`); assert.match(last('sendMessage').text, /Gekoppeld/);
    const s = (await web('GET', '/state')).data;
    assert.deepEqual(s.groups[0].members.map((m) => [m.name, m.me]), [['Bors', true], ['Lisa <3', false], ['Tim', false]], 'koppelen verandert niets aan de groep');
    assert.deepEqual(s.watchlist.map((m) => m.title), ['Heat']); assert.ok(s.archive.some((m) => m.title === 'Inception'));
    const id = s.groups[0].id, picks = (await web('POST', `/groups/${id}/picks`, { moods: [] })).data.results;
    assert.ok(picks.length && picks.every((m) => m.by.length === 3 && !['Inception', 'Interstellar'].includes(m.title)));
    assert.equal((await web('POST', `/groups/${id}/picks`, { members: [s.groups[0].members[0].id] })).data.results[0].by.length, 1);
    const o = (await web('GET', `/groups/${id}/overview`)).data;
    assert.ok(o.watchlist.some((m) => m.title === 'Heat' && m.wants.length === 1));
    assert.equal((await web('POST', `/groups/${id}/vote`, { titles: [{ type: 'movie', id: 949 }] })).status, 400);
    sent.length = 0;
    assert.equal((await web('POST', `/groups/${id}/vote`, { titles: picks.slice(0, 2) })).status, 200);
    assert.equal(last('sendMessage').chat_id, GROUP); assert.match(last('sendMessage').text, /Wat gaan we kijken/);
  });

  await step('webchat: een traag antwoord komt alsnog, een taalmodel dat zwijgt laat niemand eindeloos wachten', async () => {
    const web = browser(), other = browser();
    for (const b of [web, other]) await b('POST', '/login', { code: 'popcorn-3' });
    ai.script = [aiText('Daar ben ik.')]; ai.slow = 350; aiHits.length = 0;
    assert.deepEqual((await web('POST', '/chat', { text: 'hoi', id: 'traag-0001' })).data, { pending: true });
    await web('POST', '/chat', { text: 'hoi', id: 'traag-0001' });
    let r; for (let i = 0; i < 10 && !r?.reply; i++) r = (await web('GET', '/chat/traag-0001')).data;
    assert.equal(r.reply, 'Daar ben ik.'); assert.equal(aiHits.length, 1, 'zelfde id: niet dubbel verstuurd');
    assert.equal((await other('GET', '/chat/traag-0001')).status, 404, 'een ander kan het antwoord niet ophalen');
    ai.slow = 5000; r = null;
    const t = Date.now(); await web('POST', '/chat', { text: 'hallo?', id: 'stil-00001' });
    for (let i = 0; i < 40 && !r?.reply; i++) r = (await web('GET', '/chat/stil-00001')).data;
    assert.match(r.reply, /geen antwoord of doet er te lang over/); assert.ok(Date.now() - t < 4000, `duurde ${Date.now() - t} ms`);
    ai.slow = 0; ai.script = [aiText('Weer wakker.')];
    assert.equal((await web('POST', '/chat', { text: 'en nu?' })).data.reply, 'Weer wakker.', 'de rij zit niet vast');
  });

  await step('wegvegen in een groep: "geen zin in" blokkeert niet, "niet mijn smaak" wel', async () => {
    const out = JSON.parse(await run(`import * as db from './src/db.js'; import { groupPicks } from './src/recommend.js';
      const us = db.groupUsers(${GROUP}).slice(0, 2), bors = db.userByChat(11), m = { type: 'movie', id: 577922, title: 'Tenet' }, find = async () => (await groupPicks(us, { kind: 'new', count: 8 })).results.find((x) => x.id === m.id)?.by.find((x) => x.name === 'Bors').level ?? null;
      const a = await find(); db.hideItem(bors.id, m); const b = await find(); db.hideItem(bors.id, m, 'taste'); const c = await find(); db.unhideItem(bors.id, 'movie', m.id);
      db.hideItem(bors.id, m); db.db.prepare('UPDATE taste SET rated_at = 1').run(); const d = db.getHidden(bors.id).length; db.unhideItem(bors.id, 'movie', m.id); console.log(JSON.stringify([a !== null, b, c, d]));`));
    assert.deepEqual(out, [true, 'mwah', null, 0]);
  });

  await step('uit zichzelf: groepstips één keer, en de dag erna "hoe was hij?"', async () => {
    const code = `import * as db from './src/db.js'; import { sendGroupTips, askAfterwards } from './src/group.js'; import { isGroupDue } from './src/notify.js';`;
    sent.length = 0;
    const out = await run(`${code} for (const u of db.groupUsers(${GROUP})) { db.archiveItem(u.id, { type: 'movie', id: 603, title: 'The Matrix' }, 2); }
      const g = db.getGroup(${GROUP}); console.log(JSON.stringify([await sendGroupTips(g), await sendGroupTips(g), await sendGroupTips(g), await sendGroupTips(g), isGroupDue({ notify: 'weekly' }, new Date('2026-12-04T17:30:00+01:00')), isGroupDue({ notify: 'weekly' }, new Date('2026-12-03T17:30:00+01:00'))]));`);
    show('groepstips');
    const r = JSON.parse(out);
    assert.equal(r[0], true); assert.equal(r[3], false, 'op een gegeven moment is alles gemeld'); assert.deepEqual(r.slice(4), [true, false]);
    const heads = sent.filter((s) => /iets voor jullie allemaal/.test(s.text)); assert.ok(new Set(heads.map((h) => h.text)).size === heads.length);
    sent.length = 0;
    const asked = await run(`${code} db.db.prepare("UPDATE rounds SET updated_at = updated_at - 72000000").run(); const rounds = db.roundsToAsk(); const a = []; for (const x of rounds) a.push(await askAfterwards(x)); console.log(JSON.stringify([rounds.length, a, db.roundsToAsk().length]));`);
    assert.deepEqual(JSON.parse(asked), [1, [true], 0]); assert.match(last('sendMessage').text, /Interstellar.*hoe was hij/);
  });

  await step('groep wordt supergroep, lid vertrekt, bot eruit', async () => {
    await hook({ message: { chat: group, from: bors, migrate_to_chat_id: -1002 } });
    group.id = -1002;
    await hook({ message: { chat: group, from: tim, left_chat_member: tim } });
    await say(bors, '/leden'); assert.match(last('sendMessage').text, /<b>Bors en Lisa &lt;3<\/b>/);
    await hook({ my_chat_member: { chat: group, from: bors, old_chat_member: { status: 'member' }, new_chat_member: { status: 'kicked' } } });
    const g = new DatabaseSync(DB, { readOnly: true }).prepare('SELECT chat_id, enabled FROM groups').all();
    assert.deepEqual(g.map((x) => [x.chat_id, x.enabled]), [[-1002, 0]]);
  });

  await step('taalmodel: bij een limiet springt de volgende aanbieder in, ook midden in een beurt', async () => {
    aiHits.length = 0;
    const out = await run(`import { LLM } from './src/config.js'; import * as db from './src/db.js'; import { chat } from './src/chat.js';
      const [a] = LLM.chain; LLM.chain.push({ ...a, provider: 'Reserve', model: 'reserve' });
      console.log(await chat(db.userByChat(11), 'hoi', { showCards: async () => {} }));`.replace('const [a]', `await fetch('${mockUrl}/llm/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' }); const [a]`));
    assert.equal(out, 'Oké.');
    ai.script = [(req) => { ai.down.add('e2e-model'); return aiTool('get_watchlist', {}); }, (req) => {
      assert.equal(req.model, 'reserve'); assert.ok(req.messages.every((m) => !m.tool_calls && m.role !== 'tool' && !('llm' in m)), 'tool-aanroepen van de ander gaan als tekst mee');
      assert.match(req.messages.at(-1).content, /antwoord van de app op get_watchlist: .*Heat/); return aiText('Je hebt Heat nog staan.'); }];
    assert.equal(await run(`import { LLM } from './src/config.js'; import * as db from './src/db.js'; import { chat } from './src/chat.js';
      LLM.chain.push({ ...LLM.chain[0], provider: 'Reserve', model: 'reserve' }); console.log(await chat(db.userByChat(11), 'wat staat er op mijn lijst?', { showCards: async () => {} }));`), 'Je hebt Heat nog staan.');
  });

  await step('Claude: eigen API, met tools en denkstappen, en een duidelijke melding als het tegoed op is', async () => {
    const thinking = { type: 'thinking', thinking: '', signature: 'sig' }, use = { type: 'tool_use', id: 'toolu_1', name: 'get_watchlist', input: {} };
    claudeScript.push({ stop_reason: 'tool_use', content: [thinking, { type: 'text', text: 'Even kijken.' }, use] }, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Heat staat er nog.' }] }, { status: 400, message: 'Your credit balance is too low' });
    const extra = { ANTHROPIC_API_KEY: 'sk-ant', ANTHROPIC_API_BASE: `${mockUrl}/claude`, LLM_BASE_URL: '', LLM_API_KEY: '', LLM_MODEL: '' };
    Object.assign(env, extra);
    const out = await run(`import { LLM } from './src/config.js'; import * as db from './src/db.js'; import { chat } from './src/chat.js'; const u = db.userByChat(11), h = { showCards: async () => {} };
      db.setChat(u.id, [{ role: 'assistant', content: 'Een tip uit mezelf.' }]);
      console.log(JSON.stringify([LLM.model, await chat(u, 'wat staat er op mijn lijst?', h), await chat(u, 'en nu?', h)]));`);
    const [model, reply, broke] = JSON.parse(out);
    assert.equal(model, 'claude-haiku-5-5'); assert.equal(reply, 'Heat staat er nog.'); assert.match(broke, /tegoed bij Claude is op/);
    assert.deepEqual([claudeHits[0].key, claudeHits[0].version], ['sk-ant', '2023-06-01']);
    assert.match(claudeHits[0].system[0].text, /filmvriend/); assert.ok(claudeHits[0].tools.every((t) => t.input_schema.type === 'object'));
    assert.deepEqual(claudeHits[1].messages.at(-2).content[0], thinking, 'denkstap gaat ongewijzigd terug');
    assert.equal(claudeHits[1].messages.at(-1).content[0].tool_use_id, 'toolu_1'); assert.match(claudeHits[1].messages.at(-1).content[0].content, /Heat/);
  });

  await step('bestaande database: sessies en lijsten blijven, een groep is geen persoon meer', async () => {
    const old = new DatabaseSync(OLD);
    old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, token TEXT UNIQUE, telegram_chat_id INTEGER UNIQUE, telegram_name TEXT, created_at INTEGER NOT NULL, services TEXT, notify TEXT, last_tip_at INTEGER);
      CREATE TABLE watchlist (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, type TEXT NOT NULL, id INTEGER NOT NULL, title TEXT NOT NULL, year TEXT, poster TEXT, rating REAL, watched INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL, PRIMARY KEY (user_id, type, id));
      INSERT INTO users (id, token, telegram_chat_id, telegram_name, created_at) VALUES (1, 'oud', 77, '@bors', 1), (2, 'groepweb', -500, '@lisa', 1), (3, NULL, 88, 'Tim', 1);
      INSERT INTO watchlist (user_id, type, id, title, added_at) VALUES (1, 'movie', 949, 'Heat', 1), (2, 'movie', 13, 'Forrest Gump', 1);`);
    old.close();
    const out = JSON.parse(await run(`import * as db from './src/db.js'; const a = db.userByToken('oud'), b = db.userByToken('groepweb');
      console.log(JSON.stringify([a.id, db.getWatchlist(1)[0].title, b.id, b.telegram_chat_id, db.getWatchlist(2).length, db.telegramUsers().map((u) => u.id)]));`, OLD));
    assert.deepEqual(out, [1, 'Heat', 2, null, 1, [1, 3]]);
  });

  assert.deepEqual(problems, [], 'Telegram zou deze berichten weigeren');
  console.log(`\n✅ ${passed} groepsscenario's geslaagd`);
} catch (err) {
  process.env.VERBOSE = '1'; show('laatste bot-uitvoer vóór de fout');
  console.error('\n❌ MISLUKT:', err.stack || err.message);
  process.exitCode = 1;
} finally {
  server.kill(); mock.close(); mock.closeAllConnections(); wipe();
}
