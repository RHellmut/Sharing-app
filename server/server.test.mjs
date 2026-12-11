// Tests des Servers über HTTP, gegen eine echte PostgreSQL (pruefhilfe.mjs).
//   cd server && npm test

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { readdir, readlink } from "node:fs/promises";

import { PASSWORT, SCHLUESSEL, geraet, neueDatenbank, starteServer, uuid } from "./pruefhilfe.mjs";
import { erstelleBremse } from "./anmeldung.mjs";
import { schemaAnwenden } from "./datenbank.mjs";
import { gueltigeAbos } from "./push.mjs";

const AUSGABE = (mehr = {}) => ({
  id: uuid(), description: "Wocheneinkauf", amount: 42.5, category_id: "aldi", paid_by: "person1",
  split_ratio: 0.5, date: "2026-12-11", notes: null, created_at: new Date().toISOString(), ...mehr,
});

describe("Anmeldung", () => {
  let s, uhr;
  before(async () => {
    uhr = { jetzt: Date.now() };
    s = await starteServer({ jetzt: () => uhr.jetzt });
    await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
    await s.konten.anlegen({ name: "lisa", person: "person2", passwort: PASSWORT + "-lisa" });
  });
  after(() => s.schliessen());

  test("ohne Anmeldung gibt es keine Daten, keine Dateien, keinen Live-Abgleich", async () => {
    const g = geraet(s.basis);
    for (const [pfad, methode] of [["/api/sitzung", "GET"], ["/api/db", "POST"], ["/api/ereignisse", "GET"],
      ["/api/dateien/receipts/" + uuid() + "/a.pdf", "GET"], ["/api/konto/passwort", "POST"], ["/api/gibt-es-nicht", "GET"]]) {
      const a = await g.ruf(pfad, { methode, json: methode === "POST" ? {} : undefined });
      assert.equal(a.status, 401, pfad);
      assert.equal(a.headers.get("x-anmeldung"), "noetig");
    }
  });

  test("falsches Passwort und unbekannter Name: gleiche Antwort, kein Cookie", async () => {
    const g = geraet(s.basis);
    const a = await g.anmelden("rene", "falsches-passwort-123");
    const b = await g.anmelden("niemand", PASSWORT);
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.deepEqual(await a.json(), await b.json());
    assert.equal(g.cookie(), "");
  });

  test("richtige Anmeldung: Cookie nur für den Server, Sitzung nennt Konto und Person", async () => {
    const g = geraet(s.basis);
    const a = await g.anmelden("  René ".replace("é", "e"), PASSWORT);
    assert.equal(a.status, 200);
    const gesetzt = a.headers.get("set-cookie");
    assert.match(gesetzt, /^__Host-sitzung=/);
    for (const merkmal of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(gesetzt.includes(merkmal), merkmal);
    const sitzung = await (await g.ruf("/api/sitzung")).json();
    assert.deepEqual(sitzung.konto, { name: "rene", person: "person1" });
    assert.equal(sitzung.push.schluessel, "oeffentlicher-test-schluessel");
    assert.ok(!JSON.stringify(sitzung).includes("scrypt"), "kein Hash in der Antwort");
  });

  test("ein verändertes Cookie gilt nicht, auch nicht für ein anderes Konto", async () => {
    const rene = geraet(s.basis);
    await rene.anmelden("rene");
    const lisa = await s.konten.nachName("lisa");
    const [, wert] = rene.cookie().split("=");
    const [, ablauf, mac] = wert.split(".");
    const g = geraet(s.basis);
    g.setzeCookie(`__Host-sitzung=${lisa.id}.${ablauf}.${mac}`);
    assert.equal((await g.ruf("/api/sitzung")).status, 401);
    // Das erste Zeichen des HMAC tauschen: Es trägt sechs volle Bit, die
    // Bytes ändern sich also immer. (Am letzten Zeichen zählen nur vier Bit;
    // ein Tausch dort kann dieselben Bytes ergeben, dann gilt das Cookie.)
    const anders = (mac[0] === "A" ? "B" : "A") + mac.slice(1);
    g.setzeCookie(`__Host-sitzung=${wert.split(".")[0]}.${ablauf}.${anders}`);
    assert.equal((await g.ruf("/api/sitzung")).status, 401);
    g.setzeCookie(`__Host-sitzung=${wert.split(".")[0]}.${Number(ablauf) + 1000}.${mac}`);
    assert.equal((await g.ruf("/api/sitzung")).status, 401);
  });

  test("die Sitzung läuft nach 120 Tagen ab und wird nach der Hälfte erneuert", async () => {
    const g = geraet(s.basis);
    await g.anmelden("rene");
    const start = g.cookie();
    uhr.jetzt += 10 * 24 * 3600 * 1000;
    assert.equal((await g.ruf("/api/sitzung")).headers.get("set-cookie"), null);
    uhr.jetzt += 55 * 24 * 3600 * 1000;
    const a = await g.ruf("/api/sitzung");
    assert.equal(a.status, 200);
    assert.notEqual(g.cookie(), start, "frisches Cookie nach der halben Laufzeit");
    g.setzeCookie(start);
    uhr.jetzt += 54 * 24 * 3600 * 1000;
    assert.equal((await g.ruf("/api/sitzung")).status, 200, "das alte Cookie gilt bis zum 120. Tag");
    g.setzeCookie(start);
    uhr.jetzt += 2 * 24 * 3600 * 1000;
    assert.equal((await g.ruf("/api/sitzung")).status, 401, "das alte Cookie ist nach 121 Tagen abgelaufen");
  });

  test("ein gesperrtes Konto ist sofort abgemeldet und kann sich nicht anmelden", async () => {
    await s.konten.anlegen({ name: "gast", person: "person2", passwort: PASSWORT });
    const g = geraet(s.basis);
    await g.anmelden("gast");
    assert.equal((await g.ruf("/api/sitzung")).status, 200);
    const konto = await s.konten.nachName("gast");
    await s.konten.sperren(konto.id, true);
    assert.equal((await g.ruf("/api/sitzung")).status, 401);
    assert.equal((await geraet(s.basis).anmelden("gast")).status, 401);
    await s.konten.sperren(konto.id, false);
    assert.equal((await g.ruf("/api/sitzung")).status, 401, "das alte Cookie gilt auch nach dem Entsperren nicht mehr");
    assert.equal((await g.anmelden("gast")).status, 200, "neu anmelden geht wieder");
    assert.equal((await g.ruf("/api/sitzung")).status, 200);
  });

  test("Push-Abos hängen an der Anmeldung: Passwort ändern und Sperren beenden die der abgemeldeten Geräte", async () => {
    await s.konten.anlegen({ name: "pushtest", person: "person1", passwort: PASSWORT });
    const konto = await s.konten.nachName("pushtest");
    const gueltig = async () => (await gueltigeAbos(s.db, s.konten)).filter((a) => a.konto_id === konto.id).map((a) => a.endpoint).sort();
    const eins = geraet(s.basis);
    const zwei = geraet(s.basis);
    await eins.anmelden("pushtest");
    await zwei.anmelden("pushtest");
    const abo = (endpoint) => ({ tabelle: "push_subscriptions", aktion: "upsert", werte: { endpoint, p256dh: "p", auth: "a" } });
    await eins.db(abo("https://push.example/eins"));
    await zwei.db(abo("https://push.example/zwei"));
    assert.deepEqual(await gueltig(), ["https://push.example/eins", "https://push.example/zwei"]);

    const neu = PASSWORT + "-neu";
    const gut = await eins.ruf("/api/konto/passwort", { methode: "POST", json: { alt: PASSWORT, neu, abo: "https://push.example/eins" } });
    assert.equal(gut.status, 200);
    assert.deepEqual(await gueltig(), ["https://push.example/eins"], "nur das Abo des Geräts bleibt, das geändert hat");

    // Neues Passwort von der Befehlszeile (oder aus einer anderen App): Alle Geräte sind abgemeldet
    await s.konten.passwortSetzen(konto.id, PASSWORT + "-drei");
    assert.deepEqual(await gueltig(), [], "nach einem Passwort von außen gilt kein Abo mehr");
    assert.equal((await s.db.query("select 1 from public.push_subscriptions where konto_id = $1", [konto.id])).rowCount, 0, "verfallene Abos werden gelöscht");

    await eins.anmelden("pushtest", PASSWORT + "-drei");
    await eins.db(abo("https://push.example/eins"));
    assert.deepEqual(await gueltig(), ["https://push.example/eins"]);
    await s.konten.sperren(konto.id, true);
    assert.deepEqual(await gueltig(), [], "ein gesperrtes Konto bekommt nichts");
    await s.konten.sperren(konto.id, false);
    assert.deepEqual(await gueltig(), [], "auch nach dem Entsperren nicht: Die Geräte müssen sich neu anmelden");
  });

  test("Passwort ändern: altes Passwort nötig, andere Geräte abgemeldet, dieses bleibt", async () => {
    const eins = geraet(s.basis);
    const zwei = geraet(s.basis);
    await eins.anmelden("lisa", PASSWORT + "-lisa");
    await zwei.anmelden("lisa", PASSWORT + "-lisa");
    const neu = "ganz-neues-passwort-456";
    const falsch = await eins.ruf("/api/konto/passwort", { methode: "POST", json: { alt: "stimmt-nicht-123456", neu } });
    assert.equal(falsch.status, 403);
    const kurz = await eins.ruf("/api/konto/passwort", { methode: "POST", json: { alt: PASSWORT + "-lisa", neu: "zu-kurz" } });
    assert.equal(kurz.status, 400);
    const gut = await eins.ruf("/api/konto/passwort", { methode: "POST", json: { alt: PASSWORT + "-lisa", neu } });
    assert.equal(gut.status, 200);
    assert.equal((await eins.ruf("/api/sitzung")).status, 200, "dieses Gerät bleibt angemeldet");
    assert.equal((await zwei.ruf("/api/sitzung")).status, 401, "das andere Gerät ist abgemeldet");
    assert.equal((await geraet(s.basis).anmelden("lisa", PASSWORT + "-lisa")).status, 401);
    assert.equal((await geraet(s.basis).anmelden("lisa", neu)).status, 200);
  });

  test("abmelden löscht das Cookie", async () => {
    const g = geraet(s.basis);
    await g.anmelden("rene");
    const a = await g.ruf("/api/abmelden", { methode: "POST" });
    assert.equal(a.status, 204);
    assert.equal(g.cookie(), "");
  });

  test("schreibende Anfragen von fremden Seiten werden abgelehnt", async () => {
    const g = geraet(s.basis);
    await g.anmelden("rene");
    const fremd = await g.ruf("/api/db", { methode: "POST", json: { tabelle: "expenses", aktion: "select" }, kopf: { Origin: "https://boese.example" } });
    assert.equal(fremd.status, 403);
    const kennung = await g.ruf("/api/db", { methode: "POST", json: { tabelle: "expenses", aktion: "select" }, kopf: { "Sec-Fetch-Site": "cross-site" } });
    assert.equal(kennung.status, 403);
    const nichts = await g.ruf("/api/db", { methode: "POST", json: { tabelle: "expenses", aktion: "select" }, kopf: { Origin: "null" } });
    assert.equal(nichts.status, 403);
    const eigen = await g.ruf("/api/db", { methode: "POST", json: { tabelle: "expenses", aktion: "select" } });
    assert.equal(eigen.status, 200);
  });
});

describe("Bremse und Einstellungen", () => {
  test("nach 5 Fehlversuchen ist das Konto für 15 Minuten gesperrt, auch mit richtigem Passwort", async () => {
    const uhr = { jetzt: Date.now() };
    const s = await starteServer({ jetzt: () => uhr.jetzt, bremse: erstelleBremse({ jetzt: () => uhr.jetzt }) });
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      await s.konten.anlegen({ name: "lisa", person: "person2", passwort: PASSWORT });
      for (let i = 0; i < 5; i++) {
        const a = await geraet(s.basis).anmelden("rene", "falsch-falsch-" + i, );
        assert.equal(a.status, 401);
      }
      const gesperrt = await geraet(s.basis).ruf("/api/anmelden", {
        methode: "POST", json: { name: "rene", passwort: PASSWORT }, kopf: { "X-Forwarded-For": "203.0.113.9" },
      });
      assert.equal(gesperrt.status, 429, "auch von einer anderen Adresse: das Konto ist gebremst");
      assert.ok(Number(gesperrt.headers.get("retry-after")) > 0);
      const andere = await geraet(s.basis).ruf("/api/anmelden", {
        methode: "POST", json: { name: "lisa", passwort: PASSWORT }, kopf: { "X-Forwarded-For": "203.0.113.9" },
      });
      assert.equal(andere.status, 200, "ein anderes Konto von einer anderen Adresse geht weiter");
      uhr.jetzt += 16 * 60 * 1000;
      assert.equal((await geraet(s.basis).anmelden("rene")).status, 200);
    } finally {
      await s.schliessen();
    }
  });

  test("viele gleichzeitige Fehlversuche kommen nicht über die Grenze", async () => {
    const s = await starteServer();
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      let geprueft = 0;
      const echt = s.konten.pruefen.bind(s.konten);
      s.konten.pruefen = (...args) => { geprueft += 1; return echt(...args); };
      const antworten = await Promise.all(Array.from({ length: 40 }, (_, i) =>
        geraet(s.basis).ruf("/api/anmelden", {
          methode: "POST", json: { name: "rene", passwort: "falsch-falsch-" + i }, kopf: { "X-Forwarded-For": `203.0.113.${i}` },
        })));
      assert.equal(geprueft, 5, "nur 5 Passwörter wurden überhaupt geprüft");
      assert.equal(antworten.filter((a) => a.status === 401).length, 5);
      assert.equal(antworten.filter((a) => a.status === 429).length, 35);
    } finally {
      await s.schliessen();
    }
  });

  test("eine richtige Anmeldung zählt nicht als Fehlversuch", async () => {
    const s = await starteServer();
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      for (let i = 0; i < 40; i++) assert.equal((await geraet(s.basis).anmelden("rene")).status, 200, `Anmeldung ${i + 1}`);
    } finally {
      await s.schliessen();
    }
  });

  test("ohne gültigen Schlüssel antwortet die API mit 503 und /gesundheit meldet es", async () => {
    const s = await starteServer({ einst: { schluessel: "zu-kurz" } });
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      assert.equal((await geraet(s.basis).anmelden("rene")).status, 503);
      assert.equal((await fetch(s.basis + "/api/sitzung")).status, 503);
      const g = await fetch(s.basis + "/gesundheit");
      assert.equal(g.status, 503);
      assert.equal((await fetch(s.basis + "/")).status, 200, "die App-Dateien enthalten keine Daten");
    } finally {
      await s.schliessen();
    }
  });

  test("ein Cookie mit anderem Schlüssel gilt nicht", async () => {
    const s = await starteServer();
    const t = await starteServer({ einst: { schluessel: SCHLUESSEL.replace("0000", "1111") }, db: s.db });
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      const g = geraet(s.basis);
      await g.anmelden("rene");
      const fremd = geraet(t.basis);
      fremd.setzeCookie(g.cookie());
      assert.equal((await fremd.ruf("/api/sitzung")).status, 401);
    } finally {
      await t.schliessen();
      await s.schliessen();
    }
  });
});

describe("Schema", () => {
  test("eine Datenbank aus der ersten Fassung kommt auf den heutigen Stand, wiederholbar", async () => {
    const basis = await neueDatenbank();
    try {
      // So sah die Tabelle aus, als die Konten noch bei den Daten der App lagen.
      await basis.db.query(`
        drop table public.push_subscriptions;
        create table public.push_subscriptions (
          endpoint   text        primary key,
          p256dh     text        not null,
          auth       text        not null,
          konto_id   uuid        references public.konten(id) on delete cascade,
          created_at timestamptz not null default now()
        );`);
      await schemaAnwenden(basis.db);
      await schemaAnwenden(basis.db);
      const spalten = await basis.db.query(
        "select column_name from information_schema.columns where table_name = 'push_subscriptions' order by 1");
      assert.deepEqual(spalten.rows.map((z) => z.column_name), ["auth", "created_at", "endpoint", "konto_id", "konto_stand", "p256dh"]);
      // Kein Fremdschlüssel mehr: Die Konten können in einer anderen Datenbank liegen.
      await basis.db.query("insert into public.push_subscriptions (endpoint, p256dh, auth, konto_id) values ('https://push.example/x', 'p', 'a', $1)", [uuid()]);
    } finally {
      await basis.aufraeumen();
    }
  });
});

describe("Kontenliste in einer eigenen Datenbank (mit anderen Apps geteilt)", () => {
  test("zwei Apps, eine Kontenliste: gleiches Konto, Sperren und neues Passwort wirken in beiden", async () => {
    const liste = await neueDatenbank();
    const a = await starteServer({ kontenDb: liste.db });
    const b = await starteServer({ kontenDb: liste.db, einst: { schluessel: SCHLUESSEL.replace("0000", "2222") } });
    try {
      const konto = await a.konten.anlegen({ name: "lisa", person: "person2", passwort: PASSWORT });
      assert.equal((await a.db.query("select count(*)::int as n from public.konten")).rows[0].n, 0, "die Datenbank der App selbst führt keine Konten");
      const beiA = geraet(a.basis);
      const beiB = geraet(b.basis);
      assert.equal((await beiA.anmelden("lisa")).status, 200);
      assert.equal((await beiB.anmelden("lisa")).status, 200, "dasselbe Passwort gilt in der zweiten App");
      beiB.setzeCookie(beiA.cookie());
      assert.equal((await beiB.ruf("/api/sitzung")).status, 401, "das Cookie der einen App gilt in der anderen nicht");
      assert.equal((await beiB.anmelden("lisa")).status, 200);

      // Push-Abo in App A, obwohl das Konto in einer anderen Datenbank liegt
      const abo = await beiA.db({ tabelle: "push_subscriptions", aktion: "upsert", werte: { endpoint: "https://push.example/a", p256dh: "p", auth: "a" } });
      assert.equal(abo.status, 200);
      assert.equal((await gueltigeAbos(a.db, a.konten)).length, 1);

      // Passwort in App B ändern: App A ist abgemeldet, ihr Abo verfällt
      const neu = PASSWORT + "-neu";
      assert.equal((await beiB.ruf("/api/konto/passwort", { methode: "POST", json: { alt: PASSWORT, neu } })).status, 200);
      assert.equal((await beiB.ruf("/api/sitzung")).status, 200);
      assert.equal((await beiA.ruf("/api/sitzung")).status, 401);
      assert.equal((await gueltigeAbos(a.db, a.konten)).length, 0);
      assert.equal((await beiA.anmelden("lisa", neu)).status, 200);

      // Sperren wirkt in beiden
      await b.konten.sperren(konto.id, true);
      assert.equal((await beiA.ruf("/api/sitzung")).status, 401);
      assert.equal((await beiB.ruf("/api/sitzung")).status, 401);
    } finally {
      await a.schliessen();
      await b.schliessen();
      await liste.aufraeumen();
    }
  });

  test("fällt die Kontenliste aus, meldet /gesundheit das und niemand wird abgemeldet", async () => {
    const liste = await neueDatenbank();
    const a = await starteServer({ kontenDb: liste.db });
    try {
      await a.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      const g = geraet(a.basis);
      await g.anmelden("rene");
      const echt = liste.db.query.bind(liste.db);
      liste.db.query = async () => { throw Object.assign(new Error("Neustart"), { code: "57P01" }); };
      assert.equal((await fetch(a.basis + "/gesundheit")).status, 503);
      const antwort = await g.ruf("/api/sitzung");
      assert.equal(antwort.status, 503, "Ausfall, keine Abmeldung");
      assert.notEqual(g.cookie(), "");
      liste.db.query = echt;
      assert.equal((await g.ruf("/api/sitzung")).status, 200);
    } finally {
      await a.schliessen();
      await liste.aufraeumen();
    }
  });
});

describe("Tabellen", () => {
  let s, g;
  before(async () => {
    s = await starteServer();
    await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
    g = geraet(s.basis);
    await g.anmelden("rene");
  });
  after(() => s.schliessen());

  test("Ausgabe anlegen und lesen: Zahlen, Datum und Zeitstempel wie bei Supabase", async () => {
    const e = AUSGABE({ created_at: "2026-12-11T10:15:30.123Z" });
    const neu = await g.db({ tabelle: "expenses", aktion: "insert", werte: e });
    assert.equal(neu.status, 200);
    assert.equal(neu.daten, null, "ohne Angabe von Spalten kommt nichts zurück");
    const gelesen = await g.db({ tabelle: "expenses", aktion: "select", spalten: "*", filter: [["eq", "id", e.id]] });
    assert.equal(gelesen.daten.length, 1);
    const z = gelesen.daten[0];
    assert.strictEqual(z.amount, 42.5);
    assert.strictEqual(z.split_ratio, 0.5);
    assert.equal(z.date, "2026-12-11");
    assert.equal(z.created_at, "2026-12-11T10:15:30.123+00:00");
    assert.equal(z.receipt_path, null);
  });

  test("dieselbe Ausgabe zweimal: Ablehnung mit dem Code für doppelte Schlüssel", async () => {
    const e = AUSGABE();
    assert.equal((await g.db({ tabelle: "expenses", aktion: "insert", werte: e })).status, 200);
    const doppelt = await g.db({ tabelle: "expenses", aktion: "insert", werte: e });
    assert.equal(doppelt.status, 400);
    assert.equal(doppelt.fehler.code, "23505");
  });

  test("fehlende Pflichtangabe und kaputte Werte kommen als Ablehnung mit Code zurück", async () => {
    const ohne = await g.db({ tabelle: "expenses", aktion: "insert", werte: AUSGABE({ description: null }) });
    assert.equal(ohne.fehler.code, "23502");
    const kaputt = await g.db({ tabelle: "expenses", aktion: "select", filter: [["eq", "id", "keine-uuid"]] });
    assert.equal(kaputt.status, 400);
    assert.equal(kaputt.fehler.code, "22P02");
    const person = await g.db({ tabelle: "calendar_events", aktion: "insert",
      werte: { id: uuid(), title: "x", date: "2026-12-12", person: "jemand" } });
    assert.equal(person.fehler.code, "23514");
  });

  test("ändern und löschen brauchen einen Filter und liefern auf Wunsch die Zeilen", async () => {
    const e = AUSGABE({ receipt_path: "ordner/beleg.jpg" });
    await g.db({ tabelle: "expenses", aktion: "insert", werte: e });
    const ohne = await g.db({ tabelle: "expenses", aktion: "update", werte: { amount: 1 }, filter: [] });
    assert.equal(ohne.fehler.code, "22023");
    const geaendert = await g.db({ tabelle: "expenses", aktion: "update", werte: { amount: 12.34, notes: "neu" },
      filter: [["eq", "id", e.id]], spalten: "id, amount, notes" });
    assert.deepEqual(geaendert.daten, [{ id: e.id, amount: 12.34, notes: "neu" }]);
    const eine = await g.db({ tabelle: "expenses", aktion: "update", werte: { notes: "nur eine Spalte" }, filter: [["eq", "id", e.id]], spalten: "notes" });
    assert.deepEqual(eine.daten, [{ notes: "nur eine Spalte" }]);
    const schluessel = await g.db({ tabelle: "expenses", aktion: "update", werte: { id: uuid() }, filter: [["eq", "id", e.id]] });
    assert.equal(schluessel.fehler.code, "42501");
    const ohneFilter = await g.db({ tabelle: "expenses", aktion: "delete" });
    assert.equal(ohneFilter.fehler.code, "22023");
    const weg = await g.db({ tabelle: "expenses", aktion: "delete", filter: [["eq", "id", e.id]], spalten: "receipt_path" });
    assert.deepEqual(weg.daten, [{ receipt_path: "ordner/beleg.jpg" }]);
  });

  test("mehrere Zeilen auf einmal löschen (Kassensturz, Einkaufsliste)", async () => {
    const drei = [uuid(), uuid(), uuid()];
    await g.db({ tabelle: "shopping_items", aktion: "insert", werte: drei.map((id) => ({ id, text: "Milch", checked: false })) });
    const weg = await g.db({ tabelle: "shopping_items", aktion: "delete", filter: [["in", "id", drei.slice(0, 2)]], spalten: "id" });
    assert.equal(weg.daten.length, 2);
    const rest = await g.db({ tabelle: "shopping_items", aktion: "select", filter: [["in", "id", drei]] });
    assert.deepEqual(rest.daten.map((z) => z.id), [drei[2]]);
  });

  test("ein Kassensturz mit mehr als 500 Ausgaben lässt sich löschen", async () => {
    const viele = Array.from({ length: 1200 }, () => uuid());
    for (let i = 0; i < viele.length; i += 400) {
      const a = await g.db({ tabelle: "expenses", aktion: "insert", werte: viele.slice(i, i + 400).map((id) => AUSGABE({ id })) });
      assert.equal(a.status, 200);
    }
    const weg = await g.db({ tabelle: "expenses", aktion: "delete", filter: [["in", "id", viele]], spalten: "receipt_path" });
    assert.equal(weg.status, 200);
    assert.equal(weg.daten.length, 1200);
    const zuViele = await g.db({ tabelle: "expenses", aktion: "delete", filter: [["in", "id", Array.from({ length: 10_001 }, () => uuid())]] });
    assert.equal(zuViele.fehler?.code, "22023");
  });

  test("sortieren: Ausgaben neueste zuerst", async () => {
    const a = AUSGABE({ created_at: "2030-01-01T00:00:00.000Z" });
    const b = AUSGABE({ created_at: "2030-01-02T00:00:00.000Z" });
    await g.db({ tabelle: "expenses", aktion: "insert", werte: [a, b] });
    const liste = await g.db({ tabelle: "expenses", aktion: "select", spalten: "id, created_at", sortierung: { spalte: "created_at", aufsteigend: false } });
    assert.deepEqual(liste.daten.slice(0, 2).map((z) => z.id), [b.id, a.id]);
  });

  test("die Regeln je Tabelle gelten wie bisher", async () => {
    const nein = async (anfrage, warum) => {
      const a = await g.db(anfrage);
      assert.equal(a.status, 400, warum);
      assert.equal(a.fehler.code, "42501", warum);
    };
    await nein({ tabelle: "settings", aktion: "insert", werte: { id: 2, person1_name: "a", person2_name: "b" } }, "settings: nicht anlegen");
    await nein({ tabelle: "settings", aktion: "delete", filter: [["eq", "id", 1]] }, "settings: nicht löschen");
    await nein({ tabelle: "kassensturz", aktion: "update", werte: { created_at: new Date().toISOString() }, filter: [["eq", "id", uuid()]] }, "kassensturz: nicht ändern");
    await nein({ tabelle: "fixkosten", aktion: "delete", filter: [["eq", "key", "miete"]] }, "fixkosten: nicht löschen");
    await nein({ tabelle: "visited_countries", aktion: "update", werte: { country_code: "1" }, filter: [["eq", "country_code", "276"]] }, "Länder: nicht ändern");
    await nein({ tabelle: "konten", aktion: "select" }, "konten: gar nicht");
    await nein({ tabelle: "sent_push_notifications", aktion: "select" }, "Versandliste: gar nicht");
    await nein({ tabelle: "push_subscriptions", aktion: "select" }, "Push-Abos: nicht lesen");
    await nein({ tabelle: "push_subscriptions", aktion: "upsert", werte: { endpoint: "https://push.example/1", p256dh: "a", auth: "b" }, spalten: "*" }, "Push-Abos: auch nicht zurücklesen");

    const namen = await g.db({ tabelle: "settings", aktion: "update", werte: { person1_name: "Eins", person2_name: "Zwei" }, filter: [["eq", "id", 1]], spalten: "*" });
    assert.deepEqual(namen.daten, [{ id: 1, person1_name: "Eins", person2_name: "Zwei" }]);
  });

  test("Namen aus der Anfrage landen nie im SQL", async () => {
    for (const anfrage of [
      { tabelle: "expenses; drop table expenses", aktion: "select" },
      { tabelle: "expenses", aktion: "select", spalten: "id, (select passwort_hash from konten limit 1)" },
      { tabelle: "expenses", aktion: "select", sortierung: { spalte: "id; drop table expenses" } },
      { tabelle: "expenses", aktion: "select", filter: [["eq", "id or true", "x"]] },
      { tabelle: "expenses", aktion: "insert", werte: { "id) select 1 --": 1 } },
      { tabelle: "__proto__", aktion: "select" },
      { tabelle: "constructor", aktion: "select" },
      { tabelle: "expenses", aktion: "select", filter: [["eq", "constructor", "x"]] },
      { tabelle: "expenses", aktion: "select", filter: [["in", "__proto__", ["x"]]] },
    ]) {
      const a = await g.db(anfrage);
      assert.equal(a.fehler?.code, "42501", JSON.stringify(anfrage));
    }
    assert.equal((await g.db({ tabelle: "expenses", aktion: "select" })).status, 200, "die Tabelle gibt es noch");
  });

  test("Verträge: Strom und Internet bleiben, eigene lassen sich löschen", async () => {
    const fest = await g.db({ tabelle: "vertraege", aktion: "delete", filter: [["eq", "key", "strom"]], spalten: "key" });
    assert.deepEqual(fest.daten, [], "0 Zeilen: die App meldet dann „keine Berechtigung“");
    const key = uuid();
    await g.db({ tabelle: "vertraege", aktion: "insert", werte: { key, bezeichnung: "Handy" } });
    const hoch = await g.db({ tabelle: "vertraege", aktion: "upsert", werte: { key, anbieter: "Funk AG", preis_monat: 9.99, vertragsbeginn: "2026-01-01", gekuendigt: false } });
    assert.equal(hoch.status, 200);
    const gelesen = await g.db({ tabelle: "vertraege", aktion: "select", filter: [["eq", "key", key]] });
    assert.equal(gelesen.daten[0].anbieter, "Funk AG");
    assert.equal(gelesen.daten[0].bezeichnung, "Handy", "nicht genannte Spalten bleiben");
    assert.strictEqual(gelesen.daten[0].preis_monat, 9.99);
    const dok = uuid();
    await g.db({ tabelle: "documents", aktion: "insert", werte: { id: dok, name: "Vertrag.pdf", location: "stuttgart", category: "vertraege", storage_path: `${dok}/Vertrag.pdf`, vertrag_key: key } });
    const weg = await g.db({ tabelle: "vertraege", aktion: "delete", filter: [["eq", "key", key]], spalten: "key" });
    assert.deepEqual(weg.daten, [{ key }]);
    const unterlagen = await g.db({ tabelle: "documents", aktion: "select", filter: [["eq", "id", dok]] });
    assert.deepEqual(unterlagen.daten, [], "die Unterlagen löscht die Datenbank mit");
  });

  test("Fixkosten: anlegen oder ändern in einem Schritt", async () => {
    await g.db({ tabelle: "fixkosten", aktion: "upsert", werte: { key: "miete", person1_amount: 500, person2_amount: 450.5 } });
    await g.db({ tabelle: "fixkosten", aktion: "upsert", werte: { key: "neu", person1_amount: 1, person2_amount: 2 } });
    const alle = await g.db({ tabelle: "fixkosten", aktion: "select" });
    const nach = Object.fromEntries(alle.daten.map((z) => [z.key, z]));
    assert.strictEqual(nach.miete.person2_amount, 450.5);
    assert.strictEqual(nach.neu.person1_amount, 1);
  });

  test("Push-Abo gehört dem angemeldeten Konto", async () => {
    const endpoint = "https://push.example/geraet-1";
    const a = await g.db({ tabelle: "push_subscriptions", aktion: "upsert", werte: { endpoint, p256dh: "schluessel", auth: "geheim" } });
    assert.equal(a.status, 200);
    const konto = await s.konten.nachName("rene");
    const zeile = (await s.db.query("select konto_id, p256dh from public.push_subscriptions where endpoint = $1", [endpoint])).rows[0];
    assert.equal(zeile.konto_id, konto.id);
    await g.db({ tabelle: "push_subscriptions", aktion: "delete", filter: [["eq", "endpoint", endpoint]] });
    assert.equal((await s.db.query("select 1 from public.push_subscriptions where endpoint = $1", [endpoint])).rowCount, 0);
  });

  test("kein JSON, zu groß, falsche Form: klare Fehler ohne Code", async () => {
    const text = await g.ruf("/api/db", { methode: "POST", koerper: "tabelle=expenses", kopf: { "Content-Type": "text/plain" } });
    assert.equal(text.status, 415);
    const kaputt = await g.ruf("/api/db", { methode: "POST", koerper: "{kaputt", kopf: { "Content-Type": "application/json" } });
    assert.equal(kaputt.status, 400);
    assert.equal((await kaputt.json()).fehler.code, undefined);
    const gross = await g.ruf("/api/db", { methode: "POST", koerper: JSON.stringify({ x: "a".repeat(3 * 1024 * 1024) }), kopf: { "Content-Type": "application/json" } });
    assert.equal(gross.status, 413);
  });
});

describe("Ausfall der Datenbank", () => {
  test("kommt ohne Code zurück: Die App versucht es später noch einmal", async () => {
    const s = await starteServer();
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      const g = geraet(s.basis);
      await g.anmelden("rene");
      const echt = s.db.query.bind(s.db);
      for (const code of ["57P01", "53300", "08006", "ECONNREFUSED", undefined]) {
        s.db.query = async (text, werte) => {
          if (/public\.expenses/.test(text)) throw Object.assign(new Error("Verbindung weg"), { code });
          return echt(text, werte);
        };
        const a = await g.db({ tabelle: "expenses", aktion: "insert", werte: AUSGABE() });
        assert.equal(a.status, 503, String(code));
        assert.equal(a.fehler.code, undefined, String(code));
      }
      s.db.query = echt;
    } finally {
      await s.schliessen();
    }
  });
});

describe("Dateien", () => {
  let s, g;
  before(async () => {
    s = await starteServer({ maxDateiBytes: 2048 });
    await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
    g = geraet(s.basis);
    await g.anmelden("rene");
  });
  after(() => s.schliessen());

  const laden = (pfad, inhalt, typ = "application/pdf") =>
    g.ruf("/api/dateien/" + pfad, { methode: "PUT", koerper: inhalt, kopf: { "Content-Type": typ } });

  test("hochladen, lesen, löschen", async () => {
    const pfad = `receipts/${uuid()}/${uuid()}.pdf`;
    const inhalt = Buffer.from("%PDF-1.7 Testbeleg äöü");
    const hoch = await laden(pfad, inhalt);
    assert.equal(hoch.status, 201);
    const zurueck = await g.ruf("/api/dateien/" + pfad);
    assert.equal(zurueck.status, 200);
    assert.equal(zurueck.headers.get("content-type"), "application/pdf");
    assert.equal(zurueck.headers.get("x-content-type-options"), "nosniff");
    assert.match(zurueck.headers.get("cache-control"), /no-store/);
    assert.deepEqual(Buffer.from(await zurueck.arrayBuffer()), inhalt);
    const weg = await g.ruf("/api/dateien/receipts/entfernen", { methode: "POST", json: { pfade: [pfad.slice("receipts/".length)] } });
    assert.equal(weg.status, 200);
    assert.equal((await g.ruf("/api/dateien/" + pfad)).status, 404);
    const nochmal = await g.ruf("/api/dateien/receipts/entfernen", { methode: "POST", json: { pfade: [pfad.slice("receipts/".length)] } });
    assert.equal(nochmal.status, 200, "eine fehlende Datei ist kein Fehler");
  });

  test("eine vorhandene Datei wird nicht überschrieben", async () => {
    const pfad = `documents/${uuid()}/Vertrag.pdf`;
    assert.equal((await laden(pfad, "eins")).status, 201);
    assert.equal((await laden(pfad, "zwei")).status, 409);
    assert.equal(await (await g.ruf("/api/dateien/" + pfad)).text(), "eins");
  });

  test("zu große und leere Dateien werden abgelehnt und hinterlassen nichts", async () => {
    const pfad = `documents/${uuid()}/gross.pdf`;
    const gross = await laden(pfad, Buffer.alloc(4096, 1)).catch((f) => ({ status: 413, grund: f }));
    assert.equal(gross.status, 413);
    assert.equal((await g.ruf("/api/dateien/" + pfad)).status, 404);
    assert.equal((await laden(`documents/${uuid()}/leer.pdf`, "")).status, 400);
  });

  test("HTML und SVG kommen nur als Download zurück, nie als Seite", async () => {
    for (const name of ["seite.html", "bild.svg", "ohne-endung"]) {
      const pfad = `documents/${uuid()}/${name}`;
      await laden(pfad, "<script>alert(1)</script>", "text/html");
      const a = await g.ruf("/api/dateien/" + pfad);
      assert.equal(a.headers.get("content-type"), "application/octet-stream", name);
      assert.match(a.headers.get("content-disposition"), /^attachment/, name);
    }
    const bild = `receipts/${uuid()}/${uuid()}.jpg`;
    await laden(bild, "jpeg", "image/jpeg");
    const a = await g.ruf("/api/dateien/" + bild);
    assert.equal(a.headers.get("content-type"), "image/jpeg");
    assert.match(a.headers.get("content-disposition"), /^inline/);
  });

  test("Pfade außerhalb der Ablage gibt es nicht", async () => {
    const id = uuid();
    for (const pfad of [
      `geheim/${id}/a.pdf`, `receipts/${id}/../../../etc/passwd`, `receipts/${id}/..%2f..%2fx`, `receipts/nicht-uuid/a.pdf`,
      `receipts/${id}/.versteckt`, `receipts/${id}/a/b.pdf`, `receipts/${id}/`, `receipts/${id}/a b.pdf`, `receipts/${id}/..`,
      `receipts/..%2f.eingang/x`,
    ]) {
      const lesen = await g.ruf("/api/dateien/" + pfad);
      assert.ok([400, 404].includes(lesen.status), `${pfad}: ${lesen.status}`);
      const schreiben = await laden(pfad, "x");
      assert.ok([400, 404, 405].includes(schreiben.status), `${pfad}: ${schreiben.status}`);
    }
    const weg = await g.ruf("/api/dateien/receipts/entfernen", { methode: "POST", json: { pfade: ["../../x"] } });
    assert.equal(weg.status, 400);
  });

  test("zwei Punkte mitten im Dateinamen sind erlaubt", async () => {
    const pfad = `documents/${uuid()}/Brief_v1..2.pdf`;
    assert.equal((await laden(pfad, "inhalt")).status, 201);
    assert.equal(await (await g.ruf("/api/dateien/" + pfad)).text(), "inhalt");
  });

  test("ein abgebrochener Abruf lässt keine Datei offen", { skip: process.platform !== "linux" }, async () => {
    const t = await starteServer({ maxDateiBytes: 16 * 1024 * 1024 });
    try {
      await t.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      const h = geraet(t.basis);
      await h.anmelden("rene");
      const pfad = `documents/${uuid()}/gross.pdf`;
      const hoch = await h.ruf("/api/dateien/" + pfad, { methode: "PUT", koerper: Buffer.alloc(8 * 1024 * 1024, 7), kopf: { "Content-Type": "application/pdf" } });
      assert.equal(hoch.status, 201);
      const offene = async () => {
        let zahl = 0;
        for (const name of await readdir("/proc/self/fd")) {
          const ziel = await readlink("/proc/self/fd/" + name).catch(() => "");
          if (ziel.endsWith("/gross.pdf")) zahl += 1;
        }
        return zahl;
      };
      for (let i = 0; i < 10; i++) {
        const abbruch = new AbortController();
        const a = await fetch(t.basis + "/api/dateien/" + pfad, { headers: { Cookie: h.cookie() }, signal: abbruch.signal });
        assert.equal(a.status, 200);
        abbruch.abort();
        await a.arrayBuffer().catch(() => {});
      }
      for (let i = 0; i < 50 && (await offene()) > 0; i++) await new Promise((fertig) => setTimeout(fertig, 20));
      assert.equal(await offene(), 0);
    } finally {
      await t.schliessen();
    }
  });

  test("ohne Anmeldung keine Datei", async () => {
    const pfad = `receipts/${uuid()}/${uuid()}.pdf`;
    await laden(pfad, "inhalt");
    const fremd = geraet(s.basis);
    assert.equal((await fremd.ruf("/api/dateien/" + pfad)).status, 401);
    assert.equal((await fremd.ruf("/api/dateien/" + pfad, { methode: "PUT", koerper: "x" })).status, 401);
    assert.equal((await fremd.ruf("/api/dateien/receipts/entfernen", { methode: "POST", json: { pfade: [] } })).status, 401);
  });
});

describe("Live-Abgleich", () => {
  test("nach einer Änderung erfahren alle Geräte die Tabelle", async () => {
    const s = await starteServer();
    try {
      await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
      const g = geraet(s.basis);
      await g.anmelden("rene");
      const strom = await fetch(s.basis + "/api/ereignisse", { headers: { Cookie: g.cookie() } });
      assert.equal(strom.status, 200);
      assert.match(strom.headers.get("content-type"), /text\/event-stream/);
      const leser = strom.body.getReader();
      let text = "";
      const warteAuf = async (muster) => {
        const ende = Date.now() + 3000;
        while (!muster.test(text)) {
          if (Date.now() > ende) throw new Error(`kein Ereignis: ${text}`);
          const { value, done } = await leser.read();
          if (done) throw new Error("Verbindung zu");
          text += Buffer.from(value).toString("utf8");
        }
      };
      await warteAuf(/retry: 3000/);

      await g.db({ tabelle: "shopping_items", aktion: "select" });
      await g.db({ tabelle: "shopping_items", aktion: "insert", werte: { id: uuid(), text: "Brot", checked: false } });
      await warteAuf(/data: \{"tabelle":"shopping_items"\}/);
      assert.ok(!text.includes("expenses"));

      const key = uuid();
      await g.db({ tabelle: "vertraege", aktion: "insert", werte: { key, bezeichnung: "Test" } });
      text = "";
      await g.db({ tabelle: "vertraege", aktion: "delete", filter: [["eq", "key", key]], spalten: "key" });
      await warteAuf(/"tabelle":"documents"/);
      assert.match(text, /"tabelle":"vertraege"/);

      text = "";
      await g.db({ tabelle: "vertraege", aktion: "delete", filter: [["eq", "key", "strom"]], spalten: "key" });
      await g.db({ tabelle: "expenses", aktion: "insert", werte: AUSGABE() });
      await warteAuf(/"tabelle":"expenses"/);
      assert.ok(!text.includes("vertraege"), "ein Löschen ohne Treffer meldet nichts");
      await leser.cancel();
    } finally {
      await s.schliessen();
    }
  });
});

describe("App-Dateien", () => {
  let s;
  before(async () => { s = await starteServer(); });
  after(() => s.schliessen());

  test("Startseite, Unterseiten und Dateien mit Hash im Namen", async () => {
    const start = await fetch(s.basis + "/");
    assert.equal(start.status, 200);
    assert.match(await start.text(), /Testseite/);
    assert.equal(start.headers.get("cache-control"), "no-cache");
    assert.match(await (await fetch(s.basis + "/kalender")).text(), /Testseite/, "Unterseiten bekommen die App");
    const asset = await fetch(s.basis + "/assets/app-abc123.js");
    assert.match(asset.headers.get("cache-control"), /immutable/);
    assert.match(asset.headers.get("content-type"), /javascript/);
    assert.equal((await fetch(s.basis + "/sw.js")).headers.get("cache-control"), "no-cache");
    assert.equal((await fetch(s.basis + "/assets/fehlt.js")).status, 404);
  });

  test("kein Weg aus dem Ordner der App", async () => {
    for (const pfad of ["/..%2f..%2f..%2fetc%2fpasswd", "/assets/..%2f..%2fdateien%2fx.pdf", "/%2e%2e/%2e%2e/etc/passwd.txt"]) {
      const a = await fetch(s.basis + pfad);
      assert.ok([400, 404].includes(a.status), `${pfad}: ${a.status}`);
      assert.ok(!(await a.text()).includes("root:"));
    }
  });

  test("/gesundheit prüft die Datenbank", async () => {
    const a = await fetch(s.basis + "/gesundheit");
    assert.equal(a.status, 200);
    assert.deepEqual(await a.json(), { ok: true });
  });
});
