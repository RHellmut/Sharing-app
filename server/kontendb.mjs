// Die Kontenliste: eine Tabelle in PostgreSQL.
//
// Diese Datei, anmeldung.mjs und konto.mjs sind in mehreren Apps gleich
// (siehe anmeldung.mjs). Wo die Liste liegt, sagt die Umgebung:
//
//   KONTEN_DATENBANK_URL   eigene Datenbank für die Konten, als Adresse, oder
//   KONTEN_PGHOST, KONTEN_PGPORT, KONTEN_PGDATABASE, KONTEN_PGUSER,
//   KONTEN_PGPASSWORD      dieselbe Angabe in einzelnen Teilen
//
// Ohne beides liegt sie in der Datenbank der App selbst (DATENBANK_URL oder
// die üblichen PG-Variablen). Teilen sich mehrere Apps die Liste, zeigen
// alle auf dieselbe Datenbank.

import pg from "pg";

// person: welche der beiden Personen des Haushalts das Konto ist.
// sitzung_nr: steigt beim Sperren und Entsperren, alte Cookies gelten dann
// nicht mehr.
export const KONTEN_SCHEMA = `
create table if not exists public.konten (
  id              uuid        primary key default gen_random_uuid(),
  name            text        not null unique,
  person          text        not null check (person in ('person1', 'person2')),
  passwort_hash   text        not null,
  gesperrt        boolean     not null default false,
  servermeldungen boolean     not null default false,
  sitzung_nr      integer     not null default 0,
  created_at      timestamptz not null default now()
);
`;

// Liegt die Kontenliste in einer eigenen Datenbank?
export function kontenGetrennt(env = process.env) {
  return Boolean(env.KONTEN_DATENBANK_URL || env.KONTEN_PGDATABASE || env.KONTEN_PGHOST);
}

export function kontenVerbindung(env = process.env) {
  if (env.KONTEN_DATENBANK_URL) return { connectionString: env.KONTEN_DATENBANK_URL };
  if (kontenGetrennt(env)) {
    return {
      host: env.KONTEN_PGHOST || env.PGHOST,
      port: Number(env.KONTEN_PGPORT || env.PGPORT) || undefined,
      database: env.KONTEN_PGDATABASE,
      user: env.KONTEN_PGUSER,
      password: env.KONTEN_PGPASSWORD,
    };
  }
  return env.DATENBANK_URL ? { connectionString: env.DATENBANK_URL } : {};
}

// fristMs: Antwortet die Datenbank nicht (Verbindung stumm statt getrennt),
// endet eine Abfrage nach dieser Zeit mit einem Fehler, statt die Anfrage
// der App hängen zu lassen. Die Verbindung wird dann verworfen.
export function erstelleKontenDb(env = process.env, { max = 3, fristMs = 8000 } = {}) {
  const pool = new pg.Pool({
    ...kontenVerbindung(env),
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
    query_timeout: fristMs,
    keepAlive: true,
  });
  // Ein abgerissener Leerlauf-Anschluss darf den Prozess nicht beenden.
  pool.on("error", (fehler) => console.error("Kontenliste:", fehler.message));
  return pool;
}

// Wartet beim Start auf die Datenbank und legt die Tabelle an, wenn sie
// fehlt. Wiederholbar; starten mehrere Apps im selben Moment, gewinnt eine
// und die anderen versuchen es noch einmal.
export async function kontenBereit(db, { versuche = 30, pauseMs = 2000 } = {}) {
  for (let i = 1; ; i++) {
    try {
      await db.query(KONTEN_SCHEMA);
      return;
    } catch (fehler) {
      if (i >= versuche) throw fehler;
      await new Promise((weiter) => setTimeout(weiter, pauseMs));
    }
  }
}
