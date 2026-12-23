// Controleert je instellingen zonder iets te veranderen:  npm run check
import { TMDB_KEY, TG_TOKEN, LLM, ACCESS_CODE, PUBLIC_URL, TELEGRAM_MODE } from '../src/config.js';
import { tg } from '../src/telegram.js';
import { search } from '../src/tmdb.js';

let bad = 0;
const ok = (text) => console.log(`✅ ${text}`);
const tip = (text) => console.log(`ℹ️  ${text}`);
const wrong = (text) => { bad++; console.log(`❌ ${text}`); };

if (!TMDB_KEY) wrong('TMDB_API_KEY ontbreekt: zonder kan de app geen titels zoeken.');
else await search('inception').then((r) => (r.length ? ok('TMDb werkt') : wrong('TMDb antwoordt, maar vindt niets')), (err) => wrong(`TMDb: ${err.message}`));

if (!TG_TOKEN) wrong('TELEGRAM_BOT_TOKEN ontbreekt: maak een bot bij @BotFather.');
else {
  try {
    const me = await tg('getMe');
    ok(`Telegram-bot: @${me.username}`);
    if (!me.can_join_groups) wrong('De bot mag niet in groepen. @BotFather → /setjoingroups → jouw bot → Enable.');
    if (me.can_read_all_group_messages) ok('De bot hoort in groepen ook @vermeldingen (group privacy staat uit)');
    else tip('Group privacy staat aan. Commando\'s, knoppen, /vraag en antwoorden op de bot werken. Wil je hem ook met @naam kunnen aanspreken: @BotFather → /setprivacy → Disable, en voeg de bot daarna opnieuw toe aan de groep.');
    const hook = await tg('getWebhookInfo');
    if (hook.url) tip(`Webhook: ${hook.url}${hook.last_error_message ? ` – laatste fout: ${hook.last_error_message}` : ''}`);
    else if (!PUBLIC_URL) ok('Geen webhook: de app haalt berichten zelf op, dat werkt overal');
  } catch (err) { wrong(err.message); }
}

if (!LLM.enabled) tip('Geen sleutel voor een taalmodel: de bot werkt met commando\'s en knoppen, zonder vrij chatten.');
for (const llm of LLM.chain) {
  try {
    const res = await fetch(`${llm.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${llm.apiKey}` }, body: JSON.stringify({ model: llm.model, messages: [{ role: 'user', content: 'Zeg alleen: ja' }] }), signal: AbortSignal.timeout(30e3) });
    if (res.ok) ok(`Taalmodel: ${llm.provider}, ${llm.model}`);
    else wrong(`${llm.provider} (${llm.model}) gaf status ${res.status}: ${(await res.text()).slice(0, 200)}`);
  } catch (err) { wrong(`${llm.provider}: ${err.message}`); }
}
if (ACCESS_CODE) ok('Toegangscode ingesteld: alleen jij en je vrienden'); else tip('Geen ACCESS_CODE: iedereen die de bot vindt kan hem gebruiken.');
tip(PUBLIC_URL ? `Website: ${PUBLIC_URL} (berichten: ${TELEGRAM_MODE})` : 'Geen PUBLIC_URL: de website werkt op je eigen computer; in Telegram ontbreekt de knop om hem te openen.');
process.exit(bad ? 1 : 0);
