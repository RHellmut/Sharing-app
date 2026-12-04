import { useState, useEffect, useMemo, useRef } from 'react';
import { readCache, writeCache, CachedData } from './dataCache';
import { putPending, getAllPending, deletePending, PendingExpense } from './outbox';
import { Expense, Settings, Kassensturz, KassensturzPeriodData, ShoppingItem, FixkostenAmounts, VertragsEntry, CalendarEvent, CalendarPerson, StoredDocument, addMonthsIso } from './types';
import { DEFAULT_SETTINGS } from './constants';
import { supabase } from './supabaseClient';

/**
 * Supabase Storage lässt im Object-Key nur ASCII zu: Umlaute (etwa
 * "Wasserzählerstand") oder ein Leerzeichen vor der Endung quittiert es mit
 * "Invalid key". Der Anzeigename in der Tabelle bleibt davon unberührt — nur
 * der Pfad im Bucket wird bereinigt.
 */
function toStorageKey(fileName: string): string {
  const umlauts: Record<string, string> = {
    'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'Ä': 'Ae', 'Ö': 'Oe', 'Ü': 'Ue', 'ß': 'ss',
  };
  const ascii = fileName
    .replace(/[äöüÄÖÜß]/g, c => umlauts[c])
    .normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // é → e, å → a, …

  const dot = ascii.lastIndexOf('.');
  const hasExt = dot > 0 && dot < ascii.length - 1;
  const clean = (part: string) => part
    .replace(/[^A-Za-z0-9._-]+/g, '_')  // alles Übrige (inkl. Leerzeichen) ersetzen
    .replace(/_+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '');     // führende/abschließende _ und . entfernen

  const base = clean(hasExt ? ascii.slice(0, dot) : ascii).slice(0, 100) || 'dokument';
  const ext  = hasExt ? clean(ascii.slice(dot + 1)).slice(0, 10) : '';
  return ext ? `${base}.${ext}` : base;
}

function dbToExpense(row: Record<string, unknown>): Expense {
  return {
    id:           row.id as string,
    description:  row.description as string,
    amount:       Number(row.amount),
    categoryId:   row.category_id as Expense['categoryId'],
    paidBy:       row.paid_by as Expense['paidBy'],
    splitRatio:   Number(row.split_ratio),
    date:         (row.date as string).slice(0, 10),
    receiptPath:  (row.receipt_path as string | null) ?? undefined,
    hasReceipt:   Boolean(row.receipt_path),
    notes:        (row.notes as string | null) ?? undefined,
    createdAt:    row.created_at as string,
  };
}

/**
 * Spalten für die Ausgabenliste. Belege selbst liegen im Storage-Bucket, die
 * Tabelle hält nur den Pfad; geladen wird ein Beleg erst beim Anzeigen.
 */
const EXPENSE_LIST_COLUMNS =
  'id, description, amount, category_id, paid_by, split_ratio, date, notes, created_at, receipt_path';

const RECEIPT_BUCKET = 'receipts';

function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  const mime = dataUrl.slice(5, comma).split(';')[0] || 'application/octet-stream';
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function receiptExtension(mime: string): string {
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'image/jpeg') return 'jpg';
  const sub = mime.split('/')[1] ?? '';
  return /^[a-z0-9]{1,8}$/.test(sub) ? sub : 'bin';
}

/** Lädt einen Beleg in den Storage. Pfad: <expenseId>/<uuid>.<ext> — rein ASCII. */
async function uploadReceipt(expenseId: string, blob: Blob): Promise<string> {
  const path = `${expenseId}/${crypto.randomUUID()}.${receiptExtension(blob.type)}`;
  const { error: err } = await supabase.storage
    .from(RECEIPT_BUCKET).upload(path, blob, { contentType: blob.type });
  // HTTP-Status mitgeben: 4xx = Server lehnt ab, ohne Status = Netzwerkproblem
  if (err) throw Object.assign(new Error(err.message), { status: (err as { status?: number }).status });
  return path;
}

/* ── Ausgang für neue Ausgaben (siehe outbox.ts) ─────────────────────────── */

class TimeoutError extends Error {}

/** Hängende Requests (Funkloch, eingefrorene PWA) nach ms als Fehler behandeln */
function withTimeout<T>(p: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError(`Zeitüberschreitung nach ${ms / 1000} s`)), ms);
    Promise.resolve(p).then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

/** Postgres-Fehlercode (SQLSTATE) oder PostgREST-Code: der Server hat abgelehnt */
const isServerRejection = (code: string | undefined) => Boolean(code && (/^[0-9A-Z]{5}$/.test(code) || code.startsWith('PGRST')));
const isClientHttpError = (err: unknown) => {
  const st = (err as { status?: number } | null)?.status;
  return typeof st === 'number' && st >= 400 && st < 500;
};

/** Ausgaben, deren Speichern gerade läuft (kein doppeltes Senden) */
const inFlight = new Set<string>();
/** Noch nicht bestätigte Ausgaben im Speicher — auch falls die Sicherung auf dem Gerät scheitert */
const memPending = new Map<string, PendingExpense>();
/** Während des Speicherns gelöscht: nach der Bestätigung auf dem Server löschen */
const deletedWhilePending = new Set<string>();

/**
 * Entfernt Beleg-Dateien. Best-effort: Die Tabelle ist die Quelle der Wahrheit —
 * eine verwaiste Datei kostet nur Speicher, darum ist ein fehlgeschlagenes
 * Aufräumen kein Fehlerfall für den Nutzer.
 */
async function removeReceiptFiles(paths: (string | null | undefined)[]): Promise<void> {
  const list = paths.filter((p): p is string => Boolean(p));
  if (!list.length) return;
  try {
    const { error: err } = await supabase.storage.from(RECEIPT_BUCKET).remove(list);
    if (err) console.warn('[receipts] Aufräumen fehlgeschlagen:', err.message, list);
  } catch (err: unknown) {
    console.warn('[receipts] Aufräumen fehlgeschlagen:', err, list);
  }
}

export interface LoadedReceipt {
  url: string;
  isPdf: boolean;
}

/**
 * Geladene Belege, nach Storage-Pfad. Ein ersetzter Beleg bekommt immer einen
 * neuen Pfad, darum kann ein Eintrag nie veralten und muss bei Änderungen vom
 * anderen Gerät nicht verworfen werden. Die Object-URL wird erst freigegeben,
 * wenn der Beleg selbst weg ist (ersetzt, entfernt, gelöscht).
 */
const receiptCache = new Map<string, LoadedReceipt>();

function forgetReceipts(paths: (string | null | undefined)[]): void {
  for (const p of paths) {
    if (!p) continue;
    const cached = receiptCache.get(p);
    if (cached) URL.revokeObjectURL(cached.url);
    receiptCache.delete(p);
  }
}

/** Lädt den Beleg einer einzelnen Ausgabe erst, wenn er angezeigt wird. */
export async function loadReceipt(expenseId: string): Promise<{ data: LoadedReceipt | null; error?: string }> {
  try {
    // Pfad frisch lesen: der State kann nach einer Änderung am anderen Gerät veraltet sein
    const { data: row, error: err } = await supabase
      .from('expenses').select('receipt_path').eq('id', expenseId).single();
    if (err) return { data: null, error: err.message };
    const path = (row?.receipt_path as string | null) ?? null;
    if (!path) return { data: null };

    const cached = receiptCache.get(path);
    if (cached) return { data: cached };

    const { data: blob, error: dlErr } = await supabase.storage.from(RECEIPT_BUCKET).download(path);
    if (dlErr || !blob) return { data: null, error: dlErr?.message ?? 'Datei nicht gefunden' };
    const loaded: LoadedReceipt = {
      url: URL.createObjectURL(blob),
      isPdf: blob.type === 'application/pdf' || path.endsWith('.pdf'),
    };
    receiptCache.set(path, loaded);
    return { data: loaded };
  } catch (err: unknown) {
    return { data: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Kurze Wiederholung für den Erstladevorgang (iOS bricht Requests beim App-Wechsel ab) */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise(r => setTimeout(r, 1000 * (i + 1) * 2));
    }
  }
  throw lastErr;
}

function dbToKassensturz(row: Record<string, unknown>): Kassensturz {
  return {
    id:        row.id as string,
    createdAt: row.created_at as string,
  };
}

function dbToShoppingItem(row: Record<string, unknown>): ShoppingItem {
  return {
    id:        row.id as string,
    text:      row.text as string,
    checked:   row.checked as boolean,
    createdAt: row.created_at as string,
  };
}

export interface StoreResult {
  expenses:             Expense[];
  activeExpenses:       Expense[];
  archivedExpenses:     Expense[];
  kassensturzList:      Kassensturz[];
  kassensturzPeriods:   KassensturzPeriodData[];
  shoppingItems:        ShoppingItem[];
  fixkosten:            Record<string, FixkostenAmounts>;
  vertraege:            Record<string, VertragsEntry>;
  visitedCountries:     Set<string>;
  calendarEvents:       CalendarEvent[];
  documents:            StoredDocument[];
  settings:             Settings;
  loading:              boolean;
  error:                string | null;
  opError:              string | null;
  clearOpError:         () => void;
  /** Laden nach einem blockierenden Fehler erneut anstoßen */
  retry:                () => void;
  /** Abgleich mit dem Server läuft gerade */
  syncing:              boolean;
  /** Letzter Abgleich gescheitert; angezeigt wird der Stand von lastSync */
  offline:              boolean;
  /** ISO-Zeitpunkt des letzten erfolgreichen Abgleichs */
  lastSync:             string | null;
  addExpense:           (e: Expense) => void;
  updateExpense:        (e: Expense) => void;
  deleteExpense:        (id: string) => void;
  updateSettings:       (s: Settings) => void;
  performKassensturz:   () => Promise<void>;
  deleteKassensturz:    (ksId: string, expenseIds: string[]) => Promise<void>;
  addShoppingItem:      (text: string) => void;
  toggleShoppingItem:   (id: string) => void;
  deleteShoppingItem:   (id: string) => void;
  resetShoppingList:    () => Promise<void>;
  updateFixkosten:      (key: string, person: 'person1' | 'person2', amount: number) => void;
  updateVertrag:        (key: string, field: string, value: string | boolean | number | null) => void;
  addVertrag:           (bezeichnung: string) => void;
  deleteVertrag:        (key: string) => void;
  toggleVisitedCountry: (code: string) => void;
  addCalendarEvent:     (event: CalendarEvent) => void;
  deleteCalendarEvent:  (id: string) => void;
  updateCalendarEvent:  (event: CalendarEvent) => void;
  addDocument:          (name: string, location: StoredDocument['location'], category: StoredDocument['category'], file: File, vertragKey?: string) => Promise<void>;
  updateDocument:       (id: string, name: string, location: StoredDocument['location'], category: StoredDocument['category']) => void;
  deleteDocument:       (id: string) => void;
  getDocumentUrl:       (storagePath: string) => Promise<string | null>;
  getDocumentBlob:      (storagePath: string) => Promise<Blob | null>;
}

export function useStore(): StoreResult {
  // Schnellstart: letzten Datenstand vom Gerät sofort anzeigen (dataCache.ts),
  // frische Daten kommen im Hintergrund
  const [cached] = useState<CachedData | null>(readCache);
  const [expenses, setExpenses] = useState<Expense[]>(cached?.expenses ?? []);
  const [kassensturzList, setKassensturzList] = useState<Kassensturz[]>(cached?.kassensturz ?? []);
  const [shoppingItems, setShoppingItems] = useState<ShoppingItem[]>(cached?.shoppingItems ?? []);
  const [fixkosten, setFixkosten] = useState<Record<string, FixkostenAmounts>>(cached?.fixkosten ?? {});
  const [vertraege, setVertraege] = useState<Record<string, VertragsEntry>>(cached?.vertraege ?? {});
  const [visitedCountries, setVisitedCountries] = useState<Set<string>>(() => new Set(cached?.visitedCountries ?? []));
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>(cached?.calendarEvents ?? []);
  const [documents, setDocuments] = useState<StoredDocument[]>(cached?.documents ?? []);
  const [settings, setSettings] = useState<Settings>(cached?.settings ?? DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState<string | null>(null);
  /** Abgleich mit dem Server läuft (Start, Rückkehr in die App) */
  const [syncing, setSyncing] = useState(true);
  /** Letzter Abgleich gescheitert — angezeigt wird der Stand von lastSync */
  const [offline, setOffline] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(cached?.savedAt ?? null);
  /** Erst nach einem erfolgreichen Laden in dieser Sitzung den Gerätespeicher überschreiben */
  const serverLoaded = useRef(false);
  const [opError, setOpError] = useState<string | null>(null);

  /**
   * Eine noch nicht bestätigte Ausgabe zum Server bringen.
   * - Netzwerkproblem / Zeitüberschreitung: bleibt auf dem Gerät und in der Liste
   *   ("wird gespeichert"), nächster Versuch beim Start, bei Verbindung, beim
   *   Zurückkehren in die App und alle 30 s.
   * - Server lehnt ab: Rollback + setOpError wie überall (erneut senden hilft nicht).
   * - Beleg vom Server abgelehnt: Ausgabe trotzdem speichern, ohne Beleg, mit Hinweis.
   * Idempotent: feste id; "doppelter Schlüssel" heißt, ein früherer Versuch kam an.
   */
  async function syncPendingExpense(start: PendingExpense, firstAttempt: boolean): Promise<void> {
    const id = start.expense.id;
    if (inFlight.has(id)) return;
    inFlight.add(id);
    let entry = start;
    const keepForRetry = (why: string) => {
      console.warn('[sync] Ausgabe bleibt auf dem Gerät, neuer Versuch folgt:', why);
      setExpenses(prev => prev.map(x => x.id === id ? { ...x, pending: true } : x));
      if (firstAttempt) {
        setOpError('Keine stabile Verbindung: Die Ausgabe ist auf dem Gerät gesichert und wird automatisch übertragen, sobald es klappt. Bitte die App dafür noch einmal öffnen, falls sie geschlossen wird.');
      }
    };
    try {
      const e = entry.expense;
      let receiptPath: string | null =
        entry.receiptPath && entry.receiptFor === e.receiptImage ? entry.receiptPath : null;
      let receiptDropped = false;

      if (e.receiptImage && !receiptPath) {
        try {
          receiptPath = await withTimeout(uploadReceipt(id, dataUrlToBlob(e.receiptImage)), 90_000);
          // Pfad merken: ein späterer Versuch lädt den Beleg nicht noch einmal hoch
          entry = { ...entry, receiptPath, receiptFor: e.receiptImage };
          memPending.set(id, entry);
          await putPending(entry).catch(() => { /* Speicher reicht trotzdem */ });
        } catch (err: unknown) {
          if (!isClientHttpError(err)) {
            keepForRetry(`Beleg-Upload: ${err instanceof Error ? err.message : String(err)}`);
            return;
          }
          receiptDropped = true;
          console.warn('[sync] Beleg abgelehnt, speichere ohne Beleg:', err);
        }
      }

      let insertErr: { code?: string; message: string } | null;
      try {
        const res = await withTimeout(supabase.from('expenses').insert({
          id,
          description:   e.description,
          amount:        e.amount,
          category_id:   e.categoryId,
          paid_by:       e.paidBy,
          split_ratio:   e.splitRatio,
          date:          e.date,
          receipt_path:  receiptPath,
          notes:         e.notes ?? null,
          created_at:    e.createdAt,
        }), 30_000);
        insertErr = res.error;
      } catch (err: unknown) {
        keepForRetry(`Speichern: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }

      if (insertErr && insertErr.code !== '23505') {
        if (!isServerRejection(insertErr.code)) {
          keepForRetry(`Speichern: ${insertErr.message}`);
          return;
        }
        // Server lehnt ab — Rollback wie bei allen Schreibvorgängen
        memPending.delete(id);
        await deletePending(id);
        setExpenses(prev => prev.filter(x => x.id !== id));
        setOpError(`Eintrag „${e.description}" konnte nicht gespeichert werden: ${insertErr.message}`);
        await removeReceiptFiles([receiptPath]);
        return;
      }

      // Bestätigt: vom Gerät entfernen
      memPending.delete(id);
      await deletePending(id);
      setExpenses(prev => prev.map(x => x.id === id
        ? {
            ...x,
            pending: undefined,
            receiptPath: receiptPath ?? undefined,
            hasReceipt: Boolean(receiptPath),
            receiptImage: receiptDropped ? undefined : x.receiptImage,
          }
        : x));
      if (receiptDropped) {
        setOpError(`Der Beleg zu „${e.description}" wurde vom Server abgelehnt — die Ausgabe ist ohne Beleg gespeichert.`);
      }
      if (deletedWhilePending.has(id)) {
        // Während des Speicherns gelöscht: jetzt auch auf dem Server löschen
        deletedWhilePending.delete(id);
        const { error: delErr } = await supabase.from('expenses').delete().eq('id', id);
        if (delErr) setOpError(`Eintrag „${e.description}" konnte nicht gelöscht werden: ${delErr.message}`);
        else await removeReceiptFiles([receiptPath]);
      }
    } finally {
      inFlight.delete(id);
    }
  }
  const [reloadTick, setReloadTick] = useState(0);

  const activeExpenses = useMemo(() => {
    const last = kassensturzList[0];
    if (!last) return expenses;
    return expenses.filter(e => e.createdAt > last.createdAt);
  }, [expenses, kassensturzList]);

  const archivedExpenses = useMemo(() => {
    const last = kassensturzList[0];
    if (!last) return [];
    return expenses.filter(e => e.createdAt <= last.createdAt);
  }, [expenses, kassensturzList]);

  const kassensturzPeriods = useMemo(() =>
    kassensturzList.map((ks, index) => {
      const prevKs = kassensturzList[index + 1];
      return {
        kassensturz: ks,
        prevCreatedAt: prevKs?.createdAt ?? null,
        expenses: expenses.filter(e =>
          e.createdAt <= ks.createdAt &&
          (!prevKs || e.createdAt > prevKs.createdAt)
        ),
      };
    }),
    [expenses, kassensturzList],
  );

  useEffect(() => {
    let mounted = true;
    // Erst wenn noch NIE Daten kamen, ist ein Fehler blockierend. Danach behält
    // die App den letzten Stand — ein abgebrochener Hintergrund-Poll (iOS beim
    // App-Wechsel: "Load failed") darf nicht die ganze Oberfläche ersetzen.
    let expensesLoaded = false;
    // Liegt schon ein Datenstand vor (Gerätespeicher oder frühere Ladung), blockiert nichts
    const hasData = Boolean(cached) || serverLoaded.current;
    if (cached && !serverLoaded.current) {
      // Noch nicht bestätigte Ausgaben sofort zeigen, auch wenn der Server (noch) fehlt
      void getAllPending().then(list => {
        if (!mounted || !list.length) return;
        for (const p of list) if (!memPending.has(p.expense.id)) memPending.set(p.expense.id, p);
        setExpenses(prev => {
          const have = new Set(prev.map(e => e.id));
          const extra = list.filter(p => !have.has(p.expense.id)).map(p => ({ ...p.expense, pending: true }));
          return extra.length ? [...extra, ...prev].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : prev;
        });
      });
    }

    const queryExpenses = async () => {
      // Zeitlimit: eine hängende Verbindung soll als "offline" erkennbar werden
      const { data, error: err } = await withTimeout(supabase
        .from('expenses').select(EXPENSE_LIST_COLUMNS).order('created_at', { ascending: false }), 20_000);
      if (err) throw new Error(err.message);
      return (data ?? []).map(r => dbToExpense(r as Record<string, unknown>));
    };

    const fetchExpenses = async () => {
      try {
        // Mit Datenstand auf dem Gerät nicht lange wiederholen: der 30-s-Abgleich holt es nach
        const rows = expensesLoaded || hasData ? await queryExpenses() : await withRetry(queryExpenses);
        if (!mounted) return;
        expensesLoaded = true;
        serverLoaded.current = true;
        setError(null);
        setOffline(false);
        setLastSync(new Date().toISOString());
        // Noch nicht bestätigte Ausgaben vom Gerät dazunehmen, sonst würde jede
        // Aktualisierung sie aus der Liste werfen
        const saved = new Set(rows.map(r => r.id));
        const pending = new Map<string, PendingExpense>();
        for (const p of await getAllPending()) pending.set(p.expense.id, p);
        for (const [id, p] of memPending) pending.set(id, p);
        if (!mounted) return;
        const unsaved: Expense[] = [];
        for (const [id, p] of pending) {
          if (saved.has(id)) {
            // Schon auf dem Server (z.B. Antwort ging verloren) — nur aufräumen
            if (!inFlight.has(id)) { memPending.delete(id); void deletePending(id); }
          } else if (!deletedWhilePending.has(id)) {
            unsaved.push({ ...p.expense, pending: true });
          }
        }
        setExpenses(unsaved.length
          ? [...unsaved, ...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          : rows);
        for (const e of unsaved) {
          const p = pending.get(e.id)!;
          memPending.set(e.id, p);
          void syncPendingExpense(p, false);
        }
      } catch (err: unknown) {
        if (!mounted) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (expensesLoaded || hasData) {
          // Es gibt schon einen Stand (Server oder Gerät): den behalten, nur markieren
          console.warn('[fetchExpenses] Hintergrund-Aktualisierung fehlgeschlagen:', msg);
          setOffline(true);
        } else {
          setError(msg);
        }
      }
    };

    const fetchSettings = async () => {
      const { data } = await supabase
        .from('settings').select('*').eq('id', 1).single();
      if (!mounted || !data) return;
      const names = { person1Name: data.person1_name, person2Name: data.person2_name };
      if (names.person1Name === 'Du' && names.person2Name === 'Freundin') {
        setSettings(DEFAULT_SETTINGS);
        void supabase.from('settings')
          .update({ person1_name: DEFAULT_SETTINGS.person1Name, person2_name: DEFAULT_SETTINGS.person2Name })
          .eq('id', 1);
      } else {
        setSettings(names);
      }
    };

    const fetchKassensturz = async () => {
      const { data } = await supabase
        .from('kassensturz').select('*').order('created_at', { ascending: false });
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      setKassensturzList((data ?? []).map(dbToKassensturz));
    };

    const fetchShoppingItems = async () => {
      const { data } = await supabase
        .from('shopping_items').select('*').order('created_at', { ascending: true });
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      setShoppingItems((data ?? []).map(dbToShoppingItem));
    };

    const fetchFixkosten = async () => {
      const { data } = await supabase.from('fixkosten').select('*');
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      const map: Record<string, FixkostenAmounts> = {};
      for (const row of data ?? []) {
        map[row.key as string] = {
          person1Amount: Number(row.person1_amount),
          person2Amount: Number(row.person2_amount),
        };
      }
      setFixkosten(map);
    };

    const fetchVertraege = async () => {
      const { data } = await supabase.from('vertraege').select('*');
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      const map: Record<string, VertragsEntry> = {};
      for (const row of data ?? []) {
        map[row.key as string] = {
          key:             row.key as string,
          anbieter:        (row.anbieter       as string)         ?? '',
          vertragsbeginn:  (row.vertragsbeginn as string | null)  ?? null,
          vertragsende:    (row.vertragsende   as string | null)  ?? null,
          gekuendigt:      (row.gekuendigt     as boolean)        ?? false,
          neuerAnbieter:   (row.neuer_anbieter as string)         ?? '',
          laeuftAb:        (row.laeuft_ab      as string | null)  ?? null,
          unbegrenzt:      (row.unbegrenzt     as boolean)        ?? false,
          bezeichnung:     (row.bezeichnung    as string)         ?? '',
          notizen:         (row.notizen        as string)         ?? '',
          createdAt:       (row.created_at     as string)         ?? '',
          laufzeitMonate:         (row.laufzeit_monate         as number | null) ?? null,
          kuendigungsfristMonate: (row.kuendigungsfrist_monate as number | null) ?? null,
          verlaengerungAb:        (row.verlaengerung_ab        as string | null) ?? null,
          // numeric kommt von PostgREST als Zahl oder String
          preisMonat:             row.preis_monat === null || row.preis_monat === undefined ? null : Number(row.preis_monat),
          farbe:                  (row.farbe as string | null) ?? null,
        };
      }
      setVertraege(map);
    };

    const fetchVisitedCountries = async () => {
      const { data } = await supabase.from('visited_countries').select('country_code');
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      setVisitedCountries(new Set((data ?? []).map(r => r.country_code as string)));
    };

    const fetchCalendarEvents = async () => {
      const { data } = await supabase
        .from('calendar_events').select('*').order('date', { ascending: true });
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      setCalendarEvents((data ?? []).map(r => ({
        id:             r.id as string,
        title:          r.title as string,
        date:           (r.date     as string).slice(0, 10),
        dateEnd:        (r.date_end as string | null) ? (r.date_end as string).slice(0, 10) : undefined,
        timeStart:      (r.time_start as string | null) ?? undefined,
        timeEnd:        (r.time_end   as string | null) ?? undefined,
        person:         r.person as CalendarPerson,
        notes:          (r.notes as string | null) ?? undefined,
        reminderMinutes: r.reminder_minutes !== null && r.reminder_minutes !== undefined ? Number(r.reminder_minutes) : undefined,
        reminderAt:     (r.reminder_at as string | null) ?? undefined,
        createdAt:      r.created_at as string,
      })));
    };

    const fetchDocuments = async () => {
      const { data } = await supabase
        .from('documents').select('*').order('created_at', { ascending: false });
      if (!mounted || !data) return; // Fehler/Offline: bisherigen Stand behalten
      setDocuments((data ?? []).map(r => ({
        id:          r.id as string,
        name:        r.name as string,
        // Ältere App-Stände schreiben noch die frühere Kategorie "fatschenbrunn":
        // die ist jetzt ein Ort, die Datei landet dort unter Sonstige Dateien
        location:    (r.category === 'fatschenbrunn' ? 'fatschenbrunn' : (r.location ?? 'stuttgart')) as StoredDocument['location'],
        category:    (r.category === 'fatschenbrunn' ? 'sonstiges' : r.category) as StoredDocument['category'],
        mimeType:    r.mime_type as string,
        sizeBytes:   Number(r.size_bytes),
        storagePath: r.storage_path as string,
        createdAt:   r.created_at as string,
        vertragKey:  (r.vertrag_key as string | null) ?? undefined,
      })));
    };

    if (!hasData) setLoading(true);
    setSyncing(true);
    const core = [fetchExpenses(), fetchSettings()];
    const rest = [fetchKassensturz(), fetchShoppingItems(), fetchFixkosten(), fetchVertraege(),
      fetchVisitedCountries(), fetchCalendarEvents(), fetchDocuments()];
    // Ohne Gerätespeicher: Oberfläche zeigen, sobald Ausgaben und Namen da sind —
    // der Rest lädt im Hintergrund nach
    void Promise.allSettled(core).then(() => { if (mounted) setLoading(false); });
    void Promise.allSettled([...core, ...rest]).then(() => { if (mounted) setSyncing(false); });

    const channel = supabase
      .channel('db-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses' }, fetchExpenses)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, fetchSettings)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'kassensturz' }, fetchKassensturz)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_items' }, fetchShoppingItems)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fixkosten' }, fetchFixkosten)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vertraege' }, fetchVertraege)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'visited_countries' }, fetchVisitedCountries)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calendar_events' }, fetchCalendarEvents)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'documents' }, fetchDocuments)
      .subscribe();

    const refresh = () => {
      setSyncing(true);
      void Promise.allSettled([fetchExpenses(), fetchKassensturz(), fetchShoppingItems()])
        .then(() => { if (mounted) setSyncing(false); });
    };
    // Im Hintergrund nicht pollen: iOS friert die PWA ein und bricht laufende
    // Requests ab. Stattdessen beim Zurückkehren sofort aktualisieren.
    const poll = setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', refresh);

    return () => {
      mounted = false;
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', refresh);
      void supabase.removeChannel(channel);
    };
  }, [reloadTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Aktuellen Stand für den nächsten Schnellstart auf dem Gerät merken
  // (leicht verzögert, damit nicht jede einzelne Änderung schreibt)
  useEffect(() => {
    if (!serverLoaded.current || !lastSync) return;
    const t = setTimeout(() => writeCache({
      savedAt: lastSync,
      expenses, settings, kassensturz: kassensturzList, shoppingItems, fixkosten, vertraege,
      visitedCountries: [...visitedCountries], calendarEvents, documents,
    }), 500);
    return () => clearTimeout(t);
  }, [lastSync, expenses, settings, kassensturzList, shoppingItems, fixkosten, vertraege,
      visitedCountries, calendarEvents, documents]);

  return {
    expenses,
    activeExpenses,
    archivedExpenses,
    kassensturzList,
    kassensturzPeriods,
    shoppingItems,
    fixkosten,
    vertraege,
    visitedCountries,
    calendarEvents,
    documents,
    settings,
    loading,
    error,
    opError,
    clearOpError: () => setOpError(null),
    retry: () => { setError(null); setReloadTick(t => t + 1); },
    syncing,
    offline,
    lastSync,

    addExpense(expense: Expense) {
      const entry: PendingExpense = { expense: { ...expense, pending: undefined } };
      // Optimistisch anzeigen; als "wird gespeichert" markiert, bis der Server bestätigt
      setExpenses(prev => [{ ...expense, pending: true }, ...prev]);
      memPending.set(expense.id, entry);
      void (async () => {
        // Erst auf dem Gerät sichern, dann hochladen: so überlebt der Eintrag
        // auch einen Abbruch (App geschlossen, Funkloch)
        try {
          await putPending(entry);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn('[addExpense] Sicherung auf dem Gerät fehlgeschlagen:', msg);
        }
        await syncPendingExpense(entry, true);
      })();
    },

    updateExpense(expense: Expense) {
      const pendingEntry = memPending.get(expense.id);
      if (pendingEntry) {
        // Noch nicht auf dem Server: die Sicherung auf dem Gerät aktualisieren,
        // der nächste Versuch speichert dann gleich die neue Fassung
        if (inFlight.has(expense.id)) {
          setOpError('Diese Ausgabe wird gerade gespeichert — bitte gleich noch einmal bearbeiten.');
          return;
        }
        // Beleg unverändert (nicht neu gewählt, aber vorhanden) → alten behalten
        const receiptImage = expense.receiptImage
          ?? (expense.hasReceipt ? pendingEntry.expense.receiptImage : undefined);
        const updated: PendingExpense = {
          ...pendingEntry,
          expense: { ...expense, receiptImage, pending: undefined },
        };
        memPending.set(expense.id, updated);
        setExpenses(prev => prev.map(e => e.id === expense.id ? { ...updated.expense, pending: true } : e));
        void (async () => {
          await putPending(updated).catch(() => { /* memPending hält es */ });
          await syncPendingExpense(updated, false);
        })();
        return;
      }
      const snapshot = expenses;
      // Beleg-Zustand aus dem Formular: neu gewählt / entfernt / unverändert.
      // Unverändert heißt: nicht geladen, aber vorhanden — dann nichts anfassen,
      // sonst würde jedes Bearbeiten den Beleg löschen.
      const receiptReplaced = expense.receiptImage !== undefined;
      const receiptRemoved  = !receiptReplaced && !expense.hasReceipt;
      const receiptTouched  = receiptReplaced || receiptRemoved;
      const current = expenses.find(e => e.id === expense.id);
      setExpenses(prev => prev.map(e => e.id === expense.id
        ? { ...expense, receiptPath: receiptTouched ? undefined : current?.receiptPath }
        : e));

      void (async () => {
        let newPath: string | null = null;
        const rollback = (message: string) => { setExpenses(snapshot); setOpError(message); };
        try {
          // Alten Pfad frisch aus der DB lesen (der State kann veraltet sein),
          // damit die alte Datei nach dem Speichern sicher aufgeräumt wird
          let oldPath: string | null = null;
          if (receiptTouched) {
            const { data: row, error: readErr } = await supabase
              .from('expenses').select('receipt_path').eq('id', expense.id).single();
            if (readErr) { rollback(`Eintrag konnte nicht aktualisiert werden: ${readErr.message}`); return; }
            oldPath = (row?.receipt_path as string | null) ?? null;
          }
          if (receiptReplaced) {
            try {
              newPath = await uploadReceipt(expense.id, dataUrlToBlob(expense.receiptImage!));
            } catch (err: unknown) {
              rollback(`Beleg konnte nicht hochgeladen werden: ${err instanceof Error ? err.message : String(err)}`);
              return;
            }
          }

          const { error: err } = await supabase.from('expenses').update({
            description:   expense.description,
            amount:        expense.amount,
            category_id:   expense.categoryId,
            paid_by:       expense.paidBy,
            split_ratio:   expense.splitRatio,
            date:          expense.date,
            notes:         expense.notes ?? null,
            ...(receiptTouched ? { receipt_path: newPath } : {}),
          }).eq('id', expense.id);
          if (err) {
            rollback(`Eintrag konnte nicht aktualisiert werden: ${err.message}`);
            await removeReceiptFiles([newPath]);
            return;
          }
          if (newPath) {
            const path = newPath;
            setExpenses(prev => prev.map(e => e.id === expense.id ? { ...e, receiptPath: path } : e));
          }
          forgetReceipts([oldPath]);
          await removeReceiptFiles([oldPath]);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          rollback(`Netzwerkfehler beim Aktualisieren. (${msg})`);
          await removeReceiptFiles([newPath]);
        }
      })();
    },

    deleteExpense(id: string) {
      const snapshot = expenses;
      setExpenses(prev => prev.filter(e => e.id !== id));
      if (memPending.has(id)) {
        // Noch nicht auf dem Server: nur vom Gerät entfernen. Läuft das Speichern
        // gerade, löscht syncPendingExpense den Eintrag nach der Bestätigung.
        memPending.delete(id);
        if (inFlight.has(id)) deletedWhilePending.add(id);
        void deletePending(id);
        return;
      }
      void (async () => {
        try {
          // Gelöschte Zeile zurückgeben lassen: liefert den Beleg-Pfad zum Aufräumen
          const { data: deleted, error: err } = await supabase
            .from('expenses').delete().eq('id', id).select('receipt_path');
          if (err) {
            setExpenses(snapshot);
            setOpError(`Eintrag konnte nicht gelöscht werden: ${err.message}`);
            return;
          }
          const paths = (deleted ?? []).map(r => r.receipt_path as string | null);
          forgetReceipts(paths);
          await removeReceiptFiles(paths);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setExpenses(snapshot);
          setOpError(`Netzwerkfehler beim Löschen – Internetverbindung prüfen. (${msg})`);
        }
      })();
    },

    updateSettings(s: Settings) {
      const snapshot = settings;
      setSettings(s);
      void (async () => {
        try {
          const { error: err } = await supabase.from('settings')
            .update({ person1_name: s.person1Name, person2_name: s.person2Name })
            .eq('id', 1);
          if (err) {
            setSettings(snapshot);
            setOpError(`Einstellungen konnten nicht gespeichert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setSettings(snapshot);
          setOpError(`Netzwerkfehler beim Speichern der Einstellungen. (${msg})`);
        }
      })();
    },

    async performKassensturz() {
      const newKs: Kassensturz = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      };
      setKassensturzList(prev => [newKs, ...prev]);
      const { error: err } = await supabase.from('kassensturz').insert({
        id: newKs.id, created_at: newKs.createdAt,
      });
      if (err) {
        setKassensturzList(prev => prev.filter(k => k.id !== newKs.id));
        throw err;
      }
    },

    async deleteKassensturz(ksId: string, expenseIds: string[]) {
      const prevExpenses = expenses;
      const prevKsList   = kassensturzList;
      setExpenses(prev => prev.filter(e => !expenseIds.includes(e.id)));
      setKassensturzList(prev => prev.filter(k => k.id !== ksId));
      try {
        if (expenseIds.length > 0) {
          const { data: deleted, error: expErr } = await supabase
            .from('expenses').delete().in('id', expenseIds).select('receipt_path');
          if (expErr) throw expErr;
          const paths = (deleted ?? []).map(r => r.receipt_path as string | null);
          forgetReceipts(paths);
          await removeReceiptFiles(paths);
        }
        const { error: ksErr } = await supabase.from('kassensturz').delete().eq('id', ksId);
        if (ksErr) throw ksErr;
      } catch (err: unknown) {
        setExpenses(prevExpenses);
        setKassensturzList(prevKsList);
        const msg = err instanceof Error ? err.message : String(err);
        setOpError(`Kassensturz konnte nicht gelöscht werden: ${msg}`);
      }
    },

    addShoppingItem(text: string) {
      const item: ShoppingItem = {
        id: crypto.randomUUID(),
        text,
        checked: false,
        createdAt: new Date().toISOString(),
      };
      const snapshot = shoppingItems;
      setShoppingItems(prev => [...prev, item]);
      void (async () => {
        try {
          const { error: err } = await supabase.from('shopping_items').insert({
            id: item.id, text: item.text, checked: false, created_at: item.createdAt,
          });
          if (err) {
            setShoppingItems(snapshot);
            setOpError(`Artikel konnte nicht gespeichert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setShoppingItems(snapshot);
          setOpError(`Netzwerkfehler beim Speichern. (${msg})`);
        }
      })();
    },

    toggleShoppingItem(id: string) {
      const item = shoppingItems.find(i => i.id === id);
      if (!item) return;
      const snapshot = shoppingItems;
      setShoppingItems(prev =>
        prev.map(i => i.id === id ? { ...i, checked: !i.checked } : i)
      );
      void (async () => {
        try {
          const { error: err } = await supabase.from('shopping_items')
            .update({ checked: !item.checked })
            .eq('id', id);
          if (err) {
            setShoppingItems(snapshot);
            setOpError(`Artikel konnte nicht aktualisiert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setShoppingItems(snapshot);
          setOpError(`Netzwerkfehler beim Aktualisieren. (${msg})`);
        }
      })();
    },

    deleteShoppingItem(id: string) {
      const snapshot = shoppingItems;
      setShoppingItems(prev => prev.filter(i => i.id !== id));
      void (async () => {
        try {
          const { error: err } = await supabase.from('shopping_items').delete().eq('id', id);
          if (err) {
            setShoppingItems(snapshot);
            setOpError(`Artikel konnte nicht gelöscht werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setShoppingItems(snapshot);
          setOpError(`Netzwerkfehler beim Löschen. (${msg})`);
        }
      })();
    },

    async resetShoppingList() {
      const ids = shoppingItems.map(i => i.id);
      setShoppingItems([]);
      if (ids.length > 0) {
        const { error: err } = await supabase.from('shopping_items').delete().in('id', ids);
        if (err) setOpError(`Liste konnte nicht zurückgesetzt werden: ${err.message}`);
      }
    },

    toggleVisitedCountry(code: string) {
      const wasVisited = visitedCountries.has(code);
      const snapshot = visitedCountries;
      setVisitedCountries(prev => {
        const next = new Set(prev);
        if (wasVisited) next.delete(code); else next.add(code);
        return next;
      });
      void (async () => {
        try {
          if (wasVisited) {
            const { error: err } = await supabase.from('visited_countries').delete().eq('country_code', code);
            if (err) { setVisitedCountries(snapshot); setOpError(`Land konnte nicht entfernt werden: ${err.message}`); }
          } else {
            const { error: err } = await supabase.from('visited_countries').insert({ country_code: code });
            if (err) { setVisitedCountries(snapshot); setOpError(`Land konnte nicht gespeichert werden: ${err.message}`); }
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setVisitedCountries(snapshot);
          setOpError(`Netzwerkfehler bei der Reiseliste. (${msg})`);
        }
      })();
    },

    updateVertrag(key: string, field: string, value: string | boolean | number | null) {
      const snapshot = vertraege;
      const current: VertragsEntry = vertraege[key] ?? {
        key, anbieter: '', vertragsbeginn: null, vertragsende: null,
        gekuendigt: false, neuerAnbieter: '', laeuftAb: null, unbegrenzt: false,
        bezeichnung: '', notizen: '', createdAt: new Date().toISOString(),
        laufzeitMonate: null, kuendigungsfristMonate: null, verlaengerungAb: null, preisMonat: null, farbe: null,
      };
      // Textfelder sind in der DB "not null default ''" — leer bleibt leer, nicht null
      const TEXT_FIELDS = ['anbieter', 'neuerAnbieter', 'bezeichnung', 'notizen'];
      const MONTH_FIELDS = ['laufzeitMonate', 'kuendigungsfristMonate'];
      const toNumber = (v: typeof value) =>
        v === null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Math.max(0, Number(v));
      const fieldValue = typeof value === 'boolean' ? value
        : TEXT_FIELDS.includes(field) ? value
        : MONTH_FIELDS.includes(field) ? (toNumber(value) === null ? null : Math.round(toNumber(value)!))
        : field === 'preisMonat' ? (toNumber(value) === null ? null : Math.round(toNumber(value)! * 100) / 100)
        : (value || null);
      const updated: VertragsEntry = { ...current, [field]: fieldValue };
      // Unbegrenzt und ein Enddatum schließen sich aus
      if (field === 'unbegrenzt' && value === true) updated.vertragsende = null;
      if (field === 'vertragsende' && fieldValue) updated.unbegrenzt = false;
      // Mindestlaufzeit endet "Beginn + Laufzeit" — automatisch nachziehen, wenn
      // sich eins davon ändert (von Hand überschreibbar, nicht bei unbegrenzt)
      if (['vertragsbeginn', 'laufzeitMonate'].includes(field) && !updated.unbegrenzt
          && updated.vertragsbeginn && updated.laufzeitMonate) {
        updated.vertragsende = addMonthsIso(updated.vertragsbeginn, updated.laufzeitMonate);
      }
      setVertraege(prev => ({ ...prev, [key]: updated }));
      void (async () => {
        try {
          const { error: err } = await supabase.from('vertraege').upsert({
            key,
            anbieter:       updated.anbieter,
            vertragsbeginn: updated.vertragsbeginn ?? null,
            vertragsende:   updated.vertragsende   ?? null,
            gekuendigt:     updated.gekuendigt,
            neuer_anbieter: updated.neuerAnbieter,
            laeuft_ab:      updated.laeuftAb       ?? null,
            unbegrenzt:     updated.unbegrenzt,
            bezeichnung:    updated.bezeichnung,
            notizen:        updated.notizen,
            laufzeit_monate:         updated.laufzeitMonate,
            kuendigungsfrist_monate: updated.kuendigungsfristMonate,
            verlaengerung_ab:        updated.verlaengerungAb ?? null,
            preis_monat:             updated.preisMonat,
            farbe:                   updated.farbe,
          });
          if (err) {
            setVertraege(snapshot);
            setOpError(`Vertrag konnte nicht gespeichert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setVertraege(snapshot);
          setOpError(`Netzwerkfehler beim Speichern des Vertrags. (${msg})`);
        }
      })();
    },

    addVertrag(bezeichnung: string) {
      const name = bezeichnung.trim();
      if (!name) return;
      const snapshot = vertraege;
      const entry: VertragsEntry = {
        key: crypto.randomUUID(), anbieter: '', vertragsbeginn: null, vertragsende: null,
        gekuendigt: false, neuerAnbieter: '', laeuftAb: null, unbegrenzt: false,
        bezeichnung: name, notizen: '', createdAt: new Date().toISOString(),
        laufzeitMonate: null, kuendigungsfristMonate: null, verlaengerungAb: null, preisMonat: null, farbe: null,
      };
      setVertraege(prev => ({ ...prev, [entry.key]: entry }));
      void (async () => {
        try {
          const { error: err } = await supabase.from('vertraege').insert({
            key: entry.key, bezeichnung: entry.bezeichnung, created_at: entry.createdAt,
          });
          if (err) {
            setVertraege(snapshot);
            setOpError(`Vertrag konnte nicht angelegt werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setVertraege(snapshot);
          setOpError(`Netzwerkfehler beim Anlegen des Vertrags. (${msg})`);
        }
      })();
    },

    deleteVertrag(key: string) {
      const snapshot = vertraege;
      const docSnapshot = documents;
      // Vertragsunterlagen: die Zeilen löscht die Datenbank mit (on delete cascade),
      // die Dateien im Bucket räumen wir danach selbst weg
      const attached = documents.filter(d => d.vertragKey === key);
      setVertraege(prev => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      if (attached.length) setDocuments(prev => prev.filter(d => d.vertragKey !== key));
      const rollback = () => { setVertraege(snapshot); setDocuments(docSnapshot); };
      void (async () => {
        try {
          // .select() zurücklesen: blockiert die RLS-Policy das Löschen (Strom/Internet),
          // meldet Supabase keinen Fehler, sondern 0 gelöschte Zeilen
          const { data, error: err } = await supabase.from('vertraege')
            .delete().eq('key', key).select('key');
          if (err) {
            rollback();
            setOpError(`Vertrag konnte nicht gelöscht werden: ${err.message}`);
            return;
          }
          if (!data || data.length === 0) {
            rollback();
            setOpError('Vertrag konnte nicht gelöscht werden (keine Berechtigung).');
            return;
          }
          if (attached.length) {
            // Vertrag ist weg; scheitert nur das Aufräumen, bleiben verwaiste Dateien
            // im Bucket zurück — kein Grund, den Vertrag zurückzuholen
            const { error: rmErr } = await supabase.storage
              .from('documents').remove(attached.map(d => d.storagePath));
            if (rmErr) console.warn('[vertraege] Dateien nicht aufgeräumt:', rmErr.message);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          rollback();
          setOpError(`Netzwerkfehler beim Löschen des Vertrags. (${msg})`);
        }
      })();
    },

    updateFixkosten(key: string, person: 'person1' | 'person2', amount: number) {
      const snapshot = fixkosten;
      const current = fixkosten[key] ?? { person1Amount: 0, person2Amount: 0 };
      const updated: FixkostenAmounts = person === 'person1'
        ? { ...current, person1Amount: amount }
        : { ...current, person2Amount: amount };
      setFixkosten(prev => ({ ...prev, [key]: updated }));
      void (async () => {
        try {
          const { error: err } = await supabase.from('fixkosten').upsert({
            key,
            person1_amount: updated.person1Amount,
            person2_amount: updated.person2Amount,
          });
          if (err) {
            setFixkosten(snapshot);
            setOpError(`Fixkosten konnten nicht gespeichert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setFixkosten(snapshot);
          setOpError(`Netzwerkfehler beim Speichern der Fixkosten. (${msg})`);
        }
      })();
    },

    addCalendarEvent(event: CalendarEvent) {
      setCalendarEvents(prev => [...prev, event].sort((a, b) => a.date.localeCompare(b.date)));
      void (async () => {
        try {
          const { error: err } = await supabase.from('calendar_events').insert({
            id:               event.id,
            title:            event.title,
            date:             event.date,
            date_end:         event.dateEnd         ?? null,
            time_start:       event.timeStart       ?? null,
            time_end:         event.timeEnd         ?? null,
            person:           event.person,
            notes:            event.notes           ?? null,
            reminder_minutes: event.reminderMinutes ?? null,
            reminder_at:      event.reminderAt      ?? null,
            created_at:       event.createdAt,
          });
          if (err) {
            setCalendarEvents(prev => prev.filter(e => e.id !== event.id));
            setOpError(`Termin konnte nicht gespeichert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setCalendarEvents(prev => prev.filter(e => e.id !== event.id));
          setOpError(`Netzwerkfehler beim Speichern des Termins. (${msg})`);
        }
      })();
    },

    deleteCalendarEvent(id: string) {
      const snapshot = calendarEvents;
      setCalendarEvents(prev => prev.filter(e => e.id !== id));
      void (async () => {
        try {
          const { error: err } = await supabase.from('calendar_events').delete().eq('id', id);
          if (err) {
            setCalendarEvents(snapshot);
            setOpError(`Termin konnte nicht gelöscht werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setCalendarEvents(snapshot);
          setOpError(`Netzwerkfehler beim Löschen des Termins. (${msg})`);
        }
      })();
    },

    updateCalendarEvent(event: CalendarEvent) {
      const snapshot = calendarEvents;
      setCalendarEvents(prev =>
        prev.map(e => e.id === event.id ? event : e)
            .sort((a, b) => a.date.localeCompare(b.date) || (a.timeStart ?? '').localeCompare(b.timeStart ?? ''))
      );
      void (async () => {
        try {
          const { error: err } = await supabase.from('calendar_events').update({
            title:            event.title,
            date:             event.date,
            date_end:         event.dateEnd         ?? null,
            time_start:       event.timeStart       ?? null,
            time_end:         event.timeEnd         ?? null,
            person:           event.person,
            notes:            event.notes           ?? null,
            reminder_minutes: event.reminderMinutes ?? null,
            reminder_at:      event.reminderAt      ?? null,
          }).eq('id', event.id);
          if (err) {
            setCalendarEvents(snapshot);
            setOpError(`Termin konnte nicht aktualisiert werden: ${err.message}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setCalendarEvents(snapshot);
          setOpError(`Netzwerkfehler beim Aktualisieren des Termins. (${msg})`);
        }
      })();
    },

    async addDocument(name: string, location: StoredDocument['location'], category: StoredDocument['category'], file: File, vertragKey?: string) {
      const id = crypto.randomUUID();
      const storagePath = `${id}/${toStorageKey(file.name)}`;
      try {
        const { error: uploadErr } = await supabase.storage
          .from('documents')
          .upload(storagePath, file);
        if (uploadErr) throw uploadErr;

        const doc: StoredDocument = {
          id,
          name: name || file.name,
          location,
          category,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          storagePath,
          createdAt: new Date().toISOString(),
          vertragKey,
        };

        const { error: dbErr } = await supabase.from('documents').insert({
          id:           doc.id,
          name:         doc.name,
          location:     doc.location,
          category:     doc.category,
          mime_type:    doc.mimeType,
          size_bytes:   doc.sizeBytes,
          storage_path: doc.storagePath,
          created_at:   doc.createdAt,
          ...(vertragKey ? { vertrag_key: vertragKey } : {}),
        });
        if (dbErr) {
          await supabase.storage.from('documents').remove([storagePath]);
          throw dbErr;
        }
        setDocuments(prev => [doc, ...prev]);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setOpError(`Dokument konnte nicht hochgeladen werden: ${msg}`);
        throw err;
      }
    },

    updateDocument(id: string, name: string, location: StoredDocument['location'], category: StoredDocument['category']) {
      const doc = documents.find(d => d.id === id);
      if (!doc) return;
      const trimmed = name.trim();
      if (!trimmed) {
        setOpError('Der Dateiname darf nicht leer sein.');
        return;
      }
      if (trimmed === doc.name && location === doc.location && category === doc.category) return;
      const snapshot = documents;
      setDocuments(prev => prev.map(d => d.id === id ? { ...d, name: trimmed, location, category } : d));
      void (async () => {
        try {
          // .select() zurücklesen: ohne UPDATE-RLS-Policy liefert Supabase keinen
          // Fehler, sondern 0 geänderte Zeilen — das wäre ein Silent Failure.
          const { data, error: err } = await supabase.from('documents')
            .update({ name: trimmed, location, category })
            .eq('id', id)
            .select('id');
          if (err) {
            setDocuments(snapshot);
            setOpError(`Dokument konnte nicht gespeichert werden: ${err.message}`);
            return;
          }
          if (!data || data.length === 0) {
            setDocuments(snapshot);
            setOpError('Dokument konnte nicht umbenannt werden (keine Schreibrechte). Bitte die Migration aus supabase-schema.sql ausführen.');
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          setDocuments(snapshot);
          setOpError(`Netzwerkfehler beim Umbenennen des Dokuments. (${msg})`);
        }
      })();
    },

    deleteDocument(id: string) {
      const doc = documents.find(d => d.id === id);
      if (!doc) return;
      const snapshot = documents;
      setDocuments(prev => prev.filter(d => d.id !== id));
      void (async () => {
        try {
          const { error: storageErr } = await supabase.storage
            .from('documents').remove([doc.storagePath]);
          if (storageErr) {
            setDocuments(snapshot);
            setOpError(`Datei konnte nicht gelöscht werden: ${storageErr.message}`);
            return;
          }
          const { error: dbErr } = await supabase.from('documents').delete().eq('id', id);
          if (dbErr) {
            setDocuments(snapshot);
            setOpError(`Dokument konnte nicht gelöscht werden: ${dbErr.message}`);
          }
        } catch (err: unknown) {
          setDocuments(snapshot);
          const msg = err instanceof Error ? err.message : String(err);
          setOpError(`Netzwerkfehler beim Löschen des Dokuments. (${msg})`);
        }
      })();
    },

    async getDocumentUrl(storagePath: string): Promise<string | null> {
      const { data, error: err } = await supabase.storage
        .from('documents')
        .createSignedUrl(storagePath, 300);
      if (err || !data) return null;
      return data.signedUrl;
    },

    async getDocumentBlob(storagePath: string): Promise<Blob | null> {
      try {
        const { data, error: err } = await supabase.storage
          .from('documents')
          .download(storagePath);
        if (err || !data) {
          setOpError(`Datei konnte nicht geladen werden${err ? `: ${err.message}` : ''}`);
          return null;
        }
        return data;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setOpError(`Netzwerkfehler beim Laden der Datei. (${msg})`);
        return null;
      }
    },
  };
}
