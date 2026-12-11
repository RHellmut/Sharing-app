// Tabellenzugriff der App: eine schmale, fest umrissene Schnittstelle.
//
// Die App schickt, was sie bisher an Supabase schickte: Tabelle, Aktion,
// Werte, Filter. Erlaubt ist nur, was unten steht. Die Liste bildet die
// bisherigen Regeln aus supabase-schema.sql nach (z. B. settings ohne
// Anlegen und Löschen, Strom- und Internetvertrag nicht löschbar).
//
// Namen von Tabellen und Spalten kommen nie aus der Anfrage ins SQL, nur
// aus dieser Liste. Werte gehen als Parameter. Die Antwort baut PostgreSQL
// selbst als JSON, damit Zahlen, Datum und Zeitstempel genau so aussehen wie
// bisher bei Supabase.

const ALLE = ["select", "insert", "update", "delete"];

export const TABELLEN = {
  expenses: {
    schluessel: { id: "uuid" },
    spalten: ["id", "description", "amount", "category_id", "paid_by", "split_ratio", "date", "receipt_path", "notes", "created_at"],
    aktionen: ALLE,
  },
  settings: {
    schluessel: { id: "smallint" },
    spalten: ["id", "person1_name", "person2_name"],
    aktionen: ["select", "update"],
  },
  kassensturz: {
    schluessel: { id: "uuid" },
    spalten: ["id", "created_at"],
    aktionen: ["select", "insert", "delete"],
  },
  shopping_items: {
    schluessel: { id: "uuid" },
    spalten: ["id", "text", "checked", "created_at"],
    aktionen: ALLE,
  },
  fixkosten: {
    schluessel: { key: "text" },
    spalten: ["key", "person1_amount", "person2_amount"],
    aktionen: ["select", "insert", "update", "upsert"],
  },
  vertraege: {
    schluessel: { key: "text" },
    spalten: ["key", "anbieter", "vertragsbeginn", "vertragsende", "gekuendigt", "neuer_anbieter", "laeuft_ab", "unbegrenzt",
      "bezeichnung", "notizen", "created_at", "vertragsart", "laufzeit_monate", "kuendigungsfrist_monate", "verlaengerung_ab",
      "preis_monat", "farbe"],
    aktionen: [...ALLE, "upsert"],
    // Strom und Internet bleiben immer bestehen: Löschen trifft dann 0 Zeilen.
    loeschbar: "key not in ('strom', 'internet')",
    // Mit einem Vertrag löscht die Datenbank seine Unterlagen mit.
    loeschenBetrifft: ["documents"],
  },
  visited_countries: {
    schluessel: { country_code: "text" },
    spalten: ["country_code"],
    aktionen: ["select", "insert", "delete"],
  },
  calendar_events: {
    schluessel: { id: "uuid" },
    spalten: ["id", "title", "date", "date_end", "time_start", "time_end", "person", "notes", "created_at", "reminder_minutes", "reminder_at"],
    aktionen: ALLE,
  },
  documents: {
    schluessel: { id: "uuid" },
    spalten: ["id", "name", "location", "category", "mime_type", "size_bytes", "storage_path", "created_at", "vertrag_key"],
    aktionen: ALLE,
  },
  // Push-Abo des Geräts: nur anlegen und abmelden, nie lesen. Konto und
  // Stand der Anmeldung setzt der Server aus der Sitzung.
  push_subscriptions: {
    schluessel: { endpoint: "text" },
    spalten: ["endpoint", "p256dh", "auth"],
    aktionen: ["upsert", "delete"],
    mitKonto: true,
  },
};

export const MAX_ZEILEN = 500;
// Ein Kassensturz löscht alle Ausgaben seines Zeitraums in einem Zug.
export const MAX_FILTERWERTE = 10_000;

// Fehler, den die App als "Server lehnt ab" erkennt (SQLSTATE mit 5 Zeichen).
export class Ablehnung extends Error {
  constructor(code, meldung) {
    super(meldung);
    this.code = code;
  }
}

const verboten = (meldung) => new Ablehnung("42501", meldung);
const ungueltig = (meldung) => new Ablehnung("22023", meldung);

// PostgreSQL-Fehler, bei denen die Anfrage selbst nicht passt: Daten (22),
// Regeln der Tabelle (23), Rechte und Syntax (42). Alles andere (Verbindung,
// Überlast, Neustart) ist ein Ausfall: Die App soll es später noch einmal
// versuchen und darf die Ausgabe nicht verwerfen.
export function istAblehnung(fehler) {
  return fehler instanceof Ablehnung || /^(22|23|42)[0-9A-Z]{3}$/.test(String(fehler?.code || ""));
}

function spaltenListe(def, angabe, tabelle) {
  if (angabe === undefined || angabe === null) return null;
  if (angabe === "*") {
    if (!def.aktionen.includes("select")) throw verboten(`${tabelle} lässt sich nicht lesen.`);
    return def.spalten;
  }
  const namen = String(angabe).split(",").map((s) => s.trim()).filter(Boolean);
  if (!namen.length) throw ungueltig("Keine Spalten angegeben.");
  for (const n of namen) {
    if (!def.spalten.includes(n)) throw verboten(`Spalte „${n}“ gibt es in ${tabelle} nicht.`);
  }
  return namen;
}

function filterSql(def, filter, werte, tabelle) {
  if (!Array.isArray(filter)) throw ungueltig("Filter fehlt.");
  const teile = [];
  for (const eintrag of filter) {
    if (!Array.isArray(eintrag) || eintrag.length !== 3) throw ungueltig("Filter hat die falsche Form.");
    const [art, spalte, wert] = eintrag;
    const typ = Object.hasOwn(def.schluessel, spalte) ? def.schluessel[spalte] : null;
    if (!typ) throw verboten(`In ${tabelle} lässt sich nicht nach „${spalte}“ filtern.`);
    if (art === "eq") {
      if (wert === null || typeof wert === "object") throw ungueltig("Filterwert fehlt.");
      werte.push(String(wert));
      teile.push(`${spalte} = $${werte.length}::${typ}`);
    } else if (art === "in") {
      if (!Array.isArray(wert) || wert.length > MAX_FILTERWERTE) throw ungueltig("Filterliste fehlt oder ist zu lang.");
      werte.push(wert.map(String));
      teile.push(`${spalte} = any($${werte.length}::${typ}[])`);
    } else {
      throw ungueltig(`Filter „${art}“ gibt es nicht.`);
    }
  }
  return teile;
}

function zeilen(def, werte, tabelle) {
  const liste = Array.isArray(werte) ? werte : [werte];
  if (!liste.length || liste.length > MAX_ZEILEN) throw ungueltig("Keine oder zu viele Zeilen.");
  let namen = null;
  for (const z of liste) {
    if (!z || typeof z !== "object" || Array.isArray(z)) throw ungueltig("Zeile hat die falsche Form.");
    const eigene = Object.keys(z).sort();
    if (!eigene.length) throw ungueltig("Zeile ohne Werte.");
    for (const n of eigene) {
      if (!def.spalten.includes(n)) throw verboten(`Spalte „${n}“ gibt es in ${tabelle} nicht.`);
    }
    if (namen && namen.join() !== eigene.join()) throw ungueltig("Alle Zeilen brauchen dieselben Spalten.");
    namen = eigene;
  }
  return { liste, namen };
}

// Baut aus einer Anfrage das SQL. Wirft Ablehnung, wenn sie nicht erlaubt ist.
export function baueAbfrage(anfrage, { kontoId, kontoStand = null } = {}) {
  const tabelle = String(anfrage?.tabelle || "");
  const def = Object.hasOwn(TABELLEN, tabelle) ? TABELLEN[tabelle] : null;
  if (!def) throw verboten(`Tabelle „${tabelle}“ gibt es nicht.`);
  const aktion = String(anfrage.aktion || "");
  if (!def.aktionen.includes(aktion)) throw verboten(`${aktion || "Aktion"} ist für ${tabelle} nicht erlaubt.`);

  const ziel = `public.${tabelle}`;
  const werte = [];
  const zurueck = spaltenListe(def, anfrage.spalten, tabelle);
  if (zurueck && zurueck.length && !def.aktionen.includes("select")) throw verboten(`${tabelle} lässt sich nicht lesen.`);
  const alsJson = (kern) =>
    zurueck && zurueck.length
      ? `with z as (${kern} returning ${zurueck.join(", ")}) select coalesce(json_agg(z), '[]'::json) as daten from z`
      : kern;

  if (aktion === "select") {
    const felder = zurueck && zurueck.length ? zurueck : def.spalten;
    const wo = filterSql(def, anfrage.filter ?? [], werte, tabelle);
    let sortierung = "";
    if (anfrage.sortierung) {
      const spalte = String(anfrage.sortierung.spalte || "");
      if (!def.spalten.includes(spalte)) throw verboten(`Nach „${spalte}“ lässt sich ${tabelle} nicht sortieren.`);
      sortierung = ` order by ${spalte} ${anfrage.sortierung.aufsteigend === false ? "desc" : "asc"}`;
    }
    return {
      text: `select coalesce(json_agg(z), '[]'::json) as daten from (select ${felder.join(", ")} from ${ziel}${wo.length ? ` where ${wo.join(" and ")}` : ""}${sortierung}) z`,
      werte,
      aendert: [],
    };
  }

  if (aktion === "insert" || aktion === "upsert") {
    const { liste, namen } = zeilen(def, anfrage.werte, tabelle);
    werte.push(JSON.stringify(liste));
    const felder = [...namen];
    let quelle = `select ${namen.join(", ")} from jsonb_populate_recordset(null::${ziel}, $1::jsonb)`;
    if (def.mitKonto) {
      if (!kontoId) throw verboten("Ohne Konto geht das nicht.");
      werte.push(kontoId, kontoStand);
      felder.push("konto_id", "konto_stand");
      quelle = `select ${namen.join(", ")}, $2::uuid, $3::text from jsonb_populate_recordset(null::${ziel}, $1::jsonb)`;
    }
    let konflikt = "";
    if (aktion === "upsert") {
      const schluessel = Object.keys(def.schluessel);
      if (!schluessel.every((s) => namen.includes(s))) throw ungueltig("Der Schlüssel der Zeile fehlt.");
      const rest = felder.filter((f) => !schluessel.includes(f));
      konflikt = ` on conflict (${schluessel.join(", ")}) do ${rest.length ? `update set ${rest.map((f) => `${f} = excluded.${f}`).join(", ")}` : "nothing"}`;
    }
    return { text: alsJson(`insert into ${ziel} (${felder.join(", ")}) ${quelle}${konflikt}`), werte, aendert: [tabelle] };
  }

  if (aktion === "update") {
    const { liste, namen } = zeilen(def, anfrage.werte, tabelle);
    if (liste.length !== 1) throw ungueltig("Ändern geht nur mit einer Zeile.");
    if (namen.some((n) => Object.hasOwn(def.schluessel, n))) throw verboten("Der Schlüssel einer Zeile lässt sich nicht ändern.");
    werte.push(JSON.stringify(liste[0]));
    const wo = filterSql(def, anfrage.filter, werte, tabelle);
    if (!wo.length) throw ungueltig("Ändern braucht einen Filter.");
    return {
      text: alsJson(`update ${ziel} set (${namen.join(", ")}) = (select ${namen.join(", ")} from jsonb_populate_record(null::${ziel}, $1::jsonb)) where ${wo.join(" and ")}`),
      werte,
      aendert: [tabelle],
    };
  }

  // delete
  const wo = filterSql(def, anfrage.filter, werte, tabelle);
  if (!wo.length) throw ungueltig("Löschen braucht einen Filter.");
  if (def.loeschbar) wo.push(def.loeschbar);
  return {
    text: alsJson(`delete from ${ziel} where ${wo.join(" and ")}`),
    werte,
    aendert: [tabelle, ...(def.loeschenBetrifft || [])],
  };
}

// Führt eine Anfrage aus. Ergebnis: { daten, aendert }. daten ist null, wenn
// die Anfrage nichts zurückhaben wollte.
export async function fuehreAus(db, anfrage, kontext) {
  const abfrage = baueAbfrage(anfrage, kontext);
  const ergebnis = await db.query(abfrage.text, abfrage.werte);
  const hatDaten = ergebnis.rows.length > 0 && Object.hasOwn(ergebnis.rows[0], "daten");
  const geaendert = abfrage.aendert.length && (hatDaten ? ergebnis.rows[0].daten.length > 0 : ergebnis.rowCount > 0);
  return { daten: hatDaten ? ergebnis.rows[0].daten : null, aendert: geaendert ? abfrage.aendert : [] };
}
