import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2, ImageIcon, FileText, Pencil } from 'lucide-react';
import { Expense, Settings } from '../types';
import { CATEGORIES } from '../constants';
import { formatCurrency } from '../calculations';
import { CategoryIcon } from './CategoryIcon';
import { useReceiptViewer } from './ReceiptViewer';
import { PendingBadge } from './PendingBadge';

interface Props {
  expense:  Expense;
  settings: Settings;
  onDelete: (id: string) => void;
  onEdit?:  (expense: Expense) => void;
}

export function ExpenseItem({ expense, settings, onDelete, onEdit }: Props) {
  const [expanded, setExpanded] = useState(false);
  const {
    hasReceipt, isPdf: receiptIsPdf, open: openReceipt,
    loading: receiptLoading, error: receiptError, viewer: receiptViewer,
  } = useReceiptViewer(expense);

  const cat = CATEGORIES.find(c => c.id === expense.categoryId)!;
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
              {expense.pending && <div className="mt-1"><PendingBadge /></div>}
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

      {receiptViewer}
    </>
  );
}
