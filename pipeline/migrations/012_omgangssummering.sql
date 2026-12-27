-- 012: AI-summering av en avgjord omgång ("Varför gick det som det gick?", som i Stryktipsguiden) och de
-- resultatfakta den bygger på: galopp och diskvalificering per häst i omgångens lopp, och segermarginalen per lopp
-- (ATG:s games/<id>: races[].starts[].result.galloped/disqualified, races[].result.victoryMargin).
ALTER TABLE starter ADD COLUMN galopp INTEGER;
ALTER TABLE starter ADD COLUMN diskad INTEGER;
ALTER TABLE avdelningar ADD COLUMN segermarginal TEXT;
CREATE TABLE omgangssummeringar (
    omgang_id TEXT PRIMARY KEY REFERENCES omgangar(id),
    svar      TEXT NOT NULL,          -- JSON: {"rubrik", "sammanfattning", "avdelningar": [{"avd", "text"}]}
    modell    TEXT,
    skapad    TEXT NOT NULL
);
