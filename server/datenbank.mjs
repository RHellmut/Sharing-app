// Verbindung zu PostgreSQL und das Schema.
//
// Die Zugangsdaten kommen aus den üblichen Umgebungsvariablen (PGHOST,
// PGPORT, PGDATABASE, PGUSER, PGPASSWORD) oder aus DATENBANK_URL. Die
// Sitzung läuft in UTC, damit Zeitstempel so herauskommen, wie die App sie
// von Supabase kennt ("2026-12-09T08:44:00.123+00:00").

import { readFile } from "node:fs/promises";
import pg from "pg";

const SCHEMA = new URL("./schema.sql", import.meta.url);

export function erstelleDatenbank({ url, max = 5 } = {}) {
  const pool = new pg.Pool({
    ...(url ? { connectionString: url } : {}),
    max,
    options: "-c timezone=UTC",
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
  });
  // Ein abgerissener Leerlauf-Anschluss darf den Prozess nicht beenden.
  pool.on("error", (fehler) => console.error("Datenbank:", fehler.message));
  return pool;
}

// Legt fehlende Tabellen an. Wiederholbar, läuft bei jedem Start.
export async function schemaAnwenden(db) {
  await db.query(await readFile(SCHEMA, "utf8"));
}

// Wartet beim Start auf die Datenbank (sie startet im selben Zug wie die App).
export async function wartenAufDatenbank(db, { versuche = 30, pauseMs = 2000 } = {}) {
  for (let i = 1; ; i++) {
    try {
      await db.query("select 1");
      return;
    } catch (fehler) {
      if (i >= versuche) throw fehler;
      await new Promise((r) => setTimeout(r, pauseMs));
    }
  }
}
