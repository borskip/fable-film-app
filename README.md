# fable-film-app

Biosapp voor vrienden: houd bij wat je wilt zien en wat je gezien hebt, en krijg tips over wat nieuw is op je streamingdiensten en wat er in de bioscoop draait, afgestemd op je smaak. Op de website en via een Telegram-bot, en met allebei kun je gewoon praten; ze blijven gelijk zodra je ze koppelt.

## Starten

Vereist Node.js 22.13 of nieuwer. Er zijn geen npm-dependencies.

```bash
cp .env.example .env.local   # vul de sleutels in
npm run check                # controleert of alles klopt
npm start                    # http://localhost:3000
```

- **`TMDB_API_KEY`**: gratis via <https://www.themoviedb.org/settings/api> (v3-key of v4 Read Access Token).
- **`TELEGRAM_BOT_TOKEN`**: maak een bot bij [@BotFather](https://t.me/BotFather) met `/newbot`.
- **`ACCESS_CODE`**: verzin er een voor jou en je vrienden. Anders kan iedereen die de bot vindt hem gebruiken, op jouw sleutels.
- **Taalmodel** (om vrij te chatten, optioneel): `ANTHROPIC_API_KEY` ([Claude](https://console.anthropic.com), betaald per gebruik en los van een Claude-abonnement), of gratis: `GROQ_API_KEY` ([Groq](https://console.groq.com/keys), aanrader), `GEMINI_API_KEY` ([Google AI Studio](https://aistudio.google.com/apikey)) of `OPENROUTER_API_KEY` ([OpenRouter](https://openrouter.ai/keys)). Vul er gerust meer in: bereikt de eerste zijn gratis limiet, dan springt de volgende in. Sommige aanbieders mogen gratis verkeer gebruiken om hun modellen te verbeteren.

De bot werkt meteen, ook op je eigen computer: zonder publiek adres haalt de app de berichten zelf op.

## Met z'n drieën aan de slag

1. **Jij**: stuur de bot de toegangscode en daarna `/uitnodigen`. Stuur de link door aan je vrienden.
2. **Iedereen, privé**: plak een lijstje met films en series die je goed vond (één per regel). Zo leert de bot je smaak.
3. **Groep**: stuur `/groep` en zet de bot in jullie groepschat. Iedereen tikt daar op **✋ Ik doe mee**.
4. Typ in de groep `/samen`.

Wie in de groep zit heeft de toegangscode niet nodig.

| In de groep | Wat er gebeurt |
| --- | --- |
| `/samen` | Vink aan wie meekijkt en waar jullie zin in hebben. De bot zoekt titels die bij iedereen passen en die niemand al zag, en jullie stemmen met 👍 en 👎. Wil iedereen dezelfde, dan is dat meteen de winnaar |
| `/stem Dune, Heat, Paddington` | Stemmen over eigen titels; zonder titels over jullie watchlists |
| `/tips`, `/nieuw`, `/bios` | Wat nieuw is of draait en bij jullie allemaal past |
| `/watchlist` | Jullie watchlists samen, met wie wat wil zien |
| `/gezien Titel` | Iedereen tikt zijn eigen oordeel |
| `/wanneer` | Poll: welke avond kan iedereen? |
| `/smaak` | Waar zijn jullie het over eens, en waarover niet |
| `/vraag …` | Praten met de bot; kan ook door op een bericht van de bot te antwoorden, of met @naam |
| `/meldingen` | Tips uit zichzelf in de groep: uit, vrijdag (standaard) of elke avond |

- Iedereen houdt zijn **eigen** watchlist, archief en smaak. Een knop geldt altijd voor wie hem indrukt. In de groep is wel te zien wie een titel wil zien, gezien heeft en wat die ervan vond; privégesprekken komen niet in de groep.
- De bot zwijgt in de groep, tenzij jullie hem aanspreken. De dag na een stemming vraagt hij één keer hoe de film was.
- Telegram geeft een bot in een groep standaard alleen commando's, knoppen en antwoorden door. Werkt **@naam** niet: @BotFather → `/setprivacy` → Disable, en voeg de bot daarna opnieuw toe aan de groep.
- Hoe titels voor een groep scoren staat onderaan `src/recommend.js`: het gemiddelde, met extra gewicht voor wie er het minst mee heeft.

De website heeft hetzelfde op het tabblad **👥 Samen**. Inloggen gaat met de toegangscode, of zonder wachtwoord: stuur `/web` naar de bot. Dat werkt op zoveel apparaten als je wilt.

## Watchlist en archief

- **Watchlist**: wat je nog wilt zien.
- **Archief**: wat je gezien hebt, met je oordeel (❤️ geweldig, 👍 leuk, 👎 niks, of geen oordeel) en de datum. Geef je ergens een oordeel, dan verhuist de titel vanzelf van je watchlist naar je archief. Het archief is doorzoekbaar en te filteren, en het voedt je tips.
- **Lijst importeren**: plak een lijst met titels (één per regel, eventueel met jaartal en een eigen oordeel zoals ❤️, sterren of `8/10`). De app zoekt de titels erbij en laat je het resultaat controleren voordat er iets wordt opgeslagen. In Telegram stuur je de lijst gewoon als bericht.
- **✕ Geen zin in**: veegt een tip weg zonder gevolgen voor je smaak. Na een halfjaar mag hij nog eens langskomen, en in een groep blokkeert hij de film niet. Daarna kun je kiezen voor **🚫 Niet mijn smaak** (telt licht mee als afkeur en blijft weg) of **Ongedaan maken**. Alles staat in je archief onder *Weggeveegd*.
- **Tik op een poster** voor trailer, regisseur, cast en waar de titel te zien is.

## Tips op jouw smaak

Uit je archief wordt een smaakprofiel opgebouwd: per genre, thema, regisseur/acteur, decennium en taal hoe goed dat bij je valt. Kandidaten komen uit TMDb en krijgen een score; wat je al kent valt weg.

Tips gaan standaard alleen over wat **nieuw** is, en alleen over wat bij je smaak past:

- **Nieuw op je diensten**: titels (en nieuwe seizoenen) die de afgelopen 30 dagen op je eigen diensten zijn gekomen. De datum waarop iets erbij kwam komt van JustWatch; TMDb kent die niet. Een nieuw seizoen van een serie die je goed vond komt ook langs, ook al staat de serie in je archief.
- **In de bioscoop**: wat er de komende week draait bij Pathé Nijmegen, Vue Nijmegen en LUX, met speeltijden en boekingslink.
- **Wat kijk ik vanavond?** Kies een stemming: drie titels die deze maand nieuw zijn op je diensten of op je watchlist staan. Met 🎟 *Naar de bios* krijg je wat er vandaag draait.
- **🔭 Om naar uit te kijken** (onderaan *Voor jou*, `/binnenkort` in Telegram, of gewoon ernaar vragen): films die nog in de bios moeten komen, tot anderhalf jaar vooruit: vervolgen op wat je goed vond, nieuw werk van je makers en acteurs, en wat bij je smaak past. Ze staan los van de gewone tips. Zet je er een op je watchlist, dan worden poster en datum dagelijks aangevuld, en meldt de bot het als hij in de bios draait en later op een van je diensten staat. Uit zichzelf noemt de bot er hooguit één per vier weken.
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

### Laten draaien

De app moet aan blijven staan om te antwoorden en uit zichzelf tips te sturen.

**Thuis** (NAS, Raspberry Pi, oude laptop): `docker compose up -d`, of gewoon `npm start`. Er hoeft geen poort open; de website werkt dan alleen in je eigen netwerk. Laat maar één exemplaar met hetzelfde bot-token draaien.

**Online**: zet `PUBLIC_URL` op het https-adres. De app stelt de webhook dan zelf in, en de website opent ook binnen Telegram, meteen ingelogd. Had je eerder zelf een webhook ingesteld en draai je nu thuis, zet dan `TELEGRAM_MODE=polling`.

### Live zetten op Fly.io

De app moet blijven draaien (webhook, dagelijkse JustWatch-ronde, tips uit zichzelf) en heeft een vaste schijf nodig voor de database. `Dockerfile` en `fly.toml` staan klaar: één machine die niet in slaap valt, met een volume op `/data`.

```bash
fly launch --copy-config --no-deploy              # kies zo nodig een andere app-naam
fly volumes create data --region fra --size 1     # 1 GB voor data/app.db
fly secrets set TMDB_API_KEY=... TELEGRAM_BOT_TOKEN=... ACCESS_CODE=... GROQ_API_KEY=...
fly deploy --ha=false                             # één machine: de database is één bestand
```

De webhook stelt de app zelf in. Berichten komen daarna bij Fly aan en niet meer op je eigen computer.

### In de privéchat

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
| `/groep`, `/uitnodigen` | De bot in een groep zetten; de link voor je vrienden |
| `/web` | De website openen, meteen ingelogd |
| `/reset` | Het gesprek opnieuw beginnen |

**Chatten kan ook op de website** (tabblad 💬 Chat). Website en Telegram delen één gesprek: wat je op de een zegt, weet de bot op de ander, en een melding uit zichzelf staat er ook in, zodat "zet die eerste op mijn lijst" gewoon werkt.

Tips uit zichzelf worden alleen verstuurd zolang de server draait. Van een gesprek bewaart de app alleen de tekst van de laatste beurten, twaalf uur lang. Een ander model of een andere aanbieder met een OpenAI-compatibele API instellen kan met `LLM_MODEL`, `LLM_BASE_URL` en `LLM_API_KEY` (zie `.env.example`).

## Testen

```bash
npm test
```

Start de echte server met een aparte database en speelt web-, bot-, chat- en groepsscenario's af. TMDb, Telegram en het taalmodel worden lokaal nagebootst: er gaan geen echte berichten uit en het kost niets.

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
| `src/bot.js` | Telegram-bot in de privéchat: commando's, knoppen, kaarten |
| `src/group.js` | De bot in een groep: samen kiezen, stemmen, oordelen |
| `src/telegram.js` | Versturen naar en ontvangen van Telegram (webhook of zelf ophalen) |
| `src/auth.js` | Toegangscode en inloggen via Telegram |
| `src/chat.js` | Gesprek met het taalmodel en de tools die het mag gebruiken |
| `src/upcoming.js` | Films die nog moeten komen: kiezen, bijhouden en melden |
| `src/info.js` | Infoscherm (trailer, cast, makers) en links naar IMDb |
| `src/claude.js` | Vertaling naar de API van Claude |
| `src/notify.js` | Planner voor tips uit zichzelf |
| `public/` | Website (zonder build-stap) |
| `scripts/check.js` | Controleert je instellingen (`npm run check`) |
| `scripts/webhook.js` | Webhook met de hand instellen of verwijderen (meestal niet nodig) |
