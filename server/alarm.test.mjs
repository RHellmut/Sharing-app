// Meldungen der Server-Überwachung (alarm.mjs): HTTP, Ablauf, Push und Kalender.
//   cd server && npm test

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";

import { ALARM_TOKEN, PASSWORT, geraet, starteServer } from "./pruefhilfe.mjs";
import { bereinigen, dauerText, liesMeldung, ortszeit, tokenStimmt } from "./alarm.mjs";
import { liesEinstellungen } from "./server.mjs";

const MINUTE = 60_000;
const STUNDE = 60 * MINUTE;
const BEGINN = Date.UTC(2026, 11, 9, 14, 3, 12, 345); // 15:03 Uhr in Berlin

const kumaZeit = (ms) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
const kuma = (mehr = {}) => ({
  quelle: "uptime-kuma", monitor_id: 7, name: "dienst.example", status: 0, wichtig: true,
  zeit: kumaZeit(BEGINN), meldung: "[dienst.example] [🔴 Down] timeout of 48000ms exceeded", ...mehr,
});
const proxmox = (mehr = {}) => ({
  quelle: "proxmox-ve", titel: "vzdump backup status (pve1): backup failed", schwere: "error",
  zeit: Math.floor(BEGINN / 1000), typ: "vzdump", rechner: "pve1", ...mehr,
});

// Eine Umgebung: Server mit Attrappe für den Versand, zwei Konten mit je
// einem Gerät. Nur rene hat Servermeldungen eingeschaltet.
async function umgebung() {
  const uhr = { jetzt: BEGINN };
  const gesendet = [];
  const erloschen = new Set();
  const senden = async (abo, nachricht) => {
    if (erloschen.has(abo.endpoint)) throw Object.assign(new Error("weg"), { statusCode: 410 });
    gesendet.push({ endpoint: abo.endpoint, ...nachricht });
  };
  const s = await starteServer({ jetzt: () => uhr.jetzt, senden });
  await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
  await s.konten.anlegen({ name: "lisa", person: "person2", passwort: PASSWORT });
  await s.konten.servermeldungen((await s.konten.nachName("rene")).id, true);
  const abo = async (name, endpoint) => {
    const g = geraet(s.basis);
    await g.anmelden(name);
    await g.db({ tabelle: "push_subscriptions", aktion: "upsert", werte: { endpoint, p256dh: "p", auth: "a" } });
    return g;
  };
  await abo("rene", "https://push.example/rene");
  await abo("lisa", "https://push.example/lisa");

  const melden = async (koerper, { token = ALARM_TOKEN, kopf = {}, methode = "POST", roh } = {}) => {
    const k = { "Content-Type": "application/json", ...kopf };
    if (token !== null) k.Authorization = `Bearer ${token}`;
    const antwort = await fetch(`${s.basis}/api/server-alarm`, {
      method: methode, headers: k, body: methode === "GET" ? undefined : roh ?? JSON.stringify(koerper),
    });
    return { status: antwort.status, ...(await antwort.json().catch(() => ({}))) };
  };
  const termine = async () => (await s.db.query(
    "select id, title, date::text as date, date_end::text as date_end, time_start::text as time_start, " +
    "time_end::text as time_end, person, notes, reminder_minutes, reminder_at from public.calendar_events order by created_at, title",
  )).rows;
  const alarme = async () => (await s.db.query("select * from public.server_alarme order by beginn, zuletzt")).rows;
  const leeren = async () => {
    gesendet.length = 0;
    erloschen.clear();
    await s.db.query("delete from public.server_alarme");
    await s.db.query("delete from public.calendar_events");
    uhr.jetzt = BEGINN;
  };
  return { s, uhr, gesendet, erloschen, melden, termine, alarme, leeren, abo };
}

describe("Server-Alarm: Zugang", () => {
  let u;
  before(async () => { u = await umgebung(); });
  after(() => u.s.schliessen());

  test("ohne oder mit falschem Token 401, ohne Hinweis", async () => {
    const ohne = await u.melden(kuma(), { token: null });
    const falsch = await u.melden(kuma(), { token: "b".repeat(64) });
    assert.equal(ohne.status, 401);
    assert.equal(falsch.status, 401);
    assert.deepEqual(ohne.fehler, falsch.fehler);
    assert.equal(u.gesendet.length, 0);
  });

  test("GET 405, zu groß 413, kein JSON 415, unbekanntes Format und kaputtes JSON 422", async () => {
    assert.equal((await u.melden(null, { methode: "GET" })).status, 405);
    assert.equal((await u.melden(null, { roh: JSON.stringify({ ...kuma(), x: "y".repeat(20 * 1024) }) })).status, 413);
    assert.equal((await u.melden(kuma(), { kopf: { "Content-Type": "text/plain" } })).status, 415);
    assert.equal((await u.melden({ name: "x" })).status, 422);
    assert.equal((await u.melden({ quelle: "uptime-kuma", status: 0 })).status, 422);
    assert.equal((await u.melden(proxmox({ schwere: "kritisch" }))).status, 422);
    assert.equal((await u.melden(null, { roh: "{kaputt" })).status, 422);
    assert.equal((await u.melden(null, { roh: "[1]" })).status, 422);
  });

  test("application/json mit charset wird angenommen, ohne Anmeldung und ohne Origin", async () => {
    const a = await u.melden(kuma({ status: 2 }), { kopf: { "Content-Type": "application/json; charset=utf-8" } });
    assert.deepEqual(a, { status: 200, ok: true, aktion: "ignoriert" });
  });

  test("Protokoll und Antwort enthalten weder Token noch Inhalt", async () => {
    const zeilen = [];
    const alt = { log: console.log, error: console.error };
    console.log = (...x) => zeilen.push(x.join(" "));
    console.error = (...x) => zeilen.push(x.join(" "));
    try {
      await u.melden(kuma({ monitor_id: 99, name: "geheimer-dienst" }));
      await u.melden(kuma(), { token: "falsch-" + ALARM_TOKEN });
    } finally {
      Object.assign(console, alt);
    }
    const alles = zeilen.join("\n");
    assert.match(alles, /Server-Alarm \(uptime-kuma\): geoeffnet/, "Quelle und Aktion stehen drin");
    assert.ok(!alles.includes(ALARM_TOKEN), "kein Token");
    assert.ok(!alles.includes("geheimer-dienst") && !alles.includes("timeout"), "kein Inhalt");
  });

  test("Token-Wechsel: alter und neuer Token gelten; ohne Token ist der Endpunkt aus", async () => {
    const zwei = await starteServer({ einst: { alarmTokens: ["neu".padEnd(64, "0"), "alt".padEnd(64, "0")] } });
    const aus = await starteServer({ einst: { alarmTokens: [] } });
    try {
      for (const token of ["neu".padEnd(64, "0"), "alt".padEnd(64, "0")]) {
        const a = await fetch(`${zwei.basis}/api/server-alarm`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(kuma({ status: 3 })),
        });
        assert.equal(a.status, 200, token.slice(0, 3));
      }
      const a = await fetch(`${aus.basis}/api/server-alarm`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${ALARM_TOKEN}` }, body: JSON.stringify(kuma()),
      });
      assert.equal(a.status, 503);
    } finally {
      await zwei.schliessen();
      await aus.schliessen();
    }
  });
});

describe("Server-Alarm: Uptime Kuma", () => {
  let u;
  before(async () => { u = await umgebung(); });
  beforeEach(() => u.leeren());
  after(() => u.s.schliessen());

  test("Testnachricht: nur Push an Konten mit Servermeldungen, kein Kalender", async () => {
    const a = await u.melden(kuma({ status: -1, monitor_id: 0, name: "", zeit: "", meldung: "Haushalts-App Testing" }));
    assert.equal(a.aktion, "test");
    assert.deepEqual(u.gesendet.map((g) => [g.endpoint, g.title]), [["https://push.example/rene", "Testnachricht von Uptime Kuma"]]);
    assert.equal((await u.termine()).length, 0);
    assert.equal((await u.alarme()).length, 0);
  });

  test("Ausfall: ein Alarm, ein Termin, ein Push; die Wiederholung ändert nichts", async () => {
    const gemeldet = [];
    const melde = u.s.ereignisse.melde;
    u.s.ereignisse.melde = (t) => { gemeldet.push(...t); melde(t); };
    try {
      assert.equal((await u.melden(kuma())).aktion, "geoeffnet");
    } finally {
      u.s.ereignisse.melde = melde;
    }
    assert.deepEqual(gemeldet, ["calendar_events"], "offene Apps laden den Kalender neu");
    const [t] = await u.termine();
    assert.deepEqual(t, {
      id: t.id, title: "🔴 Ausfall: dienst.example", date: "2026-12-09", date_end: null, time_start: "15:03:00",
      time_end: null, person: "person1", notes: null, reminder_minutes: null, reminder_at: null,
    });
    assert.deepEqual(u.gesendet, [{ endpoint: "https://push.example/rene", title: "🔴 dienst.example ist nicht erreichbar", body: "seit 15:03 Uhr", tag: "server-kuma:7" }]);

    u.uhr.jetzt += 2 * MINUTE;
    assert.equal((await u.melden(kuma({ wichtig: false, zeit: kumaZeit(u.uhr.jetzt) }))).aktion, "wiederholung");
    assert.equal((await u.termine()).length, 1);
    assert.equal(u.gesendet.length, 1);
    const [alarm] = await u.alarme();
    assert.equal(alarm.status, "offen");
    assert.equal(alarm.zuletzt.getTime(), u.uhr.jetzt);
  });

  test("wieder erreichbar: Alarm zu, Termin mit Ende und Dauer, Push mit gleichem tag", async () => {
    await u.melden(kuma());
    u.uhr.jetzt = BEGINN + 12 * MINUTE;
    const a = await u.melden(kuma({ status: 1, zeit: kumaZeit(u.uhr.jetzt) }));
    assert.equal(a.aktion, "geschlossen");
    const [t] = await u.termine();
    assert.equal(t.title, "✅ dienst.example: 12 Min. ausgefallen");
    assert.deepEqual([t.date, t.time_start, t.date_end, t.time_end], ["2026-12-09", "15:03:00", "2026-12-09", "15:15:00"]);
    assert.deepEqual(u.gesendet[1], { endpoint: "https://push.example/rene", title: "✅ dienst.example wieder erreichbar", body: "nach 12 Min.", tag: "server-kuma:7" });
    assert.equal((await u.alarme())[0].status, "geschlossen");
  });

  test("wieder erreichbar ohne offenen Alarm, ausstehend, Wartung: nichts", async () => {
    for (const status of [1, 2, 3]) assert.equal((await u.melden(kuma({ status }))).aktion, "ignoriert", String(status));
    assert.equal(u.gesendet.length, 0);
    assert.equal((await u.termine()).length, 0);
  });

  test("neuer Ausfall ohne Entwarnung dazwischen: alter Termin „Ende unbekannt“, neuer Alarm mit Push", async () => {
    await u.melden(kuma());
    u.uhr.jetzt = BEGINN + 3 * STUNDE;
    assert.equal((await u.melden(kuma({ zeit: kumaZeit(u.uhr.jetzt) }))).aktion, "geoeffnet");
    const titel = (await u.termine()).map((t) => t.title);
    assert.deepEqual(titel, ["✅ dienst.example: Ende unbekannt", "🔴 Ausfall: dienst.example"]);
    assert.deepEqual((await u.alarme()).map((a) => a.status), ["geschlossen", "offen"]);
    assert.equal(u.gesendet.length, 2);
  });

  test("acht gleichzeitige Ausfallmeldungen öffnen nur einen Alarm", async () => {
    const antworten = await Promise.all(Array.from({ length: 8 }, (_, i) => u.melden(kuma({ wichtig: i === 0 }))));
    assert.deepEqual(antworten.map((a) => a.status), Array(8).fill(200));
    assert.equal((await u.alarme()).length, 1);
    assert.equal((await u.termine()).length, 1);
  });

  test("eine zweite Meldung zum selben Dienst wartet, bis die erste fertig ist", async () => {
    const halter = await u.s.db.connect();
    const sperre = "hashtext('server-alarm'), hashtext('kuma:7')";
    await halter.query(`select pg_advisory_lock(${sperre})`);
    let fertig = false;
    let laeuft;
    try {
      laeuft = u.melden(kuma()).then((a) => { fertig = true; return a; });
      await new Promise((weiter) => setTimeout(weiter, 300));
      assert.equal(fertig, false, "wartet auf die Sperre");
    } finally {
      await halter.query(`select pg_advisory_unlock(${sperre})`);
      halter.release();
    }
    assert.equal((await laeuft).aktion, "geoeffnet");
  });

  test("Termin vor der Entwarnung gelöscht: Schließen klappt, kein neuer Termin", async () => {
    await u.melden(kuma());
    await u.s.db.query("delete from public.calendar_events");
    u.uhr.jetzt += 5 * MINUTE;
    assert.equal((await u.melden(kuma({ status: 1, zeit: kumaZeit(u.uhr.jetzt) }))).aktion, "geschlossen");
    assert.equal((await u.termine()).length, 0);
    assert.equal(u.gesendet.length, 2, "die Entwarnung kommt trotzdem");
  });

  test("Ausfall ohne neue Meldung seit 7 Tagen: beim nächsten Aufruf „Ende unbekannt“", async () => {
    await u.melden(kuma());
    u.uhr.jetzt = BEGINN + 7 * 24 * STUNDE + MINUTE;
    await u.melden(kuma({ status: -1, monitor_id: 0, name: "", meldung: "Haushalts-App Testing" }));
    assert.equal((await u.alarme())[0].status, "geschlossen");
    assert.equal((await u.termine())[0].title, "✅ dienst.example: Ende unbekannt");
  });

  test("Zertifikatswarnung: Push und ganztägiger Termin, je Monitor einmal in 24 Stunden", async () => {
    const meldung = "[Nextcloud][https://wolke.example] Server certificate wolke.example will expire in 14 days";
    const a = await u.melden(kuma({ status: -1, monitor_id: 0, name: "", zeit: "", meldung }));
    assert.equal(a.aktion, "push");
    const [t] = await u.termine();
    assert.deepEqual([t.title, t.date, t.time_start], ["⚠️ Zertifikat Nextcloud läuft in 14 Tagen ab", "2026-12-09", null]);
    assert.deepEqual(u.gesendet.map((g) => [g.title, g.body]), [["⚠️ Zertifikat Nextcloud läuft in 14 Tagen ab", "Erneuerung prüfen"]]);
    u.uhr.jetzt += STUNDE;
    assert.equal((await u.melden(kuma({ status: -1, monitor_id: 0, name: "", zeit: "", meldung }))).aktion, "ignoriert");
    u.uhr.jetzt += 24 * STUNDE;
    assert.equal((await u.melden(kuma({ status: -1, monitor_id: 0, name: "", zeit: "", meldung }))).aktion, "push");
    assert.equal(u.gesendet.length, 2);
  });

  test("andere Meldung ohne Monitor: Push ohne Text der Meldung, einmal in 24 Stunden", async () => {
    const m = kuma({ status: -1, monitor_id: 0, name: "", meldung: "irgendetwas mit 192.0.2.10" });
    assert.equal((await u.melden(m)).aktion, "push");
    assert.equal((await u.melden(m)).aktion, "ignoriert");
    assert.deepEqual(u.gesendet.map((g) => g.title), ["Meldung von Uptime Kuma"]);
    assert.ok(!JSON.stringify(u.gesendet).includes("192.0.2.10"));
  });
});

describe("Server-Alarm: Proxmox", () => {
  let u;
  before(async () => { u = await umgebung(); });
  beforeEach(() => u.leeren());
  after(() => u.s.schliessen());

  test("Fehler: Push und Termin mit Uhrzeit; dieselbe Meldung nach 5 Minuten nicht, nach 11 Minuten wieder", async () => {
    assert.equal((await u.melden(proxmox())).aktion, "push");
    const [t] = await u.termine();
    assert.deepEqual([t.title, t.date, t.time_start, t.time_end], ["🔴 Server: vzdump backup status (pve1): backup failed", "2026-12-09", "15:03:00", null]);
    assert.deepEqual(u.gesendet.map((g) => [g.title, g.body]), [["🔴 Server-Fehler", "vzdump backup status (pve1): backup failed"]]);
    u.uhr.jetzt += 5 * MINUTE;
    assert.equal((await u.melden(proxmox())).aktion, "ignoriert");
    u.uhr.jetzt += 6 * MINUTE;
    assert.equal((await u.melden(proxmox())).aktion, "push");
    assert.equal(u.gesendet.length, 2);
    assert.equal((await u.termine()).length, 2);
  });

  test("tag: gleiche Meldung gleicher tag, Meldungen mit anderer Seriennummer eigener tag, ohne Klartext", async () => {
    await u.melden(proxmox({ titel: "smartd: Laufwerk S7XXNJ0W111111 meldet Fehler" }));
    await u.melden(proxmox({ titel: "smartd: Laufwerk S7XXNJ0W222222 meldet Fehler" }));
    u.uhr.jetzt += 11 * MINUTE;
    await u.melden(proxmox({ titel: "smartd: Laufwerk S7XXNJ0W111111 meldet Fehler" }));
    const tags = u.gesendet.map((g) => g.tag);
    assert.equal(u.gesendet[0].body, u.gesendet[1].body, "der sichtbare Text ist gleich");
    assert.notEqual(tags[0], tags[1], "verschiedene Alarme ersetzen sich nicht");
    assert.equal(tags[0], tags[2], "dieselbe Meldung ersetzt sich");
    assert.match(tags[0], /^server-proxmox-ve:[0-9a-f]{16}$/);
  });

  test("Zeit in Millisekunden oder weit weg: Termin zur Zeit des Eingangs statt Fehler", async () => {
    assert.equal((await u.melden(proxmox({ zeit: BEGINN }))).aktion, "push");
    u.uhr.jetzt += 11 * MINUTE;
    assert.equal((await u.melden(kuma({ zeit: "1999-01-01 00:00:00.000" }))).aktion, "geoeffnet");
    const t = await u.termine();
    assert.deepEqual(t.map((x) => [x.date, x.time_start]), [["2026-12-09", "15:03:00"], ["2026-12-09", "15:14:00"]]);
  });

  test("Systemmail (unknown) stündlich: ein Push in 24 Stunden, kein Termin", async () => {
    const m = proxmox({ schwere: "unknown", titel: "Cron <root@pve1> /usr/local/sbin/backup-ssd-pruefen", typ: "system-mail" });
    for (let i = 0; i < 5; i++) {
      await u.melden(m);
      u.uhr.jetzt += STUNDE;
    }
    assert.deepEqual(u.gesendet.map((g) => g.title), ["⚠️ Server-Warnung"]);
    assert.equal((await u.termine()).length, 0);
  });

  test("Warnung nur Push; info (Testnachricht) nur Push", async () => {
    await u.melden(proxmox({ schwere: "warning", titel: "Package updates available" }));
    await u.melden(proxmox({ schwere: "info", titel: "Test notification", quelle: "proxmox-backup" }));
    assert.deepEqual(u.gesendet.map((g) => g.title), ["⚠️ Server-Warnung", "ℹ️ Server-Meldung"]);
    assert.equal((await u.termine()).length, 0);
  });

  test("Adressen, Rechnernamen und Seriennummern stehen weder im Push noch im Kalender", async () => {
    const titel = "smartd 192.0.2.10 https://host.example/x nas.intern S7XXNJ0W123456 fd00::1 auf pve1";
    await u.melden(proxmox({ titel }));
    const sichtbar = JSON.stringify([u.gesendet, await u.termine()]);
    for (const teil of ["192.0.2.10", "host.example", "nas.intern", "S7XXNJ0W123456", "fd00::1"]) {
      assert.ok(!sichtbar.includes(teil), teil);
    }
    assert.equal(u.gesendet[0].body, "smartd … auf pve1");
  });
});

describe("Server-Alarm: Geräte", () => {
  let u;
  before(async () => { u = await umgebung(); });
  beforeEach(() => u.leeren());
  after(() => u.s.schliessen());

  test("Lisa bekommt nie etwas, ein gesperrtes Konto auch nicht", async () => {
    await u.melden(proxmox());
    assert.deepEqual(u.gesendet.map((g) => g.endpoint), ["https://push.example/rene"]);
    const rene = await u.s.konten.nachName("rene");
    await u.s.konten.sperren(rene.id, true);
    try {
      u.uhr.jetzt += STUNDE;
      await u.melden(proxmox());
      assert.equal(u.gesendet.length, 1);
    } finally {
      await u.s.konten.sperren(rene.id, false);
      // Sperren hat das Abo ungültig gemacht: Gerät neu eintragen.
      await u.abo("rene", "https://push.example/rene");
    }
  });

  test("Gerät erloschen (410): Abo gelöscht, Hinweis im Kalender, einmal am Tag", async () => {
    const vorher = await u.s.db.query("select 1 from public.push_subscriptions where endpoint = 'https://push.example/rene'");
    assert.equal(vorher.rowCount, 1, "das Gerät ist eingetragen");
    u.erloschen.add("https://push.example/rene");
    await u.melden(proxmox({ schwere: "warning" }));
    assert.equal((await u.s.db.query("select 1 from public.push_subscriptions where endpoint = 'https://push.example/rene'")).rowCount, 0);
    assert.deepEqual((await u.termine()).map((t) => [t.title, t.time_start]), [["⚠️ Server-Push: Gerät neu eintragen", null]]);
    u.uhr.jetzt += STUNDE;
    await u.melden(proxmox({ schwere: "warning", titel: "noch eine Warnung" }));
    assert.equal((await u.termine()).length, 1, "nur ein Hinweis am Tag");
  });

  test("kein Gerät: kein Push, der Termin zum Fehler steht trotzdem", async () => {
    await u.s.db.query("delete from public.push_subscriptions");
    assert.equal((await u.melden(proxmox())).aktion, "push");
    assert.equal(u.gesendet.length, 0);
    assert.deepEqual((await u.termine()).map((t) => t.title).sort(), ["⚠️ Server-Push: Gerät neu eintragen", "🔴 Server: vzdump backup status (pve1): backup failed"].sort());
    await u.abo("rene", "https://push.example/rene");
  });

  test("niemand hat Servermeldungen eingeschaltet: kein Push, kein Hinweis", async () => {
    const rene = await u.s.konten.nachName("rene");
    await u.s.konten.servermeldungen(rene.id, false);
    try {
      await u.melden(proxmox({ schwere: "warning" }));
      assert.equal(u.gesendet.length, 0);
      assert.equal((await u.termine()).length, 0);
    } finally {
      await u.s.konten.servermeldungen(rene.id, true);
    }
  });
});

describe("Server-Alarm: Hilfen", () => {
  test("bereinigen", () => {
    assert.equal(bereinigen("Backup von 10.0.0.5 nach pbs.home.arpa fehlgeschlagen"), "Backup von … nach … fehlgeschlagen");
    assert.equal(bereinigen("Laufwerk nvme-Beispiel_SSD_1TB_S7KHNJ0W123456X fehlt"), "Laufwerk nvme-Beispiel_SSD_1TB_… fehlt");
    assert.equal(bereinigen("ZFS-Pool rpool auf pve1.home.arpa", "pve1.home.arpa"), "ZFS-Pool rpool auf pve1.home.arpa");
    assert.equal(bereinigen("Sicherung um 03:00:12 fertig, Version 9.3"), "Sicherung um 03:00:12 fertig, Version 9.3");
    assert.equal(bereinigen("Adresse 2001:db8:0:1::5 und aa:bb:cc:dd:ee:ff"), "Adresse … und …");
    assert.equal(bereinigen("Zeile\u0007 mit\nSteuerzeichen"), "Zeile mit Steuerzeichen");
    assert.equal(bereinigen("\u001b[31mFehler\u001b[0m beim Lauf"), "Fehler beim Lauf");
  });

  test("Dauer und Ortszeit", () => {
    assert.equal(dauerText(30_000), "unter 1 Min.");
    assert.equal(dauerText(12 * MINUTE), "12 Min.");
    assert.equal(dauerText(125 * MINUTE), "2 Std. 5 Min.");
    assert.equal(dauerText(2 * STUNDE), "2 Std.");
    assert.equal(dauerText(27 * STUNDE), "1 Tag 3 Std.");
    assert.deepEqual(ortszeit(Date.UTC(2026, 6, 1, 22, 30)), { datum: "2026-07-02", zeit: "00:30" });
    assert.deepEqual(ortszeit(Date.UTC(2026, 11, 31, 23, 30)), { datum: "2027-01-01", zeit: "00:30" });
  });

  test("Tokens aus der Umgebung: zu kurze gelten nicht", () => {
    const lang = "c".repeat(64);
    assert.deepEqual(liesEinstellungen({ SERVER_ALARM_TOKEN: ` ${lang} `, SERVER_ALARM_TOKEN_ALT: "kurz" }).alarmTokens, [lang]);
    assert.deepEqual(liesEinstellungen({}).alarmTokens, []);
  });

  test("Meldung lesen: Zeit fehlt → jetzt; Token in konstanter Zeit", () => {
    assert.equal(liesMeldung(kuma({ zeit: "" }), 1234).zeit, 1234);
    assert.equal(liesMeldung(proxmox({ zeit: "x" }), 1234).zeit, 1234);
    assert.equal(liesMeldung(proxmox({ zeit: BEGINN }), BEGINN).zeit, BEGINN, "Millisekunden statt Sekunden");
    assert.equal(liesMeldung(proxmox({ zeit: -5 }), BEGINN).zeit, BEGINN);
    assert.equal(liesMeldung(proxmox({ zeit: Math.floor(BEGINN / 1000) - 3600 }), BEGINN).zeit, BEGINN - BEGINN % 1000 - 3600_000);
    assert.equal(liesMeldung(kuma({ status: 0, monitor_id: 0 }), 1), null);
    assert.ok(tokenStimmt(`Bearer ${ALARM_TOKEN}`, [ALARM_TOKEN]));
    assert.ok(!tokenStimmt(`Bearer ${ALARM_TOKEN} `, [ALARM_TOKEN]));
    assert.ok(!tokenStimmt(ALARM_TOKEN, [ALARM_TOKEN]));
    assert.ok(!tokenStimmt("Bearer x", ["", null]));
  });
});
