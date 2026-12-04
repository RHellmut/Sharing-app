import React, { useState, useEffect } from 'react';
import { Trash2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { VertragsEntry } from '../types';

function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

const inputCls = 'w-full border border-gray-200 rounded-xl px-4 py-3 text-base text-gray-800 focus:outline-none focus:ring-2 focus:ring-slate-500';

interface Props {
  /** Schlüssel in der Tabelle vertraege */
  contractKey: string;
  entry:       VertragsEntry | undefined;
  Icon:        LucideIcon;
  /** Fester Titel (Strom, Internet); ohne ihn ist der Name editierbar */
  fixedLabel?: string;
  onUpdate:    (key: string, field: string, value: string | boolean) => void;
  /** Nur bei eigenen Verträgen */
  onDelete?:   (key: string) => void;
}

/** Eine Vertragskarte: Anbieter, Laufzeit, Kündigung, Notizen. */
export function ContractCard({ contractKey: key, entry, Icon, fixedLabel, onUpdate, onDelete }: Props) {
  // Texteingaben lokal halten und erst beim Verlassen des Felds speichern
  const [name,          setName]          = useState(entry?.bezeichnung ?? '');
  const [anbieter,      setAnbieter]      = useState(entry?.anbieter ?? '');
  const [neuerAnbieter, setNeuerAnbieter] = useState(entry?.neuerAnbieter ?? '');
  const [notizen,       setNotizen]       = useState(entry?.notizen ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setName(entry?.bezeichnung ?? '');
    setAnbieter(entry?.anbieter ?? '');
    setNeuerAnbieter(entry?.neuerAnbieter ?? '');
    setNotizen(entry?.notizen ?? '');
  }, [entry]);

  const gekuendigt = entry?.gekuendigt ?? false;
  const saveText = (field: string, value: string, current: string | undefined) => {
    if (value !== (current ?? '')) onUpdate(key, field, value);
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-50">
        <Icon size={15} className="text-slate-500 flex-shrink-0" />
        {fixedLabel ? (
          <span className="font-medium text-gray-700 text-sm">{fixedLabel}</span>
        ) : (
          <input
            type="text"
            value={name}
            onChange={e => setName(e.target.value)}
            onBlur={() => { if (name.trim()) saveText('bezeichnung', name.trim(), entry?.bezeichnung); else setName(entry?.bezeichnung ?? ''); }}
            aria-label="Bezeichnung des Vertrags"
            className="flex-1 min-w-0 font-medium text-gray-700 text-sm bg-transparent focus:outline-none focus:ring-2 focus:ring-slate-400 rounded-md px-1 -mx-1"
          />
        )}
        {gekuendigt && (
          <span className={`${fixedLabel ? 'ml-auto' : ''} text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full flex-shrink-0`}>
            Gekündigt
          </span>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className={`${!gekuendigt && fixedLabel ? 'ml-auto' : ''} p-1.5 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors flex-shrink-0`}
            aria-label="Vertrag löschen"
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {confirmDelete && onDelete && (
        <div className="mx-4 mt-3 bg-red-50 border border-red-100 rounded-lg px-3 py-2.5">
          <p className="text-xs text-red-700 mb-2">„{entry?.bezeichnung}" endgültig löschen?</p>
          <div className="flex gap-2">
            <button onClick={() => setConfirmDelete(false)}
              className="flex-1 py-1.5 bg-white border border-gray-200 text-gray-600 text-xs font-medium rounded-lg">
              Abbrechen
            </button>
            <button onClick={() => onDelete(key)}
              className="flex-1 py-1.5 bg-red-500 text-white text-xs font-semibold rounded-lg">
              Löschen
            </button>
          </div>
        </div>
      )}

      <div className="px-4 py-4 space-y-4">
        {/* Anbieter */}
        <div>
          <label className="text-xs text-gray-400 block mb-1.5">Anbieter</label>
          <input
            type="text"
            value={anbieter}
            onChange={e => setAnbieter(e.target.value)}
            onBlur={() => saveText('anbieter', anbieter, entry?.anbieter)}
            placeholder={fixedLabel ? 'z.B. Vattenfall' : 'z.B. Telekom'}
            className={inputCls}
          />
        </div>

        {/* Laufzeit */}
        <div className="grid grid-cols-2 gap-3">
          {(['vertragsbeginn', 'vertragsende'] as const).map(field => (
            <div key={field}>
              <label className="text-xs text-gray-400 block mb-1.5">
                {field === 'vertragsbeginn' ? 'Vertragsbeginn' : 'Vertragsende'}
              </label>
              <div className="relative">
                <div className="w-full border border-gray-200 rounded-xl px-3 py-3 bg-white text-gray-800 text-sm pointer-events-none select-none min-h-[46px]">
                  {field === 'vertragsende' && entry?.unbegrenzt
                    ? <span className="font-medium text-slate-700">Unbegrenzt</span>
                    : entry?.[field]
                      ? formatDate(entry[field])
                      : <span className="text-gray-400 text-xs">Datum wählen</span>}
                </div>
                <input
                  type="date"
                  value={entry?.[field] ?? ''}
                  onChange={e => onUpdate(key, field, e.target.value)}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </div>
              {field === 'vertragsende' && (
                <label className="flex items-center gap-2 mt-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={entry?.unbegrenzt ?? false}
                    onChange={e => onUpdate(key, 'unbegrenzt', e.target.checked)}
                    className="w-4 h-4 accent-slate-700"
                  />
                  <span className="text-xs text-gray-600">Unbegrenzt</span>
                </label>
              )}
            </div>
          ))}
        </div>

        {/* Kündigung */}
        <label className="flex items-center gap-3 cursor-pointer select-none pt-1">
          <div
            onClick={() => onUpdate(key, 'gekuendigt', !gekuendigt)}
            className={`w-11 h-6 rounded-full relative transition-colors flex-shrink-0 ${gekuendigt ? 'bg-amber-500' : 'bg-gray-200'}`}
          >
            <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${gekuendigt ? 'translate-x-5' : 'translate-x-0.5'}`} />
          </div>
          <span className="text-sm text-gray-700">Bereits gekündigt</span>
        </label>

        {gekuendigt && (
          <div className="space-y-4 pt-1 border-t border-gray-100">
            <div>
              <label className="text-xs text-gray-400 block mb-1.5">Neuer Anbieter</label>
              <input
                type="text"
                value={neuerAnbieter}
                onChange={e => setNeuerAnbieter(e.target.value)}
                onBlur={() => saveText('neuerAnbieter', neuerAnbieter, entry?.neuerAnbieter)}
                placeholder="z.B. E.ON"
                className={inputCls}
              />
            </div>
            <div>
              <label className="text-xs text-gray-400 block mb-1.5">Vertrag läuft ab</label>
              <div className="relative">
                <div className="w-full border border-gray-200 rounded-xl px-4 py-3 bg-white text-gray-800 text-base pointer-events-none select-none min-h-[50px]">
                  {entry?.laeuftAb
                    ? formatDate(entry.laeuftAb)
                    : <span className="text-gray-400 text-sm">Datum wählen</span>}
                </div>
                <input
                  type="date"
                  value={entry?.laeuftAb ?? ''}
                  onChange={e => onUpdate(key, 'laeuftAb', e.target.value)}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </div>
            </div>
          </div>
        )}

        {/* Notizen */}
        <div>
          <label className="text-xs text-gray-400 block mb-1.5">Notizen</label>
          <textarea
            value={notizen}
            onChange={e => setNotizen(e.target.value)}
            onBlur={() => saveText('notizen', notizen, entry?.notizen)}
            placeholder="z.B. Vertragsnummer, Tarif, Kosten pro Monat…"
            rows={2}
            className={`${inputCls} resize-none`}
          />
        </div>
      </div>
    </div>
  );
}
