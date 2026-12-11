// Tests der Datenübernahme gegen ein Double von Supabase (REST und Storage)
// und eine echte Zieldatenbank.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { erstelleDateien, pfadTeile } from "./dateien.mjs";
import { neueDatenbank, uuid } from "./pruefhilfe.mjs";
import { uebernehmen } from "./uebernahme.mjs";

const SCHLUESSEL = "anon-test-schluessel";

function erstelleSupabaseDouble(tabellen, objekte) {
  const server = createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://double");
    if (anfrage.method !== "GET") return antwort.writeHead(405).end();
    if (anfrage.headers.apikey !== SCHLUESSEL || anfrage.headers.authorization !== `Bearer ${SCHLUESSEL}`) {
      return antwort.writeHead(401).end();
    }
    const rest = /^\/rest\/v1\/([a-z_]+)$/.exec(adresse.pathname);
    if (rest) {
      const zeilen = tabellen[rest[1]];
      if (!zeilen) return antwort.writeHead(404).end();
      const ab = Number(adresse.searchParams.get("offset") || 0);
      const limit = Number(adresse.searchParams.get("limit") || 1000);
      antwort.writeHead(200, { "Content-Type": "application/json" });
      return antwort.end(JSON.stringify(zeilen.slice(ab, ab + limit)));
    }
    const objekt = /^\/storage\/v1\/object\/([a-z]+)\/(.+)$/.exec(adresse.pathname);
    if (objekt) {
      const inhalt = objekte[`${objekt[1]}/${decodeURIComponent(objekt[2])}`];
      if (inhalt === undefined) return antwort.writeHead(404).end();
      antwort.writeHead(200, { "Content-Type": "application/octet-stream" });
      return antwort.end(inhalt);
    }
    antwort.writeHead(404).end();
  });
  return new Promise((fertig) => server.listen(0, "127.0.0.1", () => fertig({
    url: `http://127.0.0.1:${server.address().port}`,
    schliessen: () => new Promise((f) => server.close(f)),
  })));
}

describe("Übernahme aus Supabase", () => {
  let basis, db, ordner, dateien, double, tabellen, objekte, zeilen;
  const beleg = { ausgabe: uuid(), datei: `${uuid()}.jpg` };
  const dok = uuid();
  const lauf = (mehr = {}) => {
    zeilen = [];
    return uebernehmen({ db, dateien, url: double.url, schluessel: SCHLUESSEL, aus: (z) => zeilen.push(z), ...mehr });
  };

  before(async () => {
    basis = await neueDatenbank();
    db = basis.db;
    ordner = await mkdtemp(join(tmpdir(), "uebernahme-test-"));
    dateien = erstelleDateien({ wurzel: join(ordner, "dateien") });
    await dateien.vorbereiten();
    const vertrag = uuid();
    tabellen = {
      settings: [{ id: 1, person1_name: "Eins", person2_name: "Zwei" }],
      expenses: [
        { id: beleg.ausgabe, description: "Einkauf", amount: 12.5, category_id: "aldi", paid_by: "person1", split_ratio: 0.5,
          date: "2026-11-30", receipt_path: `${beleg.ausgabe}/${beleg.datei}`, notes: null, created_at: "2026-11-30T18:00:00.123+00:00" },
        ...Array.from({ length: 1200 }, (_, i) => ({
          id: uuid(), description: `Ausgabe ${i}`, amount: i / 100, category_id: "rewe", paid_by: "person2", split_ratio: 0.5,
          date: "2026-10-01", receipt_path: null, notes: "n", created_at: "2026-10-01T08:00:00+00:00",
        })),
      ],
      kassensturz: [{ id: uuid(), created_at: "2026-11-01T00:00:00+00:00" }],
      shopping_items: [{ id: uuid(), text: "Milch", checked: true, created_at: "2026-12-01T00:00:00+00:00" }],
      fixkosten: [
        { key: "miete", person1_amount: 500, person2_amount: 450.5 }, { key: "gez", person1_amount: 9.18, person2_amount: 9.18 },
        { key: "strom", person1_amount: 0, person2_amount: 0 }, { key: "internet", person1_amount: 0, person2_amount: 0 },
      ],
      vertraege: [
        { key: "strom", anbieter: "Stadtwerke", vertragsbeginn: "2025-01-01", gekuendigt: false, unbegrenzt: true, bezeichnung: "", notizen: "",
          created_at: "2025-01-01T00:00:00+00:00", vertragsart: "allgemein", preis_monat: 60, farbe: null, spalte_aus_dem_dashboard: "x" },
        { key: "internet", anbieter: "", gekuendigt: false, unbegrenzt: false, bezeichnung: "", notizen: "", created_at: "2025-01-01T00:00:00+00:00", vertragsart: "allgemein" },
        { key: vertrag, anbieter: "Funk AG", gekuendigt: true, unbegrenzt: false, bezeichnung: "Handy", notizen: "", created_at: "2026-02-01T00:00:00+00:00", vertragsart: "allgemein", laufzeit_monate: 24 },
      ],
      visited_countries: [{ country_code: "276" }, { country_code: "x-kosovo" }],
      calendar_events: [{ id: uuid(), title: "Zahnarzt", date: "2026-12-20", date_end: null, time_start: "18:00:00", time_end: null, person: "person1",
        notes: null, created_at: "2026-12-01T00:00:00+00:00", reminder_minutes: 30, reminder_at: null }],
      documents: [{ id: dok, name: "Wasserzählerstand.pdf", location: "stuttgart", category: "zaehlerstaende", mime_type: "application/pdf",
        size_bytes: 9, storage_path: `${dok}/Wasserzaehlerstand.pdf`, created_at: "2026-12-01T00:00:00+00:00", vertrag_key: vertrag }],
    };
    objekte = {
      [`receipts/${beleg.ausgabe}/${beleg.datei}`]: Buffer.from("jpeg-daten"),
      [`documents/${dok}/Wasserzaehlerstand.pdf`]: Buffer.from("%PDF-1234"),
    };
    double = await erstelleSupabaseDouble(tabellen, objekte);
  });
  after(async () => {
    await double.schliessen();
    await rm(ordner, { recursive: true, force: true });
    await basis.aufraeumen();
  });

  test("--nur-pruefen schreibt nichts", async () => {
    const bericht = await lauf({ nurPruefen: true });
    assert.equal(bericht.ok, false);
    assert.equal((await db.query("select count(*)::int as n from public.expenses")).rows[0].n, 0);
    assert.equal(await dateien.groesse(pfadTeile("documents", `${dok}/Wasserzaehlerstand.pdf`)), null);
  });

  test("leere Datenbank: alle Zeilen und Dateien kommen an, auch über mehrere Seiten", async () => {
    const bericht = await lauf();
    assert.equal(bericht.ok, true, zeilen.join("\n"));
    assert.deepEqual(bericht.tabellen.expenses, { quelle: 1201, ziel: 1201 });
    assert.deepEqual(bericht.dateien, { vorhanden: 0, geholt: 2, fehler: [] });
    const e = (await db.query("select amount::float8 as amount, date::text as date, created_at, receipt_path from public.expenses where id = $1", [beleg.ausgabe])).rows[0];
    assert.equal(e.amount, 12.5);
    assert.equal(e.date, "2026-11-30");
    assert.equal(e.created_at.toISOString(), "2026-11-30T18:00:00.123Z");
    const namen = (await db.query("select person1_name from public.settings")).rows;
    assert.deepEqual(namen, [{ person1_name: "Eins" }]);
    const strom = (await db.query("select anbieter, unbegrenzt, preis_monat::float8 as preis from public.vertraege where key = 'strom'")).rows[0];
    assert.deepEqual(strom, { anbieter: "Stadtwerke", unbegrenzt: true, preis: 60 });
    assert.equal(await dateien.groesse(pfadTeile("receipts", `${beleg.ausgabe}/${beleg.datei}`)), 10);
    assert.equal(await dateien.groesse(pfadTeile("documents", `${dok}/Wasserzaehlerstand.pdf`)), 9);
    assert.ok(bericht.hinweise.some((h) => h.includes("spalte_aus_dem_dashboard")), "fremde Spalten werden genannt");
  });

  test("ein zweiter Lauf überschreibt nur mit --ersetzen; Konten bleiben", async () => {
    await db.query("insert into public.konten (name, person, passwort_hash) values ('rene', 'person1', 'scrypt:x:y')");
    await assert.rejects(lauf(), /enthält schon Daten/);
    await db.query("insert into public.shopping_items (text) values ('nur auf dem neuen Server')");
    tabellen.shopping_items.push({ id: uuid(), text: "Brot", checked: false, created_at: "2026-12-02T00:00:00+00:00" });
    const bericht = await lauf({ ersetzen: true });
    assert.equal(bericht.ok, true, zeilen.join("\n"));
    const artikel = (await db.query("select text from public.shopping_items order by created_at")).rows.map((z) => z.text);
    assert.deepEqual(artikel, ["Milch", "Brot"], "der Stand von Supabase gilt");
    assert.deepEqual(bericht.dateien, { vorhanden: 2, geholt: 0, fehler: [] });
    assert.equal((await db.query("select count(*)::int as n from public.konten")).rows[0].n, 1);
  });

  test("fehlende Dateien, falsche Größen und fremde Pfade stehen im Bericht", async () => {
    const fehlt = uuid();
    tabellen.documents.push(
      { id: fehlt, name: "fehlt.pdf", location: "stuttgart", category: "sonstiges", mime_type: "application/pdf", size_bytes: 5,
        storage_path: `${fehlt}/fehlt.pdf`, created_at: "2026-12-01T00:00:00+00:00", vertrag_key: null },
      { id: uuid(), name: "alt.pdf", location: "stuttgart", category: "sonstiges", mime_type: "application/pdf", size_bytes: 5,
        storage_path: "alter ordner/ä.pdf", created_at: "2026-12-01T00:00:00+00:00", vertrag_key: null },
    );
    tabellen.documents[0].size_bytes = 99;
    const bericht = await lauf({ ersetzen: true });
    assert.equal(bericht.ok, false);
    assert.equal(bericht.dateien.fehler.length, 3);
    assert.ok(bericht.dateien.fehler.some((f) => f.includes("fehlt.pdf") && f.includes("404")));
    assert.ok(bericht.dateien.fehler.some((f) => f.includes("alter ordner")));
    assert.ok(bericht.dateien.fehler.some((f) => f.includes("9 Bytes") && f.includes("99")));
    assert.equal(bericht.tabellen.documents.ziel, 3, "die Zeilen kommen trotzdem an");
  });

  test("falscher Schlüssel: Abbruch, bevor etwas geändert wird", async () => {
    const vorher = (await db.query("select count(*)::int as n from public.expenses")).rows[0].n;
    await assert.rejects(lauf({ schluessel: "falsch", ersetzen: true }), /antwortet mit 401/);
    assert.equal((await db.query("select count(*)::int as n from public.expenses")).rows[0].n, vorher);
    await assert.rejects(lauf({ url: "" }), /fehlen/);
  });
});
