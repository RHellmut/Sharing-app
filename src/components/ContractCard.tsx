import React, { useState, useEffect } from 'react';
import { Trash2, Paperclip, Download, ChevronDown, AlertTriangle, Palette, Check } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { VertragsEntry, StoredDocument, addMonthsIso } from '../types';
import { useDocumentViewer, FileIcon, formatBytes } from './DocumentViewer';

function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

const priceFmt = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatPrice = (n: number | null | undefined) => (n === null || n === undefined ? '' : priceFmt.format(n));

/**
 * Wählbare Kopfzeilenfarben — alle dunkel genug für weiße Schrift (Kontrast ≥ 4,5:1).
 * Ohne eigene Wahl bekommt jeder Vertrag eine Abstufung von Petrol (contractShade).
 */
const FARBEN: { hex: string; label: string }[] = [
  { hex: '#1b657e', label: 'Petrol' },
  { hex: '#0f766e', label: 'Türkis' },
  { hex: '#15803d', label: 'Grün' },
  { hex: '#1e40af', label: 'Blau' },
  { hex: '#4338ca', label: 'Indigo' },
  { hex: '#6d28d9', label: 'Violett' },
  { hex: '#9d174d', label: 'Beere' },
  { hex: '#be123c', label: 'Rose' },
  { hex: '#c2410c', label: 'Orange' },
  { hex: '#a16207', label: 'Senf' },
  { hex: '#334155', label: 'Schiefer' },
];

/** Automatische Abstufung: i-ter von n Verträgen, von dunklem zu hellerem Petrol */
export function contractShade(i: number, n: number): string {
  const l = n <= 1 ? 28 : 22 + (14 * i) / (n - 1);   // 22 % … 36 % Helligkeit
  return `hsl(195 65% ${l.toFixed(1)}%)`;
}

const inputCls = 'w-full border border-gray-200 rounded-xl px-4 py-3 text-base text-gray-800 focus:outline-none focus:ring-2 focus:ring-slate-500';
const labelCls = 'text-xs text-gray-400 block mb-1.5 truncate';

/** Datumsfeld: formatierte Anzeige, darüber unsichtbar der native Datepicker */
function DateField({ label, value, onChange, display }: {
  label: string; value: string | null; onChange: (v: string) => void; display?: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label className={labelCls}>{label}</label>
      <div className="relative">
        <div className="w-full border border-gray-200 rounded-xl px-2.5 py-3 bg-white text-gray-800 text-sm pointer-events-none select-none min-h-[46px] whitespace-nowrap overflow-hidden">
          {display ?? (value ? formatDate(value) : <span className="text-gray-400 text-xs">Datum wählen</span>)}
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

/** Zahlenfeld mit Einheit rechts (Monate, €); gespeichert beim Verlassen des Felds */
function UnitField({ label, value, setValue, onSave, unit, decimal = false }: {
  label: string; value: string; setValue: (v: string) => void; onSave: () => void; unit: string; decimal?: boolean;
}) {
  return (
    <div className="min-w-0">
      <label className={labelCls}>{label}</label>
      <div className="relative">
        <input
          type="text"
          inputMode={decimal ? 'decimal' : 'numeric'}
          value={value}
          onChange={e => setValue(decimal
            ? e.target.value.replace(/[^0-9,.]/g, '').slice(0, 9)
            : e.target.value.replace(/[^0-9]/g, '').slice(0, 3))}
          onBlur={onSave}
          placeholder="–"
          aria-label={label}
          className="w-full border border-gray-200 rounded-xl pl-2.5 pr-9 py-3 text-sm text-gray-800 min-h-[46px] focus:outline-none focus:ring-2 focus:ring-slate-500"
        />
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400 pointer-events-none">{unit}</span>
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
  /** Farbe, wenn keine eigene gewählt ist (Abstufung je Position) */
  defaultColor: string;
  /** Vertragsunterlagen (PDF/Fotos) zu diesem Vertrag */
  files:        StoredDocument[];
  onUploadFile: (key: string, file: File) => Promise<void>;
  onDeleteFile: (id: string) => void;
  onGetBlob:    (storagePath: string) => Promise<Blob | null>;
}

/**
 * Eine Vertragskarte. Oben immer sichtbar: Beginn, Ende, Preis.
 * Aufgeklappt: Anbieter, Laufzeit, Kündigungsfrist, Kündigung, Unterlagen, Notizen.
 */
export function ContractCard({ contractKey: key, entry, Icon, fixedLabel, onUpdate, onDelete, defaultColor, files, onUploadFile, onDeleteFile, onGetBlob }: Props) {
  // Texteingaben lokal halten und erst beim Verlassen des Felds speichern
  const [name,          setName]          = useState(entry?.bezeichnung ?? '');
  const [anbieter,      setAnbieter]      = useState(entry?.anbieter ?? '');
  const [neuerAnbieter, setNeuerAnbieter] = useState(entry?.neuerAnbieter ?? '');
  const [notizen,       setNotizen]       = useState(entry?.notizen ?? '');
  const [laufzeit,      setLaufzeit]      = useState(entry?.laufzeitMonate?.toString() ?? '');
  const [frist,         setFrist]         = useState(entry?.kuendigungsfristMonate?.toString() ?? '');
  const [preis,         setPreis]         = useState(formatPrice(entry?.preisMonat));
  const [expanded,      setExpanded]      = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickColor,     setPickColor]     = useState(false);
  const [uploading,     setUploading]     = useState(false);
  const [confirmFileId, setConfirmFileId] = useState<string | null>(null);
  const viewer = useDocumentViewer(onGetBlob);

  useEffect(() => {
    setName(entry?.bezeichnung ?? '');
    setAnbieter(entry?.anbieter ?? '');
    setNeuerAnbieter(entry?.neuerAnbieter ?? '');
    setNotizen(entry?.notizen ?? '');
    setLaufzeit(entry?.laufzeitMonate?.toString() ?? '');
    setFrist(entry?.kuendigungsfristMonate?.toString() ?? '');
    setPreis(formatPrice(entry?.preisMonat));
  }, [entry]);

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

  const gekuendigt = entry?.gekuendigt ?? false;
  const color = entry?.farbe || defaultColor;
  const saveText = (field: string, value: string, current: string | undefined) => {
    if (value !== (current ?? '')) onUpdate(key, field, value);
  };
  const saveMonths = (field: string, value: string, current: number | null | undefined) => {
    const n = value === '' ? null : Number(value);
    if (n !== (current ?? null)) onUpdate(key, field, n);
  };
  const savePreis = () => {
    const raw = preis.trim();
    // "1.234,56" und "29.99" verstehen
    const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
    const n = raw === '' ? null : Number(normalized);
    if (n !== null && !Number.isFinite(n)) { setPreis(formatPrice(entry?.preisMonat)); return; }
    const rounded = n === null ? null : Math.round(n * 100) / 100;
    if (rounded !== (entry?.preisMonat ?? null)) onUpdate(key, 'preisMonat', rounded);
    else setPreis(formatPrice(entry?.preisMonat));
  };

  // Letzter Kündigungstermin = Ende der Mindestlaufzeit minus Kündigungsfrist
  const letzteKuendigung = !entry?.unbegrenzt && entry?.vertragsende && entry.kuendigungsfristMonate !== null
    ? addMonthsIso(entry.vertragsende, -entry.kuendigungsfristMonate)
    : null;
  const kuendigungTage = (() => {
    if (!letzteKuendigung || gekuendigt) return null;
    const today = new Date(); today.setHours(12, 0, 0, 0);
    return Math.round((new Date(letzteKuendigung + 'T12:00:00').getTime() - today.getTime()) / 86_400_000);
  })();
  const tageText = (d: number) => (d === 0 ? 'heute' : d === 1 ? 'noch 1 Tag' : `noch ${d} Tage`);
  // Steht der Kündigungstermin bevor, auch im zugeklappten Zustand warnen
  const kuendigungBald = kuendigungTage !== null && kuendigungTage >= 0 && kuendigungTage <= 60;

  return (
    <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
      <div className="flex items-center gap-2 pl-4 pr-2 py-2.5 text-white" style={{ backgroundColor: color }}>
        <Icon size={15} className="text-white/90 flex-shrink-0" />
        {fixedLabel ? (
          <span className="font-semibold text-sm">{fixedLabel}</span>
        ) : (
          <input
            type="text"
            value={name}
            onChange={e => setName(e.target.value)}
            onBlur={() => { if (name.trim()) saveText('bezeichnung', name.trim(), entry?.bezeichnung); else setName(entry?.bezeichnung ?? ''); }}
            aria-label="Bezeichnung des Vertrags"
            className="flex-1 min-w-0 font-semibold text-white text-sm bg-transparent focus:outline-none focus:ring-2 focus:ring-white/50 rounded-md px-1 -mx-1"
          />
        )}
        {fixedLabel && entry?.anbieter && (
          <span className="text-xs text-white/70 truncate min-w-0">· {entry.anbieter}</span>
        )}
        {fixedLabel && <span className="flex-1" />}
        {gekuendigt && (
          <span className="text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full flex-shrink-0">
            Gekündigt
          </span>
        )}
        <button
          type="button"
          onClick={() => setPickColor(p => !p)}
          className="p-1.5 text-white/70 hover:text-white hover:bg-white/15 rounded-lg transition-colors flex-shrink-0"
          aria-label="Farbe wählen"
          aria-expanded={pickColor}
        >
          <Palette size={15} />
        </button>
        {onDelete && (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="p-1.5 text-white/70 hover:text-white hover:bg-white/15 rounded-lg transition-colors flex-shrink-0"
            aria-label="Vertrag löschen"
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {pickColor && (
        <div className="px-4 pt-3">
          <div className="flex flex-wrap gap-2">
            {/* Automatisch = Abstufung je Position */}
            <button
              type="button"
              onClick={() => { if (entry?.farbe) onUpdate(key, 'farbe', null); setPickColor(false); }}
              className="h-8 px-2.5 rounded-full border border-gray-200 text-[11px] font-medium text-gray-600 flex items-center gap-1.5"
              aria-label="Automatische Farbe"
            >
              <span className="w-4 h-4 rounded-full" style={{ background: `linear-gradient(135deg, ${contractShade(0, 3)}, ${contractShade(2, 3)})` }} />
              Auto
              {!entry?.farbe && <Check size={12} />}
            </button>
            {FARBEN.map(f => (
              <button
                key={f.hex}
                type="button"
                onClick={() => { if (entry?.farbe !== f.hex) onUpdate(key, 'farbe', f.hex); setPickColor(false); }}
                className="w-8 h-8 rounded-full flex items-center justify-center text-white ring-offset-2 transition-shadow"
                style={{ backgroundColor: f.hex, boxShadow: entry?.farbe === f.hex ? `0 0 0 2px white, 0 0 0 4px ${f.hex}` : undefined }}
                aria-label={f.label}
                title={f.label}
              >
                {entry?.farbe === f.hex && <Check size={14} />}
              </button>
            ))}
          </div>
        </div>
      )}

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

      {/* Das Wichtigste auf einen Blick */}
      <div className="px-4 pt-4 pb-3">
        <div className="grid grid-cols-3 gap-2">
          <DateField label="Beginn" value={entry?.vertragsbeginn ?? null}
            onChange={v => onUpdate(key, 'vertragsbeginn', v)} />
          <DateField label="Ende" value={entry?.vertragsende ?? null}
            onChange={v => onUpdate(key, 'vertragsende', v)}
            display={entry?.unbegrenzt ? <span className="font-medium text-slate-700">Unbegrenzt</span> : undefined} />
          <UnitField label="Preis / Monat" value={preis} setValue={setPreis} onSave={savePreis} unit="€" decimal />
        </div>

        {kuendigungBald && !expanded && (
          <p className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 rounded-lg px-2.5 py-1.5 mt-3">
            <AlertTriangle size={13} className="flex-shrink-0" />
            Kündigen bis {formatDate(letzteKuendigung)} ({tageText(kuendigungTage!)})
          </p>
        )}

        <button
          type="button"
          onClick={() => setExpanded(x => !x)}
          aria-expanded={expanded}
          className="w-full flex items-center justify-center gap-1 mt-3 py-1.5 text-xs font-medium text-slate-600"
        >
          {expanded ? 'Weniger anzeigen' : `Details${files.length ? ` & Unterlagen (${files.length})` : ''}`}
          <ChevronDown size={14} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {expanded && (
      <div className="px-4 pb-4 pt-3 space-y-4 border-t border-gray-50">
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

        {/* Laufzeit & Kündigung */}
        <div className="grid grid-cols-2 gap-3">
          <UnitField label="Laufzeit" value={laufzeit} setValue={setLaufzeit} unit="Mon."
            onSave={() => saveMonths('laufzeitMonate', laufzeit, entry?.laufzeitMonate)} />
          <UnitField label="Kündigungsfrist" value={frist} setValue={setFrist} unit="Mon."
            onSave={() => saveMonths('kuendigungsfristMonate', frist, entry?.kuendigungsfristMonate)} />
        </div>
        <label className="flex items-center gap-2 -mt-1 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={entry?.unbegrenzt ?? false}
            onChange={e => onUpdate(key, 'unbegrenzt', e.target.checked)}
            className="w-4 h-4 accent-slate-700"
          />
          <span className="text-xs text-gray-600">Unbegrenzt (kein Vertragsende)</span>
        </label>
        {laufzeit && !entry?.unbegrenzt && (
          <p className="text-[11px] text-gray-400 -mt-2">Ende = Beginn + Laufzeit, wird automatisch berechnet.</p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <DateField label="Verlängerung möglich ab" value={entry?.verlaengerungAb ?? null}
            onChange={v => onUpdate(key, 'verlaengerungAb', v)} />
          <div className="min-w-0">
            <label className={labelCls}>Letzter Kündigungstermin</label>
            <div className="w-full border border-gray-100 bg-gray-50 rounded-xl px-2.5 py-3 text-sm min-h-[46px] select-none">
              {letzteKuendigung
                ? <span className="font-semibold text-gray-800">{formatDate(letzteKuendigung)}</span>
                : <span className="text-gray-400 text-xs">Ende + Frist nötig</span>}
            </div>
            {kuendigungTage !== null && (
              <p className={`text-[11px] mt-1 ${kuendigungBald ? 'text-amber-600 font-medium' : 'text-gray-400'}`}>
                {kuendigungTage < 0 ? 'Termin ist vorbei' : tageText(kuendigungTage)}
              </p>
            )}
          </div>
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
            placeholder="z.B. Vertragsnummer, Tarif…"
            rows={2}
            className={`${inputCls} resize-none`}
          />
        </div>
      </div>
      )}
      {viewer.modal}
    </div>
  );
}
