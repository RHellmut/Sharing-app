import {
  Expense, Settings, Kassensturz, ShoppingItem, FixkostenAmounts, VertragsEntry,
  CalendarEvent, StoredDocument,
} from './types';

/**
 * Letzter vom Server geladener Datenstand, auf dem Gerät gespeichert.
 * Beim Start wird er sofort angezeigt (kein Ladekreis), frische Daten kommen
 * im Hintergrund dazu. Noch nicht bestätigte Ausgaben stehen NICHT hier,
 * sondern im Ausgang (outbox.ts).
 */
export interface CachedData {
  /** Zeitpunkt des letzten erfolgreichen Abgleichs der Ausgaben */
  savedAt:          string;
  expenses:         Expense[];
  settings:         Settings;
  kassensturz:      Kassensturz[];
  shoppingItems:    ShoppingItem[];
  fixkosten:        Record<string, FixkostenAmounts>;
  vertraege:        Record<string, VertragsEntry>;
  visitedCountries: string[];
  calendarEvents:   CalendarEvent[];
  documents:        StoredDocument[];
}

// Bei einer inkompatiblen Änderung der Datenform die Nummer erhöhen
const KEY = 'catriver_cache_v1';

export function readCache(): CachedData | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as CachedData;
    return Array.isArray(data.expenses) && data.settings ? data : null;
  } catch {
    return null;
  }
}

export function writeCache(data: CachedData): void {
  try {
    // Nur bestätigte Ausgaben, ohne Beleg-Bilder (die liegen im Storage)
    const expenses = data.expenses
      .filter(e => !e.pending)
      .map(({ receiptImage: _img, pending: _p, ...rest }) => rest);
    localStorage.setItem(KEY, JSON.stringify({ ...data, expenses }));
  } catch (err) {
    // Voller Speicher o.ä.: dann eben ohne Schnellstart
    console.warn('[cache] Speichern fehlgeschlagen:', err);
  }
}

/** Beim Abmelden: den Datenstand vom Gerät entfernen (der Ausgang bleibt) */
export function clearCache(): void {
  try { localStorage.removeItem(KEY); } catch { /* privater Modus */ }
}
