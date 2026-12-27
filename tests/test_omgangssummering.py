"""AI-summeringen av en avgjord omgång. AI:n byts ut mot en låtsasfunktion."""
import json

from pipeline import export, lagring
from pipeline.ai import omgangssummering as om
from pipeline.model import modeller
from pipeline.sources import atg
from tests.conftest import las_fixture


def _avgjord(conn):
    d = las_fixture("atg_v85_avgjord.json")
    lopp = d["races"][0]
    lopp["result"] = {"victoryMargin": "1.5 längd"}
    fav = max(lopp["starts"], key=lambda s: (s.get("pools") or {}).get("V85", {}).get("betDistribution") or 0)
    fav.setdefault("result", {})["galloped"] = True
    o = atg.tolka_spel(d, "2026-10-14T08:00:00Z")
    lagring.spara_omgang(conn, o)
    modeller.berakna_prognoser(conn, alla=True)
    return o, fav["number"]


def test_galopp_och_segermarginal_sparas_och_exporteras(conn):
    o, fav = _avgjord(conn)
    data = export.omgang_data(conn, o.id)
    a = data["avdelningar"][0]
    assert a["segermarginal"] == "1.5 längd"
    assert {h["nr"]: h for h in a["hastar"]}[fav].get("galopp") is True


def test_underlag_och_skrivning(conn):
    o, fav = _avgjord(conn)
    data = export.omgang_data(conn, o.id)
    viktiga = om.avgorande(data)
    assert 1 <= len(viktiga) <= om.MAX_AVD
    u = om.underlag(conn, data)
    assert [r["avd"] for r in u["avgorande"]] == viktiga
    assert all("kant_i_forvag" in r for r in u["avgorande"])
    assert u["omgang"]["folkets_favoriter_som_vann"].endswith(f"av {len(data['avdelningar'])}")
    assert u["omgang"]["veckodag"] in om.VECKODAGAR
    forsta = next(r for r in u["avgorande"] + u["ovriga_avdelningar"] if r["avd"] == 1)
    assert "galopperade" in json.dumps(forsta, ensure_ascii=False)          # favoriten i avd 1 galopperade

    fragor = []
    def anropa(system, fraga, schema, max_tokens):
        fragor.append(fraga)
        return {"rubrik": "Skrällarnas omgång", "sammanfattning": "Få favoriter vann.",
                "avdelningar": [{"avd": n, "text": f"Text för avd {n}."} for n in reversed(viktiga)] + [{"avd": 99, "text": "x"}]}
    svar = om.skriv(conn, anropa, data)
    assert [a["avd"] for a in svar["avdelningar"]] == sorted(viktiga)        # i avdelningsordning, avd 99 bort
    assert "Summera omgången" in fragor[0]
    assert om.saknar_summering(conn) is None and om.saknar_summering(conn, tvinga=True) == o.id
    assert om.for_export(conn, o.id)["rubrik"] == "Skrällarnas omgång"


def test_validera_kortar_och_rensar():
    import pytest
    from pipeline.ai.klient import AiFel
    with pytest.raises(AiFel):
        om.validera({"rubrik": "x", "sammanfattning": "", "avdelningar": []}, 8)
    ut = om.validera({"rubrik": "r" * 200, "sammanfattning": "s", "avdelningar": [{"avd": 3, "text": "a"}, {"avd": 3, "text": "b"}]}, 8)
    assert len(ut["rubrik"]) <= 90 and ut["avdelningar"] == [{"avd": 3, "text": "a"}]
