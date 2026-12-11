// Meldungen der Server-Überwachung als Push und Kalendereintrag.
//
// POST /api/server-alarm nimmt Meldungen von zwei Absendern an:
//   - Uptime Kuma: Dienst nicht erreichbar, wieder erreichbar, Zertifikat
//     läuft ab, Testnachricht
//   - Proxmox VE und Backup Server: Warnungen und Fehler (Sicherung,
//     Laufwerke, Systemmails)
// Daraus wird eine Push-Nachricht an die Geräte der Konten mit dem Schalter
// „Servermeldungen“ (konto.mjs servermeldungen <name> an). Ausfälle und
// Fehler kommen zusätzlich in den Kalender (Person 1).
//
// Absicherung: Kopfzeile "Authorization: Bearer <SERVER_ALARM_TOKEN>". Für
// einen Wechsel nimmt der Server kurz auch SERVER_ALARM_TOKEN_ALT an. Ohne
// Token ist der Endpunkt aus (503). Antworten und Protokoll enthalten nie
// den Token und nie den Inhalt der Anfrage.
//
// Datensparsam: In Push und Kalender stehen nur Dienstname, Zustand, Uhrzeit
// und Dauer; Fehlertexte nicht. Titel vom Server werden vorher bereinigt
// (Adressen, Rechnernamen, Seriennummern). Die Einzelheiten stehen in der
// Mail, die die Absender zusätzlich schicken.
//
// Gedächtnis: Tabelle server_alarme (schema.sql). Ein Schlüssel hält
// zusammen, was zusammengehört: kuma:<monitor_id>, zertifikat:<Monitor>,
// <quelle>:<titel> beim Server. Die App selbst liest die Tabelle nicht.
//
// Push-tag: "server-" plus Schlüssel, damit sich auf dem Gerät nur
// Meldungen zum selben Alarm ersetzen. Beim Server steht statt des Titels
// eine Prüfsumme des Titels darin: Der rohe Titel kann Seriennummern und
// Adressen enthalten, der bereinigte unterscheidet zwei Meldungen nicht mehr.

import { createHash, timingSafeEqual } from "node:crypto";

import { gueltigeAbos, ortszeit, sendeAnAbos } from "./push.mjs";

export { ortszeit };

const MINUTE = 60_000;
const STUNDE = 60 * MINUTE;
const TAG = 24 * STUNDE;

// Offene Ausfälle ohne neue Meldung so lange: dann als „Ende unbekannt“ schließen.
const VERWAIST_MS = 7 * TAG;
// Geschlossene Alarme so lange aufheben.
const AUFHEBEN_MS = 90 * TAG;
export const MAX_ALARM_BYTES = 16 * 1024;

// Je Schwere einer Server-Meldung: Sperrfrist für dieselbe Meldung, Titel
// des Push, Kalendereintrag ja/nein. Systemmails (unknown, z. B. stündliche
// cron-Ausgaben) einmal am Tag.
const SCHWEREN = new Map([
  ["error", { sperreMs: 10 * MINUTE, push: "🔴 Server-Fehler", termin: true }],
  ["warning", { sperreMs: 10 * MINUTE, push: "⚠️ Server-Warnung", termin: false }],
  ["unknown", { sperreMs: TAG, push: "⚠️ Server-Warnung", termin: false }],
  ["notice", { sperreMs: 10 * MINUTE, push: "ℹ️ Server-Meldung", termin: false }],
  ["info", { sperreMs: 10 * MINUTE, push: "ℹ️ Server-Meldung", termin: false }],
]);
// Zeitangaben weiter weg als das gelten als unbrauchbar (z. B. Millisekunden
// statt Sekunden): dann gilt "jetzt".
const ZEIT_SPIELRAUM_MS = 366 * TAG;
const KUMA_STATUS = new Set([-1, 0, 1, 2, 3]);
const SERVER_QUELLEN = new Set(["proxmox-ve", "proxmox-backup"]);
const HINWEIS_KEIN_GERAET = "hinweis:kein-geraet";

// ---------------------------------------------------------------- Prüfen

/** Vergleicht den Token aus der Kopfzeile in konstanter Zeit mit den erlaubten. */
export function tokenStimmt(kopf, tokens) {
  const treffer = /^Bearer (\S+)$/.exec(String(kopf ?? ""));
  if (!treffer) return false;
  const hash = (wert) => createHash("sha256").update(wert).digest();
  const gegeben = hash(treffer[1]);
  // Alle vergleichen, auch nach einem Treffer: Die Zeit verrät nicht, welcher passt.
  let gut = false;
  for (const token of tokens) {
    if (token && timingSafeEqual(gegeben, hash(token))) gut = true;
  }
  return gut;
}

const text = (wert) => (typeof wert === "string" ? wert : null);
const tagFuer = (schluessel) => `server-${schluessel}`;
const pruefsumme = (wert) => createHash("sha256").update(wert).digest("hex").slice(0, 16);
const brauchbar = (ms, jetztMs) => (Number.isFinite(ms) && Math.abs(ms - jetztMs) <= ZEIT_SPIELRAUM_MS ? ms : jetztMs);
const ganzzahl = (wert) => (Number.isInteger(wert) ? wert : null);

/**
 * Prüft den Körper einer Meldung und bringt ihn in eine feste Form, oder null
 * (dann 422). Uptime Kuma: zeit als UTC-Text "YYYY-MM-DD HH:mm:ss.SSS",
 * Proxmox: Unix-Zeit in Sekunden. Ohne brauchbare Zeit (fehlt, falsches
 * Format, mehr als ein Jahr entfernt) gilt "jetzt".
 */
export function liesMeldung(koerper, jetztMs) {
  if (!koerper || typeof koerper !== "object") return null;
  if (koerper.quelle === "uptime-kuma") {
    const status = ganzzahl(koerper.status);
    const monitor = ganzzahl(koerper.monitor_id);
    const name = text(koerper.name);
    if (!KUMA_STATUS.has(status) || monitor === null || monitor < 0 || name === null) return null;
    if (typeof koerper.wichtig !== "boolean") return null;
    if ((status === 0 || status === 1) && (monitor === 0 || !name.trim())) return null;
    const zeitText = text(koerper.zeit) ?? "";
    const zeit = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(zeitText) ? Date.parse(zeitText.replace(" ", "T") + "Z") : NaN;
    return {
      art: "kuma",
      quelle: "uptime-kuma",
      status,
      monitor,
      name: kurz(ohneSteuerzeichen(name), 80),
      wichtig: koerper.wichtig,
      zeit: brauchbar(zeit, jetztMs),
      meldung: text(koerper.meldung) ?? "",
    };
  }
  if (SERVER_QUELLEN.has(koerper.quelle)) {
    const titel = text(koerper.titel);
    if (!titel || !titel.trim() || !SCHWEREN.has(koerper.schwere)) return null;
    const sekunden = typeof koerper.zeit === "number" ? koerper.zeit : NaN;
    return {
      art: "server",
      quelle: koerper.quelle,
      titel: titel.slice(0, 500),
      schwere: koerper.schwere,
      zeit: brauchbar(sekunden * 1000, jetztMs),
      rechner: text(koerper.rechner) ?? "",
    };
  }
  return null;
}

// ---------------------------------------------------------------- Texte

function ohneSteuerzeichen(wert) {
  return String(wert)
    // Farb- und Steuerfolgen von Terminals (ESC [ … Buchstabe) ganz entfernen
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function kurz(wert, max) {
  return wert.length > max ? wert.slice(0, max - 1).trimEnd() + "…" : wert;
}

/**
 * Ersetzt in einem Titel vom Server, was nicht in Push und Kalender gehört,
 * durch „…“: Adressen (URL, IPv4, IPv6, MAC), Rechnernamen mit Punkt und
 * Zeichenfolgen aus Buchstaben und Ziffern ab 8 Zeichen mit einer Ziffer
 * (Seriennummern, Laufwerks-IDs). Der Name des Rechners selbst bleibt.
 */
export function bereinigen(titel, rechner = "") {
  const eigener = String(rechner).toLowerCase();
  const ausser = (treffer) => (eigener && treffer.toLowerCase() === eigener ? treffer : "…");
  let t = ohneSteuerzeichen(titel);
  t = t.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "…");
  t = t.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,3})?\b/g, "…");
  // IPv6 und MAC: Gruppen mit Doppelpunkten. Uhrzeiten (höchstens zwei
  // Doppelpunkte, ohne "::") bleiben stehen.
  t = t.replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:\/\d{1,3})?(?![\w:])/gi, (treffer) =>
    treffer.includes("::") || (treffer.match(/:/g) || []).length >= 3 ? "…" : treffer);
  t = t.replace(/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9]\b/gi, ausser);
  // Ohne \b: In Laufwerks-IDs hängt die Seriennummer mit "_" am Modell.
  t = t.replace(/(?<![a-z0-9])(?=[a-z0-9]*\d)[a-z0-9]{8,}(?![a-z0-9])/gi, ausser);
  return t.replace(/…(?:[\s…]*…)?/g, "…").trim();
}

/** Dauer für Menschen: „12 Min.“, „2 Std. 5 Min.“, „3 Tage 4 Std.“. */
export function dauerText(ms) {
  const minuten = Math.max(0, Math.floor(ms / MINUTE));
  if (minuten < 1) return "unter 1 Min.";
  if (minuten < 60) return `${minuten} Min.`;
  const stunden = Math.floor(minuten / 60);
  if (stunden < 24) {
    const rest = minuten % 60;
    return rest ? `${stunden} Std. ${rest} Min.` : `${stunden} Std.`;
  }
  const tage = Math.floor(stunden / 24);
  const rest = stunden % 24;
  const tageText = `${tage} ${tage === 1 ? "Tag" : "Tage"}`;
  return rest ? `${tageText} ${rest} Std.` : tageText;
}

// ---------------------------------------------------------------- Ablauf

/**
 * db: Pool der App-Datenbank. konten: Kontenliste (anmeldung.mjs).
 * senden: Versand (push.mjs erstelleVersand) oder null, wenn Push aus ist.
 * ereignisse: Live-Abgleich, damit offene Apps den neuen Termin zeigen.
 */
export function erstelleAlarm({ db, konten, senden, ereignisse, jetzt = Date.now }) {
  const iso = (ms) => new Date(ms).toISOString();

  // Führt fn in einer Transaktion aus, gesperrt auf einen Schlüssel: Zwei
  // gleichzeitige Meldungen zum selben Dienst laufen nacheinander.
  async function gesperrt(schluessel, fn) {
    const verbindung = await db.connect();
    try {
      await verbindung.query("begin");
      await verbindung.query("select pg_advisory_xact_lock(hashtext('server-alarm'), hashtext($1))", [schluessel]);
      const ergebnis = await fn(verbindung);
      await verbindung.query("commit");
      return ergebnis;
    } catch (fehler) {
      await verbindung.query("rollback").catch(() => {});
      throw fehler;
    } finally {
      verbindung.release();
    }
  }

  async function termin(v, { titel, ms, mitUhrzeit = true }) {
    const { datum, zeit } = ortszeit(ms);
    const zeile = await v.query(
      "insert into public.calendar_events (title, date, time_start, person) values ($1, $2::date, $3::time, 'person1') returning id",
      [kurz(titel, 120), datum, mitUhrzeit ? zeit : null],
    );
    return zeile.rows[0].id;
  }

  // Merkt sich eine Meldung ohne Verlauf (Server, Zertifikat, Hinweis), wenn
  // sie nicht innerhalb von sperreMs schon einmal kam. true: neu.
  // eintrag: { schluessel, quelle, titel } wie in server_alarme.
  async function einmalIn(v, { schluessel, quelle, titel }, sperreMs, jetztMs) {
    const letzte = await v.query(
      "select 1 from public.server_alarme where schluessel = $1 and zuletzt > $2::timestamptz limit 1",
      [schluessel, iso(jetztMs - sperreMs)],
    );
    if (letzte.rowCount) return false;
    await v.query(
      "insert into public.server_alarme (schluessel, quelle, titel, status, beginn, ende, zuletzt) " +
      "values ($1, $2, $3, 'geschlossen', $4::timestamptz, $4::timestamptz, $4::timestamptz)",
      [schluessel, quelle, kurz(titel, 200), iso(jetztMs)],
    );
    return true;
  }

  // Schließt einen offenen Ausfall. endeMs null: Ende unbekannt.
  // Gibt zurück, ob ein Kalendereintrag geändert wurde, und die Dauer als Text.
  async function schliessen(v, alarm, endeMs) {
    const dauer = endeMs === null ? null : dauerText(endeMs - new Date(alarm.beginn).getTime());
    await v.query(
      "update public.server_alarme set status = 'geschlossen', ende = $2::timestamptz, zuletzt = greatest(zuletzt, coalesce($2::timestamptz, zuletzt)) where id = $1",
      [alarm.id, endeMs === null ? null : iso(endeMs)],
    );
    if (!alarm.kalender_id) return { kalender: false, dauer };
    const name = alarm.titel;
    if (endeMs === null) {
      await v.query("update public.calendar_events set title = $2 where id = $1", [alarm.kalender_id, kurz(`✅ ${name}: Ende unbekannt`, 120)]);
    } else {
      const { datum, zeit } = ortszeit(endeMs);
      await v.query(
        "update public.calendar_events set title = $2, date_end = $3::date, time_end = $4::time where id = $1",
        [alarm.kalender_id, kurz(`✅ ${name}: ${dauer} ausgefallen`, 120), datum, zeit],
      );
    }
    return { kalender: true, dauer };
  }

  // Aufräumen bei jedem Aufruf: verwaiste Ausfälle schließen, alte Einträge löschen.
  async function aufraeumen(jetztMs) {
    const verwaist = (await db.query(
      "select id, schluessel from public.server_alarme where status = 'offen' and zuletzt < $1::timestamptz",
      [iso(jetztMs - VERWAIST_MS)],
    )).rows;
    let kalender = false;
    for (const { id, schluessel } of verwaist) {
      kalender = (await gesperrt(schluessel, async (v) => {
        const alarm = (await v.query("select * from public.server_alarme where id = $1 and status = 'offen' and zuletzt < $2::timestamptz for update", [id, iso(jetztMs - VERWAIST_MS)])).rows[0];
        return alarm ? (await schliessen(v, alarm, null)).kalender : false;
      })) || kalender;
    }
    await db.query("delete from public.server_alarme where status = 'geschlossen' and zuletzt < $1::timestamptz", [iso(jetztMs - AUFHEBEN_MS)]);
    return kalender;
  }

  // ------------------------------------------------ Uptime Kuma

  async function kuma(m, jetztMs) {
    if (m.status === -1) return kumaOhneMonitor(m, jetztMs);
    if (m.status === 2 || m.status === 3) return { aktion: "ignoriert" };
    const schluessel = `kuma:${m.monitor}`;
    const tag = tagFuer(schluessel);
    return gesperrt(schluessel, async (v) => {
      const offen = (await v.query(
        "select * from public.server_alarme where schluessel = $1 and status = 'offen' for update", [schluessel],
      )).rows[0];

      if (m.status === 1) {
        if (!offen) return { aktion: "ignoriert" };
        const endeMs = Math.max(m.zeit, new Date(offen.beginn).getTime());
        const { kalender, dauer } = await schliessen(v, offen, endeMs);
        return {
          aktion: "geschlossen",
          kalender,
          push: { title: `✅ ${m.name} wieder erreichbar`, body: `nach ${dauer}`, tag },
        };
      }

      // status 0: Ausfall
      if (offen && !m.wichtig) {
        await v.query("update public.server_alarme set zuletzt = $2::timestamptz where id = $1", [offen.id, iso(jetztMs)]);
        return { aktion: "wiederholung" };
      }
      // Schon offen, aber neuer Zustandswechsel: Die Entwarnung dazwischen fehlte.
      if (offen) await schliessen(v, offen, null);
      const kalenderId = await termin(v, { titel: `🔴 Ausfall: ${m.name}`, ms: m.zeit });
      await v.query(
        "insert into public.server_alarme (schluessel, quelle, titel, beginn, zuletzt, kalender_id) values ($1, 'uptime-kuma', $2, $3::timestamptz, $4::timestamptz, $5::uuid)",
        [schluessel, m.name, iso(m.zeit), iso(jetztMs), kalenderId],
      );
      return {
        aktion: "geoeffnet",
        kalender: true,
        push: { title: `🔴 ${m.name} ist nicht erreichbar`, body: `seit ${ortszeit(m.zeit).zeit} Uhr`, tag },
      };
    });
  }

  async function kumaOhneMonitor(m, jetztMs) {
    const meldung = m.meldung;
    if (/ Testing$/.test(meldung.trim())) {
      return { aktion: "test", push: { title: "Testnachricht von Uptime Kuma", body: "Servermeldungen kommen an.", tag: tagFuer("test") } };
    }
    const zert = /^\[(.+?)\]\[.*?\] .*?certificate .* will expire in (\d+) days?/s.exec(meldung);
    if (zert) {
      const monitor = kurz(ohneSteuerzeichen(zert[1]), 60);
      const tage = Number(zert[2]);
      const titel = `⚠️ Zertifikat ${monitor} läuft in ${tage} ${tage === 1 ? "Tag" : "Tagen"} ab`;
      const schluessel = `zertifikat:${monitor}`;
      return gesperrt(schluessel, async (v) => {
        if (!(await einmalIn(v, { schluessel, quelle: "uptime-kuma", titel: monitor }, TAG, jetztMs))) return { aktion: "ignoriert" };
        await termin(v, { titel, ms: jetztMs, mitUhrzeit: false });
        return { aktion: "push", kalender: true, push: { title: titel, body: "Erneuerung prüfen", tag: tagFuer(schluessel) } };
      });
    }
    const schluessel = "kuma:meldung";
    return gesperrt(schluessel, async (v) => {
      if (!(await einmalIn(v, { schluessel, quelle: "uptime-kuma", titel: "Meldung" }, TAG, jetztMs))) return { aktion: "ignoriert" };
      return { aktion: "push", push: { title: "Meldung von Uptime Kuma", body: "Einzelheiten stehen in der Mail.", tag: tagFuer(schluessel) } };
    });
  }

  // ------------------------------------------------ Proxmox

  async function server(m, jetztMs) {
    const schluessel = `${m.quelle}:${m.titel}`;
    const sauber = kurz(bereinigen(m.titel, m.rechner), 150);
    const art = SCHWEREN.get(m.schwere);
    return gesperrt(schluessel, async (v) => {
      if (!(await einmalIn(v, { schluessel, quelle: m.quelle, titel: m.titel }, art.sperreMs, jetztMs))) return { aktion: "ignoriert" };
      if (art.termin) await termin(v, { titel: kurz(`🔴 Server: ${sauber}`, 80), ms: m.zeit });
      const tag = tagFuer(`${m.quelle}:${pruefsumme(m.titel)}`);
      return { aktion: "push", kalender: art.termin, push: { title: art.push, body: sauber, tag } };
    });
  }

  // ------------------------------------------------ Push

  // Geräte der Konten mit eingeschalteten Servermeldungen. Abgemeldete und
  // gesperrte fallen weg (gueltigeAbos).
  async function pushen(nachricht, jetztMs) {
    if (!senden) {
      console.log("Server-Alarm: Push ist nicht eingerichtet, nur Kalender.");
      return { kalender: false };
    }
    const empfaenger = new Set((await konten.alle()).filter((k) => k.servermeldungen && !k.gesperrt).map((k) => k.id));
    if (!empfaenger.size) {
      console.log("Server-Alarm: Kein Konto hat Servermeldungen eingeschaltet.");
      return { kalender: false };
    }
    const abos = (await gueltigeAbos(db, konten)).filter((abo) => empfaenger.has(abo.konto_id));
    if (abos.length) {
      // Abos, die der Push-Dienst als erloschen meldet, löscht sendeAnAbos.
      const { erloschen } = await sendeAnAbos(db, senden, abos, { ...nachricht, body: kurz(nachricht.body, 150) });
      if (erloschen < abos.length) return { kalender: false };
    }
    // Servermeldungen sind eingeschaltet, aber kein Gerät empfängt sie: Hinweis im Kalender, einmal am Tag.
    const hinweis = await gesperrt(HINWEIS_KEIN_GERAET, async (v) => {
      const eintrag = { schluessel: HINWEIS_KEIN_GERAET, quelle: "app", titel: "Kein Gerät für Servermeldungen" };
      if (!(await einmalIn(v, eintrag, TAG, jetztMs))) return false;
      await termin(v, { titel: "⚠️ Server-Push: Gerät neu eintragen", ms: jetztMs, mitUhrzeit: false });
      return true;
    });
    return { kalender: hinweis };
  }

  /** Verarbeitet eine geprüfte Meldung (liesMeldung). Gibt die Aktion zurück. */
  async function verarbeite(meldung) {
    const jetztMs = jetzt();
    let kalender = await aufraeumen(jetztMs);
    const ergebnis = meldung.art === "kuma" ? await kuma(meldung, jetztMs) : await server(meldung, jetztMs);
    kalender = kalender || Boolean(ergebnis.kalender);
    if (ergebnis.push) {
      try {
        kalender = (await pushen(ergebnis.push, jetztMs)).kalender || kalender;
      } catch (fehler) {
        // Der Termin steht; nur der Versand ging schief.
        console.error("Server-Alarm: Push fehlgeschlagen:", fehler?.message ?? fehler);
      }
    }
    if (kalender) ereignisse?.melde(["calendar_events"]);
    return ergebnis.aktion;
  }

  return { verarbeite, jetzt };
}
