import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Expense } from '../types';
import { CATEGORIES } from '../constants';
import { totalExpenses, formatCurrency } from '../calculations';
import { CategoryIcon } from './CategoryIcon';

const TOP_N = 5;

interface Props {
  /** Ausgaben ohne Ausgleichsbuchungen */
  expenses: Expense[];
}

/** Kategorien nach Betrag absteigend; die ersten fünf sofort, der Rest auf Wunsch. */
export function CategoryBreakdown({ expenses }: Props) {
  const [showAll, setShowAll] = useState(false);

  const grandTotal = totalExpenses(expenses);
  const rows = CATEGORIES
    .filter(c => c.id !== 'ausgleich')
    .map(cat => ({ cat, total: totalExpenses(expenses.filter(e => e.categoryId === cat.id)) }))
    .filter(r => r.total > 0)
    .sort((a, b) => b.total - a.total);
  if (!rows.length || grandTotal <= 0) return null;

  const visible = showAll ? rows : rows.slice(0, TOP_N);
  const hidden  = rows.length - TOP_N;

  return (
    <div>
      <div className="space-y-2.5">
        {visible.map(({ cat, total }) => {
          const pct = Math.round((total / grandTotal) * 100);
          return (
            <div key={cat.id} className="flex items-center gap-2">
              <span className="w-6 h-6 flex-shrink-0 flex items-center justify-center">
                <CategoryIcon cat={cat} imgClassName="w-5 h-5" />
              </span>
              <div className="flex-1">
                <div className="flex justify-between text-xs mb-0.5">
                  <span className="text-gray-600">{cat.label}</span>
                  <span className="font-medium text-gray-800">
                    {formatCurrency(total)}
                    <span className="text-gray-400 font-normal ml-1.5">{pct}%</span>
                  </span>
                </div>
                <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full bg-slate-500 rounded-full" style={{ width: `${pct}%` }} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {hidden > 0 && (
        <button
          onClick={() => setShowAll(s => !s)}
          className="mt-3 flex items-center gap-1 text-xs font-medium text-slate-700"
        >
          {showAll ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          {showAll ? 'Weniger anzeigen' : `Alle ${rows.length} Kategorien anzeigen`}
        </button>
      )}
    </div>
  );
}
