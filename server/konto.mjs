// Konten verwalten: node server/konto.mjs <befehl>
//
// Diese Datei ist in mehreren Apps gleich (siehe anmeldung.mjs). Teilen sich
// die Apps eine Kontenliste, wirkt jeder Befehl in allen, egal in welcher
// App er läuft.
//
//   liste                          alle Konten zeigen
//   anlegen <name> <person1|person2>   neues Konto, fragt das Passwort ab
//   passwort <name>                neues Passwort setzen (meldet alle Geräte des Kontos ab,
//                                  in jeder App)
//   sperren <name>                 Konto sperren (wirkt sofort; meldet alle Geräte des Kontos ab,
//                                  auch über ein späteres Entsperren hinaus)
//   entsperren <name>
//   servermeldungen <name> <an|aus>    Meldungen des Servers als Push an dieses Konto
//
// Das Passwort wird zweimal abgefragt und nicht angezeigt. Es steht nie in
// der Befehlszeile und wird nicht ausgegeben. Im Container der App, z. B.:
//   docker compose exec <dienst> node server/konto.mjs anlegen <name> person1

import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { MIN_PASSWORT, erstelleKonten, nameNormal, passwortErlaubt } from "./anmeldung.mjs";
import { erstelleKontenDb, kontenBereit } from "./kontendb.mjs";

// Liest eine Zeile ohne Anzeige (am Terminal) oder aus der Eingabe (Pipe).
function erstelleFrage(eingabe = process.stdin, ausgabe = process.stderr) {
  if (!eingabe.isTTY) {
    const zeilen = createInterface({ input: eingabe });
    const lauf = zeilen[Symbol.asyncIterator]();
    return {
      frage: async (text) => {
        ausgabe.write(text);
        const { value, done } = await lauf.next();
        ausgabe.write("\n");
        return done ? "" : value;
      },
      ende: () => zeilen.close(),
    };
  }
  return {
    frage: (text) => new Promise((fertig) => {
      ausgabe.write(text);
      eingabe.setRawMode(true);
      eingabe.resume();
      let wert = "";
      const beiDaten = (stueck) => {
        for (const z of stueck.toString("utf8")) {
          if (z === "\r" || z === "\n") {
            eingabe.setRawMode(false);
            eingabe.pause();
            eingabe.off("data", beiDaten);
            ausgabe.write("\n");
            return fertig(wert);
          }
          if (z === "\u0003") process.exit(130);
          if (z === "\u007f" || z === "\b") wert = wert.slice(0, -1);
          else wert += z;
        }
      };
      eingabe.on("data", beiDaten);
    }),
    ende: () => {},
  };
}

async function neuesPasswort() {
  const { frage, ende } = erstelleFrage();
  try {
    const eins = await frage(`Neues Passwort (mindestens ${MIN_PASSWORT} Zeichen): `);
    if (!passwortErlaubt(eins)) throw new Error(`Das Passwort braucht mindestens ${MIN_PASSWORT} Zeichen.`);
    const zwei = await frage("Noch einmal: ");
    if (eins !== zwei) throw new Error("Die beiden Eingaben sind verschieden.");
    return eins;
  } finally {
    ende();
  }
}

export async function befehl(args, { db, passwort = neuesPasswort, aus = console.log } = {}) {
  const konten = erstelleKonten(db);
  const [was, nameRoh, wert] = args;
  const holen = async () => {
    const konto = await konten.nachName(nameRoh);
    if (!konto) throw new Error(`Das Konto „${nameRoh ?? ""}“ gibt es nicht.`);
    return konto;
  };

  if (was === "liste") {
    const alle = await konten.alle();
    if (!alle.length) aus("Noch kein Konto. Anlegen: node server/konto.mjs anlegen <name> <person1|person2>");
    for (const k of alle) {
      aus(`${k.name}\t${k.person}\t${k.gesperrt ? "gesperrt" : "aktiv"}${k.servermeldungen ? "\tServermeldungen" : ""}`);
    }
    return;
  }
  if (was === "anlegen") {
    const name = nameNormal(nameRoh);
    if (!name) throw new Error("Der Name braucht 2 bis 32 Zeichen: Buchstaben, Ziffern, Punkt, Strich, Unterstrich.");
    if (wert !== "person1" && wert !== "person2") throw new Error("Die Person fehlt: person1 oder person2.");
    if (await konten.nachName(name)) throw new Error(`Das Konto „${name}“ gibt es schon.`);
    await konten.anlegen({ name, person: wert, passwort: await passwort() });
    return aus(`Konto „${name}“ angelegt (${wert}).`);
  }
  if (was === "passwort") {
    const konto = await holen();
    await konten.passwortSetzen(konto.id, await passwort());
    return aus(`Neues Passwort für „${konto.name}“ gesetzt. Alle Geräte dieses Kontos sind abgemeldet.`);
  }
  if (was === "sperren" || was === "entsperren") {
    const konto = await holen();
    await konten.sperren(konto.id, was === "sperren");
    return aus(`Konto „${konto.name}“ ${was === "sperren" ? "gesperrt" : "entsperrt"}.`);
  }
  if (was === "servermeldungen") {
    if (wert !== "an" && wert !== "aus") throw new Error("an oder aus fehlt.");
    const konto = await holen();
    await konten.servermeldungen(konto.id, wert === "an");
    return aus(`Servermeldungen für „${konto.name}“: ${wert}.`);
  }
  throw new Error("Befehle: liste | anlegen <name> <person1|person2> | passwort <name> | sperren <name> | entsperren <name> | servermeldungen <name> <an|aus>");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const db = erstelleKontenDb(process.env, { max: 1 });
  try {
    await kontenBereit(db, { versuche: 1 });
    await befehl(process.argv.slice(2), { db });
  } catch (fehler) {
    console.error(fehler.message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
