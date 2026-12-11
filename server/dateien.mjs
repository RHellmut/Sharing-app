// Belege und Dokumente als Dateien im Volume. Ersetzt die Storage-Buckets
// von Supabase; die Pfade bleiben gleich, weil sie in der Datenbank stehen
// (expenses.receipt_path, documents.storage_path).
//
// Ablage: <DATEN_DIR>/dateien/<bereich>/<ordner>/<datei>
// - bereich: "receipts" oder "documents"
// - ordner:  UUID der Ausgabe bzw. des Dokuments
// - datei:   nur Buchstaben, Ziffern, Punkt, Strich und Unterstrich
// Etwas anderes nimmt der Server nicht an; so kann kein Pfad aus der Ablage
// herausführen.

import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, readdir, rmdir, stat, unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

export const BEREICHE = ["receipts", "documents"];

const PFAD_FORM = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([A-Za-z0-9_-][A-Za-z0-9._-]{0,119})$/;

// Was der Browser direkt anzeigen darf. Alles andere kommt als Download mit
// neutralem Typ zurück, damit eine hochgeladene HTML- oder SVG-Datei nie als
// Seite der App läuft.
const ANZEIGBAR = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};

export class DateiFehler extends Error {
  constructor(status, meldung) {
    super(meldung);
    this.status = status;
  }
}

export function pfadTeile(bereich, pfad) {
  if (!BEREICHE.includes(bereich)) return null;
  const m = PFAD_FORM.exec(String(pfad || ""));
  if (!m || m[2].includes("..")) return null;
  return { bereich, ordner: m[1], datei: m[2] };
}

export function typFuer(datei) {
  const endung = datei.includes(".") ? datei.slice(datei.lastIndexOf(".") + 1).toLowerCase() : "";
  return ANZEIGBAR[endung] || null;
}

export function erstelleDateien({ wurzel, maxBytes = 50 * 1024 * 1024 }) {
  const ort = (t) => join(wurzel, t.bereich, t.ordner, t.datei);
  const zwischen = join(wurzel, ".eingang");

  return {
    maxBytes,
    // resteLoeschen: nur beim Start des Servers. Ein Werkzeug, das neben dem
    // laufenden Server arbeitet, darf dessen halbe Uploads nicht wegräumen.
    async vorbereiten({ resteLoeschen = true } = {}) {
      await mkdir(zwischen, { recursive: true });
      for (const b of BEREICHE) await mkdir(join(wurzel, b), { recursive: true });
      if (!resteLoeschen) return;
      for (const rest of await readdir(zwischen)) await unlink(join(zwischen, rest)).catch(() => {});
    },

    // Schreibt den Körper der Anfrage in die Ablage. Erst in eine
    // Zwischendatei, dann an den Zielort: Eine halbe Datei ist nie sichtbar.
    async speichern(teile, quelle) {
      const ziel = ort(teile);
      const tmp = join(zwischen, randomBytes(12).toString("hex"));
      let groesse = 0;
      const zaehler = new Transform({
        transform(stueck, _kodierung, weiter) {
          groesse += stueck.length;
          weiter(groesse > maxBytes ? new DateiFehler(413, "Die Datei ist zu groß.") : null, stueck);
        },
      });
      try {
        await pipeline(quelle, zaehler, createWriteStream(tmp, { flags: "wx", mode: 0o600 }));
        if (groesse === 0) throw new DateiFehler(400, "Die Datei ist leer.");
        await mkdir(join(wurzel, teile.bereich, teile.ordner), { recursive: true });
        try {
          await link(tmp, ziel); // schlägt fehl, wenn es die Datei schon gibt
        } catch (fehler) {
          if (fehler.code === "EEXIST") throw new DateiFehler(409, "Die Datei gibt es schon.");
          throw fehler;
        }
        return groesse;
      } finally {
        await unlink(tmp).catch(() => {});
      }
    },

    // { strom, groesse, typ, anzeigen } oder null, wenn es die Datei nicht gibt.
    async oeffnen(teile) {
      const ziel = ort(teile);
      let info;
      try {
        info = await stat(ziel);
      } catch (fehler) {
        if (fehler.code === "ENOENT") return null;
        throw fehler;
      }
      if (!info.isFile()) return null;
      const typ = typFuer(teile.datei);
      return {
        strom: createReadStream(ziel),
        groesse: info.size,
        typ: typ || "application/octet-stream",
        anzeigen: Boolean(typ),
      };
    },

    async groesse(teile) {
      try {
        return (await stat(ort(teile))).size;
      } catch {
        return null;
      }
    },

    // Löscht Dateien. Eine fehlende Datei ist kein Fehler.
    async entfernen(liste) {
      for (const teile of liste) {
        try {
          await unlink(ort(teile));
        } catch (fehler) {
          if (fehler.code !== "ENOENT") throw fehler;
        }
        await rmdir(join(wurzel, teile.bereich, teile.ordner)).catch(() => {}); // nur wenn leer
      }
    },
  };
}
