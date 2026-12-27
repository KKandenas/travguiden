import {
  BUDGETAR, RADPRIS, VARDE_GRANS, deltagare, folketsChans, kronor, optimera, ratta, sammanfattning, skrallchanser,
  skrallKrav, vinst,
} from "./optimizer.js?v=20261227b";
import { KALLOR, PERIODER, backtesta, iPeriod, sammanstall } from "./backtest.js?v=20261227b";
import * as minaSpel from "./minaspel.js?v=20261227b";

const $ = (id) => document.getElementById(id);
const LAGRING = "travguiden";
const TZ = "Europe/Stockholm";

const state = {
  data: null,           // omgang.json
  exempel: false,
  budget: 200,          // kr
  kalla: "modell",      // valt förslag, se FORSLAG
  lasningar: {},        // {avd: [nr, ...]} för aktuell omgång
  uteslutna: {},        // {avd: [nr, ...]}: hästar användaren strukit ur systemet (✕), för aktuell omgång
  spikar: {},           // {avd: nr}: spikar användaren valt för aktuell omgång
  spikAntal: null,      // antal spikar i systemet; null = systemet väljer
  optCache: {},         // förslag -> Map med avdelningarnas alternativ (optimeraren)
  oppna: new Set(),     // "avd-nr" för hästar med utfällda detaljer
  resultat: null,       // senaste optimeringen
  senaste: null,        // senaste.json – förra omgången
  rBudget: null,
  rOppna: new Set(),
  utfallda: new Set(),  // avdelningar med utfälld hästlista
  rUtfallda: new Set(),
  historik: null,       // historik.json, laddas först när backtestet öppnas
  btBudget: null,
  btPeriod: "alla",
  btVisaAlla: false,    // omgång för omgång: alla omgångar i stället för de senaste 20
  btPerInsats: {},      // period -> {kalla: {insats: sammanställning}} (räknas på begäran)
};

// ---------- lagring (localStorage kan saknas eller kasta, t.ex. i privat läge) ----------

function lasLagring() {
  try { return JSON.parse(localStorage.getItem(LAGRING)) || {}; } catch { return {}; }
}
function sparaLagring() {
  try {
    const d = lasLagring();
    const id = state.data.omgang.id;
    d.budget = state.budget;
    d.kalla = state.kalla;
    d.lasningar = { [id]: state.lasningar };          // bara aktuell omgång behöver sparas
    d.spikar = { [id]: state.spikar };
    d.uteslutna = { [id]: state.uteslutna };
    d.spikAntal = state.spikAntal;
    d.budgetar = { ...(d.budgetar || {}), [id]: state.budget };
    const nycklar = Object.keys(d.budgetar).sort().slice(-6);   // budgeten per omgång till rättningen
    d.budgetar = Object.fromEntries(nycklar.map((k) => [k, d.budgetar[k]]));
    localStorage.setItem(LAGRING, JSON.stringify(d));
  } catch { /* låsningar sparas bara för den här sessionen */ }
}

// ---------- formatering ----------

const procent = (x) => (x == null ? "–" : x < 0.01 && x > 0 ? "<1" : String(Math.round(x * 100)));
const datumFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const tidFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const kortDatum = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const kr = (x) => `${Math.round(x).toLocaleString("sv-SE")} kr`;
const plusKr = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + kr(Math.abs(x));
const decimal = (x, n = 2) => x.toFixed(n).replace(".", ",");
const METOD = { auto: "autostart", volte: "voltstart" };
const METOD_KORT = { auto: "auto", volte: "volte" };

function el(tag, attrs = {}, ...barn) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "text") e.textContent = v;
    else if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const b of barn.flat()) if (b != null && b !== false) e.append(b);
  return e;
}

/** Som nod.replaceChildren, men hoppar över null/false som el() gör (replaceChildren skriver ut "null"). */
function fyll(nod, ...barn) {
  nod.replaceChildren(...barn.flat().filter((b) => b != null && b !== false));
}

// ---------- hämtning ----------

async function hamta(fil) {
  const r = await fetch(fil, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${fil}: ${r.status}`);
  const d = await r.json();
  if (d.avdelningar && d.avdelningar.length !== spelFor(d).antal_avd) throw new Error(`${fil}: fel antal avdelningar`);
  return d;
}

// Förslagen. Experterna = Oddsen plus experternas system (chans_exp, där systemen finns). Skrällchansen =
// Experternas chans (Oddsens om expertsystem saknas), men systemet måste ha med omgångens bästa skrällar
// (1 upp till 200 kr, annars 2).
const FORSLAG = {
  modell: { namn: "Oddsen", under: "Streck + vinnarodds" },
  experter: { namn: "Experterna", under: "Oddsen + expertsystem" },
  skrall: { namn: "Skrällchansen", under: "Experterna + 1–2 skrällar" },
  hastkoll: { namn: "Hästkoll", under: "Oddsen + AI-formkoll · test" },
};
const harExperter = (data) => Boolean(data?.experter?.length);
const chansFor = (h, kalla) => (kalla === "hastkoll" ? h.chans_hk ?? h.chans
  : (kalla === "experter" || kalla === "skrall") && h.chans_exp != null ? h.chans_exp : h.chans);

/** Avdelningarna i optimerarens format, med chansen enligt valt förslag. */
const avdelningarFor = (data, kalla = state.kalla) => data.avdelningar.map((a) => ({
  avd: a.avd,
  hastar: a.hastar.map((h) => ({ nr: h.nr, chans: chansFor(h, kalla), streck: h.streck, struken: Boolean(h.struken) })),
}));

/** Optimera enligt ett förslag. Skrällchansen får krav på skrällar. */
/** Spelreglerna för omgången (V85: 8 avdelningar och 50 öre; nya V75: 7 avdelningar och 60 öre). */
function spelFor(data) {
  return data?.spel ?? { spelform: data?.omgang?.spelform ?? "V85", antal_avd: data?.avdelningar?.length ?? 8,
    radpris: RADPRIS, vinstgrupper: [8, 7, 6, 5] };
}

/** spikar: {antal, val} (se optimera). Kupongens data får en cache per förslag, så att spikknapparna går snabbt. */
function optimeraForslag(data, kalla, budget, lasningar, spikar = {}, uteslutna = {}) {
  const avd = avdelningarFor(data, kalla);
  const cache = data === state.data ? (state.optCache[kalla] ??= new Map()) : null;
  return optimera(avd, budget, lasningar, undefined,
    kalla === "skrall" ? skrallKrav(avd, budget, lasningar, undefined, uteslutna) : {},
    spelFor(data).radpris, cache, spikar, uteslutna);
}
const spikarNu = () => ({ antal: state.spikAntal, val: state.spikar });
const harVal = (o) => Object.values(o).some((l) => l.length);

const LAND = { NO: "Norsk", DK: "Dansk", FI: "Finsk", FR: "Fransk", DE: "Tysk", IT: "Italiensk" };
const utlandsk = (data) => Boolean(data.omgang.land && data.omgang.land !== "SE");

/** Utländsk bana utan vinnarodds (Bjerke 31 oktober 2026): Oddsen bygger då bara på strecken. */
function utlandsInfo(data) {
  if (!utlandsk(data) || data.omgang.vinnarodds) return "";
  return `${LAND[data.omgang.land] || "Utländsk"} bana: inga vinnarodds från ATG ` +
    (data.omgang.avgjord || new Date(data.omgang.spelstopp) <= new Date()
      ? "före spelstopp, så Oddsen byggde bara på strecken."
      : "än – på utländska banor brukar de saknas, och då bygger Oddsen bara på strecken.");
}

/** Kort förklaring under sammanfattningen. */
function forslagInfo(data, kalla, res) {
  return [utlandsInfo(data), forslagInfoKalla(data, kalla, res)].filter(Boolean).join(" ");
}

function forslagInfoKalla(data, kalla, res) {
  if (kalla === "experter") {
    if (!harExperter(data)) {
      return data.omgang.avgjord ? "Experternas system sparades inte för den här omgången – förslaget är samma som Oddsen."
        : "Experternas system har inte publicerats än – förslaget är samma som Oddsen.";
    }
    const namn = data.experter.map((e) => e.namn);
    return `Bygger på ${namn.length} expertsystem: ${namn.join(", ")}.`;
  }
  if (kalla === "hastkoll") {
    const alla = data.avdelningar.flatMap((a) => a.hastar.filter((h) => !h.struken));
    const b = alla.filter((h) => h.hastkoll);
    if (!b.length) {
      if (utlandsk(data)) return "Hästkoll görs inte för lopp utomlands – TR Media skriver inga loppkommentarer för dem. Förslaget är samma som Oddsen.";
      return data.omgang.avgjord ? "Hästkoll gjordes inte för den här omgången – förslaget är samma som Oddsen."
        : "Hästkoll har inte bedömt omgången än (görs när ATG lagt ut loppkommentarerna) – förslaget är samma som Oddsen.";
    }
    const upp = b.filter((h) => h.hastkoll.bedomning === 1).length, ned = b.filter((h) => h.hastkoll.bedomning === -1).length;
    return `Hästkoll har bedömt ${b.length} av ${alla.length} hästar: ${upp} bättre och ${ned} sämre än resultaten. ` +
      "Under test – vägs in i Oddsen först om statistiken visar att den träffar bättre.";
  }
  if (kalla === "skrall" && res?.ok) {
    const s = res.val.filter((v) => v.skrall != null);
    if (!s.length) return "Inga skrällchanser i omgången just nu – förslaget är samma som Oddsen.";
    const namn = (v) => data.avdelningar[v.avd - 1].hastar.find((h) => h.nr === v.skrall)?.namn;
    return `Skrällar i systemet: ${s.map((v) => `${v.skrall} ${namn(v)} (avd ${v.avd})`).join(" och ")}.` +
      (harExperter(data) ? " Chansen bygger på oddsen och experternas system." : "");
  }
  return "";
}

function byggForslag(box, valj) {
  for (const b of box.querySelectorAll("button")) {
    b.addEventListener("click", () => valj(b.dataset.kalla));
  }
}
function markeraForslag() {
  for (const b of document.querySelectorAll(".forslag button")) b.setAttribute("aria-checked", String(b.dataset.kalla === state.kalla));
}

/** Markera förslag som ger exakt samma system som Oddsen (t.ex. innan expertsystemen eller Hästkoll finns), och
 *  visa på varje knapp systemets chans för alla rätt mot folkets (strecken), så att man ser skillnaden före valet. */
function markeraLika(box, data, budget, lasningar, spikar = {}, uteslutna = {}) {
  const nyckel = (r) => (r.ok ? JSON.stringify(r.val.map((v) => [...v.nr].sort((x, y) => x - y))) : "");
  const res = (k) => optimeraForslag(data, k, budget, lasningar, spikar, uteslutna);
  const oddsen = nyckel(res("modell"));
  for (const b of box.querySelectorAll("button[data-kalla]")) {
    const k = b.dataset.kalla, under = b.querySelector("span");
    under.dataset.under ??= under.textContent;
    const r = res(k);
    const lika = k !== "modell" && nyckel(r) === oddsen;
    b.classList.toggle("lika", lika);
    under.textContent = lika ? "= samma som Oddsen" : under.dataset.under;
    let folk = b.querySelector(".folk");
    if (!folk) b.append(folk = el("small", { class: "folk" }));
    const f = r.ok ? folketsChans(avdelningarFor(data, k), r.val) : null;
    folk.textContent = f ? `${kortChans(f.chans)} · folket ${kortChans(f.folket)}` : "";
    folk.title = f ? `Chans för ${spelFor(data).antal_avd} rätt enligt förslaget och enligt strecken` : "";
  }
}
const kortChans = (p) => (p >= 0.001 ? `${decimal(p * 100, 1)} %` : "<0,1 %");

/** Raden under systemets chans: folkets chans för samma system, och vad skillnaden betyder för utdelningen. */
function folkText(data, kalla, r) {
  if (!r.ok) return "";
  const { chans, folket } = folketsChans(avdelningarFor(data, kalla), r.val);
  const kvot = chans / folket;
  const bas = `Enligt strecken (folket): ${chansText(folket)}.`;
  if (kvot <= 0.8) return `${bas} Folket tror mer på systemets hästar än förslaget gör – sitter systemet brukar det betala mindre än en snittrad.`;
  if (kvot >= 1.25) return `${bas} Förslaget tror mer på systemets hästar än folket gör – sitter systemet brukar det betala mer än en snittrad.`;
  return `${bas} Ungefär som förslaget – utdelningen brukar bli som för en snittrad.`;
}

/** Chans och streck som andelar bland de hästar som startar (samma som optimeraren räknar med). */
const andelar = (optAvd) => Object.fromEntries(deltagare(optAvd).map((h) => [h.nr, h]));

// ---------- kupongen ----------

async function start() {
  initMeny();
  window.addEventListener("hashchange", visaVy);
  visaVy();
  const tvingaExempel = new URLSearchParams(location.search).has("exempel");
  try {
    if (tvingaExempel) throw new Error("exempel begärt");
    state.data = await hamta("omgang.json");
  } catch (e) {
    try {
      state.data = await hamta("exempel-omgang.json");
      state.exempel = true;
    } catch (e2) {
      $("rubrik").textContent = "Kunde inte ladda omgången";
      $("underrubrik").textContent = "Försök igen om en stund.";
      console.error(e, e2);
      return;
    }
  }
  const lagrat = lasLagring();
  if (BUDGETAR.includes(lagrat.budget)) state.budget = lagrat.budget;
  if (FORSLAG[lagrat.kalla]) state.kalla = lagrat.kalla;
  for (const box of document.querySelectorAll(".forslag")) {
    byggForslag(box, (k) => {
      state.kalla = k;
      markeraForslag();
      uppdatera();
      if (state.senaste) renderaRattning();
    });
  }
  markeraForslag();
  state.lasningar = (lagrat.lasningar || {})[state.data.omgang.id] || {};
  state.spikar = (lagrat.spikar || {})[state.data.omgang.id] || {};
  state.uteslutna = (lagrat.uteslutna || {})[state.data.omgang.id] || {};
  if (Number.isInteger(lagrat.spikAntal)) state.spikAntal = lagrat.spikAntal;
  byggBudgetknappar($("budgetknappar"), () => state.budget, (b) => { state.budget = b; uppdatera(); }, spelFor(state.data).radpris);
  $("avdelningar").addEventListener("click", klickKupong);
  fallText = fallKnapp($("fall-alla"), state.utfallda, uppdatera, spelFor(state.data).antal_avd);
  $("rensa").addEventListener("click", () => { state.lasningar = {}; state.uteslutna = {}; state.spikar = {}; uppdatera(); });
  $("spikknappar").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-spikar]");
    if (!b || b.disabled) return;
    state.spikAntal = b.dataset.spikar === "auto" ? null : Number(b.dataset.spikar);
    uppdatera();
  });
  initVeckolage();
  initFlytlist();
  initSparaSpel();
  initMinaSpel();
  renderaOmStatistik();
  renderaDrift(state.data);
  uppdatera();
  setInterval(renderaTopp, 60_000);
}

/** radpris = null: antalet rader skrivs inte ut (backtestet blandar V85 och V75 med olika radpris). */
function byggBudgetknappar(box, hamtaVald, valj, radpris = null) {
  const rader = (b) => Math.floor(b / radpris + 1e-9);
  box.replaceChildren(...BUDGETAR.map((b) => el("button", {
    type: "button", role: "radio", "data-budget": b, "aria-checked": String(b === hamtaVald()),
    "aria-label": radpris ? `${b} kronor, upp till ${rader(b)} rader` : `${b} kronor`,
    onclick: () => { valj(b); markeraBudget(box, b); },
  }, `${b} kr`, radpris ? el("small", { text: `${rader(b)} rader` }) : null)));
}
function markeraBudget(box, b) {
  for (const k of box.querySelectorAll("button")) k.setAttribute("aria-checked", String(Number(k.dataset.budget) === b));
}

function uppdatera() {
  const d = state.data;
  state.resultat = optimeraForslag(d, state.kalla, state.budget, state.lasningar, spikarNu(), state.uteslutna);
  const egnaVal = harVal(state.lasningar) || harVal(state.uteslutna) || Object.keys(state.spikar).length || state.spikAntal != null;
  if (!state.resultat.ok && egnaVal) {
    $("fel").textContent = state.resultat.fel;
    $("fel").hidden = false;
    state.resultat = optimeraForslag(d, state.kalla, state.budget, {});   // visa förslaget utan egna val
  } else {
    $("fel").hidden = true;
  }
  const r = state.resultat;
  $("sammanfattning").textContent = r.ok ? sammanfattning(r) : r.fel;
  $("systemchans").textContent = r.ok ? `Chans att systemet ger ${spelFor(d).antal_avd} rätt: ${chansText(r.chans)}` : "";
  $("folkchans").textContent = folkText(d, state.kalla, r);
  const info = forslagInfo(d, state.kalla, r);
  $("forslag-info").textContent = info;
  $("forslag-info").hidden = !info;
  const egna = [harVal(state.lasningar) && "låsningar", harVal(state.uteslutna) && "strykningar",
    Object.keys(state.spikar).length && "spikar"].filter(Boolean);
  $("rensa").hidden = !egna.length;
  $("rensa").textContent = `Rensa ${egna.length > 1 ? `${egna.slice(0, -1).join(", ")} och ${egna.at(-1)}` : egna[0] || "låsningar"}`;
  renderaSpikknappar();
  renderaTopp();
  ritaAvdelningar($("avdelningar"), d, r.ok ? r.val : [], state.lasningar, state.oppna, true, state.kalla, state.utfallda,
    state.uteslutna);
  fallText();
  markeraLika(document.querySelector('section[data-vy="kupong"] .forslag'), d, state.budget, state.lasningar, spikarNu(),
    state.uteslutna);
  renderaSparaKnapp();
  $("flyt-text").textContent = r.ok ? sammanfattning(r) : "";
  renderaVeckolage();
  sparaLagring();
}

// ---------- veckans läge ----------

const VECKOLAGE_STANGD = "travguiden-veckolage-stangd";

/** Rutan "Veckans läge": överstreckade favoriter, värde, skrällchanser, spiken och den öppnaste avdelningen,
 *  Hästkolls största justering och experternas spik. Allt räknas ur omgången (Oddsens chans); inget nytt hämtas.
 *  Varje rad öppnar sin avdelning och häst. Samma ruta som i Stryktipsguiden. */
function renderaVeckolage() {
  const d = state.data, ruta = $("veckolage");
  const harChans = d.avdelningar.some((a) => a.hastar.some((h) => h.chans && h.streck));
  ruta.hidden = !harChans;
  if (!harChans) return;
  const andel = Object.fromEntries(avdelningarFor(d, "modell").map((a) => [a.avd, andelar(a)]));
  const hastar = d.avdelningar.flatMap((a) => a.hastar.filter((h) => !h.struken && andel[a.avd][h.nr])
    .map((h) => ({ a, h, ...andel[a.avd][h.nr] })));
  const lank = (x, text) => el("button", { type: "button", class: "vl-lank", "data-avd": x.a.avd, "data-nr": x.h?.nr ?? "",
    text: `Avd ${x.a.avd}: ${text}` });
  const hastText = (x) => `${x.h.nr} ${x.h.namn} (${procent(x.chans)} / ${procent(x.streck)})`;
  const rader = [];
  const rad = (ikon, rubrik, delar, tom = null) => {
    if (!delar.length && !tom) return;
    const p = el("p", { class: "vl-text" });
    if (!delar.length) p.append(tom);
    delar.forEach((del, i) => p.append(...(i && !del.classList?.contains("vl-motiv") ? [" · ", del] : [del])));
    rader.push(el("div", { class: "vl-rad" }, el("span", { class: `vl-ikon ${ikon}`, "aria-hidden": "true" }),
      el("div", {}, el("b", { text: rubrik }), p)));
  };

  // Favoriter (mest streckade i avdelningen) som spelarna streckat mest över chansen
  const over = d.avdelningar.map((a) => hastar.filter((x) => x.a === a).sort((p, q) => q.streck - p.streck)[0])
    .filter((x) => x && x.streck - x.chans >= 0.05).sort((p, q) => (q.streck - q.chans) - (p.streck - p.chans)).slice(0, 2);
  rad("ned", "Mest överstreckat", over.map((x) => lank(x, hastText(x))));

  // Hästar med störst värde (chans minus streck)
  const varde = hastar.filter((x) => x.chans - x.streck >= VARDE_GRANS)
    .sort((p, q) => (q.chans - q.streck) - (p.chans - p.streck)).slice(0, 2);
  rad("varde", "Störst värde", varde.map((x) => lank(x, hastText(x))));

  // Skrällchanser (samma som förslaget Skrällchansen väljer bland)
  const skrallar = Object.values(skrallchanser(avdelningarFor(d, "skrall"))).sort((p, q) => q.kvot - p.kvot);
  rad("skrall", "Skrällchans", skrallar.map((s) => {
    const a = d.avdelningar.find((x) => x.avd === s.avd), h = a.hastar.find((x) => x.nr === s.nr);
    return lank({ a, h }, `${h.nr} ${h.namn} (${procent(s.chans)} / ${procent(s.streck)})`);
  }), "Inga den här veckan – ingen häst är tydligt understreckad utan att vara för osannolik.");

  // Spiken (störst chans) och den öppnaste avdelningen (lägst favoritchans)
  const fav = d.avdelningar.map((a) => hastar.filter((x) => x.a === a).sort((p, q) => q.chans - p.chans)[0]).filter(Boolean);
  if (fav.length > 1) {
    const sakrast = fav.reduce((p, q) => (q.chans > p.chans ? q : p)), oppnast = fav.reduce((p, q) => (q.chans < p.chans ? q : p));
    rad("spik", "Spik och öppnast", [
      el("span", {}, "säkrast ", lank(sakrast, `${sakrast.h.nr} ${sakrast.h.namn} (${procent(sakrast.chans)} %)`)),
      el("span", {}, "öppnast ", lank({ a: oppnast.a }, `ingen över ${procent(oppnast.chans)} %`))]);
  }

  // Hästkoll: hästen där bedömningen flyttat chansen mest från Oddsen
  const hk = hastar.filter((x) => x.h.chans_hk != null && x.h.hastkoll).map((x) => ({ ...x, diff: x.h.chans_hk - x.h.chans }))
    .sort((p, q) => Math.abs(q.diff) - Math.abs(p.diff))[0];
  if (hk && Math.abs(hk.diff) >= 0.02) {
    const motiv = (hk.h.hastkoll.motivering || "").split(/(?<=\.)\s/)[0];
    rad("hastkoll", "Hästkoll", [lank(hk, `${hk.h.nr} ${hk.h.namn}: chansen ${hk.diff > 0 ? "+" : "−"}${procent(Math.abs(hk.diff))} procentenheter`),
      ...(motiv ? [el("span", { class: "vl-motiv", text: motiv })] : [])]);
  }

  // Experterna: hästen flest system har som spik
  if (harExperter(d)) {
    const valPer = {};          // "avd-system" -> antal valda hästar
    for (const a of d.avdelningar) for (const h of a.hastar) for (const e of h.experter || []) valPer[`${a.avd}-${e}`] = (valPer[`${a.avd}-${e}`] || 0) + 1;
    const spik = hastar.map((x) => ({ ...x, n: (x.h.experter || []).filter((e) => valPer[`${x.a.avd}-${e}`] === 1).length }))
      .sort((p, q) => q.n - p.n)[0];
    const delar = [`${d.experter.length} system`];
    if (spik && spik.n >= 2) delar.push(el("span", {}, `spik hos ${spik.n}: `, lank(spik, `${spik.h.nr} ${spik.h.namn}`)));
    rad("experter", "Experterna", delar);
  }

  fyll($("veckolage-innehall"), el("p", { class: "vl-forklaring", text: "Siffrorna: chans / streck i %" }), ...rader);
  ruta.hidden = !rader.length;
}

/** Mobil: en smal list längst ner med rader, kostnad och ATG-knappen när sammanfattningen scrollats ur bild. */
function initFlytlist() {
  const list = $("flytlist");
  if (!("IntersectionObserver" in window)) return;
  new IntersectionObserver(([e]) => {
    list.classList.toggle("synlig", !e.isIntersecting && e.boundingClientRect.top < 0);
  }).observe($("lamna-in"));
}

function initVeckolage() {
  const ruta = $("veckolage");
  try { if (localStorage.getItem(VECKOLAGE_STANGD) === "1") ruta.open = false; } catch { /* privat läge */ }
  ruta.addEventListener("toggle", () => {
    try { ruta.open ? localStorage.removeItem(VECKOLAGE_STANGD) : localStorage.setItem(VECKOLAGE_STANGD, "1"); } catch { /* privat läge */ }
  });
  $("veckolage-innehall").addEventListener("click", (e) => {
    const b = e.target.closest(".vl-lank");
    if (!b) return;
    const avd = Number(b.dataset.avd), nr = Number(b.dataset.nr);
    state.utfallda.add(avd);
    if (nr) state.oppna.add(`${avd}-${nr}`);
    uppdatera();
    const mal = document.querySelector(`#avdelningar .avd[data-avd="${avd}"]` + (nr ? ` .hast[data-nr="${nr}"]` : ""));
    mal?.scrollIntoView({ block: "start", behavior: "smooth" });
  });
}

/** Raden "Spikar": Auto och 0–6 (högst antal avdelningar − 1). Antal som inte går ihop med insatsen tonas ner. */
function renderaSpikknappar() {
  const d = state.data, avd = spelFor(d).antal_avd, max = Math.min(6, avd - 1);
  const maxRader = Math.floor(state.budget / spelFor(d).radpris + 1e-9), egna = Object.keys(state.spikar).length;
  const val = ["auto", ...Array.from({ length: max + 1 }, (_, i) => i)];
  fyll($("spikknappar"), ...val.map((v) => {
    const antal = v === "auto" ? null : v;
    // Utan spik behövs minst två hästar: N spikar kräver minst 2^(avdelningar − N) rader (låsningar ger felmeddelande)
    const mojligt = antal == null || (2 ** (avd - antal) <= maxRader && egna <= antal);
    return el("button", {
      type: "button", role: "radio", "data-spikar": v, "aria-checked": String(antal === state.spikAntal),
      disabled: !mojligt && antal !== state.spikAntal,
      title: mojligt ? null : `${antal} ${antal === 1 ? "spik" : "spikar"} går inte ihop med insatsen`,
    }, v === "auto" ? "Auto" : String(v));
  }));
}

function chansText(p) {
  if (p >= 0.01) return `${decimal(p * 100, 1)} %`;
  return `1 på ${Math.round(1 / p).toLocaleString("sv-SE")}`;
}

function renderaTopp() {
  const o = state.data.omgang;
  const stopp = new Date(o.spelstopp);
  const kvar = stopp - Date.now();
  const spel = spelFor(state.data);
  $("rubrik").textContent = `${spel.spelform} · ${o.bana}`;
  $("undertitel").textContent = `Systemförslag till ${spel.spelform}`;
  $("lamna-in").href = $("flyt-lamna").href = `https://www.atg.se/spel/${spel.spelform}`;
  $("underrubrik").textContent = `${versal(datumFmt.format(stopp))} · första start ${tidFmt.format(stopp)}` +
    (o.omsattning ? ` · omsättning ${kr(o.omsattning)}` : "");
  const status = $("status");
  status.hidden = false;
  status.className = "status" + (kvar > 0 ? " oppen" : "");
  status.textContent = state.exempel ? "Exempel" : o.avgjord ? "Avgjord" : kvar > 0 ? "Öppen" : "Stängd";
  const jp = $("jackpot");
  jp.hidden = !(o.jackpot > 0) || o.avgjord;
  jp.textContent = o.jackpot > 0 ? `Jackpot: ${kr(o.jackpot)} extra till ${spel.antal_avd} rätt` : "";
  const ned = $("nedrakning");
  ned.hidden = kvar <= 0 || state.exempel;
  if (kvar > 0) {
    const t = Math.floor(kvar / 3_600_000), m = Math.floor((kvar % 3_600_000) / 60_000);
    ned.textContent = t >= 48 ? `Spelstopp om ${Math.floor(t / 24)} dagar` : `Spelstopp om ${t} h ${m} min`;
  }
  const banner = $("banner");
  if (state.exempel) {
    banner.hidden = false;
    banner.textContent = "Det här är en exempelomgång. Den riktiga visas när pipelinen har hämtat veckans omgång.";
  } else if (kvar <= 0 && !o.avgjord) {
    banner.hidden = false;
    banner.textContent = "Spelstopp har passerat. Förslaget visar läget vid spelstopp – resultaten kommer under kvällen.";
  } else banner.hidden = true;
  $("fot-uppdaterad").textContent = state.data.uppdaterad
    ? `Uppdaterad ${versal(kortDatum.format(new Date(state.data.uppdaterad)))} ${tidFmt.format(new Date(state.data.uppdaterad))}` : "";
}
const versal = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Ritar avdelningarna. val: [{avd, nr: [...]}] från optimeraren; interaktiv = låsning och detaljer på klick.
 */
function ritaAvdelningar(lista, data, val, lasningar, oppna, interaktiv, kalla, utfallda, uteslutna = {}) {
  const valPer = Object.fromEntries(val.map((v) => [v.avd, new Set(v.nr)]));
  const optAvd = avdelningarFor(data, kalla);
  const skrallar = kalla === "skrall" ? skrallchanser(optAvd, undefined, uteslutna) : {};
  const experter = expertInfo(data);
  const efterat = Object.fromEntries((data.summering?.avdelningar || []).map((a) => [a.avd, a.text]));
  lista.replaceChildren(...data.avdelningar.map((a, i) => {
    const valda = valPer[a.avd] || new Set();
    const spik = interaktiv ? state.spikar[a.avd] : undefined;
    const last = new Set(spik != null ? [spik] : lasningar[a.avd] || []);
    const ute = new Set(spik != null ? [] : uteslutna[a.avd] || []);
    const andel = andelar(optAvd[i]);
    const skrall = skrallar[a.avd]?.nr;
    const vinnare = new Set(a.vinnare || []);
    const avgjord = vinnare.size > 0;
    const traff = avgjord && [...valda].some((n) => vinnare.has(n));
    const start = a.starttid ? tidFmt.format(new Date(a.starttid)) : "";
    // Täckning: chansen (enligt förslaget) att vinnaren finns bland de valda hästarna
    const tackning = [...valda].reduce((s, nr) => s + (andel[nr]?.chans || 0), 0);
    const tackText = valda.size ? `${procent(tackning)} %` : "";
    const typ = valda.size === 1
      ? el("span", { class: "avd-typ" }, el("span", { class: "spik", text: "SPIK" }), el("small", { text: tackText }))
      : el("span", { class: "avd-typ" }, valda.size ? `${valda.size} hästar` : "", valda.size ? el("small", { text: tackText }) : null);
    const utfalld = utfallda.has(a.avd);
    const id = `avd-${interaktiv ? "k" : "r"}-${a.avd}`;
    const hast = (nr) => a.hastar.find((h) => h.nr === nr);
    const valdaSorterade = [...valda].sort((x, y) => x - y);
    const brickor = valdaSorterade.map((nr) => el("span", {
      class: ["bricka", last.has(nr) && "last", skrall === nr && "skrall", vinnare.has(nr) && "vann"].filter(Boolean).join(" "),
      title: hast(nr)?.namn,
    }, el("b", { text: nr }), valda.size === 1 ? ` ${hast(nr)?.namn ?? ""}`
      : el("span", { class: "bricka-namn", text: hast(nr)?.namn ?? "" })));     // namnen visas bara på bred skärm
    const vinnartext = avgjord && !traff
      ? el("span", { class: "vann-annan", text: `Vann: ${[...vinnare].map((nr) => `${nr} ${hast(nr)?.namn ?? ""}`).join(", ")}` }) : null;
    return el("li", { class: "avd" + (avgjord && valda.size ? (traff ? " traff" : " miss") : "") + (utfalld ? " utfalld" : ""), "data-avd": a.avd },
      el("button", { type: "button", class: "avd-huvud", "data-avd-toggle": "1", "aria-expanded": String(utfalld), "aria-controls": id,
        title: valda.size ? `Chans att vinnaren är bland de valda: ${tackText}` : null },
        el("span", { class: "avd-nr", "aria-label": `Avdelning ${a.avd}`, text: a.avd }),
        el("span", { class: "avd-text" },
          el("b", { text: `${start}${start ? " · " : ""}${a.distans} m ${METOD_KORT[a.startmetod] || a.startmetod || ""}` }),
          el("span", { class: "brickor" }, ...brickor, vinnartext)),
        typ,
        el("span", { class: "pil", "aria-hidden": "true", text: "▾" }),
        valda.size ? el("span", { class: "tackning", style: `width:${Math.round(tackning * 100)}%`, "aria-hidden": "true" }) : null),
      utfalld ? el("div", { class: "avd-kropp", id },
        el("p", { class: "loppnamn", text: [`Lopp ${a.loppnr}`, METOD[a.startmetod], kortLoppnamn(a.namn)].filter(Boolean).join(" · "),
          title: a.namn || "" }),
        a.kommentar ? el("p", { class: "ai-kommentar" }, el("span", { class: "ai-etikett", text: "AI" }), a.kommentar) : null,
        !interaktiv && efterat[a.avd] ? el("p", { class: "ai-kommentar efterat" },
          el("span", { class: "ai-etikett", text: "Efteråt" }), efterat[a.avd]) : null,
        ...(a.ranking || []).map((r) => el("p", { class: "ranking-rad" },
          el("b", { text: `Ranking (${r.serie}):` }), ` ${rankText(r)}`)),
        el("ul", { class: "hastar" }, ...a.hastar.map((h) => hastRad(a, h, andel[h.nr], valda.has(h.nr), last.has(h.nr) && spik == null,
          vinnare.has(h.nr), oppna.has(`${a.avd}-${h.nr}`), interaktiv,
          { skrall: skrall === h.nr, experter: experter(a, h), spikad: spik === h.nr, utesluten: ute.has(h.nr) })))) : null);
  }));
}

/** Knappen "Fäll ut alla / Fäll ihop alla" för en avdelningslista. */
function fallKnapp(knapp, utfallda, rita, antal) {
  const uppdateraText = () => { knapp.textContent = utfallda.size === antal ? "Fäll ihop alla" : "Fäll ut alla"; };
  knapp.addEventListener("click", () => {
    const alla = utfallda.size === antal;
    utfallda.clear();
    if (!alla) for (let i = 1; i <= antal; i++) utfallda.add(i);
    rita();
  });
  return uppdateraText;
}

/** (avd, häst) -> {antal, totalt, namn: ["Mats E Djuse (spik)", ...]} om experternas system finns. */
function expertInfo(data) {
  if (!harExperter(data)) return () => null;
  const perAvd = {};          // "avd-expert" -> antal valda hästar
  for (const a of data.avdelningar) {
    for (const h of a.hastar) for (const e of h.experter || []) perAvd[`${a.avd}-${e}`] = (perAvd[`${a.avd}-${e}`] || 0) + 1;
  }
  // Bara system med val i avdelningen räknas (en avdelning kan vara lämnad åt Harry Boy)
  const systemIAvd = (avd) => data.experter.filter((_, e) => perAvd[`${avd}-${e}`]).length;
  return (a, h) => ({
    antal: (h.experter || []).length,
    totalt: systemIAvd(a.avd),
    namn: (h.experter || []).map((e) => data.experter[e].namn + (perAvd[`${a.avd}-${e}`] === 1 ? " (spik)" : "")),
  });
}

/** "A 10, 2 · B 6, 4, 7" – experternas ranking i ordning, A-hästarna först. */
const rankText = (r) => [r.a.length ? `A ${r.a.join(", ")}` : null, r.b.length ? `B ${r.b.join(", ")}` : null]
  .filter(Boolean).join(" · ");

function kortLoppnamn(namn) {
  if (!namn) return "";
  return namn.split(" - ").filter((d) => !/^\(.*\)$/.test(d)).slice(-2).join(" – ").replace(/\s*\(.*\)\s*$/, "");
}

// ---------- utrustning och form (Hästkoll) ----------

const SKOR = { "false,false": "barfota runt", "false,true": "barfota fram", "true,false": "barfota bak", "true,true": "skor runt" };
const skorText = (u) => (u && u.skor_fram != null ? SKOR[`${Boolean(u.skor_fram)},${Boolean(u.skor_bak)}`] : null);
/** "1-1-2-1g-1": senaste starten först, g = galopp, d = diskad, 0 = oplacerad. */
const formText = (tid) => (tid || []).map((t) => (t.diskad ? "d" : t.plac ?? "?") + (t.galopp ? "g" : "")).join("-");
const kuskbyte = (h) => Boolean(h.tidigare?.[0]?.kusk && h.kusk && h.tidigare[0].kusk !== h.kusk);
const dagarSedan = (h, a) => (h.tidigare?.[0] && a.starttid
  ? Math.round((new Date(a.starttid) - new Date(h.tidigare[0].datum)) / 86_400_000) : null);

/** Korta markeringar i hästraden för det som ändrats sedan förra starten. */
function andringar(h) {
  const u = h.utrustning || {};
  const ut = [];
  if (u.skor_andrad) ut.push(skorText(u)?.startsWith("barfota") ? `${skorText(u)} ny` : "skobyte");
  if (u.vagn_andrad) ut.push("vagnbyte");
  if (kuskbyte(h)) ut.push("ny kusk");
  if (h.hastkoll?.bedomning === 1) ut.push("AI ↑");
  if (h.hastkoll?.bedomning === -1) ut.push("AI ↓");
  return ut;
}

function hastRad(a, h, andel, vald, last, vann, oppen, interaktiv, extra = {}) {
  const exp = extra.experter;
  const struken = Boolean(h.struken);
  const varde = andel && andel.chans - andel.streck >= VARDE_GRANS;
  const id = `d-${interaktiv ? "k" : "r"}-${a.avd}-${h.nr}`;
  const ute = Boolean(extra.utesluten) && !struken;
  const klass = ["hast", vald && "vald", last && "last", ute && "utesluten", struken && "struken", vann && "vinnare"]
    .filter(Boolean).join(" ");
  // Rankingen direkt efter kusken: undertexten klipps i mobilen, och den ska synas i listan
  const undertext = [h.kusk, h.rank?.length ? `rank ${h.rank.map((r) => r.kod).join("/")}` : null, a.startmetod === "auto" && h.spar ? `spår ${h.spar}` : null,
    h.distans && a.distans && h.distans > a.distans ? `+${h.distans - a.distans} m` : null,
    exp && exp.antal ? `${exp.antal}/${exp.totalt} experter` : null,
    h.tidigare?.length ? `form ${formText(h.tidigare)}` : null,
    (h.placering != null || h.diskad) && !struken ? (h.diskad ? "disk." : h.placering ? `${h.placering}:a` : "oplac.") +
      (h.galopp ? " (galopp)" : "") : null].filter(Boolean).join(" · ");
  return el("li", { class: klass, "data-nr": h.nr },
    el("div", { class: "hast-rad" },
      el("button", { type: "button", class: "hast-info", "data-detalj": "1", "aria-expanded": String(oppen), "aria-controls": id },
        el("span", { class: "startnr", text: h.nr }),
        el("span", { class: "namnblock" },
          el("span", { class: "hastnamn" }, h.namn, extra.skrall && !struken ? el("span", { class: "skrall-mark", text: " SKRÄLL" }) : null,
            vann ? el("span", { class: "vinnar-mark", text: " ✓ vann" }) : null),
          el("span", { class: "kusk" }, struken ? "Struken" : undertext,
            ...(struken ? [] : andringar(h).map((t) => el("span", { class: "andring", text: t })))))),
      el("button", {
        type: "button", class: "valruta", "data-las": interaktiv ? "1" : null, disabled: struken || !interaktiv || null,
        "aria-pressed": interaktiv ? String(last || ute) : null,
        "aria-label": `${h.namn}: streck ${procent(h.streck)} %, chans ${procent(andel?.chans)} %${vald ? ", med i systemet" : ""}` +
          `${last ? ", låst – tryck för att stryka" : ute ? ", struken av dig – tryck för att ta tillbaka" : interaktiv && !struken ? ", tryck för att låsa" : ""}`,
      },
        last ? el("span", { class: "las", "aria-hidden": "true", text: "🔒" }) : null,
        ute ? el("span", { class: "las ute", "aria-hidden": "true", text: "✕" }) : null,
        varde ? el("span", { class: "prick", "aria-hidden": "true" }) : null,
        el("span", { class: "del" }, el("b", { text: procent(h.streck) }), el("small", { text: "streck" })),
        el("span", { class: "del" }, el("b", { text: struken ? "–" : procent(andel?.chans) }), el("small", { text: "chans" }))),
      interaktiv && !struken ? el("button", {
        type: "button", class: "spika" + (extra.spikad ? " spikad" : ""), "data-spika": "1", "aria-pressed": String(Boolean(extra.spikad)),
        "aria-label": extra.spikad ? `${h.namn} är din spik – tryck för att ta bort` : `Spika ${h.namn}`,
      }, extra.spikad ? "Spik ✓" : "Spika") : null),
    oppen ? detaljer(h, andel, id, exp, a) : null);
}

const kortDag = new Intl.DateTimeFormat("sv-SE", { day: "numeric", month: "short" });
const HASTKOLL = { 1: "Bättre än resultaten", 0: "Som resultaten", "-1": "Sämre än resultaten" };

function detaljer(h, andel, id, exp, a) {
  const u = h.utrustning;
  const dagar = dagarSedan(h, a);
  const [ls, lv, lp] = h.livs || [];
  const [as, av] = h.ar || [];
  const rader = [
    ["Kusk", h.kusk ? `${h.kusk}${h.kusk_proc != null ? ` (${Math.round(h.kusk_proc * 100)} % segrar i år)` : ""}` : null],
    ["Tränare", h.tranare],
    ["Häst", [h.alder ? `${h.alder} år` : null, h.kon].filter(Boolean).join(", ") || null],
    ["Karriär", ls != null ? `${ls} starter, ${lv ?? 0} segrar, ${lp ?? 0} pallplatser` : null],
    ["I år", as != null ? `${as} starter, ${av ?? 0} segrar` : null],
    ["Rekord", h.rekord],
    ["Intjänat", h.intjant != null ? kr(h.intjant) : null],
    ["Snittodds, 5 senaste", h.snittodds ? decimal(h.snittodds) : null],
    ["Vinnarodds nu", h.odds ? decimal(h.odds) : null],
    ["Slutodds", h.slutodds ? decimal(h.slutodds) : null],
    ["Km-tid", h.km_tid],
    ["Skor", u && skorText(u) ? skorText(u) + (u.skor_andrad ? " – ändrat sedan förra starten" : "") : null],
    ["Vagn", u?.vagn ? u.vagn + (u.vagn_andrad ? " – ny sedan förra starten" : "") : null],
    ["Senaste starter", h.tidigare?.length ? `${formText(h.tidigare)} (senaste först)` : null],
    ["Hästkoll (AI, test)", h.hastkoll ? `${HASTKOLL[h.hastkoll.bedomning]}${h.hastkoll.motivering ? ` – ${h.hastkoll.motivering}` : ""}` : null],
    ["Senast", dagar != null ? `${dagar} dagar sedan${kuskbyte(h) ? ` · kördes då av ${h.tidigare[0].kusk}` : ""}` : null],
    ["Experter", exp ? (exp.namn.length ? `${exp.antal} av ${exp.totalt}: ${exp.namn.join(", ")}` : `ingen av ${exp.totalt}`) : null],
    ["Ranking", h.rank?.length ? h.rank.map((r) => `${r.kod} hos ${r.serie}`).join(", ") : null],
  ].filter(([, v]) => v);
  const v = andel ? andel.chans - andel.streck : null;
  return el("div", { class: "detaljer", id },
    el("dl", {}, ...rader.flatMap(([k, val]) => [el("dt", { text: k }), el("dd", { text: val })])),
    h.tidigare?.length ? el("ul", { class: "tidigare" }, ...h.tidigare.map((t) => el("li", {},
      el("b", { text: t.diskad ? "d" : t.plac ? `${t.plac}:a` : t.plac === 0 ? "0" : "–" }),
      ` ${kortDag.format(new Date(t.datum))} ${t.bana ?? ""}` + (t.galopp ? " · galopp" : "") +
        (t.odds ? ` · odds ${decimal(t.odds)}` : "") + (t.kusk ? ` · ${t.kusk}` : "")))) : null,
    v != null && !h.struken ? el("p", {
      text: v >= VARDE_GRANS ? `Understreckad: chansen är ${Math.round(v * 100)} procentenheter högre än strecken.`
        : v <= -VARDE_GRANS ? `Överstreckad: strecken är ${Math.round(-v * 100)} procentenheter högre än chansen.`
          : "Strecken och chansen är ungefär lika.",
    }) : null);
}

let fallText = () => {};
let rFallText = () => {};

function klickKupong(e) {
  const huvud = e.target.closest("[data-avd-toggle]");
  if (huvud) {
    const avd = Number(huvud.closest(".avd").dataset.avd);
    state.utfallda.has(avd) ? state.utfallda.delete(avd) : state.utfallda.add(avd);
    uppdatera();
    return;
  }
  const li = e.target.closest(".hast");
  const avd = Number(e.target.closest(".avd")?.dataset.avd);
  if (!li || !avd) return;
  const nr = Number(li.dataset.nr);
  if (e.target.closest("[data-spika]")) {
    if (state.spikar[avd] === nr) delete state.spikar[avd];
    else {
      state.spikar[avd] = nr;
      const ute = (state.uteslutna[avd] || []).filter((n) => n !== nr);   // en spik tar tillbaka en struken häst
      if (ute.length) state.uteslutna[avd] = ute; else delete state.uteslutna[avd];
    }
    uppdatera();
  } else if (e.target.closest("[data-las]")) {
    // Rutan växlar: valfri → låst 🔒 (alltid med) → struken ✕ (aldrig med) → valfri
    const last = new Set(state.lasningar[avd] || []), ute = new Set(state.uteslutna[avd] || []);
    if (last.has(nr)) { last.delete(nr); ute.add(nr); }
    else if (ute.has(nr)) ute.delete(nr);
    else last.add(nr);
    const satt = (obj, lista) => { if (lista.size) obj[avd] = [...lista].sort((a, b) => a - b); else delete obj[avd]; };
    satt(state.lasningar, last);
    satt(state.uteslutna, ute);
    uppdatera();
  } else if (e.target.closest("[data-detalj]")) {
    const k = `${avd}-${nr}`;
    state.oppna.has(k) ? state.oppna.delete(k) : state.oppna.add(k);
    uppdatera();
  }
}

// ---------- förra omgången ----------

async function oppnaRattning() {
  if (!state.senaste) {
    try {
      state.senaste = await hamta("senaste.json");
    } catch (e) {
      $("r-resultat").replaceChildren(el("p", { class: "dampad", text: "Ingen avgjord omgång finns ännu." }));
      return;
    }
    const sparad = (lasLagring().budgetar || {})[state.senaste.omgang.id];
    state.rBudget = BUDGETAR.includes(sparad) ? sparad : state.budget;
    byggBudgetknappar($("r-budgetknappar"), () => state.rBudget, (b) => { state.rBudget = b; renderaRattning(); },
      spelFor(state.senaste).radpris);
    rFallText = fallKnapp($("r-fall-alla"), state.rUtfallda, renderaRattning, spelFor(state.senaste).antal_avd);
    $("r-summering-innehall").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-avd]");
      if (!b) return;
      const avd = Number(b.dataset.avd);
      state.rUtfallda.add(avd);
      renderaRattning();
      document.querySelector(`#r-avdelningar .avd[data-avd="${avd}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    $("r-avdelningar").addEventListener("click", (e) => {
      const huvud = e.target.closest("[data-avd-toggle]");
      if (huvud) {
        const avd = Number(huvud.closest(".avd").dataset.avd);
        state.rUtfallda.has(avd) ? state.rUtfallda.delete(avd) : state.rUtfallda.add(avd);
        renderaRattning();
        return;
      }
      const li = e.target.closest(".hast");
      const avd = e.target.closest(".avd")?.dataset.avd;
      if (!li || !avd || !e.target.closest("[data-detalj]")) return;
      const k = `${avd}-${li.dataset.nr}`;
      state.rOppna.has(k) ? state.rOppna.delete(k) : state.rOppna.add(k);
      renderaRattning();
    });
  }
  renderaRattning();
}

function renderaRattning() {
  const d = state.senaste;
  const o = d.omgang;
  $("r-rubrik").textContent = `${spelFor(d).spelform} · ${o.bana}`;
  $("r-underrubrik").textContent = versal(datumFmt.format(new Date(o.spelstopp))) +
    (o.omsattning ? ` · omsättning ${kr(o.omsattning)}` : "");
  const res = optimeraForslag(d, state.kalla, state.rBudget, {});
  if (!res.ok) { $("r-resultat").replaceChildren(el("p", { class: "fel", text: res.fel })); return; }
  const { vinnare, ersattare } = minaSpel.resultatFranOmgang(d) || { vinnare: {}, ersattare: {} };
  const r = ratta(res.val, vinnare, ersattare);
  const utd = Object.fromEntries(Object.entries(d.utdelning).map(([k, u]) => [k, u.kr]));
  const v = vinst(r.perRatt, utd);
  const info = forslagInfo(d, state.kalla, res);
  fyll($("r-resultat"),
    el("p", { class: "sammanfattning", text: sammanfattning(res) }),
    info ? el("p", { class: "forklaring-kort", text: info }) : null,
    el("div", { class: "r-stort" },
      el("div", {}, el("b", { text: `${r.ratt} rätt` }), el("span", { text: "bästa raden" })),
      el("div", {}, el("b", { class: v - res.kostnad >= 0 ? "plus" : "", text: kr(v) }),
        el("span", { text: `tillbaka · netto ${plusKr(v - res.kostnad)}` }))),
    Object.keys(r.perRatt).some((k) => k >= 5)
      ? el("p", { class: "forklaring-kort", text: Object.entries(r.perRatt).filter(([k]) => k >= 5).sort((a, b) => b[0] - a[0])
        .map(([k, n]) => `${n} ${n === 1 ? "rad" : "rader"} med ${k} rätt`).join(" · ") }) : null);
  $("r-utdelning").hidden = !Object.keys(d.utdelning).length;
  $("r-utdelning-innehall").replaceChildren(el("table", { class: "stat-tabell" },
    el("thead", {}, el("tr", {}, el("th", { text: "Rätt" }), el("th", { class: "tal", text: "Per rad" }),
      el("th", { class: "tal", text: "Vinnande rader" }), el("th", { class: "tal", text: "Dina" }))),
    el("tbody", {}, ...Object.entries(d.utdelning).sort((a, b) => b[0] - a[0]).map(([k, u]) =>
      el("tr", { class: r.perRatt[k] ? "har-vinst" : "" }, el("td", { text: `${k} rätt` }), el("td", { class: "tal", text: kr(u.kr) }),
        el("td", { class: "tal", text: u.antal != null ? u.antal.toLocaleString("sv-SE") : "–" }),
        el("td", { class: "tal", text: r.perRatt[k] || "–" }))))));
  ritaAvdelningar($("r-avdelningar"), d, res.val, {}, state.rOppna, false, state.kalla, state.rUtfallda);
  rFallText();
  markeraLika(document.querySelector('section[data-vy="rattning"] .forslag'), d, state.rBudget, {});
  renderaExpertliga(d.expertliga);
  renderaSummering(d);
  renderaMinaSpel();
}

/** "Varför gick det som det gick?": AI:ns summering av omgången (pipeline/ai/omgangssummering.py). */
function renderaSummering(d) {
  const s = d.summering;
  $("r-summering").hidden = !s;
  if (!s) return;
  fyll($("r-summering-innehall"),
    s.rubrik ? el("p", { class: "summering-rubrik" }, el("span", { class: "ai-etikett", text: "AI" }), s.rubrik) : null,
    el("p", { class: "summering-text", text: s.sammanfattning }),
    s.avdelningar?.length ? el("ul", { class: "summering-avd" }, ...[...s.avdelningar].sort((x, y) => x.avd - y.avd).map((a) => el("li", {},
      el("button", { type: "button", class: "lank-knapp", "data-avd": a.avd, text: `Avd ${a.avd}` }),
      ` ${a.text}`))) : null,
    el("p", { class: "summering-not", text: "Skrivet av AI efter loppen, utifrån streck, odds, experterna, Hästkoll och ATG:s resultat." }));
}

// ---------- mina spel (sparas i webbläsaren, docs/minaspel.js) ----------

function lasSpel() {
  try { return JSON.parse(localStorage.getItem(minaSpel.NYCKEL)) || []; } catch { return []; }
}
function sparaSpel(lista) {
  try { localStorage.setItem(minaSpel.NYCKEL, JSON.stringify(lista)); return true; } catch { return false; }
}

const aktuelltSpel = () => (state.resultat?.ok
  ? minaSpel.nyttSpel(state.data, state.kalla, FORSLAG[state.kalla].namn, state.budget, state.resultat) : null);

/** Knappen i kupongen: spara det visade systemet, eller visa att det redan är sparat. */
function renderaSparaKnapp() {
  const lista = lasSpel(), spel = aktuelltSpel(), knapp = $("spara-spel");
  const sparat = Boolean(spel && minaSpel.harSparat(lista, spel));
  knapp.disabled = !spel || sparat || state.exempel;
  knapp.textContent = sparat ? "Sparat som mitt spel ✓" : "Spara som mitt spel";
  const omgangens = lista.filter((s) => s.omgang === state.data.omgang.id);
  $("spara-info").textContent = omgangens.length
    ? "Sparade spel för omgången – rättas under Förra omgången:"
    : "Sparas bara i den här webbläsaren och rättas efter loppen.";
  fyll($("sparade-spel"), ...omgangens.map((s) => el("li", {},
    el("span", { text: `${s.kallnamn} · ${kr(s.budget)} · ${s.rader} ${s.rader === 1 ? "rad" : "rader"}` }), taBortKnapp(s))));
}

const taBortKnapp = (s) => el("button", { type: "button", class: "ta-bort", "data-ta-bort": s.id, "aria-label": "Ta bort spelet", text: "×" });

/** × på ett sparat spel, i kupongen och under Förra omgången. */
function taBortSpel(e) {
  const b = e.target.closest("[data-ta-bort]");
  if (!b) return;
  sparaSpel(lasSpel().filter((s) => s.id !== b.dataset.taBort));
  renderaSparaKnapp();
  if (state.senaste) renderaMinaSpel();
}

function initSparaSpel() {
  $("spara-spel").addEventListener("click", () => {
    const spel = aktuelltSpel();
    if (!spel) return;
    if (!sparaSpel(minaSpel.laggTill(lasSpel(), spel))) {
      $("spara-info").textContent = "Kunde inte spara – webbläsaren tillåter inte lagring (privat läge?).";
      return;
    }
    renderaSparaKnapp();
  });
  $("sparade-spel").addEventListener("click", taBortSpel);
}

async function hamtaHistorik() {
  if (!state.historik) state.historik = await (await fetch("historik.json", { cache: "no-cache" })).json();
  return state.historik;
}

/** Rutan Mina spel under Förra omgången: omgångens sparade spel och alla rättade spel totalt. */
async function renderaMinaSpel() {
  const lista = lasSpel(), ruta = $("r-minaspel");
  ruta.hidden = !lista.length;
  if (!lista.length) return;
  const resultat = {};
  const senaste = state.senaste, resSenaste = minaSpel.resultatFranOmgang(senaste);
  if (resSenaste) resultat[senaste.omgang.id] = resSenaste;
  if (lista.some((s) => !resultat[s.omgang] && s.datum < senaste.omgang.datum)) {
    try {
      for (const o of (await hamtaHistorik()).omgangar) if (!resultat[o.id]) resultat[o.id] = minaSpel.resultatFranHistorik(o);
    } catch { /* historiken saknas – äldre spel väntar */ }
  }
  const s = minaSpel.sammanstall(lista, resultat);
  const etikett = (x) => `${x.kallnamn} · ${kr(x.budget)} · ${x.rader} ${x.rader === 1 ? "rad" : "rader"}`;
  const rad = (x, medDatum) => el("li", {},
    el("div", {}, el("b", { text: (medDatum ? `${kortDatum.format(new Date(x.datum))} · ${x.bana} · ` : "") + etikett(x) }),
      el("span", { text: `${x.ratt} rätt · ${kr(x.tillbaka)} tillbaka · netto ` },
        el("b", { class: x.netto >= 0 ? "plus" : "", text: plusKr(x.netto) }))),
    taBortKnapp(x));
  const denna = s.rattade.filter((x) => x.omgang === senaste.omgang.id);
  const andra = s.rattade.filter((x) => x.omgang !== senaste.omgang.id).sort((a, b) => b.datum.localeCompare(a.datum));
  fyll($("r-minaspel-innehall"),
    denna.length ? el("ul", { class: "liga-lista minaspel-lista" }, ...denna.map((x) => rad(x, false)))
      : el("p", { class: "liga-intro", text: "Inga sparade spel för den här omgången." }),
    s.rattade.length ? el("p", { class: "minaspel-totalt" },
      `Totalt ${s.rattade.length} spel i ${s.omgangar} ${s.omgangar === 1 ? "omgång" : "omgångar"}: ${kr(s.insats)} in · ` +
      `${kr(s.tillbaka)} tillbaka · netto `, el("b", { class: s.netto >= 0 ? "plus" : "", text: plusKr(s.netto) })) : null,
    andra.length ? el("details", { class: "liga-gaster" }, el("summary", { text: `Tidigare spel (${andra.length})` }),
      el("ul", { class: "liga-lista minaspel-lista" }, ...andra.map((x) => rad(x, true)))) : null,
    s.vantar.length ? el("h3", { class: "liga-rubrik", text: "Väntar på resultat" }) : null,
    s.vantar.length ? el("ul", { class: "liga-lista minaspel-lista" }, ...s.vantar.map((x) => el("li", {},
      el("div", {}, el("b", { text: `${kortDatum.format(new Date(x.datum))} · ${x.bana}` }),
        el("span", { text: etikett(x) })), taBortKnapp(x)))) : null,
    el("p", { class: "liga-intro", text: "Sparas bara i den här webbläsaren." }));
}

function initMinaSpel() {
  $("r-minaspel-innehall").addEventListener("click", taBortSpel);
}

/** Expertligan: experternas egna system sedan premiären, rättade i pipelinen (pipeline/expertliga.py). */
function renderaExpertliga(liga) {
  $("r-expertliga").hidden = !liga?.deltagare?.length;
  if (!liga?.deltagare?.length) return;
  const spikar = (x) => (x.spikar ? `spikar ${x.holl} av ${x.spikar}` : "");
  const rad = (x) => el("li", {},
    el("b", { text: x.namn }),
    el("span", { text: [`${x.omgangar} ${x.omgangar === 1 ? "omgång" : "omgångar"}`,
      x.ratt_snitt != null ? `snitt ${decimal(x.ratt_snitt, 1)} rätt (bäst ${x.basta})` : "", spikar(x)].filter(Boolean).join(" · ") }),
    x.insats ? el("span", { text: `${kr(x.insats)} in · ${kr(x.tillbaka)} tillbaka · ` },
      el("b", { class: x.tillbaka >= x.insats ? "plus" : "", text: `${Math.round((100 * x.tillbaka) / x.insats)} %` })) : null);
  const senaste = (liga.senaste || []).map((s) => el("li", {},
    el("b", { text: s.liga }),
    el("span", { text: s.ratt != null ? `${s.ratt} rätt · ${kr(s.tillbaka)} tillbaka av ${kr(s.insats)}`
      : `${spikar(s)} (övriga avdelningar åt Harry Boy)` })));
  fyll($("r-expertliga-innehall"),
    el("p", { class: "liga-intro", text: `Experternas egna system sedan ${kortDatum.format(new Date(liga.fran))} ` +
      `(${liga.omgangar} ${liga.omgangar === 1 ? "omgång" : "omgångar"}), rättade mot de riktiga utdelningarna. ` +
      "Sorterat på återbetalning – med så få omgångar avgör en enda storvinst ordningen." }),
    senaste.length ? el("h3", { class: "liga-rubrik", text: "Den här omgången" }) : null,
    senaste.length ? el("ul", { class: "liga-lista" }, ...senaste) : null,
    el("h3", { class: "liga-rubrik", text: "Sedan premiären" }),
    el("ol", { class: "liga-lista" }, ...liga.deltagare.map(rad)),
    liga.gaster?.length ? el("details", { class: "liga-gaster" },
      el("summary", { text: `Gästerna i Fem tippar (${liga.gaster.length})` }),
      el("ol", { class: "liga-lista" }, ...liga.gaster.map(rad))) : null);
}

// ---------- backtest ----------

async function oppnaBacktest() {
  if (!state.historik) {
    try {
      await hamtaHistorik();
    } catch (e) {
      $("backtest-innehall").replaceChildren(el("p", { class: "fel", text: "Kunde inte ladda historiken." }));
      return;
    }
    state.btBudget = state.budget;
    byggBudgetknappar($("bt-budgetknappar"), () => state.btBudget, (b) => { state.btBudget = b; renderaBacktest(); });
    const val = $("bt-period");
    // Bara perioder med minst en omgång (nya V75 visas från första avgjorda omgången)
    const perioder = Object.entries(PERIODER).filter(([k]) => state.historik.omgangar.some((o) => iPeriod(o, k)));
    val.replaceChildren(...perioder.map(([k, p]) => el("option", { value: k, text: p.namn })));
    if (!perioder.some(([k]) => k === state.btPeriod)) state.btPeriod = "alla";
    val.value = state.btPeriod;
    val.addEventListener("change", () => { state.btPeriod = val.value; renderaBacktest(); });
  }
  renderaBacktest();
}

function renderaBacktest() {
  const box = $("backtest-innehall");
  if (!state.historik.omgangar.length) {
    box.replaceChildren(el("p", { class: "dampad", text: "Ingen historik ännu." }));
    return;
  }
  const historik = { omgangar: state.historik.omgangar.filter((o) => iPeriod(o, state.btPeriod)) };
  const serier = Object.keys(KALLOR).map((k, i) => {
    const spel = backtesta(historik, state.btBudget, k);
    return { k, namn: KALLOR[k].namn, spel, sum: sammanstall(spel), farg: `var(--serie-${i + 1})` };
  });
  const [m] = serier;
  if (!m.spel.length) {
    box.replaceChildren(el("p", { class: "dampad", style: "margin-top:12px",
      text: "Inga avgjorda omgångar i den här perioden än. Den första räknas när lördagens omgång är avgjord." }));
    return;
  }
  const exp = serier.find((s) => s.k === "experter");
  const forsta = m.spel[0]?.datum;
  fyll(box,
    el("div", { class: "r-stort" }, ...serier.map((s) => el("div", {},
      el("span", {}, el("i", { class: "nyckel", style: `background:${s.farg}` }), s.namn),
      s.spel.length ? el("b", { class: s.sum.netto >= 0 ? "plus" : "minus", text: plusKr(s.sum.netto) }) : el("b", { class: "dampad", text: "–" }),
      el("span", { text: s.spel.length
        ? `${kr(s.sum.insats)} in · ${kr(s.sum.tillbaka)} tillbaka · ${Math.round(s.sum.aterbetalning * 100)} % återbetalning`
          + (s.spel.length < m.spel.length ? ` · ${s.spel.length} omgångar` : "")
        : s.k === "hastkoll" ? "Inga avgjorda omgångar med Hästkoll än" : "Inga avgjorda omgångar med expertsystem än" })))),
    diagram(serier.filter((s) => s.spel.length)),
    el("div", { class: "tabell-scroll" }, el("table", { class: "stat-tabell", style: "margin-top:12px" },
      el("thead", {}, el("tr", {}, el("th", { text: "" }),
        ...["Alla rätt", "1 fel", "2 fel", "3 fel"].map((t) => el("th", { class: "tal", text: t })),
        el("th", { class: "tal", text: "Med vinst" }))),
      el("tbody", {}, ...serier.map((s) => el("tr", {}, el("td", { text: s.namn }),
        ...[0, 1, 2, 3].map((k) => el("td", { class: "tal", text: s.spel.length ? s.sum.fordelning[k] : "–" })),
        el("td", { class: "tal", text: s.spel.length ? `${s.sum.medVinst} av ${s.sum.omgangar}` : "–" })))))),
    perInsatsRuta(historik),
    omgangstabell(serier),
    exp.spel.length < m.spel.length ? el("p", { class: "bt-not", text: "Experterna och Hästkoll räknas bara för omgångar där " +
      "experternas system respektive loppkommentarerna sparades, alltså sedan oktober 2026 (ATG tar bort båda efter loppet). " +
      "Jämför dem därför med de andra under \"Sedan premiären\"." }) : null,
    el("p", { class: "bt-not", text: `${m.sum.omgangar} omgångar sedan ${forsta}. Chanserna i backtestet är räknade med vikter som bara sett ` +
      "lopp före omgångens månad. Vinnarodds från före spelstopp finns bara sedan 24 oktober 2026; äldre omgångar bygger på strecken. " +
      "Utdelningen per rad är ordinarie (utan Boost). Ett fåtal stora vinster avgör mycket, så läs resultatet som en riktning, inte en garanti." }),
  );
}

/** Omgång för omgång: antal rätt och tillbaka för varje förslag vid vald insats (senaste först). */
function omgangstabell(serier) {
  const [m] = serier;
  const per = Object.fromEntries(serier.map((s) => [s.k, Object.fromEntries(s.spel.map((x) => [x.id, x]))]));
  const omg = [...m.spel].reverse();
  const visas = state.btVisaAlla ? omg : omg.slice(0, 20);
  const cell = (x) => (x ? el("td", { class: "tal" + (x.vinst > 0 ? " plus" : "") },
    el("b", { text: x.ratt }), x.vinst > 0 ? ` · ${kr(x.vinst)}` : "") : el("td", { class: "tal dampad", text: "–" }));
  return el("div", {},
    el("h2", { class: "kort-rubrik", style: "margin-top:18px", text: `Omgång för omgång (${state.btBudget} kr)` }),
    el("p", { class: "bt-not", style: "margin-top:0", text: "Antal rätt och vad systemet gav tillbaka, senaste omgången först." }),
    el("div", { class: "tabell-scroll" }, el("table", { class: "stat-tabell omgangar" },
      el("thead", {}, el("tr", {}, el("th", { text: "Datum" }), el("th", { text: "Bana" }),
        ...serier.map((s) => el("th", { class: "tal", text: s.namn.replace(" · test", "") })))),
      el("tbody", {}, ...visas.map((o) => el("tr", {},
        el("td", { text: o.datum }), el("td", { text: o.bana }), ...serier.map((s) => cell(per[s.k][o.id]))))))),
    omg.length > 20 ? el("button", { type: "button", class: "knapp", style: "margin-top:8px",
      text: state.btVisaAlla ? "Visa bara de 20 senaste" : `Visa alla ${omg.length} omgångar`,
      onclick: () => { state.btVisaAlla = !state.btVisaAlla; renderaBacktest(); } }) : null);
}

/** Reserv om en Web Worker inte går att starta: räknar i bitar om 25 omgångar så att sidan inte fryser. */
function stegvis(historik, knapp, klart) {
  const steg = Object.keys(KALLOR).flatMap((k) => BUDGETAR.map((b) => [k, b]));
  const res = Object.fromEntries(Object.keys(KALLOR).map((k) => [k, {}]));
  const nasta = (i, fran = 0, spel = []) => {
    if (i === steg.length) return klart(res);
    knapp.textContent = `Räknar … ${Math.round((i + fran / historik.omgangar.length) / steg.length * 100)} %`;
    const [k, b] = steg[i];
    spel.push(...backtesta({ omgangar: historik.omgangar.slice(fran, fran + 25) }, b, k));
    if (fran + 25 < historik.omgangar.length) setTimeout(() => nasta(i, fran + 25, spel), 0);
    else { res[k][b] = sammanstall(spel); setTimeout(() => nasta(i + 1), 0); }
  };
  setTimeout(() => nasta(0), 30);
}

/** Alla förslag mot alla insatser för vald period (återbetalning). Räknas när man ber om det och sparas per period. */
function perInsatsRuta(historik) {
  const klar = state.btPerInsats[state.btPeriod];
  const ruta = el("div", { class: "per-insats" }, el("h2", { class: "kort-rubrik", style: "margin-top:18px", text: "Per insats" }));
  if (!klar) {
    ruta.append(el("p", { class: "bt-not", style: "margin-top:0",
      text: "Återbetalning för varje förslag vid alla insatser, sida vid sida. Tar några sekunder att räkna." }),
    el("button", { type: "button", class: "knapp", text: "Räkna alla insatser", onclick: (e) => {
      const knapp = e.target, period = state.btPeriod;
      knapp.disabled = true;
      knapp.textContent = "Räknar …";
      const klart = (res) => {
        state.btPerInsats[period] = res;
        if (state.btPeriod === period) renderaBacktest();
      };
      try {
        // Egen tråd: sidan fryser inte och beräkningen går i full fart (10–15 s)
        const w = new Worker("backtest_worker.js?v=20261227b", { type: "module" });
        w.onmessage = (m) => {
          if (m.data.framsteg) knapp.textContent = `Räknar … ${Math.round(m.data.framsteg * 100)} %`;
          if (m.data.klar) { w.terminate(); klart(m.data.klar); }
        };
        w.onerror = () => { w.terminate(); stegvis(historik, knapp, klart); };
        w.postMessage({ historik });
      } catch {
        stegvis(historik, knapp, klart);
      }
    } }));
    return ruta;
  }
  // Bäst per insats bland förslagen som spelats på alla omgångar i perioden
  const basta = Object.fromEntries(BUDGETAR.map((b) => [b, Math.max(...Object.values(klar)
    .map((x) => (x[b].omgangar === klar.modell[b].omgangar ? x[b].aterbetalning : -1)))]));
  ruta.append(el("div", { class: "tabell-scroll" }, el("table", { class: "stat-tabell per-insats-tabell" },
    el("thead", {}, el("tr", {}, el("th", { text: "" }), ...BUDGETAR.map((b) => el("th", { class: "tal", text: `${b} kr` })))),
    el("tbody", {}, ...Object.keys(KALLOR).map((k) => el("tr", {}, el("td", { text: KALLOR[k].namn }),
      ...BUDGETAR.map((b) => {
        const x = klar[k][b];
        if (!x.omgangar) return el("td", { class: "tal dampad", text: "–" });
        const pct = Math.round(x.aterbetalning * 100);
        const farre = x.omgangar < klar.modell[b].omgangar;
        return el("td", { class: "tal" + (x.aterbetalning === basta[b] && !farre ? " basta" : ""),
          title: `${x.omgangar} omgångar, netto ${plusKr(x.netto)}` },
          `${pct} %`, farre ? el("small", { class: "dampad", text: ` (${x.omgangar} omg.)` }) : null);
      })))))),
  el("p", { class: "bt-not", text: "Återbetalning = tillbaka / insats. Fetstil = bäst vid den insatsen. Experterna och Hästkoll räknas bara " +
    "på omgångar där de fanns." }));
  return ruta;
}

function diagram(serier) {
  const B = 640, H = 220, P = { v: 56, h: 8, t: 10, b: 22 };
  const datum = [...new Set(serier.flatMap((s) => s.spel.map((x) => x.datum + x.id)))].sort();
  const pos = Object.fromEntries(datum.map((d, i) => [d, i]));
  const n = datum.length;
  const alla = serier.flatMap((s) => s.spel.map((x) => x.saldo)).concat(0);
  const min = Math.min(...alla), max = Math.max(...alla);
  const sp = max - min || 1;
  const x = (i) => P.v + (i / Math.max(n - 1, 1)) * (B - P.v - P.h);
  const y = (v) => P.t + (1 - (v - min) / sp) * (H - P.t - P.b);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${B} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Saldo över tid: " + serier.map((s) => `${s.namn} ${plusKr(s.sum.netto)}`).join(", "));
  const add = (tag, attrs, text) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    svg.append(e);
  };
  for (const v of [max, (max + min) / 2, min]) {
    add("line", { class: "grid", x1: P.v, x2: B - P.h, y1: y(v), y2: y(v) });
    add("text", { class: "axel", x: P.v - 6, y: y(v) + 3, "text-anchor": "end" }, plusKr(v));
  }
  add("line", { class: "noll", x1: P.v, x2: B - P.h, y1: y(0), y2: y(0) });
  for (const s of serier) {
    add("polyline", { class: "linje", stroke: s.farg, points: s.spel.map((p) => `${x(pos[p.datum + p.id])},${y(p.saldo)}`).join(" ") });
  }
  const forst = serier[0].spel[0], sist = serier[0].spel.at(-1);
  if (forst) add("text", { class: "axel", x: P.v, y: H - 6 }, forst.datum);
  if (sist) add("text", { class: "axel", x: B - P.h, y: H - 6, "text-anchor": "end" }, sist.datum);
  return el("div", { class: "bt-diagram" }, svg);
}

// ---------- om ----------

const driftFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const timmarSedan = (iso) => (Date.now() - new Date(iso).getTime()) / 3_600_000;

/** Driftstatus på om-sidan: en rad per del, grön/orange/röd. */
function renderaDrift(d) {
  const rader = [];
  const rad = (niva, rubrik, text) => rader.push(el("li", { class: `drift-${niva}` },
    el("span", { class: "drift-ikon", "aria-hidden": "true", text: { ok: "✓", varning: "!", fel: "✕", info: "–" }[niva] }),
    el("div", {}, el("b", { text: rubrik }),
      el("span", { class: "sr-only", text: { ok: " (fungerar)", varning: " (varning)", fel: " (fel)", info: "" }[niva] }),
      el("p", { text }))));
  const nar = (iso) => driftFmt.format(new Date(iso));
  const drift = d.drift || {};

  // Schemat kör minst tre gånger om dagen, så mer än 14 timmar betyder att något stannat.
  const h = timmarSedan(d.uppdaterad);
  rad(h > 14 ? "fel" : "ok", "Senaste uppdatering",
    `${nar(d.uppdaterad)}${h > 14 ? " – längre sedan än schemat säger. Pipelinen kan ha stannat." : ""}`);

  const atg = drift.atg;
  rad(!atg ? "info" : atg.ok ? "ok" : "fel", "ATG: startlista och streck",
    !atg ? "Ingen körning registrerad än." : atg.ok ? `Hämtades ${nar(atg.tid)}.` : `Misslyckades ${nar(atg.tid)}: ${atg.fel}`);

  const medOdds = d.avdelningar.filter((a) => a.hastar.some((x) => x.odds)).length;
  const timmarKvar = (new Date(d.omgang.spelstopp).getTime() - Date.now()) / 3_600_000;
  rad(medOdds ? "ok" : "info", "Vinnarodds", medOdds ? `Finns för ${medOdds} av 8 avdelningar och vägs in i chansen.`
    : timmarKvar > 0 ? "Kommer på tävlingsdagen, när vinnarpoolen har pengar. Tills dess bygger chansen på strecken."
      : "Inga vinnarodds sparades före spelstopp.");

  const exp = drift.experter;
  const system = d.experter || [];
  rad(exp && !exp.ok ? "fel" : system.length ? "ok" : "info", "Experternas system",
    exp && !exp.ok ? `Hämtningen misslyckades ${nar(exp.tid)}: ${exp.fel}`
      : system.length ? `${system.length} system: ${system.map((e) => e.namn).join(", ")}.`
        : `Inga än – Fem tippar ${spelFor(d).spelform} publiceras oftast måndag eller tisdag.`);

  const ai = drift.ai;
  if (!ai) {
    rad("info", "AI", "Ingen körning med AI registrerad än.");
  } else if (!ai.konfigurerad) {
    rad("fel", "AI", `Inte igång: ${ai.orsak}.`);
  } else {
    const tot = ai.lyckade + ai.misslyckade;
    const modeller = Object.entries(ai.modeller || {}).map(([m, n]) => `${m} ${n}`).join(", ");
    rad(ai.lyckade === 0 ? "fel" : ai.misslyckade || ai.stoppad ? "varning" : "ok", "AI",
      `${ai.lyckade} av ${tot} anrop lyckades ${nar(ai.tid)}${modeller ? ` (${modeller})` : ""}.` +
      (ai.stoppad ? ` Avbröts: ${ai.stoppad} – resten tas vid nästa körning.` : "") +
      (ai.lyckade === 0 ? " Googles AI svarade inte – försöker igen vid nästa körning." : ""));
  }

  const komm = d.avdelningar.filter((a) => a.kommentar).length;
  rad(komm === 8 ? "ok" : komm ? "varning" : "info", "AI-kommentarer", `${komm} av 8 avdelningar har en kommentar.`);

  const vantar = drift.vantar_resultat || [];
  const senast = drift.senast_avgjord;
  rad(vantar.length ? "varning" : senast ? "ok" : "info", "Resultat och utdelning",
    (senast ? `Senast avgjord: ${senast.bana} ${senast.datum}.` : "Ingen avgjord omgång än.") +
    (vantar.length ? ` ${vantar.length} omgång väntar fortfarande på resultat.` : ""));

  $("drift").replaceChildren(...rader);
}

/** Kandidater som följs men inte vägs in än (statistik.KANDIDATER). */
function kandidatrader(kandidater) {
  if (!kandidater) return [];
  const rader = Object.values(kandidater).map((k) => {
    const fmt = (u) => `${u.forbattring >= 0 ? "+" : "−"}${decimal(Math.abs(u.forbattring), 4)} ± ${decimal(u.standardfel, 4)} (${u.lopp} lopp)`;
    const delar = [...(k.totalt ? [`totalt ${fmt(k.totalt)}`] : []),
      ...Object.entries(k.per_spelform || {}).map(([f, u]) => `${f} ${fmt(u)}`)];
    const lage = k.uppfyllt ? "uppfyller kravet och kan vägas in" : !k.lopp || !k.totalt ? "samlar data" : "inte säkerställd än";
    const fran = k.fran ? ` Avgörs på lopp från ${k.fran} (hittad i historiken${k.historik ? `, där ${fmt(k.historik)}` : ""}).` : "";
    return el("li", {}, el("b", { text: k.namn }), ` – ${lage}${delar.length ? `. ${delar.join(", ")}` : ""}.${fran}`);
  });
  return [el("p", { text: "Under test (vägs in först när de slår nuvarande modell med mer än två standardfel på minst 200 lopp, " +
    "walk-forward, utan att vara tydligt sämre i V75 eller V85):" }), el("ul", {}, ...rader)];
}

function renderaOmStatistik() {
  const s = state.data?.statistik;
  if (!s || !s.lopp) return;
  const bra = s.forbattring > 2 * s.standardfel;
  fyll($("om-statistik"),
    el("p", { text: `Utvärdering på ${s.lopp.toLocaleString("sv-SE")} lopp, där varje månad bedömts med vikter som bara sett ` +
      `tidigare lopp: strecken gav vinnaren i snitt logloss ${decimal(s.logloss_streck, 3)}, Oddsen ${decimal(s.logloss_modell, 3)} ` +
      `(lägre är bättre). Favoriten vann ${Math.round(s.favorit_vann * 100)} % av loppen.` }),
    ...Object.entries(s.per_spelform || {}).map(([form, u]) => el("p", { text: `${form} (${u.lopp.toLocaleString("sv-SE")} lopp): ` +
      (u.forbattring > 2 * u.standardfel ? `Oddsen är tydligt bättre än strecken (${decimal(u.logloss_modell, 3)} mot ${decimal(u.logloss_streck, 3)}).`
        : `ingen säker skillnad mot strecken (${decimal(u.logloss_modell, 3)} mot ${decimal(u.logloss_streck, 3)}).`) })),
    !s.per_spelform ? el("p", { text: bra ? "Skillnaden är tydlig." : "Skillnaden är liten och inte säkerställd än." }) : null,
    ...kandidatrader(s.kandidater),
    s.vikter ? el("p", { class: "dampad", text: `Aktuella vikter: a = ${decimal(s.vikter.log_streck + (s.vikter.log_streck_v85 || 0), 2)} i V85` +
      ` och ${decimal(s.vikter.log_streck, 2)} i V75` +
      (s.vikter.odds_mot_streck ? `, vinnarodds ${decimal(s.vikter.odds_mot_streck, 2)}` : "") +
      ` (skattade på ${s.traningslopp.toLocaleString("sv-SE")} lopp).` }) : null);
}

// ---------- meny och vyer ----------

const VYER = { kupong: "Kupongen", rattning: "Förra omgången", backtest: "Varje omgång", om: "Om" };

function initMeny() {
  const knapp = $("meny-knapp"), lista = $("meny-lista");
  const stang = () => { lista.hidden = true; knapp.setAttribute("aria-expanded", "false"); };
  knapp.addEventListener("click", (e) => {
    e.stopPropagation();
    lista.hidden = !lista.hidden;
    knapp.setAttribute("aria-expanded", String(!lista.hidden));
  });
  lista.addEventListener("click", stang);
  document.addEventListener("click", (e) => { if (!lista.hidden && !lista.contains(e.target)) stang(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") stang(); });
}

function visaVy() {
  const vy = location.hash.slice(1) in VYER ? location.hash.slice(1) : "kupong";
  document.body.dataset.vy = vy;
  for (const s of document.querySelectorAll("main > .vy")) s.hidden = s.dataset.vy !== vy;
  for (const a of document.querySelectorAll("#meny-lista a")) {
    if (a.dataset.vy === vy) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  $("meny-aktuell").textContent = VYER[vy];
  if (vy === "rattning") oppnaRattning();
  if (vy === "backtest") oppnaBacktest();
  window.scrollTo(0, 0);
}

start();
