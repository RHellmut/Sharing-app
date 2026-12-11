// Hilfen für die Tests: eine frische Datenbank je Testdatei und ein
// laufender Server auf einem freien Port.
//
// Die Tests brauchen eine PostgreSQL, in der sie Datenbanken anlegen dürfen:
//   TEST_DATENBANK_URL=postgres://postgres:<passwort>@127.0.0.1:5432/postgres
// Lokal z. B.: docker run -d -e POSTGRES_PASSWORD=probe -p 127.0.0.1:55432:5432 postgres:18

import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

import { erstelleBremse, erstelleKonten, erstelleSitzungen } from "./anmeldung.mjs";
import { erstelleDatenbank, schemaAnwenden } from "./datenbank.mjs";
import { kontenBereit } from "./kontendb.mjs";
import { erstelleDateien } from "./dateien.mjs";
import { erstelleEreignisse } from "./ereignisse.mjs";
import { erstelleServer } from "./server.mjs";
import { erstelleAlarm } from "./alarm.mjs";

const VERWALTUNG = process.env.TEST_DATENBANK_URL || "postgres://postgres:probe@127.0.0.1:55432/postgres";

export const SCHLUESSEL = "test-schluessel-mit-mehr-als-32-zeichen-0000";
export const PASSWORT = "ein-langes-test-passwort";
export const ALARM_TOKEN = "a".repeat(64);

export async function neueDatenbank() {
  const name = `test_${randomBytes(6).toString("hex")}`;
  const verwaltung = new pg.Client({ connectionString: VERWALTUNG });
  await verwaltung.connect();
  await verwaltung.query(`create database ${name}`);
  await verwaltung.end();
  const url = new URL(VERWALTUNG);
  url.pathname = `/${name}`;
  const db = erstelleDatenbank({ url: url.href });
  await schemaAnwenden(db);
  // Ohne eigene Datenbank für die Konten liegt die Liste bei den Daten der App.
  await kontenBereit(db, { versuche: 1 });
  return {
    db,
    url: url.href,
    async aufraeumen() {
      await db.end();
      const v = new pg.Client({ connectionString: VERWALTUNG });
      await v.connect();
      await v.query(`drop database if exists ${name} with (force)`);
      await v.end();
    },
  };
}

// Ein Aufrufer mit eigenem Cookie-Speicher, wie ein Gerät.
export function geraet(basis, { herkunft = true } = {}) {
  let cookie = "";
  const ruf = async (pfad, { methode = "GET", json, koerper, kopf = {} } = {}) => {
    const k = { ...kopf };
    if (cookie) k.Cookie = cookie;
    if (herkunft && methode !== "GET" && !("Origin" in k)) k.Origin = basis;
    let inhalt = koerper;
    if (json !== undefined) {
      k["Content-Type"] = "application/json";
      inhalt = JSON.stringify(json);
    }
    const antwort = await fetch(basis + pfad, { method: methode, headers: k, body: inhalt, redirect: "manual" });
    const gesetzt = antwort.headers.get("set-cookie");
    if (gesetzt) {
      const paar = gesetzt.split(";")[0];
      cookie = paar.endsWith("=") ? "" : paar;
    }
    return antwort;
  };
  return {
    ruf,
    cookie: () => cookie,
    setzeCookie: (wert) => { cookie = wert; },
    anmelden: (name, passwort = PASSWORT) => ruf("/api/anmelden", { methode: "POST", json: { name, passwort } }),
    db: async (anfrage) => {
      const antwort = await ruf("/api/db", { methode: "POST", json: anfrage });
      return { status: antwort.status, ...(await antwort.json()) };
    },
  };
}

// kontenDb: eigene Datenbank für die Kontenliste (geteilt mit anderen Apps).
// senden: Attrappe für den Push-Versand der Servermeldungen (alarm.mjs).
export async function starteServer({ einst = {}, jetzt, bremse, maxDateiBytes = 1024 * 1024, db: fremdeDb, kontenDb, senden = null } = {}) {
  const basisDb = fremdeDb ? null : await neueDatenbank();
  const db = fremdeDb || basisDb.db;
  const ordner = await mkdtemp(join(tmpdir(), "haushalt-test-"));
  const appDir = join(ordner, "app");
  await mkdir(join(appDir, "assets"), { recursive: true });
  await writeFile(join(appDir, "index.html"), "<!doctype html><title>Testseite</title>");
  await writeFile(join(appDir, "sw.js"), "// sw");
  await writeFile(join(appDir, "assets", "app-abc123.js"), "console.log(1)");

  const konten = erstelleKonten(kontenDb || db);
  const dateien = erstelleDateien({ wurzel: join(ordner, "dateien"), maxBytes: maxDateiBytes });
  await dateien.vorbereiten();
  const ereignisse = erstelleEreignisse();
  const volleEinst = {
    port: 0, schluessel: SCHLUESSEL, sitzungTage: 120, datenDir: ordner, appDir,
    maxDateiBytes, push: { oeffentlich: "oeffentlicher-test-schluessel" }, alarmTokens: [ALARM_TOKEN], ...einst,
  };
  const server = erstelleServer(volleEinst, {
    db,
    konten,
    sitzungen: erstelleSitzungen({ schluessel: volleEinst.schluessel, tage: volleEinst.sitzungTage, jetzt }),
    bremse: bremse || erstelleBremse({ jetzt }),
    ereignisse,
    dateien,
    alarm: erstelleAlarm({ db, konten, senden, ereignisse, jetzt }),
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const basis = `http://127.0.0.1:${server.address().port}`;
  return {
    basis, db, konten, ereignisse, dateien, ordner,
    async schliessen() {
      ereignisse.schliessen();
      server.closeAllConnections();
      await new Promise((fertig) => server.close(fertig));
      await rm(ordner, { recursive: true, force: true });
      if (basisDb) await basisDb.aufraeumen();
    },
  };
}

export const uuid = () => crypto.randomUUID();
