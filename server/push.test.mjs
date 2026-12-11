// Tests der Push-Erinnerungen: Zeitrechnung ohne Datenbank, der Durchgang
// mit Datenbank und einem Versand-Double.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { erstelleErinnerungen, faelligeErinnerungen, nachrichtFuer, ortszeitVersatz, titelFuer } from "./push.mjs";
import { kontoStand } from "./anmeldung.mjs";
import { erstelleKonten } from "./anmeldung.mjs";
import { neueDatenbank, uuid } from "./pruefhilfe.mjs";

const utc = (text) => Date.parse(text);

describe("Zeitrechnung", () => {
  test("Sommerzeit von Ende März bis Ende Oktober", () => {
    assert.equal(ortszeitVersatz(new Date("2026-01-15T12:00:00Z")), 1);
    assert.equal(ortszeitVersatz(new Date("2026-03-29T00:59:00Z")), 1);
    assert.equal(ortszeitVersatz(new Date("2026-03-29T01:00:00Z")), 2);
    assert.equal(ortszeitVersatz(new Date("2026-07-01T12:00:00Z")), 2);
    assert.equal(ortszeitVersatz(new Date("2026-10-25T00:59:00Z")), 2);
    assert.equal(ortszeitVersatz(new Date("2026-10-25T01:00:00Z")), 1);
  });

  test("Erinnerung 30 Minuten vor einem Termin um 18:00 Ortszeit", () => {
    const termin = { id: "a", title: "Zahnarzt", date: "2026-12-11", time_start: "18:00:00", person: "person1", reminder_minutes: 30, reminder_at: null };
    // 18:00 Ortszeit im Winter = 17:00 UTC, Erinnerung um 16:30 UTC
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-11T16:30:00Z")).length, 1);
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-11T16:29:00Z")).length, 0, "eine Minute vorher: noch nicht");
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-11T16:30:59Z")).length, 1, "im nächsten Takt danach");
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-11T16:39:00Z")).length, 1, "9 Minuten danach: wird nachgeholt");
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-11T16:41:00Z")).length, 0, "11 Minuten danach: vorbei");
    assert.deepEqual(faelligeErinnerungen([termin], utc("2026-12-11T16:30:00Z"))[0].schluessel, "m30");
  });

  test("im Sommer gilt der andere Versatz", () => {
    const termin = { id: "a", title: "Grillen", date: "2026-07-10", time_start: "18:00:00", person: "both", reminder_minutes: 0, reminder_at: null };
    assert.equal(faelligeErinnerungen([termin], utc("2026-07-10T16:00:00Z")).length, 1);
    assert.equal(faelligeErinnerungen([termin], utc("2026-07-10T17:00:00Z")).length, 0);
  });

  test("ganztägige Termine: Bezugszeit 09:00, einen Tag vorher", () => {
    const termin = { id: "a", title: "Müll", date: "2026-12-12", time_start: null, person: "abfall", reminder_minutes: 1440, reminder_at: null };
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-11T08:00:00Z")).length, 1);
    assert.equal(faelligeErinnerungen([termin], utc("2026-12-12T08:00:00Z")).length, 0);
  });

  test("feste Erinnerungszeit und kaputte Angaben", () => {
    const fest = { id: "a", title: "TÜV", date: "2026-12-20", time_start: null, person: "person2", reminder_minutes: null, reminder_at: "2026-12-11 07:15" };
    const treffer = faelligeErinnerungen([fest], utc("2026-12-11T06:15:00Z"));
    assert.equal(treffer.length, 1);
    assert.equal(treffer[0].schluessel, "at");
    assert.equal(treffer[0].minutenVorher, null);
    const kaputt = { ...fest, reminder_at: "irgendwann" };
    assert.deepEqual(faelligeErinnerungen([kaputt], utc("2026-12-11T06:15:00Z")), []);
    const ohne = { ...fest, reminder_at: null };
    assert.deepEqual(faelligeErinnerungen([ohne], utc("2026-12-11T06:15:00Z")), []);
  });

  test("Titel und Text der Nachricht", () => {
    assert.equal(titelFuer(null, "TÜV"), "🔔 Erinnerung: TÜV");
    assert.equal(titelFuer(0, "TÜV"), "⏰ Jetzt: TÜV");
    assert.equal(titelFuer(30, "TÜV"), "⏰ In 30 Min: TÜV");
    assert.equal(titelFuer(120, "TÜV"), "⏰ In 2 Std: TÜV");
    assert.equal(titelFuer(1440, "TÜV"), "📅 Morgen: TÜV");
    const n = nachrichtFuer(
      { termin: { id: "x", title: "Zahnarzt", time_start: "18:00:00", person: "person2" }, schluessel: "m30", minutenVorher: 30 },
      { person1: "Eins", person2: "Zwei" },
    );
    assert.deepEqual(n, { title: "⏰ In 30 Min: Zahnarzt", body: "18:00 Uhr · Zwei", tag: "event-x-m30" });
  });
});

describe("Durchgang", () => {
  let basis, db;
  before(async () => {
    basis = await neueDatenbank();
    db = basis.db;
    await db.query("update public.settings set person1_name = 'Eins', person2_name = 'Zwei' where id = 1");
  });
  after(() => basis.aufraeumen());

  test("jede Erinnerung geht einmal an alle Geräte; erloschene Abos werden gelöscht", async () => {
    const id = uuid();
    await db.query(
      "insert into public.calendar_events (id, title, date, time_start, person, reminder_minutes) values ($1, 'Zahnarzt', '2026-12-11', '18:00', 'person1', 30)",
      [id],
    );
    await db.query("insert into public.calendar_events (id, title, date, person) values ($1, 'ohne Erinnerung', '2026-12-11', 'both')", [uuid()]);
    const konten = erstelleKonten(db);
    const rene = await konten.anlegen({ name: "rene", person: "person1", passwort: "ein-langes-passwort-1" });
    const gast = await konten.anlegen({ name: "gast", person: "person2", passwort: "ein-langes-passwort-2" });
    const abo = (endpoint, konto, stand = kontoStand(konto)) =>
      db.query("insert into public.push_subscriptions (endpoint, p256dh, auth, konto_id, konto_stand) values ($1, 'p', 'a', $2, $3)", [endpoint, konto.id, stand]);
    for (const endpoint of ["https://push.example/a", "https://push.example/b", "https://push.example/erloschen", "https://push.example/gestoert"]) {
      await abo(endpoint, rene);
    }
    // Bekommen nichts und werden gelöscht: gesperrtes Konto, Abo einer
    // früheren Anmeldung (altes Passwort), Abo ohne Konto
    await abo("https://push.example/gesperrt", gast);
    await db.query("update public.konten set gesperrt = true where id = $1", [gast.id]);
    await abo("https://push.example/alt", rene, "stand-vor-dem-neuen-passwort");
    await db.query("insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://push.example/herrenlos', 'p', 'a')");
    const gesendet = [];
    const senden = async (abo, nachricht) => {
      if (abo.endpoint.endsWith("erloschen")) throw Object.assign(new Error("weg"), { statusCode: 410 });
      if (abo.endpoint.endsWith("gestoert")) throw Object.assign(new Error("Störung"), { statusCode: 500 });
      gesendet.push([abo.endpoint, nachricht]);
    };
    const uhr = { jetzt: utc("2026-12-11T16:30:00Z") };
    const erinnerungen = erstelleErinnerungen({ db, konten, senden, jetzt: () => uhr.jetzt });

    const erster = await erinnerungen.lauf();
    assert.equal(erster.length, 1);
    assert.deepEqual(erster[0], { title: "⏰ In 30 Min: Zahnarzt", body: "18:00 Uhr · Eins", tag: `event-${id}-m30`, zugestellt: 2 });
    assert.deepEqual(gesendet.map(([e]) => e).sort(), ["https://push.example/a", "https://push.example/b"]);
    const abos = (await db.query("select endpoint from public.push_subscriptions order by endpoint")).rows.map((z) => z.endpoint);
    assert.deepEqual(abos, ["https://push.example/a", "https://push.example/b", "https://push.example/gestoert"],
      "410 löscht das Abo, eine Störung nicht; verfallene Abos sind weg");

    uhr.jetzt += 60_000;
    assert.deepEqual(await erinnerungen.lauf(), [], "im selben Fenster kein zweites Mal");
    assert.equal(gesendet.length, 2);
  });

  test("ohne fällige Erinnerung passiert nichts", async () => {
    const senden = async () => { throw new Error("darf nicht senden"); };
    const erinnerungen = erstelleErinnerungen({ db, konten: erstelleKonten(db), senden, jetzt: () => utc("2027-06-01T12:00:00Z") });
    assert.deepEqual(await erinnerungen.lauf(), []);
  });
});
