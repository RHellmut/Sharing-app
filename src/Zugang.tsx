import React, { useEffect, useRef, useState } from 'react';
import type { ServerClient } from './serverClient';
import { setzeSitzung } from './sitzung';
import { readCache } from './dataCache';
import { Anmeldung } from './components/Anmeldung';

type Zustand = 'pruefe' | 'angemeldet' | 'abgemeldet' | 'unerreichbar';

/** So lange wartet der Start höchstens auf den Server, wenn schon ein Datenstand auf dem Gerät liegt */
const START_FRIST_MS = 2500;
/** Solange der Server nicht geantwortet hat: so oft wird die Prüfung der Anmeldung nachgeholt */
const NACHHOLEN_MS = 30_000;

/**
 * Zugang im Betrieb mit eigenem Server: Die App erscheint erst nach der
 * Anmeldung.
 *
 * - Start mit gültiger Anmeldung: die App startet wie gewohnt.
 * - Start ohne Anmeldung: nur die Anmeldeseite. Die App (und der Datenstand
 *   auf dem Gerät) wird gar nicht erst geladen.
 * - Start ohne Netz oder mit hängender Verbindung: Die App startet mit dem
 *   Datenstand vom Gerät, wie im Supabase-Betrieb (bei hängender Verbindung
 *   nach kurzer Frist, wenn ein Datenstand da ist). Die Prüfung läuft im
 *   Hintergrund weiter und wird wiederholt, bis der Server antwortet.
 * - Anmeldung läuft mitten in der Arbeit ab: Die Anmeldeseite legt sich über
 *   die App. Eingaben und der Ausgang bleiben erhalten; nach der Anmeldung
 *   lädt die App die Daten neu.
 */
export function Zugang({ client, children }: { client: ServerClient; children: React.ReactNode }) {
  const [zustand, setZustand] = useState<Zustand>('pruefe');
  /** Die App wurde schon einmal gezeigt: dann bleibt sie unter der Anmeldeseite bestehen */
  const [appGestartet, setAppGestartet] = useState(false);
  const zustandJetzt = useRef<Zustand>('pruefe');
  zustandJetzt.current = zustand;

  useEffect(() => {
    let aktiv = true;
    let laeuft = false;
    const ohneServerStarten = () => {
      setZustand(z => (z === 'pruefe' ? 'unerreichbar' : z));
      setAppGestartet(true);
    };
    const pruefe = async () => {
      if (laeuft) return;
      laeuft = true;
      const auskunft = await client.sitzung().finally(() => { laeuft = false; });
      if (!aktiv) return;
      if (auskunft.art === 'angemeldet') {
        setzeSitzung(auskunft.sitzung);
        setZustand('angemeldet');
        setAppGestartet(true);
      } else if (auskunft.art === 'abgemeldet') {
        setzeSitzung(null);
        setZustand('abgemeldet');
      } else {
        // Kein Netz: mit dem Stand vom Gerät starten, später erneut prüfen
        ohneServerStarten();
      }
    };
    void pruefe();
    // Antwortet der Server nicht gleich, wartet ein Gerät mit Datenstand nicht auf ihn
    const frist = readCache() ? setTimeout(() => { if (aktiv) ohneServerStarten(); }, START_FRIST_MS) : null;

    // Der Server meldet "nicht angemeldet" auf irgendeine Anfrage
    const ab = client.beiAbmeldung(() => {
      setzeSitzung(null);
      setZustand('abgemeldet');
    });
    // Ohne Netz gestartet: Anmeldung (und Push-Schlüssel) nachholen, sobald es geht
    const nachholen = () => {
      if (!document.hidden && zustandJetzt.current === 'unerreichbar') void pruefe();
    };
    window.addEventListener('online', nachholen);
    document.addEventListener('visibilitychange', nachholen);
    const takt = setInterval(nachholen, NACHHOLEN_MS);
    return () => {
      aktiv = false;
      if (frist) clearTimeout(frist);
      clearInterval(takt);
      ab();
      window.removeEventListener('online', nachholen);
      document.removeEventListener('visibilitychange', nachholen);
    };
  }, [client]);

  if (zustand === 'pruefe') {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-slate-700 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <>
      {appGestartet && children}
      {zustand === 'abgemeldet' && (
        <Anmeldung
          client={client}
          hinweis={appGestartet ? 'Die Anmeldung ist abgelaufen. Bitte neu anmelden; deine Eingaben bleiben erhalten.' : undefined}
          onAngemeldet={() => {
            // Sitzung mit Push-Schlüssel nachladen; die App startet oder lädt neu
            void client.sitzung().then(auskunft => {
              if (auskunft.art === 'angemeldet') setzeSitzung(auskunft.sitzung);
              setZustand('angemeldet');
              setAppGestartet(true);
            });
          }}
        />
      )}
    </>
  );
}
