from pipeline import export, lagring
from pipeline.model import modeller
from pipeline.sources import atg
from tests.conftest import las_fixture


def _fyll(conn):
    for f in ("atg_v85_kommande.json", "atg_v85_avgjord.json"):
        lagring.spara_omgang(conn, atg.tolka_spel(las_fixture(f), "2026-10-14T08:00:00Z"))
    modeller.berakna_prognoser(conn, alla=True)


def test_omgang_data(conn):
    _fyll(conn)
    d = export.omgang_data(conn, "V85_2026-10-17_16_5")
    assert len(d["avdelningar"]) == 8 and d["omgang"]["bana"] == "Gävle" and d["omgang"]["land"] == "SE"
    assert d["omgang"]["vinnarodds"] is False                 # fixturen är hämtad före tävlingsdagen
    for a in d["avdelningar"]:
        chanser = [h["chans"] for h in a["hastar"] if not h.get("struken")]
        assert abs(sum(chanser) - 1) < 0.01
        assert all(h["chans"] is None for h in a["hastar"] if h.get("struken"))


def test_dolj_resultat(conn):
    _fyll(conn)
    d = export.omgang_data(conn, "V85_2026-10-10_5_6", dolj_resultat=True)
    assert d["utdelning"] == {} and not d["omgang"]["avgjord"]
    assert all("vinnare" not in a and all("placering" not in h for h in a["hastar"]) for a in d["avdelningar"])


def test_historik(conn):
    _fyll(conn)
    h = export.historik(conn)
    assert [o["id"] for o in h["omgangar"]] == ["V85_2026-10-10_5_6"]
    o = h["omgangar"][0]
    assert len(o["avd"]) == 8 and o["utdelning"][8] == 64035.0
    assert o["avd"][0]["v"] == [1] and all(len(r) == 3 for r in o["avd"][0]["h"])


def test_experter_i_exporten(conn):
    from pipeline.sources import atgtips
    _fyll(conn)
    post = {"post_id": "x", "kupong_id": "1956601d-126e-4258-be6e-fdef45f1cfe0", "spel_id": "V85_2026-10-17_16_5",
            "titel": "Kupong 5", "artikel": "Fem tippar V85®", "kalla": atgtips.KALLA_FEM}
    e = atgtips.tolka_kupong(las_fixture("atgtips_kupong.json"), post, "Nicklas Bäckström")
    lagring.spara_expertsystem(conn, [e], "2026-10-14T09:00:00Z")
    modeller.berakna_prognoser(conn)
    d = export.omgang_data(conn, "V85_2026-10-17_16_5")
    assert d["experter"] == [{"namn": "Nicklas Bäckström", "kalla": "Fem tippar", "artikel": "Fem tippar V85®", "rader": 240}]
    h = {x["nr"]: x for x in d["avdelningar"][1]["hastar"]}
    assert h[3]["experter"] == [0] and h[1]["experter"] == []
    assert h[3]["chans_exp"] > h[3]["chans"]


def test_spelregler_i_exporten(conn):
    _fyll(conn)
    assert export.omgang_data(conn, "V85_2026-10-17_16_5")["spel"] == {
        "spelform": "V85", "antal_avd": 8, "radpris": 0.5, "vinstgrupper": [8, 7, 6, 5]}
    lagring.spara_omgang(conn, atg.tolka_spel(las_fixture("atg_v75_avgjord.json"), "x"))
    modeller.berakna_prognoser(conn, alla=True)
    d = export.omgang_data(conn, "V75_2025-10-11_5_7")
    assert d["spel"]["antal_avd"] == 7 and d["spel"]["vinstgrupper"] == [7, 6, 5]
    h = {o["id"]: o for o in export.historik(conn)["omgangar"]}
    assert h["V75_2025-10-11_5_7"]["spelform"] == "V75" and len(h["V75_2025-10-11_5_7"]["avd"]) == 7


def test_kupongen_behaller_omgangen_efter_spelstopp_tills_resultatet_finns(conn):
    """V75 varje dag i jul 2026: dagens omgång syntes ingenstans mellan spelstopp och resultat."""
    from datetime import datetime, timezone
    for oid, stopp, avgjord in [("V75_2026-12-25_27_5", "2026-12-25T15:04:39Z", 1),
                                ("V75_2026-12-26_5_5", "2026-12-26T14:00:55Z", 0),
                                ("V75_2026-12-27_32_5", "2026-12-27T14:00:00Z", 0)]:
        conn.execute("INSERT INTO omgangar (id, spelform, datum, bana, spelstopp, status, avgjord) VALUES (?, 'V75', ?, 'X', ?, 'x', ?)",
                     (oid, oid[4:14], stopp, avgjord))
    utc = lambda s: datetime.fromisoformat(s).replace(tzinfo=timezone.utc)
    assert export.kupongens_omgang(conn, utc("2026-12-26T10:00:00")) == "V75_2026-12-26_5_5"   # före spelstopp
    assert export.kupongens_omgang(conn, utc("2026-12-26T15:30:00")) == "V75_2026-12-26_5_5"   # efter, inget resultat
    conn.execute("UPDATE omgangar SET avgjord = 1 WHERE id = 'V75_2026-12-26_5_5'")
    assert export.kupongens_omgang(conn, utc("2026-12-26T16:30:00")) == "V75_2026-12-27_32_5"  # avgjord: nästa
    conn.execute("UPDATE omgangar SET avgjord = 0 WHERE id = 'V75_2026-12-26_5_5'")
    assert export.kupongens_omgang(conn, utc("2026-12-27T08:00:00")) == "V75_2026-12-27_32_5"  # resultat uteblev i 12 h


def test_ranking_i_exporten(conn):
    _fyll(conn)
    o = conn.execute("SELECT id FROM omgangar WHERE avgjord = 0").fetchone()[0]
    nr = [r[0] for r in conn.execute("SELECT nr FROM starter s JOIN avdelningar a ON a.id = s.avdelning_id "
                                     "WHERE a.omgang_id = ? AND a.avd = 2 ORDER BY nr", (o,))]
    lagring.spara_ranking(conn, [{"omgang_id": o, "serie": "Handler", "artikel": "x", "avd": 2,
                                  "lista": [(nr[3], "A"), (nr[1], "A"), (nr[0], "B")]}], "t")
    d = export.omgang_data(conn, o)
    assert d["avdelningar"][1]["ranking"] == [{"serie": "Handler", "a": [nr[3], nr[1]], "b": [nr[0]]}]
    hast = {h["nr"]: h for h in d["avdelningar"][1]["hastar"]}
    assert hast[nr[1]]["rank"] == [{"serie": "Handler", "kod": "A2"}] and hast[nr[0]]["rank"][0]["kod"] == "B1"
    assert "rank" not in hast[nr[2]] and "ranking" not in d["avdelningar"][0]
