// Tests der App-Anbindung (src/serverClient.ts) gegen den echten Server:
// Die App ruft den Client genau so wie bisher supabase-js. Geprüft wird,
// dass die Ergebnisse die Form haben, auf die sich storage.ts verlässt.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { erstelleServerClient } from "../src/serverClient.ts";
import { PASSWORT, starteServer, uuid } from "./pruefhilfe.mjs";

// fetch mit Cookie-Speicher und Herkunft, wie ein Browser auf der Seite der App
function browser(basis) {
  let cookie = "";
  const holen = async (adresse, init = {}) => {
    const kopf = new Headers(init.headers || {});
    if (cookie) kopf.set("Cookie", cookie);
    if (init.method && init.method !== "GET") kopf.set("Origin", basis);
    const antwort = await fetch(adresse, { ...init, headers: kopf, duplex: init.body instanceof Blob ? undefined : init.duplex });
    const gesetzt = antwort.headers.get("set-cookie");
    if (gesetzt) cookie = gesetzt.split(";")[0].endsWith("=") ? "" : gesetzt.split(";")[0];
    return antwort;
  };
  return { holen, vergiss: () => { cookie = ""; } };
}

// Dieselbe Prüfung wie in src/storage.ts
const istAblehnung = (code) => Boolean(code && (/^[0-9A-Z]{5}$/.test(code) || code.startsWith("PGRST")));

describe("App-Anbindung an den eigenen Server", () => {
  let s, b, supabase;
  before(async () => {
    s = await starteServer();
    await s.konten.anlegen({ name: "rene", person: "person1", passwort: PASSWORT });
    b = browser(s.basis);
    supabase = erstelleServerClient({ basis: s.basis, holen: b.holen, ereignisQuelle: () => ({ close() {}, readyState: 0 }) });
  });
  after(() => s.schliessen());

  const ausgabe = (mehr = {}) => ({
    id: uuid(), description: "Einkauf", amount: 19.99, category_id: "rewe", paid_by: "person2", split_ratio: 0.5,
    date: "2026-12-11", receipt_path: null, notes: null, created_at: new Date().toISOString(), ...mehr,
  });

  test("Sitzung: abgemeldet, anmelden, angemeldet", async () => {
    assert.deepEqual(await supabase.sitzung(), { art: "abgemeldet" });
    const falsch = await supabase.anmelden("rene", "falsches-passwort-1");
    assert.equal(falsch.konto, null);
    assert.match(falsch.fehler, /stimmt nicht/);
    let gemeldet = 0;
    const ab = supabase.beiAnmeldung(() => { gemeldet += 1; });
    const gut = await supabase.anmelden("rene", PASSWORT);
    ab();
    assert.deepEqual(gut.konto, { name: "rene", person: "person1" });
    assert.equal(gemeldet, 1);
    const auskunft = await supabase.sitzung();
    assert.equal(auskunft.art, "angemeldet");
    assert.equal(auskunft.sitzung.pushSchluessel, "oeffentlicher-test-schluessel");
  });

  test("lesen, anlegen, ändern, löschen in der Form von supabase-js", async () => {
    const e = ausgabe();
    assert.deepEqual(await supabase.from("expenses").insert(e), { data: null, error: null });
    const liste = await supabase.from("expenses")
      .select("id, description, amount, category_id, paid_by, split_ratio, date, notes, created_at, receipt_path")
      .order("created_at", { ascending: false });
    assert.equal(liste.error, null);
    assert.equal(liste.data[0].id, e.id);
    assert.strictEqual(liste.data[0].amount, 19.99);

    const eine = await supabase.from("expenses").select("receipt_path").eq("id", e.id).single();
    assert.deepEqual(eine, { data: { receipt_path: null }, error: null });
    const keine = await supabase.from("expenses").select("receipt_path").eq("id", uuid()).single();
    assert.equal(keine.data, null);
    assert.equal(keine.error.code, "PGRST116");

    const geaendert = await supabase.from("expenses").update({ amount: 5, receipt_path: "x/y.jpg" }).eq("id", e.id);
    assert.deepEqual(geaendert, { data: null, error: null });
    const geloescht = await supabase.from("expenses").delete().eq("id", e.id).select("receipt_path");
    assert.deepEqual(geloescht, { data: [{ receipt_path: "x/y.jpg" }], error: null });
    const mehrere = await supabase.from("expenses").delete().in("id", [uuid(), uuid()]).select("receipt_path");
    assert.deepEqual(mehrere, { data: [], error: null });
  });

  test("Einstellungen, Verträge, Fixkosten, Länder, Push-Abo", async () => {
    const namen = await supabase.from("settings").select("*").eq("id", 1).single();
    assert.equal(typeof namen.data.person1_name, "string");
    assert.equal((await supabase.from("settings").update({ person1_name: "A", person2_name: "B" }).eq("id", 1)).error, null);
    assert.equal((await supabase.from("fixkosten").upsert({ key: "miete", person1_amount: 1, person2_amount: 2 })).error, null);
    const strom = await supabase.from("vertraege").delete().eq("key", "strom").select("key");
    assert.deepEqual(strom, { data: [], error: null }, "0 Zeilen: storage.ts meldet „keine Berechtigung“");
    assert.equal((await supabase.from("visited_countries").insert({ country_code: "276" })).error, null);
    assert.equal((await supabase.from("visited_countries").delete().eq("country_code", "276")).error, null);
    assert.equal((await supabase.from("push_subscriptions").upsert({ endpoint: "https://push.example/x", p256dh: "p", auth: "a" })).error, null);
    assert.equal((await supabase.from("push_subscriptions").delete().eq("endpoint", "https://push.example/x")).error, null);
  });

  test("der Ausgang unterscheidet: Server lehnt ab, doppelt gesendet, später noch einmal", async () => {
    const e = ausgabe();
    await supabase.from("expenses").insert(e);
    const doppelt = await supabase.from("expenses").insert(e);
    assert.equal(doppelt.error.code, "23505", "doppelter Schlüssel: der frühere Versuch kam an");
    const kaputt = await supabase.from("expenses").insert(ausgabe({ amount: "viel" }));
    assert.ok(istAblehnung(kaputt.error.code), `Ablehnung: ${kaputt.error.code}`);

    // Server nicht erreichbar: kein Code, kein Wurf (wie supabase-js)
    const weg = erstelleServerClient({ basis: "http://127.0.0.1:9", holen: b.holen });
    const offline = await weg.from("expenses").insert(ausgabe());
    assert.equal(offline.data, null);
    assert.equal(istAblehnung(offline.error.code), false);
    assert.equal(offline.error.status, undefined);
    assert.deepEqual(await weg.sitzung(), { art: "unerreichbar" });

    // Hängende Verbindung: nach der Frist "nicht erreichbar", kein endloses Warten
    const haengt = erstelleServerClient({
      basis: s.basis,
      holen: (_adresse, init) => new Promise((_, abgelehnt) => {
        init.signal.addEventListener("abort", () => abgelehnt(Object.assign(new Error("abgebrochen"), { name: "AbortError" })));
      }),
    });
    const start = Date.now();
    assert.deepEqual(await haengt.sitzung(50), { art: "unerreichbar" });
    assert.ok(Date.now() - start < 2000);

    // Datenbank weg: 503 ohne Code
    const echt = s.db.query.bind(s.db);
    s.db.query = async (text, werte) => {
      if (/insert into public\.expenses/.test(text)) throw Object.assign(new Error("Neustart"), { code: "57P01" });
      return echt(text, werte);
    };
    const ausfall = await supabase.from("expenses").insert(ausgabe());
    s.db.query = echt;
    assert.equal(istAblehnung(ausfall.error.code), false);
    assert.equal(ausfall.error.status, undefined);
  });

  test("Dateien: hochladen, laden, löschen; Ablehnung trägt den Status", async () => {
    const pfad = `${uuid()}/${uuid()}.jpg`;
    const hoch = await supabase.storage.from("receipts").upload(pfad, new Blob(["bilddaten"], { type: "image/jpeg" }), { contentType: "image/jpeg" });
    assert.deepEqual(hoch, { data: { path: pfad }, error: null });
    const geladen = await supabase.storage.from("receipts").download(pfad);
    assert.equal(geladen.error, null);
    assert.equal(geladen.data.type, "image/jpeg");
    assert.equal(await geladen.data.text(), "bilddaten");
    const pdf = `${uuid()}/Vertrag.pdf`;
    await supabase.storage.from("documents").upload(pdf, new Blob(["%PDF"], { type: "application/pdf" }));
    assert.equal((await supabase.storage.from("documents").download(pdf)).data.type, "application/pdf");

    const doppelt = await supabase.storage.from("receipts").upload(pfad, new Blob(["x"]));
    assert.equal(doppelt.error.status, 409);
    const gross = await supabase.storage.from("receipts").upload(`${uuid()}/gross.jpg`, new Blob([new Uint8Array(2 * 1024 * 1024)]));
    assert.equal(gross.error.status, 413, "zu groß: der Ausgang speichert die Ausgabe dann ohne Beleg");
    // storage.ts wirft den Fehler weiter und zeigt err.message: Das braucht einen echten Error
    assert.ok(gross.error instanceof Error);
    assert.match(`Dokument konnte nicht hochgeladen werden: ${gross.error instanceof Error ? gross.error.message : String(gross.error)}`, /zu groß/);

    assert.equal((await supabase.storage.from("receipts").remove([pfad])).error, null);
    const fehlt = await supabase.storage.from("receipts").download(pfad);
    assert.equal(fehlt.data, null);
    assert.equal(fehlt.error.status, 404);
    const link = await supabase.storage.from("documents").createSignedUrl(pdf, 300);
    assert.equal(link.data.signedUrl, `${s.basis}/api/dateien/documents/${pdf}`);
  });

  test("nicht mehr angemeldet: kein Code, kein Status, die App erfährt es", async () => {
    let abgemeldet = 0;
    const ab = supabase.beiAbmeldung(() => { abgemeldet += 1; });
    b.vergiss();
    const e = ausgabe();
    const antwort = await supabase.from("expenses").insert(e);
    assert.equal(antwort.data, null);
    assert.equal(istAblehnung(antwort.error.code), false, "die Ausgabe bleibt im Ausgang");
    const beleg = await supabase.storage.from("receipts").upload(`${e.id}/${uuid()}.jpg`, new Blob(["x"]));
    assert.equal(beleg.error.status, undefined, "kein 4xx: der Beleg wird nicht verworfen");
    assert.equal(abgemeldet, 2);
    ab();
    await supabase.anmelden("rene", PASSWORT);
    assert.equal((await supabase.from("expenses").insert(e)).error, null, "nach der Anmeldung geht dieselbe Ausgabe durch");
  });

  test("Live-Abgleich: Meldungen je Tabelle, nach einer Unterbrechung alles neu", async () => {
    const quellen = [];
    const klient = erstelleServerClient({
      basis: s.basis, holen: b.holen,
      ereignisQuelle: (adresse) => {
        const q = { adresse, readyState: 0, geschlossen: false, close() { this.geschlossen = true; this.readyState = 2; } };
        quellen.push(q);
        return q;
      },
    });
    const gerufen = [];
    const kanal = klient.channel("db-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "expenses" }, () => gerufen.push("expenses"))
      .on("postgres_changes", { event: "*", schema: "public", table: "documents" }, () => gerufen.push("documents"))
      .subscribe();
    assert.equal(quellen.length, 1);
    assert.equal(quellen[0].adresse, `${s.basis}/api/ereignisse`);
    quellen[0].onopen();
    assert.deepEqual(gerufen, [], "beim ersten Verbinden lädt die App ohnehin selbst");
    quellen[0].onmessage({ data: '{"tabelle":"expenses"}' });
    quellen[0].onmessage({ data: '{"tabelle":"shopping_items"}' });
    quellen[0].onmessage({ data: "kaputt" });
    assert.deepEqual(gerufen, ["expenses"]);
    quellen[0].onopen();
    assert.deepEqual(gerufen, ["expenses", "expenses", "documents"], "nach einer Unterbrechung: alle Tabellen neu");
    await klient.removeChannel(kanal);
    assert.equal(quellen[0].geschlossen, true);
    assert.equal(quellen.length, 1);
  });
});
