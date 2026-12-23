// Stelt de Telegram-webhook met de hand in:  npm run webhook -- https://jouw-domein   (of: npm run webhook -- delete)
// Meestal niet nodig: met PUBLIC_URL doet de server dit zelf, en zonder haalt hij de berichten zelf op.
import { PORT } from '../src/config.js';
import { tg, setWebhook } from '../src/telegram.js';
import { setCommands } from '../src/bot.js';

const arg = process.argv[2];
const codespace = process.env.CODESPACE_NAME && `https://${process.env.CODESPACE_NAME}-${PORT}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`;
try {
  if (arg === 'delete') {
    await tg('deleteWebhook');
    console.log('Webhook verwijderd.');
  } else {
    const base = (arg || codespace || '').replace(/\/+$/, '');
    if (!/^https:\/\//.test(base)) throw new Error('Geef een publieke https-URL mee: npm run webhook -- https://jouw-domein');
    await setWebhook(base);
    await setCommands();
    const info = await tg('getWebhookInfo');
    console.log(`Webhook ingesteld op ${info.url}`);
    if (info.last_error_message) console.log(`Laatste fout volgens Telegram: ${info.last_error_message}`);
  }
} catch (err) {
  console.error(`Mislukt: ${err.message}`);
  process.exit(1);
}
