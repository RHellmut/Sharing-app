import React, { useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { serverClient, supabase } from '../supabaseClient';
import { aktuelleSitzung } from '../sitzung';
import { clearCache } from '../dataCache';
import { getCurrentSubscription, unsubscribeFromPush } from '../lib/pushNotifications';

const MIN_PASSWORT = 12;   // wie server/anmeldung.mjs

/** Push-Abfragen mit Frist: ohne Service Worker käme die Antwort nie */
function mitFrist<T>(aufgabe: Promise<T>, ms = 3000): Promise<T | null> {
  return Promise.race([aufgabe, new Promise<null>(fertig => setTimeout(() => fertig(null), ms))]);
}

/**
 * Konto in den Einstellungen, nur im Betrieb mit eigenem Server: wer
 * angemeldet ist, Passwort ändern, abmelden.
 */
export function KontoBereich() {
  const [offen, setOffen] = useState(false);
  const [alt, setAlt] = useState('');
  const [neu, setNeu] = useState('');
  const [neu2, setNeu2] = useState('');
  const [meldung, setMeldung] = useState<{ art: 'fehler' | 'ok'; text: string } | null>(null);
  const [laeuft, setLaeuft] = useState(false);

  if (!serverClient) return null;
  const client = serverClient;
  const konto = aktuelleSitzung()?.konto;

  const aendern = async (e: React.FormEvent) => {
    e.preventDefault();
    if (laeuft) return;
    if ([...neu].length < MIN_PASSWORT) { setMeldung({ art: 'fehler', text: `Das neue Passwort braucht mindestens ${MIN_PASSWORT} Zeichen.` }); return; }
    if (neu !== neu2) { setMeldung({ art: 'fehler', text: 'Die beiden neuen Eingaben sind verschieden.' }); return; }
    setLaeuft(true);
    setMeldung(null);
    try {
      // Das Push-Abo dieses Geräts bleibt, die der anderen (abgemeldeten) Geräte löscht der Server
      const abo = await mitFrist(getCurrentSubscription()).catch(() => null);
      const antwort = await client.passwortAendern(alt, neu, abo?.endpoint ?? null);
      if (antwort.ok) {
        setAlt(''); setNeu(''); setNeu2(''); setOffen(false);
        setMeldung({ art: 'ok', text: 'Passwort geändert. Deine anderen Geräte sind jetzt abgemeldet.' });
      } else {
        setMeldung({ art: 'fehler', text: antwort.fehler ?? 'Das Passwort konnte nicht geändert werden.' });
      }
    } finally {
      setLaeuft(false);
    }
  };

  const abmelden = async () => {
    if (laeuft) return;
    setLaeuft(true);
    setMeldung(null);
    try {
      // Push auf diesem Gerät beenden, solange die Anmeldung noch gilt (nicht kritisch)
      try {
        const endpoint = await mitFrist(unsubscribeFromPush());
        if (endpoint) await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
      } catch { /* dann bleibt das Abo, bis der Push-Dienst es verwirft */ }
      if (!(await client.abmelden())) {
        setMeldung({ art: 'fehler', text: 'Abmelden braucht eine Verbindung zum Server. Bitte später noch einmal versuchen.' });
        return;
      }
      // Datenstand vom Gerät entfernen; noch nicht gesendete Ausgaben bleiben im Ausgang
      clearCache();
      window.location.reload();
    } finally {
      setLaeuft(false);
    }
  };

  const feld = 'w-full border border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-slate-500';

  return (
    <div className="px-5 pb-5 space-y-3">
      <div className="border-t border-gray-100 pt-4">
        <p className="text-sm font-medium text-gray-600">Konto</p>
        <p className="text-sm text-gray-500 mt-0.5">
          {konto ? <>Angemeldet als <span className="font-semibold text-gray-700">{konto.name}</span></> : 'Anmeldung noch nicht geprüft (keine Verbindung).'}
        </p>
      </div>

      {meldung && (
        <p role={meldung.art === 'fehler' ? 'alert' : 'status'}
           className={`text-sm rounded-xl px-3 py-2 border ${meldung.art === 'fehler' ? 'text-red-700 bg-red-50 border-red-200' : 'text-green-700 bg-green-50 border-green-200'}`}>
          {meldung.text}
        </p>
      )}

      {offen ? (
        <form onSubmit={aendern} className="space-y-3">
          {/* Für Passwortmanager: zu welchem Konto das neue Passwort gehört */}
          <input type="text" name="username" autoComplete="username" value={konto?.name ?? ''} readOnly hidden />
          <input type="password" autoComplete="current-password" placeholder="Bisheriges Passwort" aria-label="Bisheriges Passwort"
                 value={alt} onChange={e => setAlt(e.target.value)} className={feld} />
          <input type="password" autoComplete="new-password" placeholder={`Neues Passwort (mindestens ${MIN_PASSWORT} Zeichen)`} aria-label="Neues Passwort"
                 value={neu} onChange={e => setNeu(e.target.value)} className={feld} />
          <input type="password" autoComplete="new-password" placeholder="Neues Passwort wiederholen" aria-label="Neues Passwort wiederholen"
                 value={neu2} onChange={e => setNeu2(e.target.value)} className={feld} />
          <div className="flex gap-2">
            <button type="button" onClick={() => { setOffen(false); setMeldung(null); }}
                    className="flex-1 border border-gray-200 text-gray-600 rounded-xl py-2.5 font-medium hover:bg-gray-50 transition-colors">
              Abbrechen
            </button>
            <button type="submit" disabled={laeuft || !alt || !neu || !neu2}
                    className="flex-1 bg-slate-700 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl py-2.5 font-semibold transition-colors">
              Ändern
            </button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          <button type="button" onClick={() => { setOffen(true); setMeldung(null); }} disabled={!konto}
                  className="flex-1 border border-gray-200 text-gray-700 rounded-xl py-2.5 font-medium flex items-center justify-center gap-2 hover:bg-gray-50 disabled:opacity-50 transition-colors">
            <KeyRound size={16} />
            Passwort ändern
          </button>
          <button type="button" onClick={abmelden} disabled={laeuft}
                  className="flex-1 border border-gray-200 text-gray-700 rounded-xl py-2.5 font-medium flex items-center justify-center gap-2 hover:bg-gray-50 disabled:opacity-50 transition-colors">
            <LogOut size={16} />
            Abmelden
          </button>
        </div>
      )}
    </div>
  );
}
