// Anmeldung: ein Konto je Person, ein langlebiges Cookie je Gerät.
//
// Diese Datei, kontendb.mjs und konto.mjs sind in mehreren Apps gleich, die
// sich eine Kontenliste teilen: gleicher Name und gleiches Passwort überall,
// Sperren und ein neues Passwort wirken in allen. Änderungen dort nachziehen.
//
// - Passwörter liegen nur als scrypt-Hash in der Tabelle konten
//   (kontendb.mjs).
// - Die Sitzung steht im Cookie selbst: Konto, Ablaufzeit und ein HMAC mit
//   SITZUNG_SCHLUESSEL. Der Server merkt sich keine Sitzungen. In den HMAC
//   fließen der Hash des Passworts und die Sitzungsnummer des Kontos ein:
//   Ein neues Passwort meldet alle Geräte dieses Kontos ab, Sperren ebenso
//   (auch über ein späteres Entsperren hinaus). Ein gesperrtes Konto gilt
//   sofort als abgemeldet.
// - Abmelden löscht nur das Cookie auf dem Gerät. Wer den Wert vorher
//   kopiert hat, bleibt angemeldet, bis das Passwort geändert oder das Konto
//   gesperrt wird.
// - Die Bremse begrenzt Fehlversuche je Adresse, je Konto und insgesamt.

import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

export const MIN_PASSWORT = 12;
export const MAX_PASSWORT = 200;
export const MIN_SCHLUESSEL = 32;
export const COOKIE = "__Host-sitzung";

const HASH_FORM = /^scrypt:([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{43})$/;
const NAME_FORM = /^[\p{L}\p{N}._-]{2,32}$/u;
const UUID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const bytes = (passwort) => Buffer.from(String(passwort).normalize("NFKC"), "utf8");

// Anmeldename in der gespeicherten Form: ohne Rand, klein. null, wenn er
// nicht erlaubt ist.
export function nameNormal(name) {
  const n = String(name ?? "").normalize("NFKC").trim().toLowerCase();
  return NAME_FORM.test(n) ? n : null;
}

export function passwortErlaubt(passwort) {
  const laenge = [...String(passwort ?? "").normalize("NFKC")].length;
  return laenge >= MIN_PASSWORT && laenge <= MAX_PASSWORT;
}

export function hashGueltig(hash) {
  return HASH_FORM.test(String(hash || ""));
}

export async function passwortHash(passwort, salz = randomBytes(16)) {
  const h = await scryptAsync(bytes(passwort), salz, 32);
  return `scrypt:${salz.toString("base64url")}:${h.toString("base64url")}`;
}

export async function passwortStimmt(passwort, hash) {
  const m = HASH_FORM.exec(String(hash || ""));
  if (!m) return false;
  const soll = Buffer.from(m[2], "base64url");
  const ist = await scryptAsync(bytes(passwort), Buffer.from(m[1], "base64url"), 32);
  return timingSafeEqual(ist, soll);
}

// Gegen diesen Hash wird gerechnet, wenn es das Konto nicht gibt: Die
// Antwort dauert dann gleich lang und verrät nicht, welche Namen es gibt.
const LEER_HASH = "scrypt:AAAAAAAAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

// Konten in der Datenbank.
export function erstelleKonten(db) {
  const FELDER = "id, name, person, passwort_hash, gesperrt, servermeldungen, sitzung_nr";
  return {
    // Wirft, wenn die Kontenliste nicht erreichbar ist (Gesundheitscheck).
    async erreichbar() {
      await db.query("select 1 from public.konten limit 1");
    },
    async nachId(id) {
      if (!UUID_FORM.test(String(id))) return null;
      return (await db.query(`select ${FELDER} from public.konten where id = $1::uuid`, [id])).rows[0] ?? null;
    },
    async nachName(name) {
      const n = nameNormal(name);
      if (!n) return null;
      return (await db.query(`select ${FELDER} from public.konten where name = $1`, [n])).rows[0] ?? null;
    },
    async alle() {
      return (await db.query(`select ${FELDER}, created_at from public.konten order by created_at`)).rows;
    },
    async anlegen({ name, person, passwort }) {
      const hash = await passwortHash(passwort);
      return (await db.query(
        `insert into public.konten (name, person, passwort_hash) values ($1, $2, $3) returning ${FELDER}`,
        [name, person, hash],
      )).rows[0];
    },
    async passwortSetzen(id, passwort) {
      const hash = await passwortHash(passwort);
      await db.query("update public.konten set passwort_hash = $2 where id = $1::uuid", [id, hash]);
      return hash;
    },
    // Sperren und Entsperren zählen die Sitzungsnummer hoch: Cookies von
    // vorher gelten nie wieder.
    async sperren(id, gesperrt) {
      await db.query("update public.konten set gesperrt = $2, sitzung_nr = sitzung_nr + 1 where id = $1::uuid", [id, gesperrt]);
    },
    async servermeldungen(id, an) {
      await db.query("update public.konten set servermeldungen = $2 where id = $1::uuid", [id, an]);
    },
    // Prüft Name und Passwort. Gibt das Konto zurück oder null.
    async pruefen(name, passwort) {
      const konto = await this.nachName(name);
      const stimmt = await passwortStimmt(passwort, konto ? konto.passwort_hash : LEER_HASH);
      return konto && stimmt && !konto.gesperrt ? konto : null;
    },
  };
}

// Woran eine Anmeldung hängt: Passwort und Sitzungsnummer des Kontos. Ändert
// sich eines davon, gilt nichts mehr, was mit dem alten Stand ausgestellt
// wurde (Cookies; Apps können daran auch anderes binden, z. B. Push-Abos).
export function kontoStand(konto) {
  return createHash("sha256")
    .update(`${Number(konto.sitzung_nr) || 0}.${String(konto.passwort_hash)}`)
    .digest("base64url");
}

export const SITZUNG_TAGE = 120;

// Sitzungen ohne Speicher: Cookie-Wert "<Konto>.<Ablauf in Sekunden>.<HMAC>".
export function erstelleSitzungen({ schluessel, tage = SITZUNG_TAGE, jetzt = Date.now }) {
  const mac = (konto, ablauf) =>
    createHmac("sha256", schluessel).update(`${konto.id}.${ablauf}.${kontoStand(konto)}`).digest();
  const dauer = tage * 24 * 3600;

  return {
    dauer,
    ausstellen(konto) {
      const ablauf = Math.floor(jetzt() / 1000) + dauer;
      return `${konto.id}.${ablauf}.${mac(konto, ablauf).toString("base64url")}`;
    },
    // Zerlegt das Cookie. null, wenn die Form nicht stimmt oder es abgelaufen ist.
    lesen(wert) {
      const m = /^([0-9a-f-]{36})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(String(wert || ""));
      if (!m || !UUID_FORM.test(m[1])) return null;
      const ablauf = Number(m[2]);
      const rest = ablauf - Math.floor(jetzt() / 1000);
      if (rest <= 0) return null;
      return { kontoId: m[1], ablauf, mac: m[3], erneuern: rest < dauer / 2 };
    },
    // Gilt das gelesene Cookie für dieses Konto (so wie es jetzt in der
    // Datenbank steht)?
    gilt(teile, konto) {
      if (!teile || !konto || konto.gesperrt || konto.id !== teile.kontoId) return false;
      return timingSafeEqual(Buffer.from(teile.mac, "base64url"), mac(konto, teile.ablauf));
    },
  };
}

export function cookieAus(kopf) {
  for (const teil of String(kopf || "").split(";")) {
    const i = teil.indexOf("=");
    if (i > 0 && teil.slice(0, i).trim() === COOKIE) return teil.slice(i + 1).trim();
  }
  return null;
}

export function cookieSetzen(wert, sekunden) {
  return `${COOKIE}=${wert}; Path=/; Max-Age=${sekunden}; HttpOnly; Secure; SameSite=Lax`;
}

// Bremse gegen Durchprobieren: höchstens jeSchluessel Fehlversuche je
// Schlüssel (Adresse oder Konto) und gesamt Fehlversuche insgesamt im
// Zeitfenster. Bestehende Sitzungen sind davon nicht betroffen.
//
// Ein Versuch wird gezählt, bevor das Passwort geprüft wird, und nach einem
// Erfolg wieder gestrichen. So kommen auch viele gleichzeitige Anfragen
// nicht über die Grenze.
export function erstelleBremse({ jeSchluessel = 5, gesamt = 30, fensterMs = 15 * 60 * 1000, jetzt = Date.now } = {}) {
  const versuche = new Map(); // Schlüssel -> Zeitpunkte der Fehlversuche
  let alle = []; // Zeitpunkte aller Fehlversuche

  const aufraeumen = () => {
    const grenze = jetzt() - fensterMs;
    alle = alle.filter((z) => z > grenze);
    for (const [schluessel, zeiten] of versuche) {
      const rest = zeiten.filter((z) => z > grenze);
      if (rest.length) versuche.set(schluessel, rest);
      else versuche.delete(schluessel);
    }
  };
  const warte = (zeiten) => Math.max(1, Math.ceil((zeiten[0] + fensterMs - jetzt()) / 1000));

  // 0: Versuch erlaubt. Sonst Sekunden bis zum nächsten erlaubten Versuch.
  const gesperrt = (schluessel) => {
    aufraeumen();
    for (const s of schluessel) {
      const eigene = versuche.get(s) || [];
      if (eigene.length >= jeSchluessel) return warte(eigene);
    }
    if (alle.length >= gesamt) return warte(alle);
    return 0;
  };

  return {
    // Prüft und zählt in einem Schritt. { warte } > 0: abgelehnt, so viele
    // Sekunden bis zum nächsten Versuch. Sonst { warte: 0, erfolg }: Der
    // Versuch ist als Fehlversuch gezählt; erfolg() streicht ihn und die
    // früheren Fehlversuche dieser Schlüssel.
    versuch(...schluessel) {
      const sekunden = gesperrt(schluessel);
      if (sekunden) return { warte: sekunden };
      const zeit = jetzt();
      alle.push(zeit);
      for (const s of schluessel) versuche.set(s, [...(versuche.get(s) || []), zeit]);
      return {
        warte: 0,
        erfolg() {
          const i = alle.indexOf(zeit);
          if (i >= 0) alle.splice(i, 1);
          for (const s of schluessel) versuche.delete(s);
        },
      };
    },
  };
}
