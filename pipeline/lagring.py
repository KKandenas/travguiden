"""Skriver validerad data till databasen. Allt är idempotent: att spara samma sak två gånger
ger inga dubbletter. Ögonblicksbilder (streck, vinnarodds) sparas bara när värdet faktiskt ändrats."""
from __future__ import annotations

import logging
import sqlite3
from typing import Dict, List, Optional

from .modeller import Expertsystem, Omgang

log = logging.getLogger(__name__)

_STARTFALT = ("hast_id", "hast", "alder", "kon", "kusk", "tranare", "spar", "distans", "struken",
              "livs_starter", "livs_segrar", "livs_platser", "ar_starter", "ar_segrar", "intjant", "rekord",
              "snittodds_5", "kusk_segerproc", "tranare_segerproc", "placering", "slutodds", "km_tid")


def spara_omgang(conn: sqlite3.Connection, o: Omgang) -> Dict[str, int]:
    """Spara omgång, avdelningar, hästar, streck, vinnarodds och utdelning i en transaktion."""
    nya = {"starter": 0, "streck": 0, "odds": 0}
    with conn:
        conn.execute(
            """INSERT INTO omgangar (id, spelform, datum, bana, spelstopp, status, omsattning, avgjord, land, jackpot)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET datum = excluded.datum, bana = excluded.bana,
                   land = COALESCE(excluded.land, omgangar.land),
                   jackpot = COALESCE(excluded.jackpot, omgangar.jackpot),
                   spelstopp = excluded.spelstopp, status = excluded.status,
                   omsattning = COALESCE(excluded.omsattning, omgangar.omsattning),
                   avgjord = MAX(omgangar.avgjord, excluded.avgjord)""",
            (o.id, o.spelform, o.datum, o.bana, o.spelstopp, o.status, o.omsattning, int(o.avgjord), o.land, o.jackpot))
        for ratt, kr in o.utdelning.items():
            conn.execute("""INSERT INTO utdelning (omgang_id, ratt, kr, antal) VALUES (?, ?, ?, ?)
                            ON CONFLICT(omgang_id, ratt) DO UPDATE SET kr = excluded.kr, antal = excluded.antal""",
                         (o.id, ratt, kr, o.vinnande_rader.get(ratt)))

        for a in o.avdelningar:
            conn.execute(
                """INSERT INTO avdelningar (omgang_id, avd, lopp_id, loppnr, namn, distans, startmetod, starttid, vinnare,
                                           segermarginal)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(omgang_id, avd) DO UPDATE SET lopp_id = excluded.lopp_id, loppnr = excluded.loppnr,
                       namn = excluded.namn, distans = excluded.distans, startmetod = excluded.startmetod,
                       starttid = excluded.starttid, vinnare = COALESCE(excluded.vinnare, avdelningar.vinnare),
                       segermarginal = COALESCE(excluded.segermarginal, avdelningar.segermarginal)""",
                (o.id, a.avd, a.lopp_id, a.loppnr, a.namn, a.distans, a.startmetod, a.starttid,
                 ",".join(map(str, a.vinnare)) or None, a.segermarginal))
            avd_id = conn.execute("SELECT id FROM avdelningar WHERE omgang_id = ? AND avd = ?",
                                  (o.id, a.avd)).fetchone()[0]
            for s in a.starter:
                varden = [getattr(s, f) for f in _STARTFALT]
                varden[_STARTFALT.index("struken")] = int(s.struken)
                rad = conn.execute("SELECT id, hast_id FROM starter WHERE avdelning_id = ? AND nr = ?",
                                   (avd_id, s.nr)).fetchone()
                if rad is None:
                    cur = conn.execute(
                        f"INSERT INTO starter (avdelning_id, nr, {', '.join(_STARTFALT)}) "
                        f"VALUES (?, ?, {', '.join('?' * len(_STARTFALT))})", [avd_id, s.nr, *varden])
                    start_id = cur.lastrowid
                    nya["starter"] += 1
                else:
                    start_id = rad["id"]
                    if rad["hast_id"] and s.hast_id and rad["hast_id"] != s.hast_id:
                        log.warning("%s avd %s nr %s: hästen bytt – rensar gamla streck och odds", o.id, a.avd, s.nr)
                        for tabell in ("streck", "vinnarodds", "prognoser"):
                            conn.execute(f"DELETE FROM {tabell} WHERE start_id = ?", (start_id,))
                    # Resultatfälten skrivs bara över när det finns något nytt
                    conn.execute(
                        f"UPDATE starter SET {', '.join(f'{f} = ?' for f in _STARTFALT[:-3])}, "
                        "placering = COALESCE(?, placering), slutodds = COALESCE(?, slutodds), "
                        "km_tid = COALESCE(?, km_tid) WHERE id = ?", [*varden, start_id])
                if s.galopp is not None:          # resultat: galopp och diskvalificering i omgångens lopp
                    conn.execute("UPDATE starter SET galopp = ?, diskad = ? WHERE id = ?",
                                 (int(s.galopp), int(bool(s.diskad)), start_id))
                if s.streck is not None:
                    nya["streck"] += _ny_bild(conn, "streck", "andel", start_id, o.tidpunkt, s.streck)
                if s.vinnarodds is not None and not s.struken:
                    nya["odds"] += _ny_bild(conn, "vinnarodds", "odds", start_id, o.tidpunkt, s.vinnarodds)
    return nya


def _ny_bild(conn, tabell: str, falt: str, start_id: int, tidpunkt: str, varde: float) -> int:
    sist = conn.execute(f"SELECT tidpunkt, {falt} FROM {tabell} WHERE start_id = ? ORDER BY tidpunkt DESC LIMIT 1",
                        (start_id,)).fetchone()
    if sist and (sist[0] >= tidpunkt or sist[1] == varde):
        return 0
    conn.execute(f"INSERT OR IGNORE INTO {tabell} (start_id, tidpunkt, {falt}) VALUES (?, ?, ?)",
                 (start_id, tidpunkt, varde))
    return 1


def ej_avgjorda(conn: sqlite3.Connection, nu: str) -> List[str]:
    """Omgångar vars spelstopp har passerat men som inte är avgjorda."""
    return [r[0] for r in conn.execute(
        "SELECT id FROM omgangar WHERE spelstopp < ? AND avgjord = 0 ORDER BY spelstopp", (nu,))]


def spara_expertsystem(conn: sqlite3.Connection, system: List[Expertsystem], hamtad: str) -> int:
    """Spara experternas system. Ett system som redan finns ersätts (tipparen kan ändra före spelstopp).
    System för omgångar eller lopp som inte finns i databasen hoppas över."""
    n = 0
    with conn:
        for e in system:
            avd = {r["lopp_id"]: r["avd"] for r in conn.execute(
                "SELECT lopp_id, avd FROM avdelningar WHERE omgang_id = ?", (e.omgang_id,))}
            if set(e.val) - set(avd) or not avd:
                log.warning("Expertsystem %s (%s): loppen matchar inte omgången %s – hoppar över", e.id, e.namn, e.omgang_id)
                continue
            conn.execute("""INSERT INTO expertsystem (id, omgang_id, kalla, namn, artikel, rader, hamtad)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(id) DO UPDATE SET kalla = excluded.kalla, namn = excluded.namn,
                                artikel = excluded.artikel, rader = excluded.rader, hamtad = excluded.hamtad""",
                         (e.id, e.omgang_id, e.kalla, e.namn, e.artikel, e.rader, hamtad))
            conn.execute("DELETE FROM expertval WHERE system_id = ?", (e.id,))
            conn.executemany("INSERT INTO expertval (system_id, avd, nr) VALUES (?, ?, ?)",
                             [(e.id, avd[lopp], nr) for lopp, nrs in e.val.items() for nr in nrs])
            n += 1
    return n


def spara_ranking(conn: sqlite3.Connection, rankingar: List[dict], hamtad: str) -> int:
    """Spara experternas ranking (atgtips.rankingar_ur_artikel). En avdelnings ranking från samma skribent ersätts.
    Omgångar och avdelningar som inte finns hoppas över, liksom startnummer som inte finns i loppet."""
    n = 0
    with conn:
        for r in rankingar:
            a = conn.execute("SELECT id FROM avdelningar WHERE omgang_id = ? AND avd = ?", (r["omgang_id"], r["avd"])).fetchone()
            if not a:
                continue
            finns = {x[0] for x in conn.execute("SELECT nr FROM starter WHERE avdelning_id = ?", (a[0],))}
            lista = [(nr, grupp) for nr, grupp in r["lista"] if nr in finns]
            if len(lista) < len(r["lista"]):
                log.warning("Ranking %s avd %s (%s): startnummer som inte finns i loppet – hoppar över dem",
                            r["omgang_id"], r["avd"], r["serie"])
            if not lista:
                continue
            conn.execute("DELETE FROM expertranking WHERE omgang_id = ? AND serie = ? AND avd = ?",
                         (r["omgang_id"], r["serie"], r["avd"]))
            conn.executemany("""INSERT INTO expertranking (omgang_id, serie, artikel, avd, nr, plats, grupp, hamtad)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                             [(r["omgang_id"], r["serie"], r["artikel"], r["avd"], nr, i, grupp, hamtad)
                              for i, (nr, grupp) in enumerate(lista, start=1)])
            n += 1
    return n


_TIDIGARE = ("datum", "bana", "placering", "galopp", "diskad", "odds", "km_tid", "distans", "spar", "startmetod",
             "kusk", "skor_fram", "skor_bak", "vagn", "kommentar", "forstapris", "underlag", "land")


def spara_hastinfo(conn: sqlite3.Connection, avd_id: int, info: dict, hamtad: str,
                   forstapris: Optional[float] = None) -> int:
    """Utrustning och tidigare starter för en avdelning (från atg.tolka_hastinfo). Ersätter tidigare uppgifter,
    men en sparad loppkommentar behålls om ATG inte längre visar den (de tas bort inom en vecka)."""
    n = 0
    with conn:
        if forstapris is not None:
            conn.execute("UPDATE avdelningar SET forstapris = ? WHERE id = ?", (forstapris, avd_id))
        for r in conn.execute("SELECT id, nr FROM starter WHERE avdelning_id = ?", (avd_id,)).fetchall():
            i = info.get(r["nr"])
            if i is None:
                continue
            b = lambda v: None if v is None else int(bool(v))  # noqa: E731
            conn.execute("UPDATE starter SET skor_fram = ?, skor_bak = ?, skor_andrad = ?, vagn = ?, vagn_andrad = ? "
                         "WHERE id = ?", (b(i["skor_fram"]), b(i["skor_bak"]), b(i["skor_andrad"]), i["vagn"],
                                          b(i["vagn_andrad"]), r["id"]))
            sparade = {k["datum"]: k["kommentar"] for k in conn.execute(
                "SELECT datum, kommentar FROM tidigare_starter WHERE start_id = ? AND kommentar IS NOT NULL", (r["id"],))}
            conn.execute("DELETE FROM tidigare_starter WHERE start_id = ?", (r["id"],))
            for nr, t in enumerate(i["tidigare"], start=1):
                t = {**{f: None for f in _TIDIGARE}, **t}
                if not t["kommentar"] and t["datum"] in sparade:
                    t["kommentar"] = sparade[t["datum"]]
                varden = [t[f] for f in _TIDIGARE]
                for f in ("galopp", "diskad", "skor_fram", "skor_bak"):
                    j = _TIDIGARE.index(f)
                    varden[j] = None if varden[j] is None else int(bool(varden[j]))
                conn.execute(f"INSERT INTO tidigare_starter (start_id, nr, {', '.join(_TIDIGARE)}) "
                             f"VALUES (?, ?, {', '.join('?' * len(_TIDIGARE))})", [r["id"], nr, *varden])
            n += 1
        conn.execute("UPDATE avdelningar SET hastinfo_hamtad = ? WHERE id = ?", (hamtad, avd_id))
    return n
