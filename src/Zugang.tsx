import React, { useEffect, useRef, useState } from 'react';
import type { ServerClient } from './serverClient';
import { setzeSitzung } from './sitzung';
import { Anmeldung } from './components/Anmeldung';

type Zustand = 'pruefe' | 'angemeldet' | 'abgemeldet' | 'unerreichbar';

/**
 * Zugang im Betrieb mit eigenem Server: Die App erscheint erst nach der
 * Anmeldung.
 *
 * - Start mit gültiger Anmeldung: die App startet wie gewohnt.
 * - Start ohne Anmeldung: nur die Anmeldeseite. Die App (und der Datenstand
 *   auf dem Gerät) wird gar nicht erst geladen.
 * - Start ohne Netz: Die App startet mit dem Datenstand vom Gerät, wie im
 *   Supabase-Betrieb. Ob die Anmeldung noch gilt, zeigt sich beim nächsten
 *   Kontakt zum Server.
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
    const pruefe = async () => {
      const auskunft = await client.sitzung();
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
        setZustand(z => (z === 'pruefe' ? 'unerreichbar' : z));
        setAppGestartet(true);
      }
    };
    void pruefe();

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
    return () => {
      aktiv = false;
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
