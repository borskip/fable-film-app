# fable-film-app

Biosapp voor vrienden: zoek films en series, houd een watchlist bij op de website en via een Telegram-bot. Beide blijven gelijk zodra je ze koppelt.

## Starten

Vereist Node.js 22.13 of nieuwer. Er zijn geen npm-dependencies.

```bash
cp .env.example .env.local   # vul TMDB_API_KEY en TELEGRAM_BOT_TOKEN in
npm start                    # http://localhost:3000
```

- **TMDb-key**: gratis via <https://www.themoviedb.org/settings/api> (v3-key of v4 Read Access Token).
- **Telegram-token**: maak een bot bij [@BotFather](https://t.me/BotFather).

Zonder TMDb-key werkt zoeken niet; zonder Telegram-token werkt alleen de website.

## Telegram-bot aansluiten

De bot ontvangt berichten via een webhook, dus de server moet publiek bereikbaar zijn over https.

```bash
npm run webhook -- https://jouw-domein   # in een Codespace mag de URL weg: die wordt zelf afgeleid
npm run webhook -- delete                # webhook weer verwijderen
```

In een Codespace moet poort 3000 op **Public** staan, anders kan Telegram er niet bij.

Koppelen: klik op de website op **Telegram**, genereer een code en stuur `/koppel CODE` naar de bot. Een watchlist die je al in de chat had opgebouwd wordt samengevoegd.

## Tips op jouw smaak

Het tabblad **Voor jou** geeft kijktips die alleen op je eigen streamingdiensten staan (standaard Netflix, Prime Video, Disney+, HBO Max en NPO; aan te passen per gebruiker).

- Beoordeel titels met ❤️ 👍 👎, overal in de app of in één keer onder **Smaak afstemmen**. Met **✕ Niet voor mij** verberg je een tip zonder oordeel.
- Uit je beoordelingen wordt een smaakprofiel opgebouwd (genres en trefwoorden). Kandidaten komen uit TMDb: titels die lijken op wat je goed vond, plus populaire titels in je favoriete genres. Wat je al beoordeeld hebt of op je watchlist staat valt weg.
- In Telegram: `/tips` (of `/tips films`, `/tips series`). Markeer je iets als gezien, dan vraagt de bot wat je ervan vond.

De logica staat in `src/recommend.js`; de diensten en hun TMDb-id's in `src/services.js`.

## Testen

```bash
npm test
```

Start de echte server met een aparte database (`data/e2e.db`) en speelt web- en botscenario's af. Telegram wordt altijd lokaal nagebootst; TMDb ook, tenzij er een key in `.env.local` staat.

## Opbouw

| Pad | Inhoud |
| --- | --- |
| `server.js` | HTTP-server, API-routes, statische bestanden |
| `src/db.js` | SQLite (`node:sqlite`): gebruikers, koppelcodes, watchlist, TMDb-cache |
| `src/tmdb.js` | TMDb-client met cache en terugval bij storing |
| `src/bot.js` | Telegram-bot: zoeken, watchlist, koppelen |
| `public/` | Website (zonder build-stap) |
| `scripts/webhook.js` | Webhook instellen of verwijderen |
