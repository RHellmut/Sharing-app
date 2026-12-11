// Übernahme der Daten aus Supabase auf den eigenen Server.
//
//   SUPABASE_URL=https://<projekt>.supabase.co SUPABASE_SCHLUESSEL=<anon-Schlüssel> \
//     node server/uebernahme.mjs [--ersetzen] [--nur-pruefen]
//
// Liest die neun Tabellen der App über die Schnittstelle von Supabase und
// schreibt sie in die eigene Datenbank; Belege und Dokumente kommen als
// Dateien ins Volume, mit unveränderten Pfaden. An Supabase wird nichts
// geändert, es wird nur gelesen.
//
// - Ohne --ersetzen läuft die Übernahme nur in eine leere Datenbank.
// - Mit --ersetzen werden die neun Tabellen geleert und neu gefüllt (für die
//   letzte Übernahme am Tag der Umstellung). Konten bleiben.
// - Mit --nur-pruefen wird nichts geschrieben, nur verglichen.
// Push-Abos ziehen nicht um: Unter der neuen Adresse meldet sich jedes
// Gerät neu an.

import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Readable } from "node:stream";

import { erstelleDatenbank, schemaAnwenden } from "./datenbank.mjs";
import { erstelleDateien, pfadTeile } from "./dateien.mjs";
import { TABELLEN } from "./tabellen.mjs";

// Reihenfolge beim Füllen: documents verweist auf vertraege.
export const UEBERNAHME_TABELLEN = [
  "settings", "expenses", "kassensturz", "shopping_items", "fixkosten", "vertraege", "visited_countries", "calendar_events", "documents",
];
// Diese Tabellen sind in einer frischen Datenbank leer. Steht dort etwas,
// wurde der Server schon benutzt.
const NUTZDATEN = ["expenses", "kassensturz", "shopping_items", "visited_countries", "calendar_events", "documents"];
const SEITE = 1000;

function erstelleQuelle({ url, schluessel, holen = fetch }) {
  const basis = String(url).replace(/\/+$/, "");
  const kopf = { apikey: schluessel, Authorization: `Bearer ${schluessel}` };
  return {
    async tabelle(name) {
      const sortierung = Object.keys(TABELLEN[name].schluessel).join(",");
      const zeilen = [];
      for (let ab = 0; ; ab += SEITE) {
        const antwort = await holen(`${basis}/rest/v1/${name}?select=*&order=${sortierung}&limit=${SEITE}&offset=${ab}`, { headers: kopf });
        if (!antwort.ok) throw new Error(`Tabelle ${name}: Supabase antwortet mit ${antwort.status}`);
        const seite = await antwort.json();
        if (!Array.isArray(seite)) throw new Error(`Tabelle ${name}: unerwartete Antwort`);
        zeilen.push(...seite);
        if (seite.length < SEITE) return zeilen;
      }
    },
    async datei(bereich, pfad) {
      const antwort = await holen(`${basis}/storage/v1/object/${bereich}/${pfad.split("/").map(encodeURIComponent).join("/")}`, { headers: kopf });
      if (!antwort.ok || !antwort.body) throw new Error(`Supabase antwortet mit ${antwort.status}`);
      return Readable.fromWeb(antwort.body);
    },
  };
}

async function anzahl(db, tabelle) {
  return Number((await db.query(`select count(*) as n from public.${tabelle}`)).rows[0].n);
}

export async function uebernehmen({ db, dateien, url, schluessel, holen, ersetzen = false, nurPruefen = false, aus = console.log }) {
  if (!url || !schluessel) throw new Error("SUPABASE_URL und SUPABASE_SCHLUESSEL fehlen.");
  const quelle = erstelleQuelle({ url, schluessel, holen });
  const bericht = { tabellen: {}, dateien: { vorhanden: 0, geholt: 0, fehler: [] }, hinweise: [] };

  // 1. Alles lesen, bevor irgendetwas geschrieben wird.
  const daten = {};
  for (const name of UEBERNAHME_TABELLEN) {
    daten[name] = await quelle.tabelle(name);
    const fremd = new Set(daten[name].flatMap((z) => Object.keys(z)).filter((s) => !TABELLEN[name].spalten.includes(s)));
    if (fremd.size) bericht.hinweise.push(`${name}: Spalten ${[...fremd].join(", ")} kennt der eigene Server nicht, sie werden nicht übernommen.`);
  }

  // 2. Tabellen
  if (!nurPruefen) {
    const belegt = [];
    for (const name of NUTZDATEN) if (await anzahl(db, name)) belegt.push(name);
    if (belegt.length && !ersetzen) {
      throw new Error(`Die Datenbank enthält schon Daten (${belegt.join(", ")}). Zum Überschreiben: --ersetzen`);
    }
    const verbindung = await db.connect();
    try {
      await verbindung.query("begin");
      for (const name of [...UEBERNAHME_TABELLEN].reverse()) await verbindung.query(`delete from public.${name}`);
      for (const name of UEBERNAHME_TABELLEN) {
        const zeilen = daten[name];
        if (!zeilen.length) continue;
        const spalten = TABELLEN[name].spalten.filter((s) => zeilen.some((z) => Object.hasOwn(z, s)));
        await verbindung.query(
          `insert into public.${name} (${spalten.join(", ")}) select ${spalten.join(", ")} from jsonb_populate_recordset(null::public.${name}, $1::jsonb)`,
          [JSON.stringify(zeilen)],
        );
      }
      // Was die App immer erwartet, auch wenn es in der Quelle fehlen sollte.
      await verbindung.query("insert into public.settings (id) values (1) on conflict (id) do nothing");
      await verbindung.query("insert into public.fixkosten (key) values ('miete'), ('gez'), ('strom'), ('internet') on conflict (key) do nothing");
      await verbindung.query("insert into public.vertraege (key) values ('strom'), ('internet') on conflict (key) do nothing");
      await verbindung.query("commit");
    } catch (fehler) {
      await verbindung.query("rollback").catch(() => {});
      throw fehler;
    } finally {
      verbindung.release();
    }
  }
  for (const name of UEBERNAHME_TABELLEN) {
    bericht.tabellen[name] = { quelle: daten[name].length, ziel: await anzahl(db, name) };
  }

  // 3. Dateien
  const gesucht = [
    ...daten.expenses.filter((z) => z.receipt_path).map((z) => ({ bereich: "receipts", pfad: z.receipt_path, soll: null })),
    ...daten.documents.map((z) => ({ bereich: "documents", pfad: z.storage_path, soll: Number(z.size_bytes) || null })),
  ];
  for (const { bereich, pfad, soll } of gesucht) {
    const teile = pfadTeile(bereich, pfad);
    if (!teile) {
      bericht.dateien.fehler.push(`${bereich}/${pfad}: Pfad hat eine Form, die der eigene Server nicht annimmt`);
      continue;
    }
    let groesse = await dateien.groesse(teile);
    if (groesse !== null) {
      bericht.dateien.vorhanden += 1;
    } else if (nurPruefen) {
      bericht.dateien.fehler.push(`${bereich}/${pfad}: fehlt`);
      continue;
    } else {
      try {
        groesse = await dateien.speichern(teile, await quelle.datei(bereich, pfad));
        bericht.dateien.geholt += 1;
      } catch (fehler) {
        bericht.dateien.fehler.push(`${bereich}/${pfad}: ${fehler.message}`);
        continue;
      }
    }
    if (soll !== null && groesse !== soll) {
      bericht.dateien.fehler.push(`${bereich}/${pfad}: ${groesse} Bytes, in der Tabelle stehen ${soll}`);
    }
  }

  // 4. Bericht
  aus(nurPruefen ? "Vergleich (nichts geschrieben):" : "Übernahme:");
  for (const [name, z] of Object.entries(bericht.tabellen)) {
    aus(`  ${name.padEnd(18)} Supabase ${String(z.quelle).padStart(6)}   eigener Server ${String(z.ziel).padStart(6)}${z.quelle === z.ziel ? "" : "   <- verschieden"}`);
  }
  aus(`  Dateien: ${gesucht.length} gesucht, ${bericht.dateien.vorhanden} schon da, ${bericht.dateien.geholt} geholt, ${bericht.dateien.fehler.length} mit Fehler`);
  for (const zeile of bericht.dateien.fehler) aus(`    ${zeile}`);
  for (const zeile of bericht.hinweise) aus(`  Hinweis: ${zeile}`);
  bericht.ok = bericht.dateien.fehler.length === 0 && Object.values(bericht.tabellen).every((z) => z.quelle === z.ziel);
  aus(bericht.ok ? "Alles übernommen." : "Nicht alles stimmt überein, siehe oben.");
  return bericht;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const schalter = process.argv.slice(2);
  const unbekannt = schalter.filter((s) => !["--ersetzen", "--nur-pruefen"].includes(s));
  const db = erstelleDatenbank({ url: process.env.DATENBANK_URL || "", max: 2 });
  try {
    if (unbekannt.length) throw new Error(`Unbekannt: ${unbekannt.join(" ")}. Erlaubt: --ersetzen, --nur-pruefen`);
    await schemaAnwenden(db);
    const dateien = erstelleDateien({ wurzel: join(process.env.DATEN_DIR || "/daten", "dateien"), maxBytes: 1024 * 1024 * 1024 });
    await dateien.vorbereiten({ resteLoeschen: false });
    const bericht = await uebernehmen({
      db,
      dateien,
      url: process.env.SUPABASE_URL,
      schluessel: process.env.SUPABASE_SCHLUESSEL,
      ersetzen: schalter.includes("--ersetzen"),
      nurPruefen: schalter.includes("--nur-pruefen"),
    });
    if (!bericht.ok) process.exitCode = 1;
  } catch (fehler) {
    console.error(fehler.message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
