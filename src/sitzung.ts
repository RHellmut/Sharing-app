import type { Sitzung } from './serverClient';

/**
 * Wer ist angemeldet? Nur im Betrieb mit eigenem Server gesetzt (Zugang.tsx
 * füllt es nach der Anmeldung). Im Supabase-Betrieb bleibt es null.
 */
let aktuell: Sitzung | null = null;
const hoerer = new Set<() => void>();

export function setzeSitzung(sitzung: Sitzung | null): void {
  aktuell = sitzung;
  for (const h of [...hoerer]) h();
}

export function aktuelleSitzung(): Sitzung | null {
  return aktuell;
}

/** Meldet Änderungen (Anmeldung, Abmeldung). Rückgabe: abmelden. */
export function beiSitzung(rueckruf: () => void): () => void {
  hoerer.add(rueckruf);
  return () => { hoerer.delete(rueckruf); };
}
