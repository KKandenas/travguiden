"""Mejl med veckans rad strax före spelstopp – bara till ägaren, inställt med GitHub-variabler och -hemligheter.

Pipelinen kör redan en uppdatering en timme före spelstopp (schema.FORE_SPELSTOPP). Efter exporten räknar det
här steget fram raden med appens egen optimerare (pipeline/mejl_rad.mjs → docs/optimizer.js) och skickar den
med Gmail. Ett mejl per omgång; missas körningen en timme före skickas det vid nästa körning före spelstopp.

Inställningar (miljövariabler; i GitHub Actions från Secrets och Variables, se README "Mejl före spelstopp"):
    MEJL_ANVANDARE   Gmail-adressen som skickar (Secret)
    MEJL_LOSENORD    ett applösenord för den adressen (Secret) – aldrig det vanliga lösenordet
    MEJL_TILL        mottagare (Secret, valfri; annars samma som MEJL_ANVANDARE)
    MEJL_FORSLAG     modell | experter | skrall | hastkoll (Variable, förval hastkoll)
    MEJL_INSATS      kr (Variable, förval 150)
    MEJL_MINUTER     minuter före spelstopp (Variable, förval 60)
Utan MEJL_ANVANDARE och MEJL_LOSENORD hoppas steget över.

    python -m pipeline mejl --prov     # skicka ett provmejl nu med kupongens omgång (oavsett tid)
"""
from __future__ import annotations

import json
import logging
import os
import smtplib
import sqlite3
import subprocess
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from html import escape
from pathlib import Path
from typing import Optional

from . import config, export, schema
from .tid import nu_utc

log = logging.getLogger(__name__)

FORSLAG = {"modell": "Oddsen", "experter": "Experterna", "skrall": "Skrällchansen", "hastkoll": "Hästkoll"}
APP_URL = "https://kkandenas.github.io/travguiden/"
SMTP = ("smtp.gmail.com", 465)
MARGINAL = timedelta(minutes=10)     # körningarna startar på kvartar och avrundas nedåt (schema._till_kvart)
SENAST_FORE = timedelta(minutes=3)   # närmare spelstopp än så är det ingen idé


def installningar() -> dict:
    forslag = os.environ.get("MEJL_FORSLAG", "").strip() or "hastkoll"
    return {
        "anvandare": os.environ.get("MEJL_ANVANDARE", "").strip(),
        "losenord": os.environ.get("MEJL_LOSENORD", "").strip(),
        "till": os.environ.get("MEJL_TILL", "").strip() or os.environ.get("MEJL_ANVANDARE", "").strip(),
        "forslag": forslag if forslag in FORSLAG else "hastkoll",
        "insats": int(os.environ.get("MEJL_INSATS", "").strip() or 150),
        "minuter": int(os.environ.get("MEJL_MINUTER", "").strip() or 60),
    }


def dags(spelstopp: datetime, nu: datetime, minuter: int) -> bool:
    """Inom fönstret från `minuter` före spelstopp (med marginal för kvartsstarterna) till strax före spelstopp."""
    return spelstopp - timedelta(minutes=minuter) - MARGINAL <= nu < spelstopp - SENAST_FORE


def berakna_rad(omgang_json: Path, forslag: str, insats: int) -> dict:
    ut = subprocess.run(["node", str(Path(__file__).with_name("mejl_rad.mjs")), str(omgang_json), forslag, str(insats)],
                        capture_output=True, text=True, timeout=120, check=True)
    return json.loads(ut.stdout)


def bygg_mejl(data: dict, rad: dict, inst: dict, prov: bool = False) -> EmailMessage:
    o, spel = data["omgang"], data["spel"]
    stopp = datetime.fromisoformat(o["spelstopp"].replace("Z", "+00:00")).astimezone(schema.SVENSK_TID)
    namn = FORSLAG[inst["forslag"]]
    rubrik = f"{'[Prov] ' if prov else ''}{spel['spelform']} {o['bana']} {stopp.day}/{stopp.month} – din rad {inst['insats']} kr ({namn})"
    hastar = {(a["avd"], h["nr"]): h["namn"] for a in data["avdelningar"] for h in a["hastar"]}
    rader_txt, rader_html = [], []
    for v in rad["val"]:
        spik = len(v["nr"]) == 1
        txt = ", ".join(f"{nr} {hastar.get((v['avd'], nr), '')}".strip() for nr in v["nr"])
        rader_txt.append(f"Avd {v['avd']}{' (spik)' if spik else ''}: {txt}")
        rader_html.append(f"<tr><td style='padding:4px 10px 4px 0;vertical-align:top'><b>{v['avd']}</b></td>"
                          f"<td style='padding:4px 0'>{'<b>SPIK</b> ' if spik else ''}{escape(txt)}</td></tr>")
    chans = rad["chans"]
    chans_txt = f"{chans * 100:.1f} %".replace(".", ",") if chans >= 0.01 else f"1 på {round(1 / chans):,}".replace(",", " ")
    fot = [f"{rad['sammanfattning']}", f"Chans att systemet ger {spel['antal_avd']} rätt: {chans_txt}",
           f"Spelstopp {stopp:%H:%M}. Läget vid {datetime.now(timezone.utc).astimezone(schema.SVENSK_TID):%H:%M}: "
           "strecken kan ändras fram till spelstopp."]
    if inst["forslag"] == "hastkoll" and not rad.get("hastkoll"):
        fot.append("Hästkoll har inte bedömt omgången – raden är samma som Oddsen.")
    m = EmailMessage()
    m["Subject"], m["From"], m["To"] = rubrik, inst["anvandare"], inst["till"]
    m.set_content("\n".join([rubrik, ""] + rader_txt + [""] + fot + ["", f"Kupongen: {APP_URL}",
                  f"Lämna in hos ATG: https://www.atg.se/spel/{spel['spelform']}"]))
    m.add_alternative(
        f"<div style='font-family:system-ui,sans-serif;font-size:15px;line-height:1.4'>"
        f"<p style='font-size:17px'><b>{escape(rubrik)}</b></p><table>{''.join(rader_html)}</table>"
        + "".join(f"<p style='margin:8px 0'>{escape(t)}</p>" for t in fot)
        + f"<p><a href='{APP_URL}'>Öppna kupongen</a> · "
        f"<a href='https://www.atg.se/spel/{spel['spelform']}'>Lämna in hos ATG</a></p></div>", subtype="html")
    return m


def skicka(m: EmailMessage, inst: dict) -> None:
    with smtplib.SMTP_SSL(*SMTP, timeout=30) as s:
        s.login(inst["anvandare"], inst["losenord"])
        s.send_message(m)


def _skickat(conn: sqlite3.Connection, omgang_id: str) -> bool:
    return conn.execute("SELECT 1 FROM installningar WHERE nyckel = ?", (f"mejl:{omgang_id}",)).fetchone() is not None


def steg(conn: sqlite3.Connection, nu: Optional[datetime] = None, prov: bool = False) -> bool:
    """Skicka mejlet om det är dags (eller alltid, med prov). Returnerar True om ett mejl skickades."""
    inst = installningar()
    if not inst["anvandare"] or not inst["losenord"]:
        if prov:
            log.error("Mejl: MEJL_ANVANDARE och MEJL_LOSENORD saknas (GitHub Secrets, se README)")
        return False
    nu = nu or datetime.now(timezone.utc)
    omgang_id = export.kupongens_omgang(conn, nu)
    if not omgang_id:
        return False
    stopp = conn.execute("SELECT spelstopp FROM omgangar WHERE id = ?", (omgang_id,)).fetchone()[0]
    spelstopp = datetime.fromisoformat(stopp.replace("Z", "+00:00"))
    if not prov and (_skickat(conn, omgang_id) or not dags(spelstopp, nu, inst["minuter"])):
        return False
    fil = config.DOCS_DIR / "omgang.json"
    data = json.loads(fil.read_text(encoding="utf-8"))
    if data["omgang"]["id"] != omgang_id:
        log.warning("Mejl: omgang.json gäller %s, inte %s – hoppar över", data["omgang"]["id"], omgang_id)
        return False
    try:
        rad = berakna_rad(fil, inst["forslag"], inst["insats"])
        if not rad.get("ok"):
            log.error("Mejl: kunde inte räkna fram raden: %s", rad.get("fel"))
            return False
        skicka(bygg_mejl(data, rad, inst, prov), inst)
    except (OSError, subprocess.SubprocessError, smtplib.SMTPException, ValueError) as e:
        log.error("Mejl: %s: %s", type(e).__name__, e)
        return False
    if not prov:
        with conn:
            conn.execute("INSERT OR REPLACE INTO installningar (nyckel, varde, uppdaterad) VALUES (?, ?, ?)",
                         (f"mejl:{omgang_id}", json.dumps({"forslag": inst["forslag"], "insats": inst["insats"]}), nu_utc()))
    log.info("Mejl: %s skickat för %s (%s, %d kr, %s)", "provmejl" if prov else "mejlet", omgang_id,
             FORSLAG[inst["forslag"]], inst["insats"], rad["sammanfattning"])
    return True
