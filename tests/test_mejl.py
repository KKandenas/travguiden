"""Mejlet med raden före spelstopp (pipeline/mejl.py). Inget skickas: skicka() byts ut i testerna."""
import json
import shutil
from datetime import datetime, timedelta, timezone

import pytest

from pipeline import config, export, lagring, mejl
from pipeline.model import modeller
from pipeline.sources import atg
from tests.conftest import las_fixture

utan_node = pytest.mark.skipif(shutil.which("node") is None, reason="kräver Node")


def utc(s):
    return datetime.fromisoformat(s).replace(tzinfo=timezone.utc)


def test_dags_en_timme_fore_spelstopp():
    stopp = utc("2026-12-27T14:00:00")
    assert mejl.dags(stopp, utc("2026-12-27T13:00:00"), 60)          # körningen 60 min före
    assert mejl.dags(stopp, utc("2026-12-27T12:52:00"), 60)          # kvartsavrundning: lite tidigare går bra
    assert mejl.dags(stopp, utc("2026-12-27T13:30:00"), 60)          # missad: nästa körning före spelstopp
    assert not mejl.dags(stopp, utc("2026-12-27T12:00:00"), 60)      # körningen två timmar före
    assert not mejl.dags(stopp, utc("2026-12-27T13:58:00"), 60)      # för nära spelstopp
    assert not mejl.dags(stopp, utc("2026-12-27T15:00:00"), 60)


@pytest.fixture
def omgang(conn, tmp_path, monkeypatch):
    o = atg.tolka_spel(las_fixture("atg_v85_kommande.json"), "2026-10-14T08:00:00Z")
    lagring.spara_omgang(conn, o)
    modeller.berakna_prognoser(conn, alla=True)
    monkeypatch.setattr(config, "DOCS_DIR", tmp_path)
    (tmp_path / "omgang.json").write_text(json.dumps(export.omgang_data(conn, o.id), ensure_ascii=False), encoding="utf-8")
    for k, v in {"MEJL_ANVANDARE": "avsandare@example.com", "MEJL_LOSENORD": "x", "MEJL_TILL": "",
                 "MEJL_FORSLAG": "hastkoll", "MEJL_INSATS": "150", "MEJL_MINUTER": "60"}.items():
        monkeypatch.setenv(k, v)
    return o


@utan_node
def test_raden_raknas_med_appens_optimerare(omgang, tmp_path):
    rad = mejl.berakna_rad(tmp_path / "omgang.json", "hastkoll", 150)
    assert rad["ok"] and len(rad["val"]) == len(omgang.avdelningar)
    assert rad["kostnad"] <= 150 and rad["rader"] == rad["kostnad"] / 0.5
    assert rad["hastkoll"] is False                                  # ingen Hästkoll i fixturen


@utan_node
def test_mejlet_skickas_en_gang_per_omgang(conn, omgang, monkeypatch):
    skickade = []
    monkeypatch.setattr(mejl, "skicka", lambda m, inst: skickade.append(m))
    stopp = datetime.fromisoformat(omgang.spelstopp.replace("Z", "+00:00"))
    assert mejl.steg(conn, stopp - timedelta(hours=2)) is False      # för tidigt
    assert mejl.steg(conn, stopp - timedelta(minutes=60)) is True
    assert mejl.steg(conn, stopp - timedelta(minutes=30)) is False   # redan skickat
    m = skickade[0]
    assert m["To"] == "avsandare@example.com" and "din rad 150 kr (Hästkoll)" in m["Subject"]
    text = m.get_body(preferencelist=("plain",)).get_content()
    assert "Avd 1" in text and "samma som Oddsen" in text and "kkandenas.github.io/travguiden" in text
    assert mejl.steg(conn, stopp - timedelta(hours=5), prov=True) is True    # prov: oavsett tid och tidigare mejl
    assert skickade[-1]["Subject"].startswith("[Prov]")


def test_utan_installningar_hoppas_mejlet_over(conn, monkeypatch):
    monkeypatch.delenv("MEJL_ANVANDARE", raising=False)
    monkeypatch.delenv("MEJL_LOSENORD", raising=False)
    assert mejl.steg(conn) is False
