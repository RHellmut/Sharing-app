import React, { useState } from 'react';
import { LogIn } from 'lucide-react';
import type { Konto, ServerClient } from '../serverClient';

interface Props {
  client: ServerClient;
  /** Hinweis über dem Formular, z.B. wenn die Anmeldung mitten in der Arbeit abgelaufen ist */
  hinweis?: string;
  onAngemeldet: (konto: Konto) => void;
}

/** Anmeldeseite für den Betrieb mit eigenem Server: ein Konto je Person */
export function Anmeldung({ client, hinweis, onAngemeldet }: Props) {
  const [name, setName] = useState('');
  const [passwort, setPasswort] = useState('');
  const [fehler, setFehler] = useState<string | null>(null);
  const [laeuft, setLaeuft] = useState(false);

  const absenden = async (e: React.FormEvent) => {
    e.preventDefault();
    if (laeuft || !name.trim() || !passwort) return;
    setLaeuft(true);
    setFehler(null);
    try {
      const antwort = await client.anmelden(name.trim(), passwort);
      if (antwort.konto) {
        setPasswort('');
        onAngemeldet(antwort.konto);
      } else {
        const warte = antwort.warte ? ` (noch etwa ${Math.ceil(antwort.warte / 60)} Min.)` : '';
        setFehler(`${antwort.fehler ?? 'Anmeldung fehlgeschlagen.'}${warte}`);
      }
    } finally {
      setLaeuft(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-gray-50 flex items-center justify-center p-6 overflow-y-auto">
      <form onSubmit={absenden} className="bg-white rounded-2xl p-6 shadow w-full max-w-sm space-y-4">
        <div className="text-center">
          <img src="/icon-192.png" alt="" className="w-16 h-16 rounded-2xl mx-auto mb-3" />
          <h1 className="text-lg font-bold text-gray-800">Catriver Cost</h1>
          <p className="text-sm text-gray-500 mt-1">{hinweis ?? 'Bitte anmelden.'}</p>
        </div>

        <div>
          <label htmlFor="anmeldung-name" className="text-sm font-medium text-gray-600 block mb-1.5">Name</label>
          <input
            id="anmeldung-name"
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={name}
            onChange={e => setName(e.target.value)}
            className="w-full border border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-slate-500"
          />
        </div>
        <div>
          <label htmlFor="anmeldung-passwort" className="text-sm font-medium text-gray-600 block mb-1.5">Passwort</label>
          <input
            id="anmeldung-passwort"
            name="password"
            type="password"
            autoComplete="current-password"
            value={passwort}
            onChange={e => setPasswort(e.target.value)}
            className="w-full border border-gray-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-slate-500"
          />
        </div>

        {fehler && (
          <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{fehler}</p>
        )}

        <button
          type="submit"
          disabled={laeuft || !name.trim() || !passwort}
          className="w-full bg-slate-700 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl py-3 font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          <LogIn size={18} />
          {laeuft ? 'Anmelden…' : 'Anmelden'}
        </button>
        <p className="text-center text-[11px] text-gray-400">Dieses Gerät bleibt 120 Tage angemeldet.</p>
      </form>
    </div>
  );
}
