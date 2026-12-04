import { Expense } from './types';

/**
 * Ausgang für neue Ausgaben, die der Server noch nicht bestätigt hat.
 *
 * Jede neue Ausgabe wird hier gesichert, BEVOR sie hochgeladen wird, und erst
 * gelöscht, wenn der Server das Speichern bestätigt hat. Schließt iOS die App
 * mitten im Upload (oder hängt die Verbindung), geht der Eintrag so nicht
 * verloren: Beim nächsten Start, bei wiederkehrender Verbindung oder beim
 * Zurückkehren in die App wird erneut gesendet.
 *
 * IndexedDB statt localStorage, weil Belegfotos als Data-URL schnell größer
 * werden als die ~5 MB von localStorage. Fällt IndexedDB aus (privater Modus
 * o.ä.), dient localStorage als Notlösung.
 */
export interface PendingExpense {
  /** Ausgabe inkl. receiptImage (Data-URL), falls ein Beleg dabei ist */
  expense: Expense;
  /** Schon hochgeladener Beleg — beim erneuten Versuch nicht noch einmal hochladen */
  receiptPath?: string;
  /** Für die Data-URL, zu der receiptPath gehört (ändert sich beim Bearbeiten) */
  receiptFor?: string;
}

const DB_NAME = 'catriver-outbox';
const STORE = 'expenses';
const LS_KEY = 'catriver_outbox_expenses';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB nicht verfügbar')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB konnte nicht geöffnet werden'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      let result: T;
      req.onsuccess = () => { result = req.result; };
      // erst nach dem Commit der Transaktion melden: dann liegt es sicher auf der Platte
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB-Fehler'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB-Transaktion abgebrochen'));
    });
  } finally {
    db.close();
  }
}

function lsRead(): Record<string, PendingExpense> {
  try { return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') as Record<string, PendingExpense>; }
  catch { return {}; }
}
function lsWrite(all: Record<string, PendingExpense>) {
  localStorage.setItem(LS_KEY, JSON.stringify(all));
}

export async function putPending(entry: PendingExpense): Promise<void> {
  try {
    await withStore('readwrite', s => s.put(entry, entry.expense.id));
  } catch (err) {
    console.warn('[outbox] IndexedDB nicht nutzbar, weiche auf localStorage aus:', err);
    const all = lsRead();
    all[entry.expense.id] = entry;
    lsWrite(all);   // wirft bei vollem Speicher — der Aufrufer meldet das
  }
}

export async function getAllPending(): Promise<PendingExpense[]> {
  let fromDb: PendingExpense[] = [];
  try {
    fromDb = await withStore<PendingExpense[]>('readonly', s => s.getAll() as IDBRequest<PendingExpense[]>);
  } catch (err) {
    console.warn('[outbox] IndexedDB nicht lesbar:', err);
  }
  const fromLs = Object.values(lsRead());
  const seen = new Set(fromDb.map(p => p.expense.id));
  return [...fromDb, ...fromLs.filter(p => !seen.has(p.expense.id))];
}

export async function deletePending(id: string): Promise<void> {
  try {
    await withStore('readwrite', s => s.delete(id));
  } catch (err) {
    console.warn('[outbox] Löschen aus IndexedDB fehlgeschlagen:', err);
  }
  const all = lsRead();
  if (all[id]) { delete all[id]; try { lsWrite(all); } catch { /* egal */ } }
}
