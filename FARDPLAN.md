# Färdplan för Travguiden

*Skriven 25 oktober 2026. Uppdatera den när något i tidslinjen är gjort eller ett beslut har fattats.*

Grunden är byggd och går automatiskt. Det närmaste halvåret handlar om att få bytet till V75 att gå smidigt, samla
avgjorda omgångar med expertsystem, vinnarodds och Hästkoll, och fatta beslut när underlaget räcker. Inga nya
modeller vägs in innan data visar att de är bättre än strecken (se Beslutsregler).

## Läget i dag

| Del | Status |
|---|---|
| Spelform | V85 (8 avd, 50 öre). **V75 kommer tillbaka 28 november 2026** (7 avd, 60 öre); appen byter av sig själv. |
| Förslag | Oddsen, Experterna, Skrällchansen och Hästkoll · test. Insats 25–500 kr. |
| Oddsen (`kalibrerad-v1`) | Strecken kalibrerade per spelform (V85 a ≈ 0,84, V75 a ≈ 0,94) plus vinnarodds före spelstopp. |
| Experterna (`experter-v1`) | ATG:s tipsartiklar: Fem tippar, TR Media, Fernlund m.fl., cirka 9 system per omgång. Vikt 0,15 tills den kan skattas. |
| Skrällchansen | Experternas chans och 1–2 skrällar (högst 15 % streck, minst 5 % chans, kvot ≥ 1,15). |
| Hästkoll | Steg 1: utrustning, kuskbyte och form (visas). Steg 2: AI läser TR Medias loppkommentarer, version `hastkoll-4`, med faktorer per tidigare start. Eget förslag under test. |
| Kandidater | Barfota runt och Hästkoll följs walk-forward efter varje avgjord omgång (om-sidan, "Under test"). |
| Drift | cron-job.org startar pipelinen var 15:e minut; `pipeline/schema.py` avgör när något körs (tävlingsdagen räknad från spelstopp). Driftstatus på om-sidan. |
| AI | Gemini från ett eget Google-projekt (egen kvot), högst 4 anrop per minut och modell, Flash-Lite som reserv. |
| Data som inte går att hämta i efterhand | Experternas kuponger, TR Medias loppkommentarer och vinnarodds före spelstopp – sparas när de finns. |

## Tidslinje

### Vecka 44 (26 oktober – 1 november): vintertid
- [x] Lördag 31 oktober (vintertid): körningarna 14:30 och 14:45 kom före spelstopp (15:02). Inga vinnarodds den
  dagen – omgången gick på Bjerke (Norge), och pipelinen fick inga vinnarodds som klarade gränsen (vinnarpool på minst 100 000 kr). Ingen Hästkoll heller, eftersom
  TR Media inte kommenterar norska lopp. Båda är väntade.
- [x] **Söndagsomgång (1 november, Solvalla):** fick bara körningen 08:00 före spelstopp, eftersom tävlingsdagens tider
  var knutna till lördagar – sju timmar gamla streck och inga vinnarodds. Åtgärdat 1 november: tävlingsdagens tider
  räknas nu från varje omgångs spelstopp (`schema.tavlingsdagens_tider`), även söndagar och helgdagar.
- [x] Hästkoll version 3 bedömde söndagens omgång (95 hästar).
- [x] Hästkolls motiveringar och faktorer genomlästa (279 starter, 1 november). Bedömningarna rimliga, men "utv led"
  tolkades som utvändigt i stället för dödens (9 %), ett inledande "3-spår" fick styra läget och "Sg" missades en gång;
  en motivering fick ett kinesiskt tecken. Åtgärdat i `hastkoll-4` (instruktionen och en teckenkontroll); de tre
  omgångarna sedan premiären bedömdes om.

### November: bytet till V75 (28 november)
- [x] Generalrepetition (2 november): en riktig V75-omgång (Solvalla 11 oktober 2025) daterad 28 november 2026 och
  visad i appen. 7 avdelningar, 60 öre per rad, rättning 7–5 rätt, förslagen utan experter och Hästkoll och
  backtestet fungerar i mobil och dator. Backtestet fick perioden "Bara nya V75", som visas från första avgjorda omgången.
- [x] Veckan före: `/products/V75` hade omgången (Solvalla 28 november) med 7 avdelningar, 60 öre per rad och
  utdelning för 7–5 rätt. 24–25 november stängde atg.se anslutningen mot `products/` och gav en sida utan
  `clientConfig`, bara för GitHubs körningar; borta efter ett dygn. Reserv: kända omgångar uppdateras då direkt via
  `games/<id>`, och felet beskriver sidan atg.se skickade.
- [x] Experternas V75-kuponger hittas: 10 system per omgång 28 november och 5 december. Två namn rättades 8 december:
  "Åkes stora systemförslag V75" känns igen som Åke Olsson via artikelns rubrik, och ett namnlöst system ("ATG",
  utan artikel) heter "ATG (okänd tippare)" i Expertligan.
- [x] Lördag 28 november och 5 december: båda V75-omgångarna fick 7 avdelningar, expertsystem, Hästkoll (83 och 91
  hästar), vinnarodds i alla avdelningar och utdelning för 7, 6 och 5 rätt.
- [x] **Beslut om kandidatregeln (25 oktober 2026):** kravet gäller alla lopp sammantaget (V75 och V85), med
  spärren att kandidaten inte får vara tydligt sämre i någon spelform. Tidigare krävdes 200 testlopp i *båda*,
  vilket Hästkoll aldrig hade kunnat nå när V85 pausas.

### December–januari (efter 8–12 omgångar): första avstämningen
- [x] `python -m pipeline oddsanalys` (8 december, 9 omgångar avgjorda): bara 6 omgångar och 44 lopp har
  vinnarodds i flera bilder före spelstopp – analysen säger själv att det är för lite. Skattad b = −0,27 (90 %
  intervall −0,81 – 0,13) mot dagens 0,17; på de 44 loppen var Oddsen utan odds (1,679) och strecken (1,667) bättre
  än Oddsen med odds (1,692). Sena pengar: oddsfall vann 0,44 ± 0,31 gånger Oddsen, oddsstigning 2,29 ± 0,87 –
  motsatt "smarta pengar", men på 63 och 75 hästar. **Inget ändras.** Gör om vid cirka 20 omgångar (februari);
  ligger intervallet då fortfarande under 0,17 blir det en ny modellversion.
- [x] Hästkoll (8 december): 46 lopp, logloss −0,0089 ± 0,0185 mot Oddsen; hästar bedömda "bättre" vann 21 gånger
  mot Oddsens 19,5 ± 3,9. Faktorerna i senaste starten (644 starter): galopp senast vann 1 gång mot 5,9 ± 2,1
  (−2,3 sf) och instängd senast 6 gånger mot 2,9 ± 1,5 (+2,1 sf); övriga inom ±1,7 sf. Med drygt 25 jämförelser är
  två utslag kring 2 sf väntat av slumpen, och galopp senast är redan testat utan effekt i historiken. Instängd tas
  upp i skrällanalysen i januari.
- [x] Förslagen sedan premiären (8 december, 200 kr): alla förslag träffade avdelningar som Oddsen väntade (Oddsen
  42 av 70 mot 43,1 ± 3,9; Hästkoll 38 av 62 mot 37,2 ± 3,6). Inga alla rätt på 9 omgångar mot väntade 0,2, därav
  låg återbetalning (13–47 %). I hela backtestet 1 301 träffar mot 1 295,8 ± 20,1. Inget avviker.

### Januari 2027: skrällanalys med experter och Hästkoll
- [ ] `python -m pipeline skrallanalys --fran 2026-10-17`: vinner experternas skrällval, hästar med Hästkoll
  "bättre" eller med faktorer som instängd/stark avslutning senast oftare än Oddsen säger? Mönster som ser starka ut
  blir kandidater med startdatum (`statistik.KANDIDATER`, fältet `fran`) och avgörs bara på nya lopp.
- [ ] Formfällan (kandidat sedan 25 oktober 2026): historiken 0,80 ± 0,05 i skrällanalysen och +0,0043 ± 0,0019
  walk-forward – håller den på nya lopp? Kan den också användas för att sortera bort skrällar i Skrällchansen?

### Februari–mars 2027 (cirka 19 omgångar med expertsystem)
- [ ] Experternas vikt skattas automatiskt när 150 avgjorda lopp med expertsystem finns (`statistik.MIN_EXPERTLOPP`).
  Kontrollera att vikten är rimlig och att Experterna klarar sig mot Oddsen i backtestet "Sedan premiären".

### Januari 2027 (cirka 13 omgångar med Hästkoll): kandidatutvärderingen börjar
- [ ] När 100 lopp med Hästkoll är avgjorda skattas dess vikt (ovanpå Oddsens) och walk-forward-jämförelsen börjar
  synas på om-sidan. Förslaget Hästkoll använder då den skattade vikten i stället för 0,25.

### Våren 2027 (cirka 25 omgångar): faktorerna
- [ ] Hästkoll: titta på kandidatraden. Ett besked kräver 200 testlopp efter de första 100, alltså cirka 40 omgångar
  (hösten 2027) – men en tydlig trend åt något håll syns tidigare.
- [ ] Faktoranalysen (15–20 omgångar med faktorer): vikta Hästkoll per faktor i stället för en samlad bedömning, om
  vissa faktorer tydligt bär och andra inte.
- [ ] Barfota runt: har kandidaten klarat kravet med de nya omgångarna?

### Hösten 2027 (ett år med V75): beslut om Hästkoll
- [ ] Hästkoll som kandidat (cirka 40 omgångar): klarar den kravet → in som en ny version av Oddsen. Klarar den det
  inte → behåll som förslag under test, ändra instruktionen (ny version) eller ta bort förslaget.
- [ ] Ompröva risknivån λ och skrällreglerna med ett års riktiga utdelningar för nya V75 (60 öre, ny poolfördelning
  40/20/40 %).
- [ ] Odds- och streckrörelser under lördagen: ögonblicksbilderna sparas sedan oktober 2026.

## Beslutsregler

- **När något får vägas in i Oddsen:** walk-forward mot nuvarande modell på alla lopp sammantaget, mer än två
  standardfel bättre, med minst 200 testlopp, och inte mer än två standardfel sämre i V75 eller V85. Oddsens vikter
  för varje månad skattas på alla tidigare lopp; bara kandidatens vikt skattas på kandidatens egna lopp (minst 100). Läggs in som en ny modellversion – en befintlig ändras aldrig.
- **När en idé testas:** på hela historiken och med flera tidsdelningar (före/efter, och omvänt). Införs bara om den
  håller i alla, och i riktiga utdelningar – inte bara i träffprocent.
- **Många samtidiga test:** testas tio signaler blir någon "signifikant" av en slump. Kräv att den håller i fler
  delningar innan den tas på allvar (barfota runt, oktober 2026).
- **Data:** inga källor som spärrar insamling i robots.txt. ATG:s öppna data och tipsartiklar används med
  måttlig belastning (pauser vid backfill).
- **AI:** bara från pipelinen, aldrig från appen. Höj `hastkoll.VERSION` när instruktionen ändras, så att versioner
  kan hållas isär i analysen.

## Testat och inte infört

Detaljerna finns i README.

| Idé | Resultat |
|---|---|
| Spår, tillägg, kuskens och hästens segerprocent som egenskaper | Ingen förbättring utöver strecken. |
| Kuskbyte, vagnbyte, vila, tät start, vann/galopp senast, form, odds senast | Ingen förbättring eller sämre. |
| Barfota för första gången | +0,0029 ± 0,0013, men försvann i omvänd delning. Följs som kandidat (från 17 okt 2026). |
| Formfällan (skrällanalysen, okt 2026) | Lågt streckade hästar som vann senast eller vinner ofta i år vann 0,80 gånger så ofta som Oddsen räknade med. Hittad i historiken, så den avgörs på lopp från 25 okt 2026. |
| Gemensam kalibrering för V75 och V85 | V75-strecken var redan välkalibrerade; separat exponent per spelform infördes. |
| Fartindex (km-tid mot bana, distans, startmetod, underlag) | Walk-forward +0,0001 ± 0,0009, ingen trend. Inprisat. |
| Kuskens hemmabana (27 dec 2026): banan där kusken kört flest gånger senaste året, minst 15 starter, bara starter före loppet | 2 204 lopp: på hemmabanan vann 430 mot Oddsens 404,9 ± 17,3 (+1,5 sf). Ingen tydlig effekt. Bieffekt: kuskar med färre än 15 starter i vår data vann 81 mot 104,6 ± 9,1 (−2,6 sf), men 2026 (med vinnarodds) 24 mot 21,8 – mönstret höll inte i den nya modellen. |
| Klassbyte (förstapris i senaste loppen mot dagens) | Walk-forward +0,0005 ± 0,0006, ingen trend. Inprisat. |
| Underlag – tung bana (2 nov 2026) | Bara 3 % av V-loppen (66 av 2 131) gick på dead/heavy. Där vann storfavoriterna 0,72 ± 0,24 och hästar under 5 % streck 1,46 ± 0,44 gånger det Oddsen räknade med – samma riktning (fler skrällar), men inom brusets ram. Hästens egna resultat på tung bana går inte att testa (bara de 5 senaste starterna sparas). Ta upp igen efter vintern med fler tunga och vinterbanor. |
| Skrällar bara i 3–10 % streck | Kandidaterna vann inte oftare än strecken sa; nuvarande regel behölls. |
| Risknivå λ 0,7 | Jagar outsiders, 5–17 % återbetalning. λ 0,3 behölls. |
| Risknivå λ för V75 (30 okt 2026, 186 omgångar) | 0–0,45 likvärdigt, 0,6 klart sämre; i V85 är 0,45 sämre. 0,3 behölls för båda. Små system gav 66–80 % i V75 mot 22–34 % i V85. |
| Vinnarodds i avdelning 1 (slutodds) | Pekar åt samma håll som strecken redan gör för lågt streckade hästar. Utvärderas om på förhandsodds. |

## Större idéer att besluta om

### Radval och filinlämning (utrett 30 oktober 2026, vilande)
- **Tekniskt möjligt:** ATG tar emot system från externa program som XML-fil under *Spela reducerat →
  Filinlämning* (kräver inloggning). Schemat `atg_filebetting.xsd` ver 1.8
  (static-content.prod.c1.atg.cloud/filebet-schema/latest/) har `v85Coupon` och `v75Coupon`: åtta respektive sju
  `leg` med `marks` (startnummer 1–20 som ettor och nollor), valfria reserver `r1`/`r2`, `trackcode` (ATG:s ban-id,
  finns i spel-id:t) och upp till 9 999 kuponger per fil – vilken samling rader som helst kan alltså lämnas in. Filen
  kan skapas i webbläsaren. Första riktiga uppladdningen bör vara en liten testfil.
- **Nyttan inte visad:** de N bästa enskilda raderna (51–58 % återbetalning mot systemets 45–64 %) och reducering av
  ett 2–3 gånger större system (51–70 %) skiljer sig inte från slumpen över 262 omgångar.
- **Om det tas upp igen:** en modell för hur många andra spelare som har varje rad (utdelningen per rad, även för
  5–7 rätt, ur strecken och omsättningen), och ett mått med mindre brus än återbetalning (förväntad utdelning mot
  de verkliga poolerna i stället för de få storvinsterna).

### Spelvärde per omgång (utrett 30 oktober 2026, låg prioritet)
- Återbetalningen är fast (cirka 65 %) utom när föregående omgång saknade vinnare i högsta klassen (jackpot). Det
  hände i 8 av 78 V85-omgångar och 4 av 213 V75-omgångar. Ett mått på "veckans spelvärde" skulle bara slå ut några
  gånger per år.

## Idéer i reserven

| Idé | Varför den väntar |
|---|---|
| Inloggning och konto som i Stryktipsguiden | Inte prioriterat. Mina spel finns utan konto (sparas i webbläsaren) sedan 3 nov 2026. |
| Kopiera systemet som text, och dela ett system med en länk (förslag, insats, låsningar) | Avvaktar (3 nov 2026). |
| Automatisk V75-kontroll 21 november (ärende om omgången eller expertkupongerna saknas) | Avvaktar – görs annars för hand enligt tidslinjen. |
| Appen fungerar utan nät och öppnar direkt från hemskärmen (service worker) | Avvaktar. Kräver att uppdateringar hanteras så att ingen fastnar på gammal data. |
| Exportera/importera Mina spel mellan enheter | Avvaktar – bara värt om mobil och dator används växelvis. |
| Genomgång av tillgängligheten (kontrast, skärmläsare, tangentbord; axe i röktestet) | Avvaktar. |
| Hämta Bjerke-kupongen 31 okt (avdelningar åt Harry Boy) i efterhand | Liten engångsåtgärd; finns hos ATG så länge kupongen inte raderats. |
| ATG:s tipskommentar per häst i startlistan | Fritext som kräver AI-tolkning; publiceras sent i veckan. |
| Fler expertkällor (tipssajter) | Kräver AI-tolkning och mer Gemini-kvot. |
| Tillägget V7 och Boost i rättning och backtest | Ingår inte i utdelningen appen räknar på. |
| Reservhästar i rättningen | Om det efterfrågas. |
