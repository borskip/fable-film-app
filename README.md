# fable-film-app

Biosapp voor vrienden: houd bij wat je wilt zien en wat je gezien hebt, en krijg tips over wat nieuw is op je streamingdiensten en wat er in de bioscoop draait, afgestemd op je smaak. Op de website en via een Telegram-bot, en met allebei kun je gewoon praten; ze blijven gelijk zodra je ze koppelt.

## Starten

Vereist Node.js 22.13 of nieuwer. Er zijn geen npm-dependencies.

```bash
cp .env.example .env.local   # vul de sleutels in
npm start                    # http://localhost:3000
```

- **TMDb-key**: gratis via <https://www.themoviedb.org/settings/api> (v3-key of v4 Read Access Token).
- **Telegram-token**: maak een bot bij [@BotFather](https://t.me/BotFather).
- **Taalmodel** (om vrij te chatten met de bot): een sleutel van een aanbieder met een gratis laag. Vul er één in: `GROQ_API_KEY` ([Groq](https://console.groq.com/keys), aanrader), `GEMINI_API_KEY` ([Google AI Studio](https://aistudio.google.com/apikey)) of `OPENROUTER_API_KEY` ([OpenRouter](https://openrouter.ai/keys)). Gratis lagen hebben een limiet per minuut en per dag, en sommige aanbieders mogen gratis verkeer gebruiken om hun modellen te verbeteren.

Zonder TMDb-key werkt zoeken niet; zonder Telegram-token werkt alleen de website; zonder sleutel voor een taalmodel werkt de bot met commando's en knoppen, maar kun je er niet vrij mee chatten.

## Watchlist en archief

- **Watchlist**: wat je nog wilt zien.
- **Archief**: wat je gezien hebt, met je oordeel (❤️ geweldig, 👍 leuk, 👎 niks, of geen oordeel) en de datum. Geef je ergens een oordeel, dan verhuist de titel vanzelf van je watchlist naar je archief. Het archief is doorzoekbaar en te filteren, en het voedt je tips.
- **Lijst importeren**: plak een lijst met titels (één per regel, eventueel met jaartal en een eigen oordeel zoals ❤️, sterren of `8/10`). De app zoekt de titels erbij en laat je het resultaat controleren voordat er iets wordt opgeslagen. In Telegram stuur je de lijst gewoon als bericht.
- **✕ Niet voor mij**: verbergt een tip en telt licht mee als afkeur.

## Tips op jouw smaak

Uit je archief wordt een smaakprofiel opgebouwd: per genre, thema, regisseur/acteur, decennium en taal hoe goed dat bij je valt. Kandidaten komen uit TMDb en krijgen een score; wat je al kent valt weg.

Tips gaan standaard alleen over wat **nieuw** is, en alleen over wat bij je smaak past:

- **Nieuw op je diensten**: titels (en nieuwe seizoenen) die de afgelopen 30 dagen op je eigen diensten zijn gekomen. De datum waarop iets erbij kwam komt van JustWatch; TMDb kent die niet. Een nieuw seizoen van een serie die je goed vond komt ook langs, ook al staat de serie in je archief.
- **In de bioscoop**: wat er de komende week draait bij Pathé Nijmegen, Vue Nijmegen en LUX, met speeltijden en boekingslink.
- **Wat kijk ik vanavond?** Kies een stemming: drie titels die deze maand nieuw zijn op je diensten of op je watchlist staan. Met 🎟 *Naar de bios* krijg je wat er vandaag draait.
- **Smaak afstemmen** laat bekende titels zien om snel te beoordelen.
- Ouder werk en klassiekers tipt de chat alleen als je daar zelf om vraagt.
- Standaard staan Netflix, Prime Video, Disney+, HBO Max en NPO aan; per gebruiker aan te passen.

Bronnen en hun grenzen:

- **JustWatch** heeft geen officiële API. De app vraagt per dag op wat er nieuw is en wacht vijf seconden tussen verzoeken; de eerste keer duurt het vullen van een maand dus een paar minuten (op de achtergrond, tot die tijd valt de app terug op nieuwe releases via TMDb). Daarna is het één verzoek per dag.
- **Pathé en Vue** worden gelezen via de JSON die hun eigen websites gebruiken; speeltijden voor de komende drie dagen, daarna alleen op welke dagen een film draait.
- **LUX** schermt zijn agenda af; de app leest alleen het programma van vandaag van de homepage.
- Films uit de bioscoop worden via titel, jaar, speelduur en regisseur aan TMDb gekoppeld. Een enkele film (of een evenement zoals opera) kan daardoor ontbreken.
- Breekt een van de bronnen, dan gaan de andere gewoon door. `GET /api/sources` laat zien hoe ze ervoor staan.

De tips worden volledig door de app zelf berekend, zonder taalmodel. De logica staat in `src/recommend.js`; de diensten en hun TMDb-id's in `src/services.js`.

## Telegram-bot

De bot ontvangt berichten via een webhook, dus de server moet publiek bereikbaar zijn over https.

```bash
npm run webhook -- https://jouw-domein   # in een Codespace mag de URL weg: die wordt zelf afgeleid
npm run webhook -- delete                # webhook weer verwijderen
```

In een Codespace moet poort 3000 op **Public** staan, anders kan Telegram er niet bij. Draai `npm run webhook` opnieuw nadat je het bot-token hebt vervangen.

### Live zetten op Fly.io

De app moet blijven draaien (webhook, dagelijkse JustWatch-ronde, tips uit zichzelf) en heeft een vaste schijf nodig voor de database. `Dockerfile` en `fly.toml` staan klaar: één machine in Amsterdam die niet in slaap valt, met een volume op `/data`.

```bash
fly launch --copy-config --no-deploy              # kies zo nodig een andere app-naam
fly volumes create data --region fra --size 1     # 1 GB voor data/app.db
fly secrets set TMDB_API_KEY=... TELEGRAM_BOT_TOKEN=... GEMINI_API_KEY=...
fly deploy --ha=false                             # één machine: de database is één bestand
npm run webhook -- https://<app>.fly.dev          # lokaal, met hetzelfde bot-token in .env.local
```

Een bot heeft maar één webhook: na de laatste stap komen berichten bij Fly aan en niet meer in je Codespace.

Koppelen: klik op de website op **Telegram**, genereer een code en stuur `/koppel CODE` naar de bot. Watchlist en archief uit de chat worden samengevoegd met je webaccount.

| In de chat | Wat er gebeurt |
| --- | --- |
| Vrije tekst | Gesprek met het taalmodel: "iets spannends voor vanavond, niet te lang", "gisteren Dune gezien, geweldig", "is The Bear iets voor mij?". Het kent je smaak, watchlist en archief via de app, haalt zijn tips uit dezelfde tip-engine als de website en kan in je lijsten schrijven. |
| Een lijst met titels | Import naar je archief, na bevestiging |
| `/tips` | Nieuw op je diensten én in de bios, op jouw smaak |
| `/nieuw`, `/bios` | Alleen nieuw op je diensten, of alleen de bioscoop |
| `/vanavond` | Drie titels voor nu, op jouw stemming (ook 🎟 naar de bios) |
| `/tip` | Eén tip |
| `/watchlist`, `/archief [titel]` | Je lijsten bekijken en bijwerken |
| `/gezien Titel`, `/zoek Titel` | Archiveren of opzoeken zonder taalmodel |
| `/meldingen` | Uit, elke vrijdag (17:00) of elke avond (19:00): dan kijkt de bot wat er nieuw is en in de bios draait, en stuurt alleen als er iets echt bij je past een persoonlijk bericht (geschreven door het taalmodel) met kaarten |
| `/reset` | Het gesprek opnieuw beginnen |

**Chatten kan ook op de website** (tabblad 💬 Chat). Website en Telegram delen één gesprek: wat je op de een zegt, weet de bot op de ander, en een melding uit zichzelf staat er ook in, zodat "zet die eerste op mijn lijst" gewoon werkt.

Tips uit zichzelf worden alleen verstuurd zolang de server draait. Van een gesprek bewaart de app alleen de tekst van de laatste beurten, twaalf uur lang. Een ander model of een andere aanbieder met een OpenAI-compatibele API instellen kan met `LLM_MODEL`, `LLM_BASE_URL` en `LLM_API_KEY` (zie `.env.example`).

## Testen

```bash
npm test
```

Start de echte server met een aparte database (`data/e2e.db`) en speelt web-, bot- en chatscenario's af. TMDb, Telegram en het taalmodel worden lokaal nagebootst: er gaan geen echte berichten uit en het kost niets.

## Opbouw

| Pad | Inhoud |
| --- | --- |
| `server.js` | HTTP-server, API-routes, statische bestanden |
| `src/db.js` | SQLite (`node:sqlite`): gebruikers, watchlist, archief, instellingen, TMDb-cache |
| `src/tmdb.js` | TMDb-client met cache en terugval bij storing |
| `src/recommend.js` | Smaakprofiel, feed, vanavond-keuze, losse tips en meldingen |
| `src/justwatch.js` | Wat er nieuw is op de diensten, met datum (JustWatch) |
| `src/cinema.js` | Programma van Pathé, Vue en LUX, gekoppeld aan TMDb |
| `src/import.js` | Titels herkennen in een geplakte lijst |
| `src/bot.js` | Telegram-bot: commando's, knoppen, kaarten |
| `src/chat.js` | Gesprek met het taalmodel en de tools die het mag gebruiken |
| `src/notify.js` | Planner voor tips uit zichzelf |
| `public/` | Website (zonder build-stap) |
| `scripts/webhook.js` | Webhook en commandomenu instellen of verwijderen |
