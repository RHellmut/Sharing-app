// Push-Erinnerungen für Kalendertermine. Ersetzt die Supabase-Funktion
// send-notifications: gleiche Regeln, aber als Zeitplan im Server statt
// als Aufruf von außen.
//
// Einmal je Minute: Welche Erinnerung ist seit dem letzten Mal fällig
// geworden? Jede wird einmal an die Geräte aller nicht gesperrten Konten
// verschickt und in
// sent_push_notifications vermerkt. Der Push-Dienst des Geräts (Apple,
// Google, Mozilla) sieht nur verschlüsselte Nachrichten.

import { sendNotification } from "web-push";

import { kontoStand } from "./anmeldung.mjs";

// Eine Erinnerung geht zu ihrer Zeit raus, nicht früher (der Takt ist eine
// Minute). War der Server gerade aus, wird sie bis zu 10 Minuten nachgeholt.
const NACHHOLEN_MS = 10 * 60_000;

// Versatz der Ortszeit (Mitteleuropa) zu UTC in Stunden: 2 in der
// Sommerzeit, sonst 1. Sommerzeit: letzter Sonntag im März, 01:00 UTC, bis
// letzter Sonntag im Oktober, 01:00 UTC.
export function ortszeitVersatz(utc) {
  const jahr = utc.getUTCFullYear();
  const letzterSonntag = (monat) => {
    const tag = new Date(Date.UTC(jahr, monat, 31));
    tag.setUTCDate(31 - tag.getUTCDay());
    return tag.getTime() + 3600_000;
  };
  const t = utc.getTime();
  return t >= letzterSonntag(2) && t < letzterSonntag(9) ? 2 : 1;
}

// "YYYY-MM-DD" und "HH:MM" in Ortszeit -> UTC in Millisekunden
/** Datum "YYYY-MM-DD" und Uhrzeit "HH:MM" in mitteleuropäischer Ortszeit. */
export function ortszeit(ms) {
  const ort = new Date(ms + ortszeitVersatz(new Date(ms)) * 3_600_000).toISOString();
  return { datum: ort.slice(0, 10), zeit: ort.slice(11, 16) };
}

export function ortszeitNachUtc(datum, zeit, versatz) {
  const [j, m, t] = String(datum).split("-").map(Number);
  const [h, min] = String(zeit).split(":").map(Number);
  return Date.UTC(j, m - 1, t, h - versatz, min);
}

export function titelFuer(minutenVorher, termin) {
  if (minutenVorher === null) return `🔔 Erinnerung: ${termin}`;
  if (minutenVorher === 0) return `⏰ Jetzt: ${termin}`;
  if (minutenVorher < 60) return `⏰ In ${minutenVorher} Min: ${termin}`;
  if (minutenVorher < 1440) return `⏰ In ${minutenVorher / 60} Std: ${termin}`;
  return `📅 Morgen: ${termin}`;
}

// Welche Erinnerungen sind jetzt dran? termine: Zeilen aus calendar_events.
export function faelligeErinnerungen(termine, jetztMs) {
  const versatz = ortszeitVersatz(new Date(jetztMs));
  const imFenster = (ms) => Number.isFinite(ms) && ms > jetztMs - NACHHOLEN_MS && ms <= jetztMs;
  const faellig = [];
  for (const termin of termine) {
    if (termin.reminder_minutes !== null && termin.reminder_minutes !== undefined) {
      const minuten = Number(termin.reminder_minutes);
      // Ganztägige Termine: 09:00 als Bezugszeit
      const bezug = termin.time_start ? String(termin.time_start).slice(0, 5) : "09:00";
      const wann = ortszeitNachUtc(String(termin.date).slice(0, 10), bezug, versatz) - minuten * 60_000;
      if (imFenster(wann)) faellig.push({ termin, schluessel: `m${minuten}`, minutenVorher: minuten });
    }
    if (termin.reminder_at) {
      const [datum, zeit] = String(termin.reminder_at).split(" ");
      if (datum && zeit && imFenster(ortszeitNachUtc(datum, zeit, versatz))) {
        faellig.push({ termin, schluessel: "at", minutenVorher: null });
      }
    }
  }
  return faellig;
}

export function nachrichtFuer({ termin, schluessel, minutenVorher }, namen) {
  const wer = termin.person === "person1" ? namen.person1 : termin.person === "person2" ? namen.person2 : "Euch beiden";
  const uhrzeit = termin.time_start ? `${String(termin.time_start).slice(0, 5)} Uhr · ` : "";
  return {
    title: titelFuer(minutenVorher, termin.title),
    body: `${uhrzeit}${wer}`,
    tag: `event-${termin.id}-${schluessel}`,
  };
}

// Versand über Web Push. absender: "mailto:…" oder eine https-Adresse.
export function erstelleVersand({ oeffentlich, privat, absender }) {
  const vapid = { subject: absender, publicKey: oeffentlich, privateKey: privat };
  return async (abo, nachricht) => {
    await sendNotification(
      { endpoint: abo.endpoint, keys: { p256dh: abo.p256dh, auth: abo.auth } },
      JSON.stringify(nachricht),
      { vapidDetails: vapid, TTL: 3600, timeout: 15_000 },
    );
  };
}

// Verschickt eine Nachricht an Abos. Abos, die der Push-Dienst als erloschen
// meldet (404, 410), werden gelöscht. Gibt die Zahl der Zustellungen und die
// Zahl der gelöschten Abos zurück.
export async function sendeAnAbos(db, senden, abos, nachricht) {
  let zugestellt = 0;
  let erloschen = 0;
  for (const abo of abos) {
    try {
      await senden(abo, nachricht);
      zugestellt += 1;
    } catch (fehler) {
      const status = fehler?.statusCode;
      if (status === 404 || status === 410) {
        await db.query("delete from public.push_subscriptions where endpoint = $1", [abo.endpoint]);
        erloschen += 1;
      } else {
        console.error("Push fehlgeschlagen:", status ?? fehler?.message ?? "unbekannt");
      }
    }
  }
  return { zugestellt, erloschen };
}

// Die Abos, die noch gelten: Das Konto gibt es, es ist nicht gesperrt, und
// die Anmeldung, mit der das Abo angelegt wurde, gilt noch (kontoStand).
// Alle anderen werden gelöscht: Abgemeldete Geräte bekommen nichts mehr.
export async function gueltigeAbos(db, konten) {
  const alle = (await db.query("select endpoint, p256dh, auth, konto_id, konto_stand from public.push_subscriptions")).rows;
  if (!alle.length) return [];
  const staende = new Map((await konten.alle()).filter((k) => !k.gesperrt).map((k) => [k.id, kontoStand(k)]));
  const gueltig = alle.filter((abo) => abo.konto_id && staende.get(abo.konto_id) === abo.konto_stand);
  const verfallen = alle.filter((abo) => !gueltig.includes(abo)).map((abo) => abo.endpoint);
  if (verfallen.length) await db.query("delete from public.push_subscriptions where endpoint = any($1::text[])", [verfallen]);
  return gueltig;
}

export function erstelleErinnerungen({ db, konten, senden, jetzt = Date.now }) {
  let laeuft = false;

  // Ein Durchgang. Gibt die verschickten Erinnerungen zurück (für Tests).
  async function lauf() {
    if (laeuft) return [];
    laeuft = true;
    try {
      const termine = (await db.query(
        "select id, title, date::text as date, time_start::text as time_start, person, reminder_minutes, reminder_at " +
        "from public.calendar_events where reminder_minutes is not null or reminder_at is not null",
      )).rows;
      const faellig = faelligeErinnerungen(termine, jetzt());
      if (!faellig.length) return [];

      // Vor dem Vermerken: Fällt die Kontenliste gerade aus, bleibt die
      // Erinnerung für den nächsten Durchgang stehen.
      const abos = await gueltigeAbos(db, konten);
      const namenZeile = (await db.query("select person1_name, person2_name from public.settings where id = 1")).rows[0];
      const namen = { person1: namenZeile?.person1_name ?? "Person 1", person2: namenZeile?.person2_name ?? "Person 2" };
      const verschickt = [];
      for (const erinnerung of faellig) {
        // Erst vermerken, dann senden: Zwei Durchgänge schicken nie doppelt.
        const neu = await db.query(
          "insert into public.sent_push_notifications (event_id, reminder_key) values ($1::uuid, $2) on conflict do nothing",
          [erinnerung.termin.id, erinnerung.schluessel],
        );
        if (neu.rowCount === 0) continue;
        const nachricht = nachrichtFuer(erinnerung, namen);
        const { zugestellt } = await sendeAnAbos(db, senden, abos, nachricht);
        verschickt.push({ ...nachricht, zugestellt });
      }
      return verschickt;
    } finally {
      laeuft = false;
    }
  }

  let takt = null;
  return {
    lauf,
    starten(abstandMs = 60_000) {
      takt = setInterval(() => {
        lauf().catch((fehler) => console.error("Erinnerungen:", fehler.message));
      }, abstandMs);
      takt.unref();
    },
    stoppen() {
      if (takt) clearInterval(takt);
    },
  };
}
