export type PersonId = 'person1' | 'person2';

export type CategoryId =
  | 'koofland'
  | 'aldi'
  | 'netto'
  | 'denns'
  | 'edeka'
  | 'rewe'
  | 'lidl'
  | 'penny'
  | 'dm'
  | 'rossmann'
  | 'toogoodtogo'
  | 'restaurant'
  | 'sonstiges'
  | 'urlaub'
  | 'ausgleich';

export interface Expense {
  id: string;
  description: string;
  amount: number;
  categoryId: CategoryId;
  paidBy: PersonId;
  /** person1's share as a decimal (0.0 – 1.0) */
  splitRatio: number;
  date: string; // YYYY-MM-DD
  /**
   * base64 data URL. Nur befüllt für einen frisch gewählten, noch nicht
   * gespeicherten Beleg (Formular, optimistisches Update) — gespeicherte Belege
   * liegen im Storage und werden über loadReceipt geholt.
   */
  receiptImage?: string;
  /** Pfad im Storage-Bucket "receipts" */
  receiptPath?: string;
  /** true, wenn in der DB ein Beleg existiert — auch wenn receiptImage nicht geladen ist */
  hasReceipt?: boolean;
  notes?: string;
  createdAt: string; // ISO datetime
  /** Nur lokal: auf dem Gerät gesichert, vom Server noch nicht bestätigt (siehe outbox.ts) */
  pending?: boolean;
}

export interface Settings {
  person1Name: string;
  person2Name: string;
}

export interface Kassensturz {
  id: string;
  createdAt: string; // ISO datetime
}

export interface KassensturzPeriodData {
  kassensturz: Kassensturz;
  prevCreatedAt: string | null;
  expenses: Expense[];
}

export interface ShoppingItem {
  id: string;
  text: string;
  checked: boolean;
  createdAt: string;
}

export interface FixkostenAmounts {
  person1Amount: number;
  person2Amount: number;
}

export interface VertragsEntry {
  key: string;
  anbieter: string;
  vertragsbeginn: string | null;
  vertragsende: string | null;
  gekuendigt: boolean;
  neuerAnbieter: string;
  laeuftAb: string | null;
  /** Vertragsende unbegrenzt — vertragsende ist dann leer */
  unbegrenzt: boolean;
  /** Name eigener Verträge (z.B. "Handyvertrag"); leer bei Strom/Internet */
  bezeichnung: string;
  notizen: string;
  createdAt: string;
  /** vertragsende = Ende der Mindestlaufzeit (Beginn + Laufzeit, wird automatisch nachgezogen) */
  laufzeitMonate: number | null;
  kuendigungsfristMonate: number | null;
  verlaengerungAb: string | null;
  /** Preis pro Monat in Euro, nur Dokumentation */
  preisMonat: number | null;
  /** Kopfzeilenfarbe (#rrggbb); null = automatische Abstufung */
  farbe: string | null;
}

/** Datum (YYYY-MM-DD) plus n Monate; am Monatsende auf den letzten Tag gekürzt (31.01. + 1 → 28./29.02.) */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/** 'abfall' = grauer Import-Termin (Abfallkalender), nicht im Formular wählbar */
export type CalendarPerson = PersonId | 'both' | 'abfall';

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;          // YYYY-MM-DD (Startdatum)
  dateEnd?: string;      // YYYY-MM-DD (Enddatum, nur bei mehrtägigen)
  timeStart?: string;    // HH:MM
  timeEnd?: string;      // HH:MM
  person: CalendarPerson;
  notes?: string;
  reminderMinutes?: number;  // minutes before event; 0=at time, 30/60/120/1440=relative offset
  reminderAt?: string;       // "YYYY-MM-DD HH:MM" Vienna local — custom absolute reminder time
  createdAt: string;
}

export type DocumentLocation = 'stuttgart' | 'fatschenbrunn';
export type DocumentCategory = 'vertraege' | 'zaehlerstaende' | 'sonstiges';

export interface StoredDocument {
  id: string;
  name: string;
  /** Ort: Stuttgart oder Fatschenbrunn */
  location: DocumentLocation;
  /** Unterkategorie innerhalb des Orts */
  category: DocumentCategory;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  createdAt: string;
  /** Gehört zu einem Vertrag (Vertragsunterlagen) statt in die Dokumentenablage */
  vertragKey?: string;
}
