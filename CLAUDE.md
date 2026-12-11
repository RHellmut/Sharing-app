# Catriver Cost – Projektregeln für Claude

## Pflichtcheck vor jedem Commit

### CRUD-Operationen
Jede neue Schreib-Operation (insert, update, delete) gegen Supabase **muss** das etablierte Muster aus `storage.ts` verwenden:

1. **Snapshot** des alten State nehmen
2. **Optimistisches Update** im lokalen State
3. **Await** des Supabase-Calls mit expliziter Fehlerprüfung
4. **Rollback** auf den Snapshot bei Fehler
5. **setOpError()** aufrufen mit verständlicher Fehlermeldung

**Referenzimplementierung:** `deleteExpense` und `addExpense` in `src/storage.ts`

```typescript
// ✅ Korrekt
deleteShoppingItem(id: string) {
  const snapshot = shoppingItems;
  setShoppingItems(prev => prev.filter(i => i.id !== id));
  void (async () => {
    try {
      const { error: err } = await supabase.from('shopping_items').delete().eq('id', id);
      if (err) { setShoppingItems(snapshot); setOpError(`...${err.message}`); }
    } catch (err: unknown) {
      setShoppingItems(snapshot); setOpError(`Netzwerkfehler...`);
    }
  })();
},

// ❌ Verboten – Silent Failure
void supabase.from('shopping_items').delete().eq('id', id);
```

### Code-Review vor dem Commit
Nach jeder Implementierung, **bevor** `git commit` ausgeführt wird:

- Neue CRUD-Operationen gegen das Referenzmuster prüfen
- Konsistenz mit bestehenden Operationen im selben File sicherstellen
- Proaktiv auf Lücken (fehlendes Error-Handling, fehlende Rollbacks) hinweisen

### Build-Check
Immer `npm run build` vor dem Commit ausführen — TypeScript-Fehler dürfen nicht committed werden.

---

## Architektur-Überblick

- **Framework:** React 18 + TypeScript + Vite
- **Styling:** Tailwind CSS + Lucide React Icons
- **Backend:** Supabase (PostgreSQL + Realtime WebSocket + REST) oder der eigene Server aus `server/` (zweite Betriebsart, siehe unten)
- **State:** Custom Hook `useStore()` in `src/storage.ts` — optimistische Updates mit Rollback
- **Neue Ausgaben:** laufen über den Ausgang `src/outbox.ts` (IndexedDB): erst auf dem Gerät sichern, dann senden; Netzfehler/Timeout → bleibt `pending` und wird erneut gesendet (Start, `online`, Sichtbarkeit, 30-s-Poll); nur echte Server-Ablehnung (SQLSTATE) → Rollback + `setOpError`. Optimistische Einträge nie ohne Bestätigung verwerfen.
- **Schnellstart:** letzter Datenstand liegt in localStorage (`src/dataCache.ts`) und wird sofort angezeigt; Abgleich im Hintergrund (Status im Kopf: `SyncStatus`). Fetch-Funktionen dürfen bei Fehlern den State nicht leeren (`if (!data) return`).
- **Deploy:** Vercel Auto-Deploy aus GitHub `main`
- **Updates:** Service Worker wartet beim Start max. 2 s aufs Netz, sonst gespeicherte Startseite; `src/updateCheck.ts` vergleicht `version.json` (Build-Zeit) und lädt direkt nach dem Start automatisch neu, später per Hinweis. Cache-Name in `public/sw.js` und `updateCheck.ts` gleich halten.
- **PWA:** Service Worker + Web App Manifest, installierbar auf iOS/Android

## Zwei Betriebsarten

Der Build entscheidet (`src/supabaseClient.ts`): ohne `VITE_BACKEND` Supabase wie bisher, mit `VITE_BACKEND=server` der eigene Server (`docs/eigener-server.md`).

- **App-Code bleibt gleich.** Komponenten und `src/storage.ts` rufen in beiden Betriebsarten `supabase.…` auf. Im Server-Betrieb steckt dahinter `src/serverClient.ts`. Nutzt neuer Code eine Supabase-Funktion, die `serverClient.ts` noch nicht kennt (z. B. einen neuen Filter), dort ergänzen und in `server/klient.test.mjs` testen.
- **Schemaänderungen an zwei Stellen:** Migrationsblock ans Ende von `supabase-schema.sql` und wiederholbar in `server/schema.sql`. Soll die App die Tabelle oder Spalte lesen oder schreiben, zusätzlich in die Liste in `server/tabellen.mjs` (sie ersetzt die RLS-Regeln). Ausnahme: Tabellen nur für den Server selbst (`server_alarme` für `/api/server-alarm`, `server/alarm.mjs`) stehen nur in `server/schema.sql`.
- **Fehler wie bei Supabase:** Ablehnungen tragen einen SQLSTATE-Code, Netz- und Serverfehler nicht. Darauf verlässt sich der Ausgang (`src/outbox.ts`).
- **Anmeldung:** `server/anmeldung.mjs`, `server/kontendb.mjs` und `server/konto.mjs` sind in mehreren Apps gleich (geteilte Kontenliste, `docs/eigener-server.md`). Nichts App-Eigenes hineinschreiben; Änderungen in den anderen Apps nachziehen.
- **Tests des Servers:** `cd server && npm test` (braucht eine PostgreSQL, siehe `server/pruefhilfe.mjs`). Vor einem Commit mit Änderungen in `server/` oder `src/serverClient.ts` ausführen, zusätzlich `VITE_BACKEND=server npm run build`.

## Git-Workflow

1. Feature-Branch: `claude/app-sync-rename-cash-count-SJrvs`
2. Commit auf Feature-Branch
3. Fast-Forward Merge auf `main`
4. Push `main` → Vercel deployt automatisch

## Supabase-Tabellen

| Tabelle | Zweck |
|---|---|
| `expenses` | Ausgaben (aktiv + archiviert); Beleg nur als Pfad `receipt_path` |
| `settings` | Personennamen (Singleton, id=1) |
| `kassensturz` | Archivierungszeitpunkte |
| `shopping_items` | Einkaufsliste |
| `fixkosten` | Fixkosten-Beträge |
| `vertraege` | Verträge: feste Keys `strom`/`internet` plus eigene (UUID-Key, `bezeichnung`); alle mit Laufzeit, Kündigungsfrist, `preis_monat`, `farbe` und `vertragsart` ungenutzt (Kopfzeilen fest über `CardHeader`/`cardShade`); nur Dokumentation, Kostenverteilung liegt in `fixkosten` |
| `visited_countries` | Bereiste Länder (Weltkarte) |
| `calendar_events` | Kalendertermine |
| `documents` | Dokument-Metadaten: Ort `location` (stuttgart/fatschenbrunn) + Unterkategorie `category` (vertraege/zaehlerstaende/sonstiges); Dateien im Bucket `documents`. Mit `vertrag_key` gesetzt = Vertragsunterlage (nur am Vertrag sichtbar, nicht in der Ablage) |
| `push_subscriptions` | Web-Push-Abos der Geräte |
| `sent_push_notifications` | Bereits verschickte Push-Nachrichten |

Storage-Buckets (privat): `receipts` (Belege, Pfad `<expenseId>/<uuid>.<ext>`), `documents`.

Alle Tabellen: RLS aktiv, anon-Policies (nicht jede Tabelle hat alle vier Operationen; maßgeblich ist `supabase-schema.sql`).
Schemaänderungen immer als idempotenten Migrationsblock ans Ende von `supabase-schema.sql` anhängen.
