import React from 'react';
import { Pencil, Paperclip } from 'lucide-react';
import { Expense, Settings } from '../types';
import { CATEGORIES } from '../constants';
import { formatCurrency } from '../calculations';
import { CategoryIcon } from './CategoryIcon';
import { useReceiptViewer } from './ReceiptViewer';
import { PendingBadge } from './PendingBadge';

interface Props {
  expense:  Expense;
  settings: Settings;
  onEdit:   (expense: Expense) => void;
}

/** Zeile unter "Letzte Ausgaben": mit direktem Zugriff auf den Beleg, falls vorhanden. */
export function RecentExpenseRow({ expense: e, settings, onEdit }: Props) {
  const cat   = CATEGORIES.find(c => c.id === e.categoryId)!;
  const isP1  = e.paidBy === 'person1';
  const pName = isP1 ? settings.person1Name : settings.person2Name;
  const receipt = useReceiptViewer(e);

  return (
    <>
      <div className="bg-white rounded-xl p-3 flex items-center gap-3 shadow-sm border border-gray-100">
        <span className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${cat.bgColor}`}>
          <CategoryIcon cat={cat} imgClassName="w-6 h-6" />
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800 truncate">{e.description}</p>
          <div className="flex items-center gap-1.5 mt-0.5">
            <p className="text-xs text-gray-400">
              {new Date(e.date + 'T12:00:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}
            </p>
            <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${isP1 ? 'bg-green-100 text-green-700' : 'bg-violet-100 text-violet-700'}`}>
              {pName}
            </span>
            {e.pending && <PendingBadge />}
          </div>
          {receipt.error && <p className="text-[11px] text-red-500 mt-0.5">{receipt.error}</p>}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <span className="font-semibold text-gray-800 text-sm">{formatCurrency(e.amount)}</span>
          {receipt.hasReceipt && (
            <button
              type="button"
              onClick={() => { void receipt.open(); }}
              disabled={receipt.loading}
              className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-50 rounded-lg transition-colors disabled:opacity-60"
              aria-label="Beleg anzeigen"
            >
              {receipt.loading
                ? <div className="w-[14px] h-[14px] border-2 border-slate-500 border-t-transparent rounded-full animate-spin" />
                : <Paperclip size={14} />}
            </button>
          )}
          <button
            type="button"
            onClick={() => onEdit(e)}
            className="p-1.5 text-gray-300 hover:text-slate-500 hover:bg-slate-50 rounded-lg transition-colors"
            aria-label="Bearbeiten"
          >
            <Pencil size={14} />
          </button>
        </div>
      </div>
      {receipt.viewer}
    </>
  );
}
