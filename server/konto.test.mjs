// Tests des Konto-Werkzeugs (konto.mjs) gegen eine echte Datenbank.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { erstelleKonten, kontoStand, nameNormal, passwortErlaubt, passwortHash, passwortStimmt } from "./anmeldung.mjs";
import { befehl } from "./konto.mjs";
import { erstelleKontenDb } from "./kontendb.mjs";
import { neueDatenbank } from "./pruefhilfe.mjs";

describe("Konten verwalten", () => {
  let basis, db, zeilen;
  const lauf = (args, passwort = "ein-langes-passwort-1") => {
    zeilen = [];
    return befehl(args, { db, passwort: async () => passwort, aus: (z) => zeilen.push(z) });
  };
  before(async () => {
    basis = await neueDatenbank();
    db = basis.db;
  });
  after(() => basis.aufraeumen());

  test("anlegen, auflisten, doppelte Namen", async () => {
    await lauf(["liste"]);
    assert.match(zeilen[0], /Noch kein Konto/);
    await lauf(["anlegen", "Rene", "person1"]);
    await lauf(["anlegen", "lisa", "person2"]);
    await assert.rejects(lauf(["anlegen", "RENE", "person2"]), /gibt es schon/);
    await assert.rejects(lauf(["anlegen", "x", "person1"]), /2 bis 32 Zeichen/);
    await assert.rejects(lauf(["anlegen", "dritte", "person3"]), /person1 oder person2/);
    await lauf(["liste"]);
    assert.deepEqual(zeilen, ["rene\tperson1\taktiv", "lisa\tperson2\taktiv"]);
    const konten = erstelleKonten(db);
    assert.ok(await konten.pruefen("rene", "ein-langes-passwort-1"));
    assert.equal(await konten.pruefen("rene", "ein-anderes-passwort-1"), null);
  });

  test("das Passwort steht nirgends im Klartext und nicht in der Ausgabe", async () => {
    await lauf(["passwort", "lisa"], "neues-geheimes-passwort");
    assert.ok(!zeilen.join("\n").includes("neues-geheimes-passwort"));
    const hash = (await db.query("select passwort_hash from public.konten where name = 'lisa'")).rows[0].passwort_hash;
    assert.match(hash, /^scrypt:/);
    assert.ok(!hash.includes("neues-geheimes-passwort"));
    assert.ok(await erstelleKonten(db).pruefen("lisa", "neues-geheimes-passwort"));
  });


  test("sperren, entsperren, Servermeldungen", async () => {
    const konten = erstelleKonten(db);
    const vorher = kontoStand(await konten.nachName("lisa"));
    await lauf(["sperren", "lisa"]);
    assert.equal(await konten.pruefen("lisa", "neues-geheimes-passwort"), null);
    await lauf(["entsperren", "lisa"]);
    assert.ok(await konten.pruefen("lisa", "neues-geheimes-passwort"));
    assert.notEqual(kontoStand(await konten.nachName("lisa")), vorher, "Anmeldungen von vor dem Sperren gelten nicht mehr");
    await lauf(["servermeldungen", "rene", "an"]);
    await lauf(["liste"]);
    assert.equal(zeilen[0], "rene\tperson1\taktiv\tServermeldungen");
    await assert.rejects(lauf(["sperren", "niemand"]), /gibt es nicht/);
    await assert.rejects(lauf(["unsinn"]), /Befehle:/);
  });
});

describe("Kontenliste", () => {
  test("antwortet die Datenbank nicht, endet die Abfrage nach der Frist mit einem Fehler", async () => {
    const basis = await neueDatenbank();
    const db = erstelleKontenDb({ KONTEN_DATENBANK_URL: basis.url }, { max: 1, fristMs: 300 });
    try {
      const start = Date.now();
      await assert.rejects(db.query("select pg_sleep(5)"), /timeout/i);
      assert.ok(Date.now() - start < 3000, "wartet nicht auf die Datenbank");
      // Die stumme Verbindung ist verworfen, die nächste Abfrage bekommt eine neue.
      assert.equal((await erstelleKonten(db).alle()).length, 0);
    } finally {
      await db.end();
      await basis.aufraeumen();
    }
  });
});

describe("Passwörter und Namen", () => {
  test("Hash und Prüfung, gleiche Zeichen in anderer Schreibweise", async () => {
    const hash = await passwortHash("Pässwort-mit-Umlaut-1");
    assert.match(hash, /^scrypt:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$/);
    assert.ok(await passwortStimmt("Pässwort-mit-Umlaut-1", hash));
    assert.ok(await passwortStimmt("Pässwort-mit-Umlaut-1", hash), "zerlegter Umlaut (iOS) zählt gleich");
    assert.equal(await passwortStimmt("Passwort-mit-Umlaut-1", hash), false);
    assert.equal(await passwortStimmt("egal", "kein-hash"), false);
    assert.notEqual(hash, await passwortHash("Pässwort-mit-Umlaut-1"), "jedes Mal ein neues Salz");
  });

  test("Länge des Passworts und Form des Namens", () => {
    assert.equal(passwortErlaubt("elf-zeichen"), false);
    assert.equal(passwortErlaubt("zwölf-zeiche"), true);
    assert.equal(passwortErlaubt("a".repeat(201)), false);
    assert.equal(nameNormal("  René "), "rené");
    assert.equal(nameNormal("a"), null);
    assert.equal(nameNormal("mit leer"), null);
    assert.equal(nameNormal("x'; drop table konten; --"), null);
  });
});
