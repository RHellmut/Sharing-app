import React, { useState, useEffect, lazy, Suspense } from 'react';
import { ChevronDown, ChevronUp, Trash2, ImageIcon, FileText, Pencil, X } from 'lucide-react';
import { Expense, Settings } from '../types';
import { CATEGORIES } from '../constants';
import { formatCurrency } from '../calculations';
import { CategoryIcon } from './CategoryIcon';
import { loadReceipt, LoadedReceipt } from '../storage';

// pdf.js ist groß — nur laden, wenn wirklich ein PDF-Beleg geöffnet wird
const PdfViewer = lazy(() => import('./PdfViewer').then(m => ({ default: m.PdfViewer })));

interface Props {
  expense:  Expense;
  settings: Settings;
  onDelete: (id: string) => void;
  onEdit?:  (expense: Expense) => void;
}

export function ExpenseItem({ expense, settings, onDelete, onEdit }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  // Belege kommen nicht mehr mit der Liste, sondern erst beim Antippen
  const [loadedReceipt, setLoadedReceipt] = useState<LoadedReceipt | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  // Nach dem Schließen verwerfen: so holt das nächste Öffnen eine ggf. geänderte Version
  useEffect(() => { if (!showReceipt) setLoadedReceipt(null); }, [showReceipt, expense]);
  // Frisch gewählter, noch nicht gespeicherter Beleg liegt als Data-URL vor
  const receipt: LoadedReceipt | null = expense.receiptImage
    ? { url: expense.receiptImage, isPdf: expense.receiptImage.startsWith('data:application/pdf') }
    : loadedReceipt;
  const hasReceipt = Boolean(expense.receiptImage || expense.hasReceipt);

  async function openReceipt() {
    setReceiptError(null);
    if (receipt) { setShowReceipt(true); return; }
    setReceiptLoading(true);
    const { data, error } = await loadReceipt(expense.id);
    setReceiptLoading(false);
    if (data) { setLoadedReceipt(data); setShowReceipt(true); }
    else setReceiptError(error ? `Beleg konnte nicht geladen werden: ${error}` : 'Kein Beleg gefunden.');
  }

  const cat = CATEGORIES.find(c => c.id === expense.categoryId)!;
  const receiptIsPdf = receipt?.isPdf;
  const paidByName = expense.paidBy === 'person1' ? settings.person1Name : settings.person2Name;
  const p1Share = expense.amount * expense.splitRatio;
  const p2Share = expense.amount * (1 - expense.splitRatio);

  const dateStr = new Date(expense.date + 'T12:00:00').toLocaleDateString('de-DE', {
    day: 'numeric',
    month: 'short',
  });

  // Settlement entries get a distinct card style
  if (expense.categoryId === 'ausgleich') {
    return (
      <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 flex items-center gap-3">
        <span className="text-2xl">💸</span>
        <div className="flex-1">
          <p className="font-semibold text-indigo-700">Ausgleich</p>
          <p className="text-xs text-indigo-400">{dateStr} · {paidByName} überwies</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="font-bold text-indigo-600">{formatCurrency(expense.amount)}</span>
          <button
            onClick={() => { if (window.confirm('Ausgleich löschen?')) onDelete(expense.id); }}
            className="text-red-400 hover:text-red-600"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        <div className="flex items-center gap-3 p-4">
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            className="flex items-center gap-3 flex-1 min-w-0 text-left"
          >
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${cat.bgColor}`}>
              <CategoryIcon cat={cat} imgClassName="w-6 h-6" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-gray-800 truncate">{expense.description}</p>
              <p className="text-xs text-gray-400">{dateStr} · {paidByName}</p>
            </div>
          </button>
          <div className="flex items-center gap-1 flex-shrink-0">
            <span className="font-bold text-gray-800 mr-1">{formatCurrency(expense.amount)}</span>
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(expense)}
                className="p-1.5 text-gray-300 hover:text-slate-500 hover:bg-slate-50 rounded-lg transition-colors"
                aria-label="Bearbeiten"
              >
                <Pencil size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={() => { if (window.confirm('Ausgabe wirklich löschen?')) onDelete(expense.id); }}
              className="p-1.5 text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
              aria-label="Löschen"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>

        {expanded && (
          <div className="px-4 pb-4 border-t border-gray-50 pt-3 space-y-3">
            {/* Split detail */}
            <div className="flex gap-2">
              <div className="flex-1 bg-gray-50 rounded-lg p-2.5 text-center">
                <p className="text-xs text-gray-400 mb-0.5">{settings.person1Name}</p>
                <p className="font-semibold text-sm text-gray-800">{formatCurrency(p1Share)}</p>
                <p className="text-xs text-gray-400">{Math.round(expense.splitRatio * 100)}%</p>
              </div>
              <div className="flex-1 bg-gray-50 rounded-lg p-2.5 text-center">
                <p className="text-xs text-gray-400 mb-0.5">{settings.person2Name}</p>
                <p className="font-semibold text-sm text-gray-800">{formatCurrency(p2Share)}</p>
                <p className="text-xs text-gray-400">{Math.round((1 - expense.splitRatio) * 100)}%</p>
              </div>
            </div>

            {expense.notes && (
              <p className="text-sm text-gray-500 italic">„{expense.notes}"</p>
            )}

            {hasReceipt && (
              <div>
                <button
                  type="button"
                  onClick={openReceipt}
                  disabled={receiptLoading}
                  className="flex items-center gap-1.5 text-slate-700 text-sm font-medium disabled:opacity-60"
                >
                  {receiptLoading
                    ? <div className="w-[15px] h-[15px] border-2 border-slate-500 border-t-transparent rounded-full animate-spin" />
                    : receiptIsPdf ? <FileText size={15} /> : <ImageIcon size={15} />}
                  {receiptLoading ? 'Beleg wird geladen…' : 'Beleg anzeigen'}
                </button>
                {receiptError && <p className="text-xs text-red-500 mt-1">{receiptError}</p>}
              </div>
            )}
          </div>
        )}
      </div>

      {showReceipt && receipt && (
        receiptIsPdf ? (
          <div
            className="fixed inset-0 z-50 bg-black flex flex-col"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div
              className="flex items-center justify-between px-4 py-3 bg-white border-b border-gray-100 flex-shrink-0"
              style={{ paddingTop: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
            >
              <span className="font-semibold text-gray-800">Beleg</span>
              <button
                type="button"
                onClick={() => setShowReceipt(false)}
                className="p-2 rounded-xl hover:bg-gray-100 text-gray-500 transition-colors"
                aria-label="Schließen"
              >
                <X size={20} />
              </button>
            </div>
            <div className="flex-1 min-h-0 w-full bg-black">
              <Suspense fallback={
                <div className="flex items-center justify-center h-full">
                  <div className="w-8 h-8 border-2 border-white/70 border-t-transparent rounded-full animate-spin" />
                </div>
              }>
                <PdfViewer url={receipt.url} />
              </Suspense>
            </div>
          </div>
        ) : (
          <div
            className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center p-4"
            onClick={() => setShowReceipt(false)}
          >
            <button
              type="button"
              onClick={() => setShowReceipt(false)}
              className="absolute right-4 z-10 bg-white/90 text-gray-700 rounded-full p-2 shadow"
              style={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)' }}
              aria-label="Schließen"
            >
              <X size={20} />
            </button>
            <img
              src={receipt.url}
              alt="Beleg"
              className="max-w-full max-h-full rounded-xl shadow-2xl"
            />
          </div>
        )
      )}
    </>
  );
}
