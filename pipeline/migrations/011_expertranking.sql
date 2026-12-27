-- 011: Experternas ranking per avdelning ur tipsartiklarna ("Ranking: A: 10,2 B: 6,4,7" efter varje avdelning hos
-- Olsson, Handler, Fernlund m.fl.). plats = rangordningen i raden (1 = rankad etta), grupp = A eller B. Artiklarna
-- försvinner efter en tid, så rankingen sparas när den hittas.
CREATE TABLE expertranking (
    omgang_id TEXT NOT NULL REFERENCES omgangar(id),
    serie     TEXT NOT NULL,            -- skribenten: "Handler", "Olsson" …
    artikel   TEXT,
    avd       INTEGER NOT NULL,
    nr        INTEGER NOT NULL,
    plats     INTEGER NOT NULL,
    grupp     TEXT NOT NULL CHECK (grupp IN ('A', 'B')),
    hamtad    TEXT NOT NULL,
    PRIMARY KEY (omgang_id, serie, avd, nr)
);
