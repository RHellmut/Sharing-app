# Betrieb mit eigenem Server

Catriver Cost läuft in zwei Betriebsarten. Welche gilt, entscheidet der Build:

| | Supabase (bisher) | Eigener Server |
|---|---|---|
| Build | `npm run build` mit `VITE_SUPABASE_URL` und `VITE_SUPABASE_ANON_KEY` | `VITE_BACKEND=server npm run build` |
| Oberfläche | Vercel | der Server aus `server/` |
| Daten | Supabase (PostgreSQL, Storage, Realtime) | eigene PostgreSQL, Dateien in einem Ordner |
| Zugang | wer die Adresse kennt | Anmeldung, je Person ein Konto mit Passwort |
| Erinnerungen (Push) | Supabase Edge Function mit Zeitplan | der Server selbst |

Die App selbst ist in beiden Betriebsarten dieselbe. `src/storage.ts` und die Komponenten rufen weiter `supabase.from(…)`, `supabase.storage` und `supabase.channel(…)` auf; im Server-Betrieb steckt dahinter `src/serverClient.ts`, das dieselben Aufrufe an den eigenen Server schickt (`src/supabaseClient.ts` wählt aus).

## Aufbau

```text
Handy / Browser
   │  HTTPS (macht ein Webserver davor, z. B. Caddy)
   ▼
Container (Dockerfile): ein Node-Prozess, HTTP auf 8080
   ├─ liefert die gebaute Oberfläche aus
   ├─ /api/anmelden, /api/abmelden, /api/sitzung, /api/konto/passwort
   ├─ /api/db            Tabellen (ersetzt PostgREST und die RLS-Regeln)
   ├─ /api/dateien/…     Belege und Dokumente (ersetzt Storage)
   ├─ /api/ereignisse    Live-Abgleich (ersetzt Realtime)
   ├─ Zeitplan jede Minute: Erinnerungen als Push (ersetzt die Edge Function)
   └─ /gesundheit        für Überwachung und Healthcheck
   │                 │
   ▼                 ▼
PostgreSQL        Volume /daten (Belege, Dokumente)
```

| Datei | Aufgabe |
|---|---|
| `server/server.mjs` | Routen, Auslieferung der Oberfläche, Start |
| `server/anmeldung.mjs` | Konten, Passwort-Hash (scrypt), Cookie, Bremse gegen Durchprobieren |
| `server/kontendb.mjs` | die Kontenliste: Tabelle `konten` und wo sie liegt |
| `server/tabellen.mjs` | Was die App an welcher Tabelle darf (wie bisher die RLS-Regeln) und die Abfragen dazu |
| `server/dateien.mjs` | Belege und Dokumente im Volume |
| `server/ereignisse.mjs` | Live-Abgleich: meldet den Geräten, welche Tabelle sich geändert hat |
| `server/push.mjs` | Erinnerungen an Kalendertermine |
| `server/alarm.mjs` | Meldungen der Server-Überwachung als Push und Kalendertermin (unten) |
| `server/schema.sql` | Tabellen; wird bei jedem Start angewendet und ist wiederholbar |
| `server/konto.mjs` | Konten anlegen, sperren, Passwort setzen (Befehlszeile) |
| `server/uebernahme.mjs` | Daten und Dateien einmalig aus Supabase holen |

## Bauen und starten

```sh
docker build -t haushalt .
```

Das Image baut die Oberfläche mit `VITE_BACKEND=server` und enthält den Server. Es läuft ohne Root, schreibt nur nach `/daten` und kann mit schreibgeschütztem Dateisystem laufen. Die PostgreSQL läuft außerhalb (ab Version 13, getestet mit 18).

| Variable | Bedeutung |
|---|---|
| `SITZUNG_SCHLUESSEL` | signiert die Anmelde-Cookies, mindestens 32 Zeichen (`openssl rand -base64 48`). Fehlt er, antwortet die API mit 503. Ein neuer Schlüssel meldet alle Geräte ab. |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` oder `DATENBANK_URL` | Zugang zur Datenbank. Der Benutzer braucht eine eigene, leere Datenbank; die Tabellen legt der Server selbst an. |
| `PUSH_OEFFENTLICH`, `PUSH_PRIVAT`, `PUSH_ABSENDER` | Schlüsselpaar für Web-Push und eine Kontaktadresse (`mailto:…` oder `https://…`) für die Push-Dienste. Fehlt einer der drei Werte, ist Push aus und die Glocke in der App verschwindet. |
| `DATEN_DIR` | Ordner für Belege und Dokumente, im Image `/daten` (als Volume einhängen) |
| `MAX_DATEI_MB` | größte Datei beim Hochladen, Standard 50 |
| `SITZUNG_TAGE` | Dauer einer Anmeldung, Standard 120 |
| `KONTEN_PGHOST`, `KONTEN_PGPORT`, `KONTEN_PGDATABASE`, `KONTEN_PGUSER`, `KONTEN_PGPASSWORD` oder `KONTEN_DATENBANK_URL` | nur für eine geteilte Kontenliste (unten): die Datenbank, in der die Konten liegen. Ohne diese Angabe liegen sie in der Datenbank der App. |
| `SERVER_ALARM_TOKEN` | Token für Meldungen der Server-Überwachung, 64 Hex-Zeichen (`openssl rand -hex 32`). Fehlt er oder ist er kürzer als 32 Zeichen, ist `/api/server-alarm` aus (503). |
| `SERVER_ALARM_TOKEN_ALT` | nur beim Wechsel des Tokens: der bisherige, gilt daneben weiter |
| `PORT` | Standard 8080 |

Ein Schlüsselpaar für Push erzeugt das Image:

```sh
docker run --rm haushalt node server/node_modules/.bin/web-push generate-vapid-keys
```

Vor dem Container steht ein Webserver, der HTTPS macht und die Adresse des Geräts als letzten Eintrag an `X-Forwarded-For` hängt (Caddy tut das von selbst). Der Server ist nur für diesen Webserver erreichbar, nicht direkt aus dem Netz.

Geheime Werte (`SITZUNG_SCHLUESSEL`, `PGPASSWORD`, `PUSH_PRIVAT`, `SERVER_ALARM_TOKEN`) gehören nicht ins Repository.

## Konten

Je Person ein Konto. Konten gibt es nur über die Befehlszeile im Container; in der App kann sich niemand selbst eines anlegen.

```sh
docker compose exec haushalt node server/konto.mjs anlegen <name> person1
docker compose exec haushalt node server/konto.mjs anlegen <name> person2
docker compose exec haushalt node server/konto.mjs liste
```

Das Passwort wird zweimal abgefragt und nicht angezeigt (mindestens 12 Zeichen). `person1` und `person2` sind die beiden Personen der App.

### Eine Kontenliste für mehrere Apps

Die Anmeldung steckt in drei Dateien, die in mehreren Apps gleich sind: `server/anmeldung.mjs` (Passwörter, Cookies, Bremse), `server/kontendb.mjs` (die Tabelle `konten`) und `server/konto.mjs` (die Befehle oben). Zeigen die Apps mit `KONTEN_PG…` auf dieselbe Datenbank, teilen sie sich die Konten:

- gleicher Name und gleiches Passwort in allen Apps; angemeldet wird je App (jede hat ihr eigenes Cookie und ihren eigenen `SITZUNG_SCHLUESSEL`)
- ein neues Passwort, egal in welcher App gesetzt, meldet die Geräte des Kontos in allen Apps ab; Sperren ebenso
- die Befehle von `konto.mjs` wirken in allen Apps, egal in welchem Container sie laufen
- die Tabelle legt an, wer zuerst startet; der Benutzer der Datenbank braucht dafür das Recht, Tabellen anzulegen

Jede beteiligte App kann die Kontenliste lesen und ändern. Eine Schwachstelle in einer von ihnen betrifft damit die Konten aller.

Wer Änderungen an einer der drei Dateien macht, zieht sie in den anderen Apps nach.

| Befehl | Wirkung |
|---|---|
| `passwort <name>` | neues Passwort setzen, z. B. wenn es vergessen wurde. Meldet alle Geräte dieses Kontos ab; sie bekommen auch keine Erinnerungen mehr. |
| `sperren <name>` / `entsperren <name>` | wirkt sofort, auch auf angemeldete Geräte (z. B. Handy verloren). Sperren meldet alle Geräte des Kontos ab und beendet ihre Erinnerungen; nach dem Entsperren muss sich jedes Gerät neu anmelden und die Glocke wieder einschalten. |
| `servermeldungen <name> <an\|aus>` | Meldungen der Server-Überwachung als Push an die Geräte dieses Kontos (unten). Gilt in allen Apps der Kontenliste; nur die Haushalts-App verschickt sie. |

In der App steht das Konto in den Einstellungen: Passwort ändern (die anderen Geräte des Kontos werden abgemeldet und bekommen keine Erinnerungen mehr) und Abmelden (entfernt den gespeicherten Datenstand vom Gerät; noch nicht gesendete Ausgaben bleiben im Ausgang).

## Anmeldung und Schutz

- Ohne Anmeldung gibt es nur die Anmeldeseite, die Dateien der Oberfläche, `/gesundheit` und `/api/server-alarm` (nur mit Token, unten). Daten und Dateien liefert der Server nur mit gültigem Cookie.
- Das Cookie (`__Host-sitzung`) ist für Skripte nicht lesbar, gilt nur über HTTPS und 120 Tage; bei Benutzung wird es nach der Hälfte der Zeit erneuert. Es hängt am Passwort und an der Sitzungsnummer des Kontos: Ein neues Passwort und Sperren machen alle alten Cookies ungültig, auch über ein späteres Entsperren hinaus.
- Nach 5 falschen Passwörtern für ein Konto oder von einer Adresse ist die Anmeldung dafür 15 Minuten gesperrt, insgesamt nach 30. Gezählt wird vor der Prüfung des Passworts, also auch bei vielen gleichzeitigen Versuchen. Angemeldete Geräte arbeiten weiter.
- Ein Push-Abo hängt an der Anmeldung, mit der es angelegt wurde: Nach einem neuen Passwort oder dem Sperren des Kontos gilt es nicht mehr und wird gelöscht.
- Erinnerungen gehen nur an Geräte mit gültigem Abo, zur eingestellten Zeit (der Takt ist eine Minute). War der Server gerade aus, holt er bis zu 10 Minuten nach.
- Schreibende Anfragen nimmt der Server nur von der eigenen Seite an (Prüfung von `Origin` und `Sec-Fetch-Site`).
- Tabellen, Spalten und Aktionen stehen in einer festen Liste (`server/tabellen.mjs`); sie entspricht den bisherigen RLS-Regeln. Werte gehen immer als Parameter in die Abfrage.
- Hochgeladene Dateien liefert der Server nur als PDF oder Bild zur Anzeige aus, alles andere als Download. Eine hochgeladene HTML-Datei läuft so nie als Seite der App.
- Startet die App ohne Netz, zeigt sie wie bisher den gespeicherten Datenstand. Läuft die Anmeldung mitten in der Arbeit ab, legt sich die Anmeldeseite über die App; Eingaben und der Ausgang bleiben erhalten.

## Meldungen des Servers

`POST /api/server-alarm` nimmt Meldungen der Server-Überwachung an und macht daraus Push-Nachrichten und Kalendertermine. Absender sind Uptime Kuma (Webhook mit eigenem JSON-Körper) und die Benachrichtigungen von Proxmox VE und Proxmox Backup Server (Webhook-Ziel).

Einrichten:

1. `SERVER_ALARM_TOKEN` setzen und den Container neu starten.
2. `konto.mjs servermeldungen <name> an` für jedes Konto, das die Meldungen bekommen soll; auf dessen Geräten in der App die Glocke einschalten.
3. In der Überwachung als Ziel die Adresse der App mit `/api/server-alarm` eintragen, Kopfzeile `Authorization: Bearer <token>`, `Content-Type: application/json`. Die Testnachricht von Uptime Kuma kommt als Push „Testnachricht von Uptime Kuma“.

Der Endpunkt braucht weder Anmeldung noch Cookie, nur den Token. Er antwortet mit `{"ok":true,"aktion":"…"}` (`geoeffnet`, `geschlossen`, `wiederholung`, `ignoriert`, `test`, `push`), sonst 401 (Token falsch), 405, 413 (über 16 KB), 415 (kein `Content-Type: application/json`), 422 (kaputtes JSON oder unbekanntes Format, auch Kuma-Status 0/1 ohne Monitor), 503 (kein Token eingerichtet). Ein fehlgeschlagener Push ändert die Antwort nicht.

Eingang:

| Quelle | Körper |
|---|---|
| Uptime Kuma | `{"quelle":"uptime-kuma","monitor_id":7,"name":"…","status":0,"wichtig":true,"zeit":"2026-12-09 14:03:12.345","meldung":"…"}`; `status` 0 aus, 1 an, 2 ausstehend, 3 Wartung, -1 ohne Monitor (Test, Zertifikat); `zeit` in UTC |
| Proxmox VE, Proxmox Backup Server | `{"quelle":"proxmox-ve","titel":"…","schwere":"error","zeit":1796824992,"typ":"…","rechner":"…"}`; `quelle` auch `proxmox-backup`; `schwere` `info`, `notice`, `warning`, `error` oder `unknown`; `zeit` in Sekunden |

Was daraus wird:

| Meldung | Push | Kalender |
|---|---|---|
| Dienst aus (Kuma, `status` 0) | „🔴 <Name> ist nicht erreichbar“, einmal je Ausfall | „🔴 Ausfall: <Name>“ zur Uhrzeit des Ausfalls |
| Dienst wieder an (`status` 1) | „✅ <Name> wieder erreichbar“, nach <Dauer>; ersetzt die Nachricht zum Ausfall | derselbe Termin wird „✅ <Name>: <Dauer> ausgefallen“, mit Ende |
| neuer Ausfall ohne Entwarnung dazwischen | wie Ausfall | der alte Termin wird „✅ <Name>: Ende unbekannt“, dazu ein neuer Termin |
| 7 Tage keine Meldung zu einem offenen Ausfall | keiner | der Termin wird „✅ <Name>: Ende unbekannt“ (beim nächsten Aufruf) |
| Zertifikat läuft ab (Kuma) | „⚠️ Zertifikat <Monitor> läuft in N Tagen ab“, je Monitor einmal in 24 Stunden | ganztägiger Termin mit demselben Titel |
| Proxmox `error` | „🔴 Server-Fehler“ mit dem Titel der Meldung | „🔴 Server: <Titel>“ |
| Proxmox `warning`, `unknown`, `info`, `notice` | „⚠️ Server-Warnung“ oder „ℹ️ Server-Meldung“ | keiner |

Liegt `zeit` mehr als ein Jahr neben der Uhr des Servers oder fehlt sie, gilt der Eingang (z. B. Millisekunden statt Sekunden). Dieselbe Proxmox-Meldung kommt höchstens alle 10 Minuten, `unknown` (Systemmails, z. B. stündliche cron-Ausgaben) einmal am Tag. Ausstehend und Wartung (Kuma 2, 3) ignoriert der Server, ebenso Wiederholungen eines laufenden Ausfalls.

Pushes gehen nur an Geräte von Konten mit `servermeldungen an`, die nicht gesperrt sind. Kommt dort kein Push an, weil kein Gerät die Glocke eingeschaltet hat oder der Push-Dienst das Abo als erloschen meldet, steht einmal am Tag „⚠️ Server-Push: Gerät neu eintragen“ im Kalender. Die Termine gehören `person1` und lassen sich in der App wie jeder andere Termin ändern oder löschen.

Datensparsam:

- Titel vom Server verlieren vor Push und Kalender Steuer- und Farbzeichen, Adressen (URL, IPv4, IPv6, MAC), Rechnernamen mit Punkt und Zeichenfolgen ab 8 Zeichen mit Ziffer (Seriennummern, Laufwerks-IDs); an ihrer Stelle steht „…“. Der Name des meldenden Rechners bleibt. Der Text von Kuma-Meldungen ohne Monitor geht nicht in den Push.
- Die Tabelle `server_alarme` hält nur Schlüssel, Titel und Zeiten (für Ausfalldauer und Sperrfristen). Geschlossene Einträge löscht der Server nach 90 Tagen.
- Im Protokoll steht nur Quelle und Aktion (`Server-Alarm (proxmox-ve): push`), nie Token oder Inhalt.
- Der `tag` einer Push-Nachricht ist `server-` plus Schlüssel des Alarms (`server-kuma:7`); beim Server steht statt des Titels eine Prüfsumme darin. So ersetzen sich auf dem Gerät nur Meldungen zum selben Alarm, und keine Seriennummer steht im `tag`.

Token wechseln: neuen Token als `SERVER_ALARM_TOKEN`, den alten als `SERVER_ALARM_TOKEN_ALT`, Container neu starten, Überwachung umstellen, dann `SERVER_ALARM_TOKEN_ALT` entfernen.

## Verhalten bei Fehlern

Die App unterscheidet wie bisher (siehe `src/outbox.ts`):

- **Ablehnung durch den Server** (Regel verletzt, ungültige Werte): Antwort 400 mit dem Fehlercode der Datenbank. Die App nimmt die Änderung zurück und zeigt die Meldung.
- **Server oder Datenbank nicht erreichbar, Anmeldung abgelaufen**: kein Fehlercode. Neue Ausgaben bleiben im Ausgang und werden später erneut gesendet.

## Daten aus Supabase übernehmen

Die Übernahme liest nur; an Supabase ändert sie nichts.

```sh
docker compose exec \
  -e SUPABASE_URL=https://<projekt>.supabase.co \
  -e SUPABASE_SCHLUESSEL=<anon-Schlüssel> \
  haushalt node server/uebernahme.mjs
```

- Ohne Schalter: nur in eine leere Datenbank (erste Probe).
- `--ersetzen`: leert die neun Tabellen der App und füllt sie neu, für die letzte Übernahme am Tag der Umstellung. Konten bleiben.
- `--nur-pruefen`: schreibt nichts, vergleicht nur die Zahl der Zeilen und die Dateien.

Belege und Dokumente landen mit unveränderten Pfaden im Volume. Am Ende steht je Tabelle die Zahl der Zeilen auf beiden Seiten und was bei den Dateien fehlt. Push-Abos ziehen nicht um: Unter der neuen Adresse schaltet jedes Gerät die Glocke neu ein.

Reihenfolge am Tag der Umstellung:

1. Auf allen Geräten die alte App öffnen und warten, bis keine Ausgabe mehr „wird gespeichert“ anzeigt. Der Ausgang liegt auf dem Gerät und zieht nicht mit um.
2. Übernahme mit `--ersetzen`, danach `--nur-pruefen`.
3. Auf jedem Gerät die neue Adresse öffnen, anmelden, zum Home-Bildschirm hinzufügen, Glocke einschalten. Die alte App vom Home-Bildschirm entfernen.
4. Erst wenn alles stimmt, den alten Betrieb abschalten.

## Sicherung

Zwei Dinge gehören in die Sicherung: die Datenbank (z. B. `pg_dump`) und das Volume `/daten`. Beides zusammen sichern, weil die Tabellen auf die Dateien verweisen.

## Entwickeln und Testen

```sh
docker run -d -e POSTGRES_PASSWORD=probe -p 127.0.0.1:55432:5432 postgres:18
cd server && npm ci && npm test
```

Die Tests laufen gegen eine echte PostgreSQL (jede Testdatei legt sich eine eigene Datenbank an) und prüfen den Server über HTTP, dazu `src/serverClient.ts` gegen den laufenden Server. Eine andere Datenbank: `TEST_DATENBANK_URL`. In GitHub Actions läuft das im Job „Eigener Server“, zusammen mit dem Bau des Images.

Lokal ohne Docker für die App: Server mit `DATENBANK_URL`, `SITZUNG_SCHLUESSEL`, `DATEN_DIR` und `APP_DIR=../dist` starten (`npm start` in `server/`), vorher `VITE_BACKEND=server npm run build`.

### Schema ändern

Solange beide Betriebsarten leben, kommt jede Schemaänderung an zwei Stellen: als Migrationsblock ans Ende von `supabase-schema.sql` und wiederholbar in `server/schema.sql`. Neue Tabellen und Spalten, die die App lesen oder schreiben soll, kommen zusätzlich in die Liste in `server/tabellen.mjs`.

Ausnahme: Tabellen nur für den Server selbst, die die App nie liest (bisher `server_alarme`), stehen nur in `server/schema.sql`.

## Grenzen

- **Push auf dem iPhone** läuft immer über den Push-Dienst von Apple, auf Android über den von Google. Der Inhalt ist verschlüsselt (Web Push); die Dienste sehen nur, dass und wann eine Nachricht kommt.
- **Passwort vergessen:** kein Zurücksetzen per Mail, nur über `konto.mjs passwort`.
- **Abmelden gilt für das Gerät:** Der Server merkt sich keine Sitzungen. Abmelden löscht das Cookie auf dem Gerät; ein vorher kopiertes Cookie gilt weiter, bis das Passwort geändert oder das Konto gesperrt wird. Ist ein Gerät weg oder in fremden Händen: `sperren` oder `passwort`.
- **Umstellung:** Welche Erinnerungen Supabase schon verschickt hat, wird nicht übernommen. Eine Erinnerung, die in den 10 Minuten vor dem ersten Start fällig war, kann einmal doppelt kommen.
- **Bremse im Arbeitsspeicher:** Nach einem Neustart des Containers beginnt die Zählung der Fehlversuche neu. Wer den Namen eines Kontos kennt, kann dessen Anmeldung mit falschen Passwörtern für 15 Minuten sperren; angemeldete Geräte merken davon nichts.
- **Meldungen des Servers** gibt es nur im Server-Betrieb, nicht mit Supabase. Kommt ein Ausfall, während der Server der App selbst nicht läuft, geht er verloren; die Überwachung schickt ihn nicht erneut.
- **Links auf Dateien ohne Anmeldung** gibt es nicht. `createSignedUrl` liefert die geschützte Adresse; die App nutzt das nicht.
- Echter Push-Versand und die Übernahme aus dem echten Supabase-Projekt sind nur mit Attrappen getestet.
