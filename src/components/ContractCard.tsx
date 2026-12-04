import React, { useState, useEffect } from 'react';
import { Trash2, Paperclip, Download } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { VertragsEntry, StoredDocument, Vertragsart, addMonthsIso } from '../types';
import { useDocumentViewer, FileIcon, formatBytes } from './DocumentViewer';

function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

const inputCls = 'w-full border border-gray-200 rounded-xl px-4 py-3 text-base text-gray-800 focus:outline-none focus:ring-2 focus:ring-slate-500';

const VERTRAGSARTEN: { id: Vertragsart; label: string }[] = [
  { id: 'allgemein', label: 'Allgemein' },
  { id: 'telefon',   label: 'Telefonvertrag' },
];

/** Datumsfeld: formatierte Anzeige, darüber unsichtbar der native Datepicker */
function DateField({ label, value, onChange }: { label: string; value: string | null; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="text-xs text-gray-400 block mb-1.5 truncate">{label}</label>
      <div className="relative">
        <div className="w-full border border-gray-200 rounded-xl px-3 py-3 bg-white text-gray-800 text-sm pointer-events-none select-none min-h-[46px]">
          {value ? formatDate(value) : <span className="text-gray-400 text-xs">Datum wählen</span>}
        </div>
        <input
          type="date"
          value={value ?? ''}
          onChange={e => onChange(e.target.value)}
          aria-label={label}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>
    </div>
  );
}

/** Ganze Monate (Laufzeit, Kündigungsfrist); gespeichert beim Verlassen des Felds */
function MonthsField({ label, value, setValue, onSave }: {
  label: string; value: string; setValue: (v: string) => void; onSave: () => void;
}) {
  return (
    <div>
      <label className="text-xs text-gray-400 block mb-1.5 truncate">{label}</label>
      <div className="relative">
        <input
          type="text"
          inputMode="numeric"
          value={value}
          onChange={e => setValue(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
          onBlur={onSave}
          placeholder="–"
          aria-label={`${label} in Monaten`}
          className="w-full border border-gray-200 rounded-xl pl-3 pr-16 py-3 text-sm text-gray-800 min-h-[46px] focus:outline-none focus:ring-2 focus:ring-slate-500"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400 pointer-events-none">
          {value === '1' ? 'Monat' : 'Monate'}
        </span>
      </div>
    </div>
  );
}

interface Props {
  /** Schlüssel in der Tabelle vertraege */
  contractKey: string;
  entry:       VertragsEntry | undefined;
  Icon:        LucideIcon;
  /** Fester Titel (Strom, Internet); ohne ihn ist der Name editierbar */
  fixedLabel?: string;
  onUpdate:    (key: string, field: string, value: string | boolean | number | null) => void;
  /** Nur bei eigenen Verträgen */
  onDelete?:   (key: string) => void;
  /** Vertragsunterlagen (PDF/Fotos) zu diesem Vertrag */
  files:        StoredDocument[];
  onUploadFile: (key: string, file: File) => Promise<void>;
  onDeleteFile: (id: string) => void;
  onGetBlob:    (storagePath: string) => Promise<Blob | null>;
}

/** Eine Vertragskarte: Anbieter, Laufzeit, Kündigung, Notizen. */
export function ContractCard({ contractKey: key, entry, Icon, fixedLabel, onUpdate, onDelete, files, onUploadFile, onDeleteFile, onGetBlob }: Props) {
  // Texteingaben lokal halten und erst beim Verlassen des Felds speichern
  const [name,          setName]          = useState(entry?.bezeichnung ?? '');
  const [anbieter,      setAnbieter]      = useState(entry?.anbieter ?? '');
  const [neuerAnbieter, setNeuerAnbieter] = useState(entry?.neuerAnbieter ?? '');
  const [notizen,       setNotizen]       = useState(entry?.notizen ?? '');
  const [laufzeit,      setLaufzeit]      = useState(entry?.laufzeitMonate?.toString() ?? '');
  const [frist,         setFrist]         = useState(entry?.kuendigungsfristMonate?.toString() ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [uploading,     setUploading]     = useState(false);
  const [confirmFileId, setConfirmFileId] = useState<string | null>(null);
  const viewer = useDocumentViewer(onGetBlob);

  async function handleFiles(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    try {
      // nacheinander: ein Fehler meldet setOpError, die übrigen Dateien laufen weiter
      for (const f of Array.from(list)) {
        try { await onUploadFile(key, f); } catch { /* bereits gemeldet */ }
      }
    } finally {
      setUploading(false);
    }
  }

  useEffect(() => {
    setName(entry?.bezeichnung ?? '');
    setAnbieter(entry?.anbieter ?? '');
    setNeuerAnbieter(entry?.neuerAnbieter ?? '');
    setNotizen(entry?.notizen ?? '');
    setLaufzeit(entry?.laufzeitMonate?.toString() ?? '');
    setFrist(entry?.kuendigungsfristMonate?.toString() ?? '');
  }, [entry]);

  const gekuendigt = entry?.gekuendigt ?? false;
  const saveText = (field: string, value: string, current: string | undefined) => {
    if (value !== (current ?? '')) onUpdate(key, field, value);
  };
  const saveMonths = (field: string, value: string, current: number | null | undefined) => {
    const n = value === '' ? null : Number(value);
    if (n !== (current ?? null)) onUpdate(key, field, n);
  };

  // Telefonvertrag: letzter Kündigungstermin = Ende Mindestlaufzeit minus Kündigungsfrist
  const isTelefon = entry?.vertragsart === 'telefon';
  const letzteKuendigung = isTelefon && entry?.vertragsende && entry.kuendigungsfristMonate !== null
    ? addMonthsIso(entry.vertragsende, -entry.kuendigungsfristMonate)
    : null;
  const kuendigungHint = (() => {
    if (!letzteKuendigung || gekuendigt) return null;
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const days = Math.round((new Date(letzteKuendigung + 'T12:00:00').getTime() - today.getTime()) / 86_400_000);
    if (days < 0)   return { text: 'Termin ist vorbei', urgent: false };
    if (days === 0) return { text: 'Heute!', urgent: true };
    return { text: days === 1 ? 'noch 1 Tag' : `noch ${days} Tage`, urgent: days <= 60 };
  })();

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
        {/* Vertragsart — nur bei eigenen Verträgen wählbar */}
        {!fixedLabel && (
          <div className="flex gap-1 bg-gray-100 rounded-xl p-1">
            {VERTRAGSARTEN.map(a => (
              <button
                key={a.id}
                type="button"
                onClick={() => { if ((entry?.vertragsart ?? 'allgemein') !== a.id) onUpdate(key, 'vertragsart', a.id); }}
                className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  (entry?.vertragsart ?? 'allgemein') === a.id ? 'bg-white text-slate-800 shadow-sm' : 'text-gray-500'
                }`}
              >
                {a.label}
              </button>
            ))}
          </div>
        )}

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

        {isTelefon ? (
          /* Telefonvertrag: Laufzeit-Angaben wie im Kundenportal */
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <DateField label="Vertragsbeginn" value={entry?.vertragsbeginn ?? null}
                onChange={v => onUpdate(key, 'vertragsbeginn', v)} />
              <MonthsField label="Laufzeit" value={laufzeit} setValue={setLaufzeit}
                onSave={() => saveMonths('laufzeitMonate', laufzeit, entry?.laufzeitMonate)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <DateField label="Ende Mindestlaufzeit" value={entry?.vertragsende ?? null}
                onChange={v => onUpdate(key, 'vertragsende', v)} />
              <DateField label="Verlängerung möglich ab" value={entry?.verlaengerungAb ?? null}
                onChange={v => onUpdate(key, 'verlaengerungAb', v)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <MonthsField label="Kündigungsfrist" value={frist} setValue={setFrist}
                onSave={() => saveMonths('kuendigungsfristMonate', frist, entry?.kuendigungsfristMonate)} />
              <div>
                <label className="text-xs text-gray-400 block mb-1.5">Letzter Kündigungstermin</label>
                <div className="w-full border border-gray-100 bg-gray-50 rounded-xl px-3 py-3 text-sm min-h-[46px] select-none">
                  {letzteKuendigung
                    ? <span className="font-semibold text-gray-800">{formatDate(letzteKuendigung)}</span>
                    : <span className="text-gray-400 text-xs">wird berechnet</span>}
                </div>
                {kuendigungHint && (
                  <p className={`text-[11px] mt-1 ${kuendigungHint.urgent ? 'text-amber-600 font-medium' : 'text-gray-400'}`}>
                    {kuendigungHint.text}
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Laufzeit */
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
        )}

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

        {/* Vertragsunterlagen */}
        <div>
          <label className="text-xs text-gray-400 block mb-1.5">Vertragsunterlagen</label>
          {files.length > 0 && (
            <div className="border border-gray-100 rounded-xl divide-y divide-gray-50 mb-2">
              {files.map(doc => (
                <div key={doc.id} className="flex items-center gap-2 pl-3 pr-1 py-2">
                  <button
                    type="button"
                    onClick={() => viewer.view(doc)}
                    className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
                  >
                    {viewer.viewingId === doc.id
                      ? <div className="w-[18px] h-[18px] border-2 border-slate-400 border-t-transparent rounded-full animate-spin flex-shrink-0" />
                      : <span className="flex-shrink-0"><FileIcon mimeType={doc.mimeType} size={18} /></span>}
                    <span className="min-w-0">
                      <span className="block text-sm text-gray-800 truncate">{doc.name}</span>
                      <span className="block text-[11px] text-gray-400">
                        {formatBytes(doc.sizeBytes)} · {new Date(doc.createdAt).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </span>
                    </span>
                  </button>
                  {confirmFileId === doc.id ? (
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button type="button" onClick={() => setConfirmFileId(null)}
                        className="px-2 py-1.5 text-xs text-gray-500 rounded-lg">
                        Abbrechen
                      </button>
                      <button type="button" onClick={() => { setConfirmFileId(null); onDeleteFile(doc.id); }}
                        className="px-2.5 py-1.5 bg-red-500 text-white text-xs font-semibold rounded-lg">
                        Löschen
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center flex-shrink-0">
                      <button type="button" onClick={() => viewer.download(doc)}
                        disabled={viewer.downloadingId === doc.id}
                        className="p-2 text-gray-400 hover:text-slate-600 rounded-lg disabled:opacity-40"
                        aria-label="Herunterladen">
                        <Download size={15} />
                      </button>
                      <button type="button" onClick={() => setConfirmFileId(doc.id)}
                        className="p-2 text-gray-300 hover:text-red-500 rounded-lg"
                        aria-label="Datei löschen">
                        <Trash2 size={15} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <label className={`flex items-center justify-center gap-2 w-full py-2.5 rounded-xl border-2 border-dashed text-sm font-medium transition-colors ${
            uploading ? 'border-gray-200 text-gray-400' : 'border-gray-200 text-gray-500 hover:border-slate-400 hover:text-slate-600 cursor-pointer'
          }`}>
            <input
              type="file"
              accept="application/pdf,image/*"
              multiple
              disabled={uploading}
              className="hidden"
              onChange={e => { void handleFiles(e.target.files); e.target.value = ''; }}
            />
            {uploading ? (
              <>
                <div className="w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" />
                Wird hochgeladen…
              </>
            ) : (
              <>
                <Paperclip size={15} />
                PDF oder Foto hinzufügen
              </>
            )}
          </label>
        </div>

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
      {viewer.modal}
    </div>
  );
}
