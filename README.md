# Travguiden

Föreslår ett system till lördagens V-spel (V85, och V75 från 28 november 2026) utifrån hur mycket du vill spela för, med streck, chans och värde för varje häst.
Fyra förslag: **Oddsen** (streck och vinnarodds), **Experterna** (Oddsen plus experternas system från ATG),
**Skrällchansen** (Experterna med 1–2 understreckade hästar) och **Hästkoll · test** (Oddsen justerad med AI:ns
bedömning av hästarnas senaste lopp).
Bakom appen samlar en automatisk pipeline på GitHub historik från ATG, så att bedömningen kan förbättras över tid.
Systerprojekt till [Stryktipsguiden](../Stryktipsguiden), med samma upplägg.

```
GitHub Actions (schema)                          GitHub Pages
┌──────────────────────────────┐   committar    ┌──────────────────────────┐
│ python -m pipeline auto      │ ─────────────▶ │ docs/  (statisk webbapp) │
│  ATG: hästar, streck, odds,  │  databasen     │  läser omgang.json m.fl. │
│  resultat, utdelning         │  docs/*.json   └──────────────────────────┘
└──────────────────────────────┘
```

- **Pipeline** (`pipeline/`): Python. Hämtar data från ATG, sparar i SQLite (`data/trav.db`, på grenen
  `databas`), räknar chans per häst och exporterar JSON till appen.
- **App** (`docs/`): HTML, CSS och JS utan byggsteg. Ingen backend och inga nycklar.
- **AI** (Gemini) skriver en kort kommentar per avdelning, bara från pipelinen. Experternas tips är strukturerade
  ATG-kuponger och behöver ingen AI. Ingen inloggning än.

## V85 och V75

V85 ersatte V75 den 25 oktober 2025. **Den 28 november 2026 kommer V75 tillbaka** och V85 pausas (sista V85-datum
är inte bestämt). Allt i Travguiden utgår från spelformen per omgång:

| | V85 | Nya V75 (från 28 nov 2026) | Gamla V75 (2023–2025) |
|---|---|---|---|
| Avdelningar | 8 | 7 | 7 |
| Utdelning | 8, 7, 6, 5 rätt | 7, 6, 5 rätt | 7, 6, 5 rätt |
| Radpris | 50 öre | 60 öre | 50 öre |

- Pipelinen följer `config.SPELFORMER = ["V85", "V75"]` och tar den närmaste kommande omgången av dem, så bytet
  sker av sig självt när ATG lägger ut den första nya V75:an. Radpriset kommer från `config.radpris()`.
- `omgang.json` har `"spel": {spelform, antal_avd, radpris, vinstgrupper}`, och appen läser allt därifrån.
- Experternas kuponger känns igen för båda spelformerna (`V85_…` och `V75_…`).
- **Inte med:** tillägget V7 (man avstår 6 och 5 rätt och får 2,5 gånger utdelningen för 7 rätt) och Boost.

## Kom igång lokalt

Kräver Python 3.10 eller senare (testas med 3.10 och 3.12). Inga API-nycklar behövs. AI-paketen installeras
också; AI-stegen körs bara om `GEMINI_API_KEY` är satt och hoppas annars över.

Windows (PowerShell eller cmd):

```
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest              # testerna kräver inget nätverk
.venv\Scripts\python -m pipeline auto       # hämtar det som är aktuellt just nu
python -m http.server 8766 -d docs          # öppna http://localhost:8766
```

macOS, Linux och Git Bash:

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
.venv/bin/python -m pipeline auto
python3 -m http.server 8766 -d docs
```

På Windows behövs paketet `tzdata` (finns i `requirements.txt`) för svensk tid.

| Kommando | Gör |
|---|---|
| `python -m pipeline planerad` | Det schemat startar: kör `auto` bara när en planerad tid har passerats |
| `python -m pipeline auto` | En uppdatering nu: kommande omgång, resultat, träning när en ny omgång avgjorts, export |
| `python -m pipeline atg` | Kommande V85/V75: hästar, streck och vinnarodds |
| `python -m pipeline experter` | Experternas system ur ATG:s tipsartiklar för kommande V85 |
| `python -m pipeline resultat` | Resultat och utdelning för omgångar efter spelstopp |
| `python -m pipeline backfill 2025-10-25 2026-10-13` | Hämta alla V85 mellan två datum (pausar mellan anropen) |
| `python -m pipeline backfill 2023-01-01 2025-10-24 --spelform V75` | Äldre V75 som extra träningsdata (används inte i backtestet) |
| `python -m pipeline statistik` | Skatta vikterna (walk-forward), utvärdera mot strecken, räkna om prognoserna |
| `python -m pipeline prognos [--alla]` | Räkna chans per häst |
| `python -m pipeline export` | Skriv `docs/omgang.json`, `senaste.json` och `historik.json` |
| `python -m pipeline export --omgang V85_2026-10-10_5_6 --till docs/exempel-omgang.json --dolj-resultat` | Skapa exempelfilen |

| `python -m pipeline kommentarer` | AI-kommentarer per avdelning för kommande V85 (kräver `GEMINI_API_KEY`) |

Lägg till `-v` för mer loggning. Miljövariabeln `TRAV_DB` styr vilken databasfil som används.

## GitHub

1. Skapa ett publikt repo och pusha. Secret `GEMINI_API_KEY` behövs bara för AI-kommentarerna.
2. **Settings → Pages**: Deploy from branch, `main` och `/docs`.
3. Om workflowet får "permission denied" vid push: **Settings → Actions → General → Workflow permissions → Read and write**.

`.github/workflows/pipeline.yml` startar pipelinen varje timme (var 20:e minut på lördagar 10–17) med
`python -m pipeline planerad`. GitHubs schemaläggning kan bli flera timmar sen, så schemat i `pipeline/schema.py`
(svensk tid) avgör när något körs: varje dag 08:00, 18:30 och 22:30, och på varje tävlingsdag dessutom 4 tim, 2 tim,
1 tim, 30 min och 15 min före spelstopp samt 45 och 75 min efter (spelstopp 15:00 ger 11:00, 13:00, 14:00, 14:30,
14:45, 15:45 och 16:15). Tiderna räknas från omgångarnas spelstopp i databasen, så även omgångar på söndagar och
helgdagar får dem, och avrundas nedåt till kvart eftersom cron-job.org startar var 15:e minut. En start kör bara när en planerad tid har passerats och inte körts än; en missad tid
tas igen vid nästa start. Övriga starter avslutas direkt utan API-anrop. Samma upplägg som i Stryktipsguiden.
**Extern start:** GitHub hoppar över många schemalagda starter utan förvarning. Därför startar cron-job.org
(gratis) pipelinen var 15:e minut med ett anrop till GitHubs API, som i Stryktipsguiden:

- URL: `https://api.github.com/repos/KKandenas/travguiden/actions/workflows/pipeline.yml/dispatches`
- Metod: `POST`, body: `{"ref":"main"}` (utan parametrar blir kommandot `planerad`)
- Headers: `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`,
  `Content-Type: application/json` och `Authorization: Bearer <nyckel>`
- Nyckeln är en fine-grained personal access token med behörigheten **Actions: Read and write** och inget annat,
  för det här repot (samma nyckel kan gälla både stryktipsguiden och travguiden). Den ligger bara i cron-job.org.
  Svar 204 betyder att det fungerade.

Starter som inte behövs avslutas efter cirka 20 sekunder utan API-anrop. När nyckeln går ut slutar de externa
starterna, och då gäller GitHubs egen cron igen.

**Driftvakt:** sist i varje körning (`python -m pipeline vakt` och steget Driftvakt i workflowet). Den öppnar ett
GitHub-ärende med etiketten `driftlarm` – GitHub mejlar ägaren – när cron-job.org inte har startat pipelinen på en
timme, när en planerad tid kördes mer än 45 minuter sent, när en omgång saknar resultat 12 timmar efter spelstopp,
och när AI inte är igång eller alla AI-anrop har misslyckats tre körningar i rad (AI-fel stoppar inte körningen).
Ärendet stängs av sig själv när allt går som det ska igen. Fel i en körning mejlar GitHub om redan.

**Mejl före spelstopp** (`pipeline/mejl.py`): bara till ägaren. I körningen en timme före spelstopp räknas raden
fram med appens egen optimerare (`pipeline/mejl_rad.mjs` → `docs/optimizer.js`, samma rad som appen visar) och
skickas med Gmail. Ett mejl per omgång; missas den körningen skickas det vid nästa körning före spelstopp. Utan
inställningarna hoppas steget över. Så slås det på:

1. Slå på tvåstegsverifiering för Gmail-kontot och skapa ett **applösenord** (Google-konto → Säkerhet →
   Applösenord). Använd aldrig det vanliga lösenordet.
2. Under **Settings → Secrets and variables → Actions → Secrets**: `MEJL_ANVANDARE` (Gmail-adressen),
   `MEJL_LOSENORD` (applösenordet) och valfritt `MEJL_TILL` (annan mottagare).
3. Valfritt under **Variables**: `MEJL_FORSLAG` (`hastkoll`, `modell`, `experter` eller `skrall`; förval
   `hastkoll`), `MEJL_INSATS` (förval 150) och `MEJL_MINUTER` (förval 60).
4. Prova: **Actions → Pipeline → Run workflow** med kommandot `mejl` skickar ett provmejl direkt.

Alla steg är idempotenta. Under **Actions → Pipeline → Run workflow** går det att köra manuellt, även backfill.

## Databasen

`data/trav.db` (SQLite). Den ligger inte i main utan på grenen `databas`, som bara har den senaste versionen och
skrivs över av pipelinen vid varje körning. I main skulle varje version ligga kvar i historiken, ungefär 1 MB per
körning, och repot skulle växa med över 1 GB per år. Pipelinen hämtar databasen först och avbryts om det inte går, så
den börjar aldrig om med en tom databas. En komprimerad kopia per vecka sparas som release-fil (`databas-kopior`,
de 8 senaste). Hämta databasen lokalt:

```bash
git fetch origin databas && mkdir -p data && git show origin/databas:trav.db > data/trav.db
```

Kör det i Git Bash, macOS eller Linux. Windows PowerShell 5 gör om utdata vid `>` och databasfilen blir trasig.

Alla tider i UTC. Migreringar i `pipeline/migrations/NNN_namn.sql` körs automatiskt
i nummerordning. Ändra aldrig en fil som redan körts – lägg till en ny.

| Tabell | Innehåll |
|---|---|
| `omgangar` | En per spel (`V85_2026-10-17_16_5`): bana, datum, spelstopp (första start), omsättning, avgjord |
| `utdelning` | Kr per rad och antal vinnande rader för 5–8 rätt |
| `avdelningar` | 8 per omgång: lopp, distans, startmetod, starttid, vinnare (flera vid dött lopp) |
| `starter` | Häst, kusk, tränare, spår, distans, struken, statistik före loppet, placering, slutodds |
| `streck` | V85-strecken (andel), en rad per ögonblicksbild där värdet ändrats |
| `vinnarodds` | Vinnaroddsen per ögonblicksbild, bara när vinnarpoolen omsätter minst 100 000 kr |
| `prognoser` | Chans per häst och modellversion |
| `expertsystem`, `expertval` | Experternas system (en rad per kupong) och valda hästar per avdelning |
| `installningar` | Skattade vikter och utvärdering |

**Felhantering:** varje omgång valideras innan den sparas (8 avdelningar, unika startnummer, streck som
summerar till cirka 100 % per avdelning). En avdelning med trasiga streck sparas utan streck.

## Chansen per häst

`pipeline/model/`. Grunden är V85-strecken. Modellen `kalibrerad-v1` är en villkorad logit (softmax per lopp):

    chans ∝ streck^a · (oddschans / streck)^b

- **a** plattar ut strecken och skattas **separat för V85 och V75** (egenskapen `log_streck_v85`). V85-spelarna
  är för säkra på favoriterna (a ≈ 0,84), medan V75-strecken 2023–2025 redan var välkalibrerade (a ≈ 0,94, i
  praktiken som strecken).
- **b** väger in vinnaroddsen när vinnarpoolen har pengar (på tävlingsdagen). Skattas bara på avdelning 1,
  där slutoddsen sattes samtidigt som V85 stängde. I senare avdelningar är slutoddsen satta efter spelstopp och
  skulle läcka information.
- Vikterna skattas med Newtons metod på alla avgjorda lopp, V85 och V75 sedan 2023 (cirka 2 100 lopp), med ett
  L2-straff mot "strecken har rätt" (a = 1, b = 0).
- **Walk-forward:** varje månad (från juni 2023, när det finns 150 tidigare lopp) skattas vikter på bara tidigare
  lopp. Backtestet och utvärderingen använder dem; omgångar utan sådana vikter tas inte med i backtestet.

Walk-forward-utvärdering i oktober 2026, logloss för vinnaren (lägre är bättre):

| | Lopp | Strecken | Oddsen | Förbättring |
|---|---|---|---|---|
| V85 | 608 | 1,8095 | 1,7995 | 0,0100 ± 0,0063 |
| V75 2023–2025 | 1 302 | 1,7843 | 1,7848 | −0,0005 ± 0,0027 |
| Alla | 1 910 | 1,7923 | 1,7895 | 0,0028 ± 0,0027 |

(Med en gemensam exponent för båda spelformerna blev V85 0,0105 ± 0,0035 och V75 −0,0005.)

Testat och inte infört (ingen förbättring utöver strecken i testet på V85): startspår i andra ledet (autostart),
tillägg, kuskens segerprocent i år, hästens segerandel i karriären. Folket har redan prisat in dem.

## Experterna

`pipeline/sources/atgtips.py` hämtar experternas system ur ATG:s tipsartiklar, främst *Fem tippar V85* (fem kuskar,
tränare och gäster, 240 rader var) och artiklar med Fernlund, Olsson med flera. Se DATAKALLOR.md för hur.
Harry Boy-kuponger (ATG:s slumpsystem) räknas inte. En avdelning som experten lämnat åt Harry Boy sparas inte, men
resten av kupongen gäller (minst hälften av avdelningarna måste ha val). **ATG raderar kupongerna efter loppet**, så de sparas när de
hittas, och historik finns bara från och med oktober 2026. Därför går Experterna inte att backtesta bakåt.

Modellen `experter-v1` lägger till en egenskap i Oddsens logit:

    chans ∝ … · (expertandel + 0,05)^c

där *expertandel* är snittet över systemen med val i avdelningen av 1/(antal valda hästar i avdelningen) om hästen är med (en spik hos
alla ger 1, en av fyra hos en av fem tippare 0,05). Hästar i lopp utan expertsystem påverkas inte. **c = 0,15**
tills det finns 150 avgjorda lopp med expertsystem (cirka 19 omgångar); därefter skattas c walk-forward som Oddsens
vikter. Experterna publicerar tidigt i veckan och strecken tar in mycket av deras bedömning, därav den försiktiga
startvikten.

## Skrällchansen

Experternas chans (Oddsens när expertsystemen inte kommit än), men systemet måste innehålla omgångens bästa
skrällar (`SKRALL` i `docs/optimizer.js`). En häst som experterna tar med trots lågt streck rankas alltså högre:
en häst som inte är favorit, har högst 15 % av strecken, minst 5 % chans och chans/streck minst 1,15. Bästa kandidaten
per avdelning, högst tre per omgång. En skräll upp till 200 kr, två över det.

Backtest, återbetalning vid 25/50/100/120/150/200/300/500 kr:

| | Alla 262 omgångar (V75 och V85 sedan juni 2023) | Bara V85 (76 omgångar) |
|---|---|---|
| Oddsen | 85/65/59/47/52/57/56/45 % | 34/34/24/27/24/23/35/39 % |
| Skrällchansen | 84/62/52/46/43/43/41/38 % | 47/37/34/34/31/34/36/28 % |
| Strecken | 87/67/59/47/45/54/59/43 % | 34/34/24/27/24/23/27/37 % |

På bara V85 såg Skrällchansen bättre ut, men över hela perioden är den sämre än Oddsen.

**Analys av skrällarna (oktober 2026).** Hur ofta hästar som inte är favorit vinner, delat med vad strecken säger:

| Streck | V75 2023–2025 | V85 |
|---|---|---|
| under 3 % | 1,29 | 1,53 |
| 3–6 % | 1,19 | 1,33 |
| 6–10 % | 0,92 | 1,28 |
| 10–15 % | 0,86 | 0,86 |
| 15–25 % | 1,02 | 0,94 |

Regelns kandidater vann 6,0 % mot strecken 5,0 % över alla 262 omgångar (V85: 7,5 % mot 5,0 %), alltså något
oftare än strecken säger. Ett smalare intervall (3–10 % streck) prövades: kandidaterna vann 3,7–3,9 % mot strecken
3,8 % (ingen fördel), trots att återbetalningen råkade bli högre på vissa insatser. Regeln behölls. Att
Skrällchansen ändå ger lägre återbetalning än Oddsen beror på att skrällarna tar rader från resten av systemet,
och på slumpen i storvinsterna. Vinnaroddsen i avdelning 1 (slutodds vid stängning) pekade åt samma håll som
strecken redan gör för lågt streckade hästar och tillförde lite. Experternas skrällar går inte att utvärdera
förrän omgångar med sparade expertsystem är avgjorda. Trösklarna är valda i förväg och inte efter backtestet: närliggande trösklar gav allt från 21 till
83 %, eftersom ett fåtal storvinster avgör. I historiken finns bara kalibrerade streck (inga vinnarodds före
spelstopp), så kandidaterna blir få (0,45 per omgång). Skrällchansen blir meningsfull på tävlingsdagen, när
vinnaroddsen säger emot strecken.

## Hästkoll (steg 1: utrustning och form)

`atg.hamta_hastinfo` läser `/races/{id}/extended` per lopp: skor fram/bak och vagn (med ATG:s markering om något
ändrats sedan förra starten) och de fem senaste starterna (datum, bana, placering, galopp, diskvalificering, odds,
km-tid, spår, kusk, utrustning och TR Medias loppkommentar). För gamla lopp visar ATG starterna före loppet, så
historiken kan testas utan läckage. Sparas i `starter` (skor, vagn) och `tidigare_starter`.

Appen visar formen (t.ex. `1-1-2-1g-1`, senaste först, g = galopp, d = diskad), markeringar för barfota/skobyte,
vagnbyte och kuskbyte, och de senaste starterna i hästens detaljer. AI-kommentarerna får samma uppgifter.
Kommande omgångar hämtas vid varje körning; historiken fylls på med 16 lopp per körning eller
`python -m pipeline hastinfo --max 600`. 

**Analys av steg 1 (oktober 2026, 2 099 lopp).** Varje signal lades till den nuvarande modellen (träning på de
första 60 %, test på de sista 40 %). Bara *barfota för första gången* gav något (+0,0029 ± 0,0013; barfota runt
vann 1,19 ± 0,08 gånger så ofta som strecken sa, barfota fram 0,84). Kuskbyte, vagnbyte, vila, tät start, vann
senast, galopp senast, form och odds senast gav inget eller blev sämre – strecken har redan tagit in dem. Walk-
forward per spelform: V75 +0,0004 ± 0,0019, V85 +0,0035 ± 0,0026. Barfota runt följs därför som kandidat.

**Fartindex och klassbyte (oktober 2026).** Förstapris och banans underlag sparas för tidigare starter (migrering
008). Fartindex (bästa av de tre senaste km-tiderna mot förväntad tid för bana, distans, startmetod och underlag,
jämfört med fältet) och klassbyte (förstapriset i de tre senaste loppen mot dagens) gav ingenting mot Oddsen:
walk-forward +0,0001 ± 0,0009 respektive +0,0005 ± 0,0006, och ingen trend över femtedelar. Strecken har redan tagit
in dem. Uppgifterna sparas ändå, för skrällanalysen och senare idéer.

**Steg 2: AI (`pipeline/ai/hastkoll.py`).** Gemini läser TR Medias loppkommentarer från hästens senaste starter och
bedömer om hästen var bättre (+1), som (0) eller sämre (−1) än placeringarna, med en kort motivering. Tabellen
`hastkoll`. ATG tar bort kommentarerna inom en vecka, så bedömningen görs för kommande och nyss avgjorda omgångar
(högst två per körning, fyra anrop per omgång) och kan inte göras för äldre historik. En häst bedöms om när en ny
kommentar tillkommit sedan bedömningen (`hastkoll.kommentarer`, migrering 006); en kommentar som bara försvinner
tillfälligt hos ATG ger ingen ny bedömning.

**Underlag för analys (migrering 007).** Varje bedömning sparas i `hastkoll_historik` (tidpunkt, instruktionsversion
`hastkoll.VERSION`, modell, kommentarsavtryck samt strecken och Oddsens chans just då) i stället för att skrivas över;
`hastkoll` har bara den senaste. I samma AI-anrop anges faktorer per tidigare start med kommentar
(`hastkoll_faktorer`): läge (ledning, rygg ledaren, rygg, utvändigt, dödens, tredjespår, längre ut), störning
(instängd, ingen lucka, galopp efter störning, egen galopp), avslutning (stark, normal, svag) och tempo (gynnad,
neutral, missgynnad), plus bedömningen av just den starten. Då kan det senare räknas ut vilka faktorer som
förutsäger nästa lopp och algoritmen viktas efter det. TR Medias kommentarer sparas permanent i
`tidigare_starter.kommentar`, så en omgång kan bedömas om med en ny instruktion: `python -m pipeline hastkoll
--omgang V85_2026-10-24_7_5` (eller Actions → Pipeline → kommando `hastkoll` och fältet omgång). Kommande omgångar
bedöms om automatiskt när versionen höjs.

**Förslaget Hästkoll · test** (modellen `hastkoll-v1`, som Lagkoll i Stryktipsguiden): Oddsens chans gånger
e^(d·bedömning), d = 0,25 tills kandidatutvärderingen har skattat en vikt. Hästar utan bedömning följer Oddsen.

**Skrällanalys (`python -m pipeline skrallanalys [--fran D]`).** Jämför alla skrällkandidater (inte favorit, högst
15 % streck) med Oddsens chans per egenskap, inklusive experternas val och Hästkollens bedömningar och faktorer när
de finns. Oktober 2026, 19 687 hästar sedan 2023: formfällan (vann senast eller ≥ 30 % segrar i år) 0,80 ± 0,05,
autostart spår 1–3 0,82 ± 0,07, barfota runt ny 1,16 ± 0,12.

**Oddsanalys (`python -m pipeline oddsanalys [--fran D]`).** På omgångar med vinnarodds före spelstopp (sedan 24
oktober 2026): oddsvikten b skattad ovanpå Oddsens övriga vikter, med 90 % intervall genom omsampling av
omgångarna, och sena pengar – hästar grupperade efter hur mycket chansen i vinnarpoolen ändrats från första till sista
bilden före spelstopp, mot Oddsens chans. Körs när ett åttatal omgångar finns.

**Kandidater (`statistik.KANDIDATER`).** Barfota runt, formfällan och Hästkoll utvärderas walk-forward efter varje avgjord
omgång och visas under "Under test" på om-sidan. En kandidat vägs in först när den slår nuvarande modell med mer
än två standardfel på alla lopp sammantaget (minst 200 testlopp), utan att vara mer än två standardfel sämre i V75
eller V85 – och då som en ny modellversion.

## AI-kommentarer

`pipeline/ai/klient.py` är samma klient som i Stryktipsguiden: Gemini med reservkedjan gemini-3.8-flash →
3.5-flash-lite → 3.1-flash-lite → 3.7-flash → 3.6-flash (repo-variabel `GEMINI_RESERVMODELLER`), högst 4 anrop per
minut och modell (gratisnivån tillåter 5; repo-variabel `GEMINI_RPM`), en minuts vila för en modell som svarar 429,
tidsgränser och Claude som alternativ. Håll filen lika i båda repona. `pipeline/ai/kommentarer.py` skriver 1–2 meningar per avdelning från streck, chans, experternas val och
hästarnas statistik. AI:n får inga artikeltexter. En kommentar skrivs om när en häst stryks eller nya expertsystem
kommer, eller när underlaget ändrats och kommentaren är äldre än 20 timmar. Alla avdelningar som behöver en ny
kommentar tas i ett anrop, så det blir ett par anrop om dagen.

**Egen kvot:** Geminis gratisgränser gäller per Google-projekt, inte per nyckel. Travguidens nyckel ska därför
komma från ett **eget projekt** i Google AI Studio, så att Stryktipsguidens kvot inte påverkas.
Utan nyckel (eller på Python < 3.10) hoppas steget över med en loggrad.

## Varför gick det som det gick? (`pipeline/ai/omgangssummering.py`)

Som i Stryktipsguiden: när en omgång är avgjord skriver AI:n (ett anrop) en rubrik, 3–4 meningar om omgången och
en text för de upp till fyra avdelningar där vinnaren hade minst streck. Underlaget är det som var känt före loppen
(streck, Oddsens chans, experterna, rankingen, Hästkoll) och ATG:s resultat: placering, galopp, diskvalificering,
segermarginal, km-tid och slutodds. AI:n får inte hitta på händelser i loppen; TR Medias loppkommentarer kommer
först när hästen startar nästa gång. Sparas i `omgangssummeringar`, exporteras i `senaste.json` och visas överst
under Förra omgången och som "Efteråt" i den utfällda avdelningen. Bakåt: `python -m pipeline sammanfattning
--fran D` (hämtar resultaten igen först).

## Systemet (`docs/optimizer.js`)

Antalet rader är produkten av antalet hästar per avdelning, och en rad kostar 50 öre. Poäng per avdelning med hästarna S:

    (1 − λ) · log(Σ chans) + λ · log(Σ chans / streck)

Första delen är chansen att avdelningen sitter. Den andra är förväntad utdelning: understreckade hästar betalar
mer. Inom en avdelning prövas alla delmängder av hästar (högst 2^16), och dynamisk programmering över antalet
rader väljer den bästa kombinationen inom budgeten. Låsta hästar måste vara med.

**λ = 0,3.** Backtest på 76 V85-omgångar (oktober 2025 – oktober 2026, budgetarna som fanns då), återbetalning:

| λ | 50 kr | 100 kr | 200 kr | 500 kr | 1000 kr |
|---|---|---|---|---|---|
| 0 | 34 % | 24 % | 24 % | 37 % | 44 % |
| 0,3 | 34 % | 24 % | 23 % | 39 % | 47 % |
| 0,5 | 34 % | 26 % | 25 % | 43 % | 42 % |
| 0,7 | 17 % | 10 % | 8 % | 6 % | 5 % |

Upp till λ ≈ 0,5 spelar risknivån liten roll. Vid 0,7 jagar systemet outsiders och träffar sällan. Travguiden och
"bara strecken" ger nästan samma system i historiken: kalibreringen ändrar inte vilka hästar som är favoriter.
Det som kan ge ett riktigt försprång är skillnaden mellan vinnarpoolen och V85-strecken på tävlingsdagen. Den
kan inte backtestas förrän pipelinen har sparat odds före spelstopp i några månader. V85 delar ut ungefär
65 % av omsättningen, och små system når sällan de stora 8-rättsvinsterna, så låg återbetalning är väntat.

Orange prick: chansen är minst 2 procentenheter över strecken (`VARDE_GRANS`). En vald häst som stryks
ersätts i rättningen av avdelningens mest streckade häst.

## Appen

Vyer (`#` i adressen så att bakåtknappen fungerar):

| Vy | Innehåll |
|---|---|
| `#kupong` | Veckans V85/V75: välj förslag (Oddsen, Experterna, Skrällchansen, Hästkoll) och insats (25–500 kr). Rutan **Veckans läge** (hopfällbar, som i Stryktipsguiden): mest överstreckade favoriter, störst värde, skrällchanser, säkraste spiken och öppnaste avdelningen, Hästkolls största justering och experternas vanligaste spik – varje rad öppnar sin avdelning och häst. En rad per avdelning med de spelade hästarna och chansen att vinnaren är bland dem (procent och stapel; på dator även hästnamnen); fäll ut för alla hästar, AI-kommentar, låsningar och detaljer. **Spikar**: under insatsen väljs antal spikar (Auto = optimeraren väljer, annars exakt så många), och Spika på en häst gör den till ensam häst i avdelningen (räknas in i antalet; gäller före låsningar och skrällkrav). Förslag som ger samma system som Oddsen markeras "= samma som Oddsen". **Ranking**: experternas ranking ur tipsartiklarna (`expertranking`, se DATAKALLOR.md) visas som en rad per lopp i den utfällda avdelningen ("Ranking (Handler): A 10, 2 · B 6, 4, 7") och som "rank A1" direkt efter kusken i hästraden; påverkar inte förslagen. **Folket**: varje förslagsknapp visar systemets chans för alla rätt och samma chans räknad på strecken (`folketsChans` i `optimizer.js`), och under sammanfattningen står vad skillnaden betyder (folkets chans minst 1,25 gånger högre: "brukar betala mindre än en snittrad"; omvänt "mer"). I V85 är favoriterna överstreckade (652 lopp till nov 2026: hästar med minst 25 % streck vann 312 gånger mot strecknas 344 och Oddsens 316), så de flesta system ligger under folket. I mobilen visar en list längst ner rader, kostnad och Lämna in när sammanfattningen scrollats ur bild |
| `#rattning` | Förra omgången: vinnare, antal rätt, rader per antal rätt och vinst för valt förslag och insats. **Mina spel** (`docs/minaspel.js`): system som sparats med "Spara som mitt spel" på kupongen rättas här, äldre omgångar via `historik.json`; allt ligger i webbläsarens localStorage. **Expertligan** (`pipeline/expertliga.py`, i `senaste.json`): experternas egna system sedan premiären rättade mot utdelningen – antal rätt, spikar som höll, insats och tillbaka. Återkommande serier (TR Media, Fernlund, Åke Olsson, lilla/stora) slås ihop; Fem tippar visas samlat och gästerna för sig |
| `#backtest` | Om du spelat varje omgång: saldo över tid för förslagen och för bara strecken. Period: alla omgångar (V75 och V85 sedan 2023), sedan premiären (17 oktober 2026), bara V85 eller från ett visst år. Antal rätt visas som "alla rätt / 1 fel / 2 fel / 3 fel" eftersom V75 och V85 har olika många avdelningar. Under diagrammet: **Per insats** (alla förslag mot alla insatser, återbetalning, räknas på begäran i en Web Worker, `docs/backtest_worker.js`, cirka 10 s) och **Omgång för omgång** (antal rätt och tillbaka för varje förslag, de 20 senaste eller alla) |
| `#om` | Så funkar Travguiden: förslagen, chansen, systemet, aktuell utvärdering och källor |

Vald insats och låsningar sparas i webbläsarens localStorage. Lägg till `?exempel` i adressen för exempelomgången.

**Cache:** filerna laddas med versionsnummer (`app.js?v=…`). **Byt versionen överallt när appen ändras**
(`index.html`, `app.js`, `backtest.js`). `tests/test_appfiler.py` kontrollerar att de är lika.

## Tester

```bash
.venv/bin/python -m pytest              # Windows: .venv\Scripts\python -m pytest
node --test "tests/js/*.test.mjs"       # Node 21+; citattecknen gör att det fungerar även i PowerShell
tests/js/kor_lokalt.sh                  # samma JS-tester utan Node, bara macOS (JavaScriptCore)
```

`tests/ui/rok.mjs` är ett röktest av gränssnittet i Chromium (Playwright) med appens riktiga data: alla vyer i mobil-
och datorbredd, förslagen, Veckans läge och Mina spel. Det underkänner fel i konsolen, "null"/"undefined"/"NaN" i
texten och sidledsscroll. Körs i GitHub Actions (jobbet `ui` i `tests.yml`).

## Färdplan

Läget, tidslinjen med kontrollpunkter, beslutsreglerna, det som testats och idéer i reserven finns i
[FARDPLAN.md](FARDPLAN.md).
