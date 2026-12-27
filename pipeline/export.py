"""Exporterar JSON till appen i docs/.

- omgang.json:   närmaste kommande omgång av lördagens V-spel (V85/V75), annars den senaste, med alla hästar och chanser
- senaste.json:  senast avgjorda omgången, för rättningen
- historik.json: alla avgjorda omgångar i kompakt form, för backtestet (bara de som har walk-forward-vikter)

Varje omgång har med sina spelregler ("spel": spelform, antal avdelningar, radpris och vinstgrupper), så att
appen klarar bytet från V85 till V75 den 28 november 2026 utan att något behöver ändras där.
"""
from __future__ import annotations

import json
import logging
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from . import config, expertliga
from .ai import omgangssummering
from .model import modeller
from .tid import nu_utc

log = logging.getLogger(__name__)

KON = {"stallion": "hingst", "mare": "sto", "gelding": "valack"}
_SENASTE = "(SELECT {f} FROM {t} WHERE start_id = s.id ORDER BY tidpunkt DESC LIMIT 1)"
_SPELFORMER = ", ".join(f"'{s}'" for s in config.SPELFORMER)


def _avr(x):
    return round(x, 4) if x is not None else None


def _kort(rad: list) -> list:
    """Ta bort avslutande None, så att historik.json blir kort för omgångar utan experter och Hästkoll."""
    while rad and rad[-1] is None:
        rad.pop()
    return rad


def _b(v):
    return None if v is None else bool(v)


def spel(spelform: str, datum: str, antal_avd: int) -> dict:
    return {"spelform": spelform, "antal_avd": antal_avd, "radpris": config.radpris(spelform, datum),
            "vinstgrupper": config.vinstgrupper(antal_avd)}


def _skriv(sokvag: Path, data) -> None:
    sokvag.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    tmp = sokvag.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(sokvag)
    log.info("Skrev %s (%d kB)", sokvag.name, len(text) // 1024)


def _installning(conn, nyckel):
    r = conn.execute("SELECT varde FROM installningar WHERE nyckel = ?", (nyckel,)).fetchone()
    return json.loads(r[0]) if r else None


def omgang_data(conn: sqlite3.Connection, omgang_id: str, dolj_resultat: bool = False) -> dict:
    o = conn.execute("SELECT * FROM omgangar WHERE id = ?", (omgang_id,)).fetchone()
    if o is None:
        raise ValueError(f"Omgången {omgang_id} finns inte")
    system = conn.execute("SELECT id, kalla, namn, artikel, rader FROM expertsystem WHERE omgang_id = ? "
                          "ORDER BY kalla DESC, namn", (omgang_id,)).fetchall()
    valda: dict = {}            # (avd, nr) -> [index i system]
    for i, e in enumerate(system):
        for v in conn.execute("SELECT avd, nr FROM expertval WHERE system_id = ?", (e["id"],)):
            valda.setdefault((v["avd"], v["nr"]), []).append(i)
    # Experternas ranking: avd -> [{serie, a: [nr], b: [nr]}] och (avd, nr) -> [{serie, kod: "A1"}]
    ranking: dict = {}
    rank_per_hast: dict = {}
    for r in conn.execute("SELECT serie, avd, nr, grupp FROM expertranking WHERE omgang_id = ? ORDER BY serie, avd, plats",
                          (omgang_id,)):
        lista = ranking.setdefault(r["avd"], {}).setdefault(r["serie"], {"serie": r["serie"], "a": [], "b": []})
        grupp = lista[r["grupp"].lower()]
        grupp.append(r["nr"])
        rank_per_hast.setdefault((r["avd"], r["nr"]), []).append({"serie": r["serie"], "kod": f"{r['grupp']}{len(grupp)}"})
    avdelningar = []
    for a in conn.execute("SELECT * FROM avdelningar WHERE omgang_id = ? ORDER BY avd", (omgang_id,)):
        hastar = []
        for s in conn.execute(f"""
                SELECT s.*, {_SENASTE.format(f='andel', t='streck')} AS streck,
                       {_SENASTE.format(f='odds', t='vinnarodds')} AS odds,
                       (SELECT chans FROM prognoser WHERE start_id = s.id AND modellversion = ?) AS chans,
                       (SELECT chans FROM prognoser WHERE start_id = s.id AND modellversion = ?) AS chans_exp,
                       (SELECT chans FROM prognoser WHERE start_id = s.id AND modellversion = ?) AS chans_hk
                FROM starter s WHERE s.avdelning_id = ? ORDER BY s.nr""",
                (modeller.AKTIV, modeller.EXPERTMODELL, modeller.HASTKOLLMODELL, a["id"])):
            h = {
                "nr": s["nr"], "namn": s["hast"], "kusk": s["kusk"], "tranare": s["tranare"],
                "spar": s["spar"], "distans": s["distans"], "alder": s["alder"], "kon": KON.get(s["kon"], s["kon"]),
                "streck": round(s["streck"], 4) if s["streck"] is not None else None,
                "chans": round(s["chans"], 4) if s["chans"] is not None and not s["struken"] else None,
                "odds": s["odds"], "rekord": s["rekord"],
                "livs": [s["livs_starter"], s["livs_segrar"], s["livs_platser"]],
                "ar": [s["ar_starter"], s["ar_segrar"]], "intjant": s["intjant"],
                "snittodds": s["snittodds_5"], "kusk_proc": s["kusk_segerproc"],
            }
            if s["skor_fram"] is not None or s["vagn"]:
                h["utrustning"] = {"skor_fram": _b(s["skor_fram"]), "skor_bak": _b(s["skor_bak"]),
                                   "skor_andrad": bool(s["skor_andrad"]), "vagn": s["vagn"],
                                   "vagn_andrad": bool(s["vagn_andrad"])}
            tidigare = conn.execute("""SELECT datum, bana, placering, galopp, diskad, odds, kusk FROM tidigare_starter
                                       WHERE start_id = ? ORDER BY nr""", (s["id"],)).fetchall()
            if tidigare:
                h["tidigare"] = [{"datum": t["datum"], "bana": t["bana"], "plac": t["placering"],
                                  "galopp": bool(t["galopp"]), "diskad": bool(t["diskad"]), "odds": t["odds"],
                                  "kusk": t["kusk"]} for t in tidigare]
            k = conn.execute("SELECT bedomning, motivering FROM hastkoll WHERE start_id = ?", (s["id"],)).fetchone()
            if k:
                h["hastkoll"] = {"bedomning": k["bedomning"], "motivering": k["motivering"]}
            if s["chans_exp"] is not None and not s["struken"]:
                h["chans_exp"] = round(s["chans_exp"], 4)
            if s["chans_hk"] is not None and not s["struken"]:
                h["chans_hk"] = round(s["chans_hk"], 4)
            if system:
                h["experter"] = valda.get((a["avd"], s["nr"]), [])     # index i "experter" nedan
            if (a["avd"], s["nr"]) in rank_per_hast:
                h["rank"] = rank_per_hast[(a["avd"], s["nr"])]
            if s["struken"]:
                h["struken"] = True
            if not dolj_resultat and s["placering"] is not None:
                h.update(placering=s["placering"], slutodds=s["slutodds"], km_tid=s["km_tid"])
            if not dolj_resultat and s["galopp"]:
                h["galopp"] = True
            if not dolj_resultat and s["diskad"]:
                h["diskad"] = True
            hastar.append(h)
        avd = {"avd": a["avd"], "loppnr": a["loppnr"], "namn": a["namn"], "distans": a["distans"],
               "startmetod": a["startmetod"], "starttid": a["starttid"], "hastar": hastar}
        k = conn.execute("SELECT text FROM kommentarer WHERE omgang_id = ? AND avd = ?", (omgang_id, a["avd"])).fetchone()
        if k:
            avd["kommentar"] = k[0]
        if a["avd"] in ranking:
            avd["ranking"] = list(ranking[a["avd"]].values())
        if a["vinnare"] and not dolj_resultat:
            avd["vinnare"] = [int(x) for x in a["vinnare"].split(",")]
            if a["segermarginal"]:
                avd["segermarginal"] = a["segermarginal"]
        avdelningar.append(avd)
    # Oddsen använder bara vinnarodds före spelstopp (oddsen efter spelstopp sparas också, men för rättningen)
    vinnarodds = conn.execute("""SELECT EXISTS (SELECT 1 FROM vinnarodds v JOIN starter s ON s.id = v.start_id
                                 JOIN avdelningar a ON a.id = s.avdelning_id
                                 WHERE a.omgang_id = ? AND v.tidpunkt <= ?)""", (omgang_id, o["spelstopp"])).fetchone()[0]
    utdelning = {} if dolj_resultat else {
        r["ratt"]: {"kr": r["kr"], "antal": r["antal"]}
        for r in conn.execute("SELECT * FROM utdelning WHERE omgang_id = ? ORDER BY ratt DESC", (omgang_id,))}
    return {
        "spel": spel(o["spelform"], o["datum"], len(avdelningar)),
        "omgang": {"id": o["id"], "spelform": o["spelform"], "datum": o["datum"], "bana": o["bana"], "land": o["land"],
                   "vinnarodds": bool(vinnarodds),
                   "spelstopp": o["spelstopp"], "status": o["status"], "omsattning": o["omsattning"],
                   "jackpot": o["jackpot"],
                   "avgjord": bool(o["avgjord"]) and not dolj_resultat},
        "modell": {"version": modeller.AKTIV, "namn": modeller.MODELLER[modeller.AKTIV]},
        "uppdaterad": nu_utc(),
        "avdelningar": avdelningar,
        "experter": [{"namn": e["namn"], "kalla": e["kalla"], "artikel": e["artikel"], "rader": e["rader"]}
                     for e in system],
        "utdelning": utdelning,
    }


def bygg_drift(conn: sqlite3.Connection) -> dict:
    """Driftstatus för om-sidan: hur senaste körningens steg gick (sparas av __main__._satt_status)."""
    ut = {}
    for r in conn.execute("SELECT nyckel, varde, uppdaterad FROM installningar WHERE nyckel LIKE 'status:%'"):
        ut[r["nyckel"].split(":", 1)[1]] = {**json.loads(r["varde"]), "tid": r["uppdaterad"]}
    senast = conn.execute(f"SELECT id, datum, bana FROM omgangar WHERE spelform IN ({_SPELFORMER}) AND avgjord = 1 "
                          "ORDER BY spelstopp DESC LIMIT 1").fetchone()
    ut["senast_avgjord"] = {"datum": senast["datum"], "bana": senast["bana"], "spelform": senast["id"].split("_")[0]} if senast else None
    # Omgångar vars sista lopp borde vara klart (spelstopp för mer än 12 h sedan) men som saknar resultat
    gransen = (datetime.now(timezone.utc) - timedelta(hours=12)).strftime("%Y-%m-%dT%H:%M:%SZ")
    ut["vantar_resultat"] = [r[0] for r in conn.execute(
        f"SELECT id FROM omgangar WHERE spelform IN ({_SPELFORMER}) AND avgjord = 0 AND spelstopp < ?", (gransen,))]
    return ut


def historik(conn: sqlite3.Connection) -> dict:
    # Bara omgångar vars månad har walk-forward-vikter, så att backtestet aldrig använder vikter som sett resultatet
    sparat = _installning(conn, f"vikter:{modeller.AKTIV}") or {}
    manader = set(sparat.get("per_manad") or {})
    ut = []
    for o in conn.execute(f"SELECT * FROM omgangar WHERE spelform IN ({_SPELFORMER}) AND avgjord = 1 ORDER BY spelstopp"):
        if manader and o["datum"][:7] not in manader:
            continue
        avd = []
        for a in conn.execute("SELECT * FROM avdelningar WHERE omgang_id = ? ORDER BY avd", (o["id"],)):
            rader = conn.execute(f"""
                SELECT s.nr, s.struken, {_SENASTE.format(f='andel', t='streck')} AS streck,
                       (SELECT chans FROM prognoser WHERE start_id = s.id AND modellversion = ?) AS chans,
                       (SELECT chans FROM prognoser WHERE start_id = s.id AND modellversion = ?) AS chans_exp,
                       (SELECT chans FROM prognoser WHERE start_id = s.id AND modellversion = ?) AS chans_hk
                FROM starter s WHERE s.avdelning_id = ? ORDER BY s.nr""",
                (modeller.AKTIV, modeller.EXPERTMODELL, modeller.HASTKOLLMODELL, a["id"])).fetchall()
            kvar = [r for r in rader if not r["struken"] and r["streck"] is not None and r["chans"] is not None]
            if not kvar:
                break
            avd.append({
                "v": [int(x) for x in a["vinnare"].split(",")],
                "f": max(kvar, key=lambda r: r["streck"])["nr"],
                "s": [r["nr"] for r in rader if r["struken"]],
                # [nr, chans, streck, Experternas chans, Hästkollens chans]; de två sista bara om de finns
                "h": [_kort([r["nr"], round(r["chans"], 4), round(r["streck"], 4),
                             _avr(r["chans_exp"]), _avr(r["chans_hk"])]) for r in kvar],
            })
        antal = conn.execute("SELECT COUNT(*) FROM avdelningar WHERE omgang_id = ?", (o["id"],)).fetchone()[0]
        if len(avd) != antal:
            continue
        utd = {r["ratt"]: r["kr"] for r in conn.execute("SELECT ratt, kr FROM utdelning WHERE omgang_id = ?", (o["id"],))}
        ut.append({"id": o["id"], "datum": o["datum"], "bana": o["bana"], "spelform": o["spelform"],
                   "radpris": config.radpris(o["spelform"], o["datum"]), "utdelning": utd, "avd": avd})
    return {"uppdaterad": nu_utc(), "omgangar": ut}


def exportera_omgang(conn: sqlite3.Connection, omgang_id: Optional[str], till: str, dolj_resultat: bool = False) -> None:
    if not omgang_id:
        omgang_id = conn.execute(f"SELECT id FROM omgangar WHERE spelform IN ({_SPELFORMER}) AND avgjord = 1 "
                                 "ORDER BY spelstopp DESC LIMIT 1").fetchone()[0]
    _skriv(Path(till), omgang_data(conn, omgang_id, dolj_resultat))


# Så länge en omgång efter spelstopp får stå kvar på kupongen i väntan på resultatet
KUPONG_EFTER_SPELSTOPP = timedelta(hours=12)


def kupongens_omgang(conn: sqlite3.Connection, nu: Optional[datetime] = None) -> Optional[str]:
    """Omgången på kupongen: den tidigaste som inte är avgjord, även efter spelstopp, tills resultatet finns
    (högst KUPONG_EFTER_SPELSTOPP). Annars syntes dagens omgång ingenstans mellan spelstopp och resultat när
    V75 gick varje dag i julas: kupongen visade morgondagens och Förra omgången gårdagens."""
    nu = nu or datetime.now(timezone.utc)
    gransen = (nu - KUPONG_EFTER_SPELSTOPP).strftime("%Y-%m-%dT%H:%M:%SZ")
    rad = conn.execute(f"SELECT id FROM omgangar WHERE spelform IN ({_SPELFORMER}) AND avgjord = 0 AND spelstopp > ? "
                       "ORDER BY spelstopp LIMIT 1", (gransen,)).fetchone() or \
        conn.execute(f"SELECT id FROM omgangar WHERE spelform IN ({_SPELFORMER}) ORDER BY spelstopp DESC LIMIT 1").fetchone()
    return rad[0] if rad else None


def exportera_allt(conn: sqlite3.Connection) -> None:
    kupong = kupongens_omgang(conn)
    if kupong:
        d = omgang_data(conn, kupong)
        d["statistik"] = _installning(conn, "statistik")
        d["drift"] = bygg_drift(conn)
        _skriv(config.DOCS_DIR / "omgang.json", d)
    senaste = conn.execute(f"SELECT id FROM omgangar WHERE spelform IN ({_SPELFORMER}) AND avgjord = 1 "
                           "ORDER BY spelstopp DESC LIMIT 1").fetchone()
    if senaste:
        d = omgang_data(conn, senaste[0])
        d["expertliga"] = expertliga.liga(conn, senaste[0])
        d["summering"] = omgangssummering.for_export(conn, senaste[0])
        _skriv(config.DOCS_DIR / "senaste.json", d)
    _skriv(config.DOCS_DIR / "historik.json", historik(conn))
