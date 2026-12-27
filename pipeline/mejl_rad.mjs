// Räknar fram ett förslags system med appens egen optimerare, så att mejlet får exakt samma rad som appen visar.
//   node pipeline/mejl_rad.mjs <omgang.json> <förslag: modell|experter|skrall|hastkoll> <insats i kr>
// Skriver JSON: {ok, val: [{avd, nr: [..]}], rader, kostnad, chans, sammanfattning} eller {ok: false, fel}.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { RADPRIS, optimera, sammanfattning, skrallKrav } = await import(pathToFileURL(path.join(rot, "docs/optimizer.js")));

const [fil, kalla = "hastkoll", insats = "150"] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(fil, "utf8"));

// Samma som chansFor/avdelningarFor i docs/app.js
const chansFor = (h, k) => (k === "hastkoll" ? h.chans_hk ?? h.chans
  : (k === "experter" || k === "skrall") && h.chans_exp != null ? h.chans_exp : h.chans);
const avd = data.avdelningar.map((a) => ({
  avd: a.avd,
  hastar: a.hastar.map((h) => ({ nr: h.nr, chans: chansFor(h, kalla), streck: h.streck, struken: Boolean(h.struken) })),
}));
const budget = Number(insats);
const radpris = data.spel?.radpris ?? RADPRIS;
const r = optimera(avd, budget, {}, undefined, kalla === "skrall" ? skrallKrav(avd, budget) : {}, radpris);
const harHastkoll = data.avdelningar.some((a) => a.hastar.some((h) => h.chans_hk != null));
process.stdout.write(JSON.stringify(r.ok
  ? { ok: true, val: r.val.map((v) => ({ avd: v.avd, nr: v.nr })), rader: r.rader, kostnad: r.kostnad, chans: r.chans,
      sammanfattning: sammanfattning(r), hastkoll: harHastkoll }
  : { ok: false, fel: r.fel }));
