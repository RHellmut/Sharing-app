// Eigener Server der Haushalts-App (Catriver Cost).
//
// Ein Prozess: liefert die gebaute App aus und stellt unter /api bereit, was
// bisher Supabase übernahm: Tabellen (tabellen.mjs), Dateien (dateien.mjs),
// Live-Abgleich (ereignisse.mjs), Push-Erinnerungen (push.mjs) und dazu die
// Anmeldung je Person (anmeldung.mjs). Dazu nimmt /api/server-alarm Meldungen
// der Server-Überwachung an (alarm.mjs).
//
// Ohne Anmeldung gibt es nur die App-Dateien (sie enthalten keine Daten),
// /gesundheit, die Anmeldung selbst und /api/server-alarm (nur mit Token). Nur HTTP; HTTPS macht der Webserver
// davor. Einstellungen kommen aus der Umgebung, siehe liesEinstellungen.

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream";
import { stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  COOKIE, MIN_SCHLUESSEL, SITZUNG_TAGE, cookieAus, cookieSetzen, erstelleBremse, erstelleKonten, erstelleSitzungen,
  kontoStand, passwortErlaubt, passwortStimmt,
} from "./anmeldung.mjs";
import { erstelleKontenDb, kontenBereit, kontenGetrennt } from "./kontendb.mjs";
import { erstelleDatenbank, schemaAnwenden, wartenAufDatenbank } from "./datenbank.mjs";
import { DateiFehler, erstelleDateien, pfadTeile } from "./dateien.mjs";
import { erstelleEreignisse } from "./ereignisse.mjs";
import { erstelleErinnerungen, erstelleVersand } from "./push.mjs";
import { MAX_ALARM_BYTES, erstelleAlarm, liesMeldung, tokenStimmt } from "./alarm.mjs";
import { MAX_FILTERWERTE, fuehreAus, istAblehnung } from "./tabellen.mjs";

const HIER = fileURLToPath(new URL(".", import.meta.url));

export function liesEinstellungen(env = process.env) {
  const zahl = (wert, ersatz) => (Number.isFinite(Number(wert)) && Number(wert) > 0 ? Number(wert) : ersatz);
  const push = env.PUSH_OEFFENTLICH && env.PUSH_PRIVAT && env.PUSH_ABSENDER
    ? { oeffentlich: env.PUSH_OEFFENTLICH, privat: env.PUSH_PRIVAT, absender: env.PUSH_ABSENDER }
    : null;
  return {
    port: zahl(env.PORT, 8080),
    schluessel: String(env.SITZUNG_SCHLUESSEL || ""),
    sitzungTage: zahl(env.SITZUNG_TAGE, SITZUNG_TAGE),
    datenbankUrl: env.DATENBANK_URL || "",
    datenDir: env.DATEN_DIR || "/daten",
    appDir: env.APP_DIR || join(HIER, "..", "public"),
    maxDateiBytes: zahl(env.MAX_DATEI_MB, 50) * 1024 * 1024,
    push,
    // Token für /api/server-alarm; _ALT nur während eines Wechsels. Zu kurze
    // Tokens (unter 32 Zeichen) gelten nicht.
    alarmTokens: [env.SERVER_ALARM_TOKEN, env.SERVER_ALARM_TOKEN_ALT].map((t) => String(t || "").trim()).filter((t) => t.length >= 32),
  };
}

const TYPEN = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const KOPF = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

// Schickt eine Datei als Antwort. pipeline schließt die Datei auch dann,
// wenn der Aufrufer mittendrin abbricht (pipe allein ließe sie offen).
function sende(strom, antwort) {
  pipeline(strom, antwort, (f) => {
    if (f) antwort.destroy();
  });
}

class Abbruch extends Error {
  constructor(status, meldung) {
    super(meldung);
    this.status = status;
  }
}

async function liesJson(anfrage, maxBytes) {
  if (!String(anfrage.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    throw new Abbruch(415, "Erwartet wird JSON.");
  }
  const teile = [];
  let groesse = 0;
  for await (const stueck of anfrage) {
    groesse += stueck.length;
    if (groesse > maxBytes) throw new Abbruch(413, "Die Anfrage ist zu groß.");
    teile.push(stueck);
  }
  try {
    const wert = JSON.parse(Buffer.concat(teile).toString("utf8"));
    if (!wert || typeof wert !== "object" || Array.isArray(wert)) throw new Error("kein Objekt");
    return wert;
  } catch {
    throw new Abbruch(400, "Die Anfrage ist kein gültiges JSON.");
  }
}

// Kündigt die Anfrage mehr als maxBytes an, gleich ablehnen, ohne zu lesen.
function zuGrossAngekuendigt(anfrage, maxBytes) {
  const angekuendigt = Number(anfrage.headers["content-length"]);
  return Number.isFinite(angekuendigt) && angekuendigt > maxBytes;
}

function herkunftsHost(wert) {
  try {
    return new URL(wert).host;
  } catch {
    return null;
  }
}

export function erstelleServer(einst, teile) {
  const { db, konten, sitzungen, bremse, ereignisse, dateien, alarm } = teile;
  const bereit = einst.schluessel.length >= MIN_SCHLUESSEL;
  const appWurzel = normalize(einst.appDir + sep);

  const json = (antwort, status, wert, kopf = {}) => {
    const text = JSON.stringify(wert);
    antwort.writeHead(status, {
      ...KOPF, ...kopf,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(text),
    });
    antwort.end(text);
  };
  const fehler = (antwort, status, meldung, mehr = {}, kopf = {}) =>
    json(antwort, status, { fehler: { message: meldung, ...mehr } }, kopf);

  // Adresse des Aufrufers für die Bremse. Der Webserver davor hängt die
  // echte Adresse als letzten Eintrag an X-Forwarded-For.
  const adresseVon = (anfrage) => {
    const kette = String(anfrage.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    return kette.length ? kette[kette.length - 1] : anfrage.socket.remoteAddress || "unbekannt";
  };

  // Schreibende Anfragen nur von der eigenen Seite (Schutz vor fremden
  // Seiten, die im Browser eines angemeldeten Geräts Anfragen auslösen).
  const fremdeHerkunft = (anfrage) => {
    if (anfrage.headers["sec-fetch-site"] === "cross-site") return true;
    const herkunft = anfrage.headers.origin;
    return herkunft !== undefined && herkunftsHost(herkunft) !== anfrage.headers.host;
  };

  // Konto der Sitzung oder null. Liest das Konto jedes Mal frisch: Sperren
  // und ein neues Passwort wirken sofort.
  async function kontoVon(anfrage, antwort) {
    const gelesen = sitzungen.lesen(cookieAus(anfrage.headers.cookie));
    if (!gelesen) return null;
    const konto = await konten.nachId(gelesen.kontoId);
    if (!sitzungen.gilt(gelesen, konto)) return null;
    if (gelesen.erneuern) antwort.setHeader("Set-Cookie", cookieSetzen(sitzungen.ausstellen(konto), sitzungen.dauer));
    return konto;
  }

  const oeffentlich = (konto) => ({ name: konto.name, person: konto.person });

  async function anmelden(anfrage, antwort) {
    const koerper = await liesJson(anfrage, 16 * 1024);
    const name = String(koerper.name ?? "").normalize("NFKC").trim().toLowerCase().slice(0, 64);
    const adresse = `a:${adresseVon(anfrage)}`;
    const kontoSchluessel = `k:${name}`;
    // Erst zählen, dann rechnen: siehe erstelleBremse.
    const versuch = bremse.versuch(adresse, kontoSchluessel);
    if (versuch.warte) {
      return fehler(antwort, 429, "Zu viele Fehlversuche. Bitte später noch einmal versuchen.", { warte: versuch.warte }, { "Retry-After": String(versuch.warte) });
    }
    const konto = await konten.pruefen(name, String(koerper.passwort ?? ""));
    if (!konto) return fehler(antwort, 401, "Name oder Passwort stimmt nicht.");
    versuch.erfolg();
    json(antwort, 200, { konto: oeffentlich(konto) }, { "Set-Cookie": cookieSetzen(sitzungen.ausstellen(konto), sitzungen.dauer) });
  }

  async function passwortAendern(anfrage, antwort, konto) {
    const koerper = await liesJson(anfrage, 16 * 1024);
    const versuch = bremse.versuch(`p:${konto.id}`);
    if (versuch.warte) return fehler(antwort, 429, "Zu viele Fehlversuche. Bitte später noch einmal versuchen.", { warte: versuch.warte });
    if (!(await passwortStimmt(String(koerper.alt ?? ""), konto.passwort_hash))) {
      return fehler(antwort, 403, "Das bisherige Passwort stimmt nicht.");
    }
    versuch.erfolg();
    if (!passwortErlaubt(koerper.neu)) return fehler(antwort, 400, "Das neue Passwort braucht mindestens 12 Zeichen.");
    const hash = await konten.passwortSetzen(konto.id, String(koerper.neu));
    const neu = { ...konto, passwort_hash: hash };
    // Alle anderen Geräte dieses Kontos sind damit abgemeldet; dieses bleibt.
    // Ihre Push-Abos gehen mit: Nur das Abo dieses Geräts (abo) bleibt und
    // hängt jetzt an der neuen Anmeldung.
    const abo = typeof koerper.abo === "string" && koerper.abo ? koerper.abo : null;
    await db.query("delete from public.push_subscriptions where konto_id = $1::uuid and endpoint is distinct from $2", [konto.id, abo]);
    await db.query("update public.push_subscriptions set konto_stand = $2 where konto_id = $1::uuid", [konto.id, kontoStand(neu)]);
    json(antwort, 200, { ok: true }, { "Set-Cookie": cookieSetzen(sitzungen.ausstellen(neu), sitzungen.dauer) });
  }

  async function tabelle(anfrage, antwort, konto) {
    const koerper = await liesJson(anfrage, 2 * 1024 * 1024);
    try {
      const { daten, aendert } = await fuehreAus(db, koerper, { kontoId: konto.id, kontoStand: kontoStand(konto) });
      if (aendert.length) ereignisse.melde(aendert);
      json(antwort, 200, { daten });
    } catch (f) {
      if (istAblehnung(f)) return fehler(antwort, 400, f.message, { code: f.code });
      // Ausfall der Datenbank: ohne Code, damit die App es noch einmal versucht.
      console.error("Datenbank:", f.code || "", f.message);
      fehler(antwort, 503, "Die Datenbank ist gerade nicht erreichbar.");
    }
  }

  async function datei(anfrage, antwort, pfad) {
    // pfad: /api/dateien/<bereich>/<rest>
    const [bereich, ...rest] = pfad.slice("/api/dateien/".length).split("/");
    if (anfrage.method === "POST" && rest.join("/") === "entfernen") {
      const koerper = await liesJson(anfrage, 2 * 1024 * 1024);
      if (!Array.isArray(koerper.pfade) || koerper.pfade.length > MAX_FILTERWERTE) return fehler(antwort, 400, "Liste der Dateien fehlt.");
      const liste = koerper.pfade.map((p) => pfadTeile(bereich, p));
      if (liste.some((t) => !t)) return fehler(antwort, 400, "Ungültiger Dateipfad.");
      await dateien.entfernen(liste);
      return json(antwort, 200, { ok: true });
    }
    const teile = pfadTeile(bereich, rest.join("/"));
    if (!teile) return fehler(antwort, 400, "Ungültiger Dateipfad.");

    if (anfrage.method === "PUT") {
      if (zuGrossAngekuendigt(anfrage, dateien.maxBytes)) {
        return fehler(antwort, 413, "Die Datei ist zu groß.", {}, { Connection: "close" });
      }
      try {
        const groesse = await dateien.speichern(teile, anfrage);
        return json(antwort, 201, { pfad: `${teile.ordner}/${teile.datei}`, groesse });
      } catch (f) {
        if (f instanceof DateiFehler) return fehler(antwort, f.status, f.message, {}, { Connection: "close" });
        throw f;
      }
    }
    if (anfrage.method === "GET") {
      const offen = await dateien.oeffnen(teile);
      if (!offen) return fehler(antwort, 404, "Datei nicht gefunden.");
      antwort.writeHead(200, {
        ...KOPF,
        "Content-Type": offen.typ,
        "Content-Length": offen.groesse,
        "Content-Disposition": `${offen.anzeigen ? "inline" : "attachment"}; filename="${teile.datei}"`,
        "Cache-Control": "private, no-store",
      });
      return sende(offen.strom, antwort);
    }
    fehler(antwort, 405, "Diese Methode gibt es hier nicht.", {}, { Allow: "GET, PUT" });
  }

  // Meldungen der Server-Überwachung (alarm.mjs). Ohne Anmeldung, mit Token.
  async function serverAlarm(anfrage, antwort) {
    if (anfrage.method !== "POST") return fehler(antwort, 405, "Nur POST.", {}, { Allow: "POST" });
    const tokens = einst.alarmTokens || [];
    if (!tokens.length || !alarm) return fehler(antwort, 503, "Servermeldungen sind nicht eingerichtet.");
    if (!tokenStimmt(anfrage.headers.authorization, tokens)) return fehler(antwort, 401, "Nicht berechtigt.");
    if (zuGrossAngekuendigt(anfrage, MAX_ALARM_BYTES)) {
      return fehler(antwort, 413, "Die Anfrage ist zu groß.", {}, { Connection: "close" });
    }
    let koerper;
    try {
      koerper = await liesJson(anfrage, MAX_ALARM_BYTES);
    } catch (f) {
      // Kein gültiges JSON ist hier ein unbekanntes Format (422), wie jeder andere falsche Körper.
      if (f instanceof Abbruch && f.status === 400) return fehler(antwort, 422, "Unbekanntes Format.");
      throw f;
    }
    const meldung = liesMeldung(koerper, alarm.jetzt());
    if (!meldung) return fehler(antwort, 422, "Unbekanntes Format.");
    const aktion = await alarm.verarbeite(meldung);
    // Ins Protokoll nur die Quelle und was daraus wurde, nie der Inhalt.
    console.log(`Server-Alarm (${meldung.quelle}): ${aktion}`);
    json(antwort, 200, { ok: true, aktion });
  }

  async function appDatei(anfrage, antwort, pfad) {
    if (anfrage.method !== "GET" && anfrage.method !== "HEAD") {
      return fehler(antwort, 405, "Diese Methode gibt es hier nicht.", {}, { Allow: "GET, HEAD" });
    }
    // Seitenaufrufe ohne Endung bekommen die Startseite der App.
    const gesucht = extname(pfad) ? pfad : "/index.html";
    let ziel = normalize(join(einst.appDir, gesucht));
    if (!ziel.startsWith(appWurzel)) return fehler(antwort, 400, "Ungültiger Pfad.");
    let info = await stat(ziel).catch(() => null);
    if (!info || !info.isFile()) {
      if (extname(pfad)) return fehler(antwort, 404, "Nicht gefunden.");
      ziel = join(einst.appDir, "index.html");
      info = await stat(ziel).catch(() => null);
      if (!info) return fehler(antwort, 404, "Nicht gefunden.");
    }
    antwort.writeHead(200, {
      ...KOPF,
      "Content-Type": TYPEN[extname(ziel).toLowerCase()] || "application/octet-stream",
      "Content-Length": info.size,
      // Dateien unter /assets tragen einen Hash im Namen und ändern sich nie.
      "Cache-Control": pfad.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
    if (anfrage.method === "HEAD") return antwort.end();
    sende(createReadStream(ziel), antwort);
  }

  async function bearbeite(anfrage, antwort) {
    let pfad;
    try {
      pfad = decodeURIComponent(new URL(anfrage.url, "http://server").pathname);
    } catch {
      return fehler(antwort, 400, "Ungültige Adresse.");
    }
    if (pfad.includes("\0") || pfad.split("/").includes("..")) return fehler(antwort, 400, "Ungültige Adresse.");

    if (pfad === "/gesundheit") {
      if (!bereit) return json(antwort, 503, { ok: false, grund: "einstellungen" });
      try {
        await db.query("select 1");
        await konten.erreichbar();
        return json(antwort, 200, { ok: true });
      } catch {
        return json(antwort, 503, { ok: false, grund: "datenbank" });
      }
    }
    if (!pfad.startsWith("/api/")) return appDatei(anfrage, antwort, pfad);
    if (pfad === "/api/server-alarm") return serverAlarm(anfrage, antwort);

    if (!bereit) return fehler(antwort, 503, "Die Anmeldung ist nicht eingerichtet (SITZUNG_SCHLUESSEL fehlt oder ist zu kurz).");
    const schreibend = anfrage.method !== "GET" && anfrage.method !== "HEAD";
    if (schreibend && fremdeHerkunft(anfrage)) return fehler(antwort, 403, "Anfrage von fremder Seite abgelehnt.");

    if (pfad === "/api/anmelden" && anfrage.method === "POST") return anmelden(anfrage, antwort);
    if (pfad === "/api/abmelden" && anfrage.method === "POST") {
      antwort.writeHead(204, { ...KOPF, "Set-Cookie": cookieSetzen("", 0), "Cache-Control": "no-store" });
      return antwort.end();
    }

    const konto = await kontoVon(anfrage, antwort);
    if (!konto) return fehler(antwort, 401, "Nicht angemeldet.", {}, { "X-Anmeldung": "noetig" });

    if (pfad === "/api/sitzung" && anfrage.method === "GET") {
      return json(antwort, 200, { konto: oeffentlich(konto), push: { schluessel: einst.push ? einst.push.oeffentlich : null } });
    }
    if (pfad === "/api/konto/passwort" && anfrage.method === "POST") return passwortAendern(anfrage, antwort, konto);
    if (pfad === "/api/db" && anfrage.method === "POST") return tabelle(anfrage, antwort, konto);
    if (pfad === "/api/ereignisse" && anfrage.method === "GET") {
      if (!ereignisse.verbinden(anfrage, antwort)) fehler(antwort, 503, "Zu viele offene Verbindungen.");
      return;
    }
    if (pfad.startsWith("/api/dateien/")) return datei(anfrage, antwort, pfad);
    fehler(antwort, 404, "Diese Adresse gibt es nicht.");
  }

  return createServer((anfrage, antwort) => {
    bearbeite(anfrage, antwort).catch((f) => {
      if (antwort.headersSent) return antwort.destroy();
      if (f instanceof Abbruch) return fehler(antwort, f.status, f.message, {}, f.status === 413 ? { Connection: "close" } : {});
      console.error("Fehler:", f?.code || "", f?.message);
      // Auch hier ohne Code: Für die App ist das ein Ausfall, keine Ablehnung.
      fehler(antwort, 503, "Der Server kann die Anfrage gerade nicht bearbeiten.");
    });
  });
}

// Start als Programm: node server/server.mjs
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const einst = liesEinstellungen();
  const db = erstelleDatenbank({ url: einst.datenbankUrl });
  // Die Kontenliste liegt in der eigenen Datenbank oder in einer, die sich
  // mehrere Apps teilen (kontendb.mjs).
  const kontenDb = kontenGetrennt() ? erstelleKontenDb() : db;
  const konten = erstelleKonten(kontenDb);
  const dateien = erstelleDateien({ wurzel: join(einst.datenDir, "dateien"), maxBytes: einst.maxDateiBytes });
  const ereignisse = erstelleEreignisse();
  const versand = einst.push ? erstelleVersand(einst.push) : null;
  const server = erstelleServer(einst, {
    db,
    konten,
    sitzungen: erstelleSitzungen({ schluessel: einst.schluessel, tage: einst.sitzungTage }),
    bremse: erstelleBremse(),
    ereignisse,
    dateien,
    alarm: erstelleAlarm({ db, konten, senden: versand, ereignisse }),
  });
  let erinnerungen = null;

  await wartenAufDatenbank(db);
  await schemaAnwenden(db);
  await kontenBereit(kontenDb);
  await dateien.vorbereiten();
  if (einst.schluessel.length < MIN_SCHLUESSEL) {
    console.error(`SITZUNG_SCHLUESSEL fehlt oder ist kürzer als ${MIN_SCHLUESSEL} Zeichen: Die API antwortet mit 503.`);
  }
  if (einst.push) {
    erinnerungen = erstelleErinnerungen({ db, konten, senden: versand });
    erinnerungen.starten();
  } else {
    console.log("Push ist nicht eingerichtet (PUSH_OEFFENTLICH, PUSH_PRIVAT, PUSH_ABSENDER): keine Erinnerungen.");
  }
  if (!einst.alarmTokens.length) console.log("SERVER_ALARM_TOKEN fehlt oder ist kürzer als 32 Zeichen: /api/server-alarm ist aus.");
  server.listen(einst.port, () => console.log(`Catriver Cost lauscht auf ${einst.port}`));

  const beenden = () => {
    erinnerungen?.stoppen();
    ereignisse.schliessen();
    server.close(() => Promise.allSettled([db.end(), kontenDb === db ? null : kontenDb.end()]).finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGTERM", beenden);
  process.on("SIGINT", beenden);
}

export { COOKIE };
