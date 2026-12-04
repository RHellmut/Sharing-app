import React, { useState, useEffect } from 'react';
import { Home, Tv, Zap, Wifi, FileText, Plus, Smartphone } from 'lucide-react';
import { ContractCard } from './ContractCard';
import { FixkostenAmounts, VertragsEntry, Vertragsart, Settings, StoredDocument } from '../types';
import { formatCurrency } from '../calculations';

/* ── shared constants ─────────────────────────────────── */

const COST_ITEMS = [
  { key: 'miete',    label: 'Miete',    Icon: Home },
  { key: 'gez',      label: 'GEZ',      Icon: Tv   },
  { key: 'strom',    label: 'Strom',    Icon: Zap  },
  { key: 'internet', label: 'Internet', Icon: Wifi },
] as const;

const CONTRACT_ITEMS = [
  { key: 'strom',    label: 'Strom',    Icon: Zap  },
  { key: 'internet', label: 'Internet', Icon: Wifi },
] as const;

type CostKey     = (typeof COST_ITEMS)[number]['key'];

/* ── props ────────────────────────────────────────────── */

interface Props {
  fixkosten:       Record<string, FixkostenAmounts>;
  vertraege:       Record<string, VertragsEntry>;
  settings:        Settings;
  onUpdate:        (key: string, person: 'person1' | 'person2', amount: number) => void;
  onUpdateVertrag: (key: string, field: string, value: string | boolean | number | null) => void;
  onAddVertrag:    (bezeichnung: string, vertragsart: Vertragsart) => void;
  onDeleteVertrag: (key: string) => void;
  /** Vertragsunterlagen: Dokumente mit vertragKey */
  contractFiles:   StoredDocument[];
  onUploadContractFile: (key: string, file: File) => Promise<void>;
  onDeleteContractFile: (id: string) => void;
  onGetBlob:       (storagePath: string) => Promise<Blob | null>;
}

/* ── helpers ──────────────────────────────────────────── */

type CostDraft = Record<CostKey, { p1: string; p2: string }>;

function toCostDraft(fixkosten: Record<string, FixkostenAmounts>): CostDraft {
  return Object.fromEntries(
    COST_ITEMS.map(({ key }) => {
      const e = fixkosten[key] ?? { person1Amount: 0, person2Amount: 0 };
      return [key, {
        p1: e.person1Amount > 0 ? String(e.person1Amount) : '',
        p2: e.person2Amount > 0 ? String(e.person2Amount) : '',
      }];
    })
  ) as CostDraft;
}

const numFmt = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatAmount(raw: string): string {
  const n = parseFloat(raw.replace(',', '.'));
  if (!raw || isNaN(n)) return '';
  return numFmt.format(n) + ' €';
}

function parseAmount(raw: string): number {
  return Math.round((parseFloat(raw.replace(',', '.')) || 0) * 100) / 100;
}

/* ── component ────────────────────────────────────────── */

export function FixkostenTab({ fixkosten, vertraege, settings, onUpdate, onUpdateVertrag, onAddVertrag, onDeleteVertrag,
  contractFiles, onUploadContractFile, onDeleteContractFile, onGetBlob }: Props) {
  const fileProps = (key: string) => ({
    files: contractFiles.filter(d => d.vertragKey === key)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    onUploadFile: onUploadContractFile,
    onDeleteFile: onDeleteContractFile,
    onGetBlob,
  });
  const [subTab, setSubTab] = useState<'kosten' | 'vertraege'>('kosten');

  /* ── Kostenverteilung state ── */
  const [draft,   setDraft]   = useState<CostDraft>(() => toCostDraft(fixkosten));
  const [focused, setFocused] = useState<string | null>(null);

  useEffect(() => { setDraft(toCostDraft(fixkosten)); }, [fixkosten]);

  const handleAmountBlur = (key: CostKey, p: 'p1' | 'p2') => {
    setFocused(null);
    onUpdate(key, p === 'p1' ? 'person1' : 'person2', parseAmount(draft[key][p]));
  };

  const rows = COST_ITEMS.map(({ key }) => {
    const p1 = parseAmount(draft[key].p1);
    const p2 = parseAmount(draft[key].p2);
    return { key, p1, p2, total: p1 + p2 };
  });
  const totalP1 = rows.reduce((s, r) => s + r.p1, 0);
  const totalP2 = rows.reduce((s, r) => s + r.p2, 0);
  const grand   = totalP1 + totalP2;
  const fair    = grand / 2;
  const balance = Math.round((totalP1 - fair) * 100) / 100;

  /* ── Verträge state ── */
  // Eigene Verträge: alles außer Strom/Internet, in Anlegereihenfolge
  const fixedKeys = CONTRACT_ITEMS.map(c => c.key as string);
  const customContracts = Object.values(vertraege)
    .filter(v => !fixedKeys.includes(v.key))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newArt,  setNewArt]  = useState<Vertragsart>('telefon');
  const submitNew = () => {
    if (!newName.trim()) return;
    onAddVertrag(newName, newArt);
    setNewName('');
    setAdding(false);
  };

  /* ── render ── */
  return (
    <div className="space-y-4 pb-6">

      {/* Sub-tab navigation */}
      <div className="flex gap-2 pt-1">
        <button
          onClick={() => setSubTab('kosten')}
          className={`flex-1 py-2 rounded-xl text-sm font-medium transition-all ${
            subTab === 'kosten' ? 'bg-slate-700 text-white shadow-sm' : 'bg-gray-100 text-gray-600'
          }`}
        >
          Kostenverteilung
        </button>
        <button
          onClick={() => setSubTab('vertraege')}
          className={`flex-1 py-2 rounded-xl text-sm font-medium transition-all ${
            subTab === 'vertraege' ? 'bg-slate-700 text-white shadow-sm' : 'bg-gray-100 text-gray-600'
          }`}
        >
          Verträge
        </button>
      </div>

      {/* ── Kostenverteilung ── */}
      {subTab === 'kosten' && (
        <>
          <p className="text-xs text-gray-400">Monatliche Fixkosten — immer 50 / 50 aufgeteilt</p>

          {COST_ITEMS.map(({ key, label, Icon }) => {
            const row = rows.find(r => r.key === key)!;
            return (
              <div key={key} className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
                <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-50">
                  <Icon size={15} className="text-slate-500 flex-shrink-0" />
                  <span className="font-medium text-gray-700 text-sm">{label}</span>
                  {row.total > 0 && (
                    <span className="ml-auto text-xs text-gray-400">
                      Gesamt {formatCurrency(row.total)} · je {formatCurrency(row.total / 2)}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 divide-x divide-gray-100">
                  {(['p1', 'p2'] as const).map((p, idx) => {
                    const fieldId = `${key}-${p}`;
                    const isFocused = focused === fieldId;
                    return (
                      <div key={p} className="px-3 py-3">
                        <p className="text-xs text-gray-400 mb-1.5">
                          {idx === 0 ? settings.person1Name : settings.person2Name}
                        </p>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={isFocused ? draft[key][p] : formatAmount(draft[key][p])}
                          placeholder="0,00 €"
                          onChange={e => setDraft(prev => ({ ...prev, [key]: { ...prev[key], [p]: e.target.value } }))}
                          onFocus={e => {
                            setFocused(fieldId);
                            e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            setTimeout(() => e.currentTarget.select(), 0);
                          }}
                          onBlur={() => handleAmountBlur(key, p)}
                          className="w-full border border-gray-200 rounded-lg px-3 py-2 text-base text-gray-800 focus:outline-none focus:ring-2 focus:ring-slate-500"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {grand > 0 && (
            <div className="bg-slate-700 text-white rounded-xl p-4 shadow-sm">
              <h3 className="text-sm font-semibold mb-3">Monatliche Abrechnung</h3>
              <div className="space-y-1.5 mb-3">
                <div className="flex justify-between text-sm">
                  <span className="text-slate-300">Gesamt</span>
                  <span className="font-medium">{formatCurrency(grand)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-300">{settings.person1Name} zahlt</span>
                  <span className={totalP1 > fair + 0.005 ? 'text-amber-300 font-medium' : ''}>{formatCurrency(totalP1)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-300">{settings.person2Name} zahlt</span>
                  <span className={totalP2 > fair + 0.005 ? 'text-amber-300 font-medium' : ''}>{formatCurrency(totalP2)}</span>
                </div>
              </div>
              {Math.abs(balance) >= 0.01 ? (
                <div className="bg-slate-600 rounded-lg px-3 py-2.5 text-center text-sm">
                  <span className="font-semibold">{balance > 0 ? settings.person2Name : settings.person1Name}</span>
                  {' soll '}
                  <span className="font-semibold">{balance > 0 ? settings.person1Name : settings.person2Name}</span>
                  {' monatlich überweisen: '}
                  <span className="font-semibold text-amber-300">{formatCurrency(Math.abs(balance))}</span>
                </div>
              ) : (
                <div className="bg-green-600 rounded-lg px-3 py-2.5 text-center text-sm font-medium">
                  Perfekt ausgeglichen ✓
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ── Verträge ── */}
      {subTab === 'vertraege' && (
        <>
          <p className="text-xs text-gray-400">
            Strom und Internet sowie eigene Verträge — nur zur Dokumentation, sie zählen nicht zur Kostenverteilung.
          </p>

          {CONTRACT_ITEMS.map(({ key, label, Icon }) => (
            <ContractCard key={key} contractKey={key} entry={vertraege[key]} Icon={Icon}
              fixedLabel={label} onUpdate={onUpdateVertrag} {...fileProps(key)} />
          ))}

          {customContracts.map(v => (
            <ContractCard key={v.key} contractKey={v.key} entry={v} Icon={v.vertragsart === 'telefon' ? Smartphone : FileText}
              onUpdate={onUpdateVertrag} onDelete={onDeleteVertrag} {...fileProps(v.key)} />
          ))}

          {adding ? (
            <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 space-y-3">
              <label className="text-xs text-gray-400 block">Vertragsart</label>
              <div className="grid grid-cols-2 gap-2">
                {([['telefon', 'Telefonvertrag'], ['allgemein', 'Allgemein']] as const).map(([id, label]) => (
                  <button key={id} type="button" onClick={() => setNewArt(id)}
                    className={`py-2.5 rounded-xl text-sm font-medium transition-all ${
                      newArt === id ? 'bg-slate-700 text-white' : 'bg-gray-100 text-gray-600'
                    }`}>
                    {label}
                  </button>
                ))}
              </div>
              <label className="text-xs text-gray-400 block">Bezeichnung</label>
              <input
                type="text"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') submitNew(); }}
                placeholder={newArt === 'telefon' ? 'z.B. Handyvertrag René' : 'z.B. Fitnessstudio'}
                autoFocus
                className="w-full border border-gray-200 rounded-xl px-4 py-3 text-base text-gray-800 focus:outline-none focus:ring-2 focus:ring-slate-500"
              />
              <div className="flex gap-2">
                <button onClick={() => { setAdding(false); setNewName(''); }}
                  className="flex-1 py-2.5 bg-white border border-gray-200 text-gray-600 text-sm font-medium rounded-xl">
                  Abbrechen
                </button>
                <button onClick={submitNew} disabled={!newName.trim()}
                  className="flex-1 py-2.5 bg-slate-700 text-white text-sm font-semibold rounded-xl disabled:opacity-40">
                  Anlegen
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setAdding(true)}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-dashed border-gray-200 text-gray-500 hover:border-slate-400 hover:text-slate-600 transition-colors text-sm font-medium"
            >
              <Plus size={16} />
              Weiteren Vertrag hinzufügen
            </button>
          )}
        </>
      )}
    </div>
  );
}
