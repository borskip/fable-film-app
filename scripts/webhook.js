// Stelt de Telegram-webhook in:  npm run webhook -- https://jouw-domein   (of: npm run webhook -- delete)
import { PORT, TG_SECRET } from '../src/config.js';
import { tg } from '../src/bot.js';

const arg = process.argv[2];
const codespace = process.env.CODESPACE_NAME && `https://${process.env.CODESPACE_NAME}-${PORT}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`;
try {
  if (arg === 'delete') {
    await tg('deleteWebhook');
    console.log('Webhook verwijderd.');
  } else {
    const base = (arg || codespace || '').replace(/\/+$/, '');
    if (!/^https:\/\//.test(base)) throw new Error('Geef een publieke https-URL mee: npm run webhook -- https://jouw-domein');
    const url = `${base}/api/telegram/webhook`;
    await tg('setWebhook', { url, secret_token: TG_SECRET, allowed_updates: ['message', 'callback_query'] });
    await tg('setMyCommands', { commands: [
      { command: 'vanavond', description: 'Drie titels voor nu, op jouw stemming' },
      { command: 'tips', description: 'De beste matches op je eigen diensten' },
      { command: 'tip', description: 'Eén tip, nu meteen' },
      { command: 'watchlist', description: 'Wat je nog wilt zien' },
      { command: 'archief', description: 'Wat je gezien hebt' },
      { command: 'gezien', description: 'Iets als gezien archiveren: /gezien Titel' },
      { command: 'meldingen', description: 'Tips uit mezelf aan of uit' },
      { command: 'koppel', description: 'Koppelen met de website: /koppel CODE' },
      { command: 'help', description: 'Uitleg' },
    ] });
    const info = await tg('getWebhookInfo');
    console.log(`Webhook ingesteld op ${info.url}`);
    if (info.last_error_message) console.log(`Laatste fout volgens Telegram: ${info.last_error_message}`);
  }
} catch (err) {
  console.error(`Mislukt: ${err.message}`);
  process.exit(1);
}
