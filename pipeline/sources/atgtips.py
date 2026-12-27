"""Experternas system (V85/V75) från ATG:s tipsartiklar (t.ex. "Fem tippar V85", Fernlund, Olsson).

Artiklarna ligger i ATG:s CMS (Contentful). Nyckeln är den som atg.se själv skickar till alla besökare
(clientConfig.contentful i sidans HTML). Den läses vid varje körning och sparas aldrig i repot, så ett
nyckelbyte hos ATG hanteras automatiskt. Systemen är vanliga ATG-kuponger som hämtas från ATG:s publika
kupong-API. Kupongerna raderas efter loppet – därför sparar pipelinen dem när de hittas.

Tolkningsfunktionerna (tolka_*) är rena och testas mot sparade svar i tests/fixtures.
"""
from __future__ import annotations

import json
import logging
import re
import time
from typing import Dict, List, Optional, Tuple

import requests

from .. import config
from ..http import HamtningsFel, hamta_json, session
from ..modeller import Expertsystem, ValideringsFel
from .atg import ANTAL_AVD

log = logging.getLogger(__name__)

TIPSSIDA = "https://www.atg.se/"          # clientConfig finns på alla sidor
KUPONG_API = "https://api.atg.se/horse-coupons/api-public/v1/coupons"
KALLA_FEM = "Fem tippar"
KALLA_OVRIGA = "ATG:s experter"
_UUID = re.compile(r"couponId=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")
_SPEL = re.compile(r"\b((?:V85|V75)_\d{4}-\d{2}-\d{2}_\d+_\d+)\b")
# Titlar som inte säger vem som tippat ("Kupong 1 Fem tippar", "Stora systemet", en ren länk …)
_ALLMAN_TITEL = re.compile(r"^(kupong\b|https?:|stora systemet|lilla systemet|system\b|v85\b)", re.I)

_KUPONGER = """{ couponCollection(limit: 100, order: sys_publishedAt_DESC) { items { sys { id } title url
  linkedFrom { entryCollection(limit: 5) { items { __typename ... on Article { sys { id } title slug gameTagId lead } } } } } } }"""
_ARTIKEL = """query($id: String!) { article(id: $id) { body { json } } }"""
# Artiklar märkta med våra omgångar, för att hämta rankingar i efterhand (ATG tar bort äldre artiklar)
_ARTIKLAR = """query($ids: [String], $skip: Int) { articleCollection(limit: 100, skip: $skip, order: sys_publishedAt_DESC,
  where: {gameTagId_contains_some: $ids}) { total items { sys { id } title gameTagId } } }"""
PAUS = 0.5                                 # sekunder mellan artiklar vid hämtning i efterhand


# ---------- hämtning ----------

def hamta_nyckel() -> Tuple[str, str]:
    """(apiUrl, deliveryToken) ur clientConfig i atg.se:s HTML."""
    try:
        r = session().get(TIPSSIDA, timeout=config.HTTP_TIMEOUT)
    except requests.RequestException as e:
        raise HamtningsFel(f"Nätverksfel mot {TIPSSIDA}: {e}") from e
    if r.status_code != 200:
        raise HamtningsFel(f"{TIPSSIDA} svarade {r.status_code}")
    return tolka_nyckel(r.text)


def _graphql(url: str, nyckel: str, query: str, variabler: Optional[dict] = None) -> dict:
    try:
        r = session().post(url, json={"query": query, "variables": variabler or {}},
                           headers={"Authorization": f"Bearer {nyckel}"}, timeout=config.HTTP_TIMEOUT)
        data = r.json()
    except (requests.RequestException, ValueError) as e:
        raise HamtningsFel(f"ATG:s CMS svarade inte: {e}") from e
    if r.status_code != 200 or data.get("errors"):
        raise HamtningsFel(f"ATG:s CMS svarade {r.status_code}: {str(data.get('errors'))[:200]}")
    return data["data"]


def hamta_expertsystem(spel_ids: List[str]) -> Tuple[List[Expertsystem], List[str], List[dict]]:
    """Expertsystem för de angivna omgångarna, och experternas ranking ur samma artiklar.
    Returnerar (system, varningar, rankingar); se rankingar_ur_artikel för rankingarnas form."""
    url, nyckel = hamta_nyckel()
    poster = _graphql(url, nyckel, _KUPONGER)["couponCollection"]["items"]
    kandidater = tolka_kupongposter(poster, set(spel_ids))
    namn_per_post: Dict[str, str] = {}
    rankingar: List[dict] = []
    artiklar = {k["artikel_id"]: k for k in kandidater if k["artikel_id"]}
    for artikel_id, k in artiklar.items():
        body = (_graphql(url, nyckel, _ARTIKEL, {"id": artikel_id}).get("article") or {}).get("body") or {}
        namn_per_post.update(namn_ur_artikel(body.get("json") or {}))
        rankingar += rankingar_ur_artikel(body.get("json") or {}, k["spel_id"], k["artikel"])
    system, varningar = [], []
    for k in kandidater:
        data, _ = hamta_json(f"{KUPONG_API}/{k['kupong_id']}", tillat_404=True)
        if data is None:
            varningar.append(f"kupongen {k['kupong_id']} ({k['titel']}) finns inte längre")
            continue
        try:
            system.append(tolka_kupong(data, k, namn_per_post.get(k["post_id"])))
        except ValideringsFel as e:
            varningar.append(str(e))
    return system, varningar, rankingar


def hamta_rankingar_i_efterhand(spel_ids: List[str]) -> List[dict]:
    """Rankingar ur alla artiklar som är märkta med omgångarna (inte bara de med kuponger), för omgångar som redan
    körts. ATG tar bort artiklarna efter en tid – i december 2026 fanns de kvar från 21 november."""
    url, nyckel = hamta_nyckel()
    ids, rankingar, skip = set(spel_ids), [], 0
    while True:
        d = _graphql(url, nyckel, _ARTIKLAR, {"ids": sorted(ids), "skip": skip})["articleCollection"]
        for a in d["items"]:
            spel = next((t for t in a.get("gameTagId") or [] if t in ids), None)
            if not spel:
                continue
            body = (_graphql(url, nyckel, _ARTIKEL, {"id": a["sys"]["id"]}).get("article") or {}).get("body") or {}
            rankingar += rankingar_ur_artikel(body.get("json") or {}, spel, a.get("title"))
            time.sleep(PAUS)
        skip += len(d["items"])
        if not d["items"] or skip >= d["total"]:
            return rankingar


# ---------- tolkning ----------

# Tecken på en spärrsida i stället för den vanliga (den vanliga laddar ett reCAPTCHA-skript, så "captcha" räcker inte)
SPARR = re.compile(r"just a moment|attention required|access denied|request blocked|challenge-platform|cf-chl|"
                   r"incapsula|px-captcha|are you a robot|unusual traffic", re.I)


def beskriv_sida(html: str) -> str:
    """Kort beskrivning av en sida som saknar det vi letar efter, så att loggen visar vad atg.se skickade
    (25 nov 2026 fick GitHubs körningar en sida utan clientConfig, medan andra datorer fick den vanliga)."""
    titel = re.search(r"<title[^>]*>([^<]{0,80})", html, re.I)
    sparr = sorted({m.lower() for m in SPARR.findall(html[:20000])})
    return (f"{len(html)} tecken, titel {titel.group(1).strip()!r}" if titel else f"{len(html)} tecken, ingen titel") + \
        (f", innehåller {', '.join(sparr)}" if sparr else "")


def tolka_nyckel(html: str) -> Tuple[str, str]:
    i = html.find("clientConfig")
    if i < 0:
        raise HamtningsFel(f"clientConfig saknas i atg.se:s HTML ({beskriv_sida(html)})")
    try:
        cfg, _ = json.JSONDecoder().raw_decode(html[html.index("{", i):])
        cf = cfg["contentful"]
        return cf["apiUrl"], cf["deliveryToken"]
    except (ValueError, KeyError, TypeError) as e:
        raise HamtningsFel(f"Kunde inte läsa CMS-nyckeln ur atg.se: {e}") from e


def tolka_kupongposter(poster: List[dict], spel_ids: set) -> List[dict]:
    """CMS-poster som är kuponger för våra omgångar. Harry Boy (ATG:s slumpsystem) räknas inte."""
    ut = []
    for p in poster:
        url, titel = p.get("url") or "", (p.get("title") or "").strip()
        spel, uuid = _SPEL.search(url), _UUID.search(url)
        if not spel or not uuid or spel.group(1) not in spel_ids or re.search("harry", titel, re.I):
            continue
        artiklar = [a for a in ((p.get("linkedFrom") or {}).get("entryCollection") or {}).get("items") or []
                    if a and a.get("__typename") == "Article"]
        # ATG återanvänder kupongposter mellan veckor, så en post kan sitta i flera artiklar. Ta den som gäller
        # omgången (gameTagId), annars den första.
        a = next((x for x in artiklar if spel.group(1) in (x.get("gameTagId") or [])), artiklar[0] if artiklar else {})
        ut.append({
            "post_id": (p.get("sys") or {}).get("id"), "kupong_id": uuid.group(1), "spel_id": spel.group(1),
            "titel": titel, "artikel_id": (a.get("sys") or {}).get("id"), "artikel": a.get("title"),
            "avsandare": _avsandare(a.get("lead")),
            "kalla": KALLA_FEM if (a.get("slug") or "").startswith("fem-tippar") else KALLA_OVRIGA,
        })
    return ut


def _avsandare(ingress: Optional[str]) -> Optional[str]:
    """"TR Medias tips till lördagens V85®…" -> "TR Media"."""
    m = re.match(r"\s*([A-ZÅÄÖ][\w .&-]{1,30}?)s tips\b", ingress or "")
    return m.group(1).strip() if m else None


def _text(nod: dict) -> str:
    return "".join(t.get("value", "") if t.get("nodeType") == "text" else _text(t) for t in nod.get("content") or [])


# "Ranking: A: 10,2 B: 6,4,7", "Rank: A: 1,9 B: 3,6,4", "Ranking A: 12 B: 10,11", "Ranking: A: 1, B: 6,9,7,3"
_RANKING = re.compile(r"^\s*rank(?:ing)?\s*:?\s*A\s*:?\s*([\d,\s]*?)\s*B\s*:?\s*([\d,\s]*)$", re.I)
_AVD_RUBRIK = re.compile(r"^\s*V(?:75|85|86|64)\D{0,3}-\s*(\d{1,2})\b", re.I)    # "V75-1 •", "V85®-3"
_SERIE = [re.compile(r"\bmed ([A-ZÅÄÖ][a-zåäöé]+)\b"),                         # "V75® med Handler - söndag"
          re.compile(r":\s*([A-ZÅÄÖ][a-zåäöé]+)s? analyserar\b")]              # "Lördag 5/12: Olsson analyserar V75®"


def serie_ur_titel(titel: Optional[str]) -> str:
    """Skribenten ur artikelns rubrik: "V75® med Handler - söndag" -> "Handler"."""
    for m in (p.search(titel or "") for p in _SERIE):
        if m and m.group(1) != "Harry":
            return m.group(1)
    return (titel or "okänd").strip()


def tolka_ranking(dokument: dict) -> Dict[int, List[Tuple[int, str]]]:
    """{avd: [(nr, grupp), …] i rangordning} ur en artikel med rubriker per avdelning ("V75-1 •") och en
    rankingrad efter skribentens text om hästarna. Första raden per avdelning gäller."""
    ut: Dict[int, List[Tuple[int, str]]] = {}
    avd = None
    for nod in dokument.get("content") or []:
        text = _text(nod).strip()
        if nod.get("nodeType", "").startswith("heading"):
            m = _AVD_RUBRIK.match(text)
            avd = int(m.group(1)) if m else None
            continue
        m = _RANKING.match(text.replace("\n", " "))
        if m and avd is not None and avd not in ut:
            lista, sedda = [], set()
            for grupp, del_ in (("A", m.group(1)), ("B", m.group(2))):
                for nr in map(int, re.findall(r"\d+", del_)):
                    if nr not in sedda:
                        sedda.add(nr)
                        lista.append((nr, grupp))
            if lista:
                ut[avd] = lista
    return ut


def rankingar_ur_artikel(dokument: dict, spel_id: str, titel: Optional[str]) -> List[dict]:
    """[{omgang_id, serie, artikel, avd, lista: [(nr, grupp), …]}] för avdelningarna med ranking."""
    return [{"omgang_id": spel_id, "serie": serie_ur_titel(titel), "artikel": titel, "avd": avd, "lista": lista}
            for avd, lista in sorted(tolka_ranking(dokument).items())]


def namn_ur_artikel(dokument: dict) -> Dict[str, str]:
    """{CMS-post-id för kupongen: tipparens namn}. Namnet står på första raden i stycket närmast före
    kupongen ("Mats E Djuse\\nGävle"). Långa stycken är analystext och rubriker i versaler är inga namn."""
    ut, senaste = {}, None
    for nod in dokument.get("content") or []:
        typ = nod.get("nodeType")
        if typ == "paragraph":
            text = _text(nod).strip()
            if text:
                forsta = text.split("\n")[0].strip()
                # Inte rubriker i versaler, och inte rader med siffror eller kolon ("Ranking A: 10,4 B: 7,12")
                ar_namn = (len(forsta) <= 40 and len(text) <= 120 and not forsta.isupper()
                           and not re.search(r"[\d:]", forsta))
                senaste = forsta if ar_namn else None
        elif typ == "embedded-entry-block":
            post = ((nod.get("data") or {}).get("target") or {}).get("sys", {}).get("id")
            if post and senaste:
                ut[post] = senaste
                senaste = None          # namnet gäller bara kupongen direkt efter
    return ut


def tolka_kupong(data: dict, post: dict, namn: Optional[str]) -> Expertsystem:
    """Kupongen från ATG:s kupong-API. `post` kommer från tolka_kupongposter."""
    spel = (data.get("game") or {}).get("id")
    if spel != post["spel_id"]:
        raise ValideringsFel(f"kupongen {post['kupong_id']} gäller {spel}, väntade {post['spel_id']}")
    # En avdelning kan vara lämnad åt Harry Boy (ATG:s slumpval, "harryOpen"): experten har då inget val där, och
    # avdelningen sparas inte. Resten av kupongen gäller (Bjerke 31 oktober 2026: val i 5 av 8, 3 åt Harry).
    val, harry = {}, 0
    for r in data.get("races") or []:
        nr = sorted({b["number"] for b in r.get("bets") or [] if isinstance(b.get("number"), int)})
        if r.get("id") and nr:
            val[r["id"]] = nr
        elif r.get("harryOpen"):
            harry += 1
    antal = ANTAL_AVD.get(spel.split("_")[0])
    if len(val) + harry != antal or len(val) * 2 < antal:
        raise ValideringsFel(f"kupongen {post['kupong_id']} har val i {len(val)} avdelningar och {harry} åt Harry Boy, "
                             f"väntade {antal} (minst hälften med val)")
    # Kupongens egen titel går först ("Patrik Fernlund stora systemförslag"), sedan namnet ur artikeln (Fem tippar,
    # där kupongerna bara heter "Kupong 3 Fem tippar"), avsändaren ur ingressen och sist artikelns titel.
    if post["titel"] and not _ALLMAN_TITEL.search(post["titel"]):
        namn = post["titel"]
    elif not namn:
        if post.get("avsandare"):
            namn = post["avsandare"] + (f" ({post['titel'].strip().lower()})" if post["titel"] and not post["titel"].startswith("http") else "")
        else:
            namn = post["artikel"] or "ATG"
    return Expertsystem(id=post["kupong_id"], omgang_id=spel, kalla=post["kalla"], namn=namn,
                        artikel=post["artikel"], rader=data.get("rows"), val=val)
