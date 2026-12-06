import React, { useState } from 'react';
import { CheckCircle2, ArrowRight } from 'lucide-react';
import { KassensturzIcon } from './KassensturzIcon';
import { Expense, Settings } from '../types';
import { calculateBalance, formatCurrency } from '../calculations';

interface Props {
  expenses: Expense[];
  settings: Settings;
  onKassensturz: () => Promise<void>;
}

export function BalanceCard({ expenses, settings, onKassensturz }: Props) {
  const [confirmingKassensturz, setConfirmingKassensturz] = useState(false);
  const balance = calculateBalance(expenses);
  const settled = balance.amount < 0.005;

  // Bezahlte Beträge je Person (ohne Ausgleichszahlungen), wie in "Ausgaben nach Person"
  const paid = { person1: 0, person2: 0 };
  for (const e of expenses) if (e.categoryId !== 'ausgleich') paid[e.paidBy] += e.amount;

  const debtorName   = balance.debtorIsP1 ? settings.person1Name : settings.person2Name;
  const creditorName = balance.debtorIsP1 ? settings.person2Name : settings.person1Name;
  const creditorPaidMore = balance.debtorIsP1 ? paid.person2 > paid.person1 : paid.person1 > paid.person2;

  // Neigung: die Seite dessen, der Geld bekommt, hängt tiefer; je größer der Saldo, desto stärker (3°–12°)
  const tilt = settled ? 0 : Math.min(12, Math.max(3, balance.amount / 25)) * (balance.debtorIsP1 ? 1 : -1);

  return (
    <div className="relative bg-gradient-to-br from-green-800 to-green-950 rounded-2xl p-5 text-white shadow-lg">
      <p className="text-slate-300 text-sm font-medium">Offener Saldo</p>

      <Waage
        tilt={tilt}
        left={{  name: settings.person1Name, paid: paid.person1, heavy: !settled && !balance.debtorIsP1 }}
        right={{ name: settings.person2Name, paid: paid.person2, heavy: !settled && balance.debtorIsP1 }}
      />

      {settled ? (
        <div className="flex flex-col items-center gap-1 py-2 mb-4">
          <CheckCircle2 size={36} className="opacity-90" />
          <p className="text-xl font-semibold">Alles ausgeglichen!</p>
          <p className="text-slate-300 text-sm text-center">Keine offenen Schulden — die Waage ist im Gleichgewicht.</p>
        </div>
      ) : (
        <>
          <div className="flex items-stretch gap-2.5">
            <div className="flex-1 min-w-0 bg-white/15 rounded-xl p-3">
              <p className="font-semibold truncate">{debtorName}</p>
              <p className="text-xs text-red-200 mt-1.5">schuldet</p>
              <p className="text-2xl font-extrabold whitespace-nowrap">{formatCurrency(balance.amount)}</p>
            </div>
            <div className="flex items-center">
              <span className="w-8 h-8 rounded-full bg-white text-green-900 flex items-center justify-center">
                <ArrowRight size={18} strokeWidth={2.5} />
              </span>
            </div>
            <div className="flex-1 min-w-0 bg-white text-green-900 rounded-xl p-3">
              <p className="font-semibold truncate">{creditorName}</p>
              <p className="text-xs text-green-700 mt-1.5">bekommt</p>
              <p className="text-2xl font-extrabold whitespace-nowrap">{formatCurrency(balance.amount)}</p>
            </div>
          </div>

          <p className="bg-white/10 rounded-xl px-2.5 py-2 mt-3 mb-4 text-xs leading-snug text-green-50">
            {creditorPaidMore && <>{creditorName} hat mehr bezahlt. </>}
            Überweist {debtorName} <b>{formatCurrency(balance.amount)}</b> an {creditorName}, ist die Waage wieder im Gleichgewicht.
          </p>
        </>
      )}

      <KassensturzButton
        count={expenses.length}
        confirming={confirmingKassensturz}
        onConfirm={() => setConfirmingKassensturz(true)}
        onCancel={() => setConfirmingKassensturz(false)}
        onExecute={async () => { await onKassensturz(); setConfirmingKassensturz(false); }}
      />
    </div>
  );
}

interface Side { name: string; paid: number; heavy: boolean }

/** Balkenwaage: links Person 1, rechts Person 2. tilt > 0 → rechte Seite tiefer. */
function Waage({ tilt, left, right }: { tilt: number; left: Side; right: Side }) {
  const px = 173, py = 30, len = 118;
  const rad = (tilt * Math.PI) / 180;
  const dx = len * Math.cos(rad), dy = len * Math.sin(rad);
  const ends = [{ x: px - dx, y: py - dy, s: left }, { x: px + dx, y: py + dy, s: right }];

  return (
    <svg viewBox="0 0 346 150" className="w-full mt-4 mb-1.5 overflow-visible" role="img"
      aria-label={`Waage: ${left.name} hat ${formatCurrency(left.paid)} bezahlt, ${right.name} hat ${formatCurrency(right.paid)} bezahlt`}>
      <polygon points={`${px},${py} ${px - 14},118 ${px + 14},118`} fill="#fff" opacity={0.85} />
      <rect x={px - 30} y={118} width={60} height={5} rx={2} fill="#fff" opacity={0.85} />
      <line x1={px - dx} y1={py - dy} x2={px + dx} y2={py + dy} stroke="#fff" strokeWidth={4} strokeLinecap="round" />
      <circle cx={px} cy={py} r={5} fill="#fff" />
      {ends.map(({ x, y, s }, i) => {
        const q = y + 32;
        return (
          <g key={i}>
            <line x1={x - 28} y1={q} x2={x} y2={y} stroke="#fff" strokeWidth={1.5} />
            <line x1={x + 28} y1={q} x2={x} y2={y} stroke="#fff" strokeWidth={1.5} />
            <path d={`M${x - 38},${q} h76 a38,16 0 0 1 -76,0z`} fill={s.heavy ? '#fff' : 'rgba(255,255,255,.15)'} stroke="#fff" strokeWidth={2} />
            <text x={x} y={q + 34} textAnchor="middle" fill="#fff" fontSize={13} fontWeight={700}>{s.name} hat</text>
            <text x={x} y={q + 50} textAnchor="middle" fill="#d1fae5" fontSize={12}>{formatCurrency(s.paid)} bezahlt</text>
          </g>
        );
      })}
    </svg>
  );
}

function KassensturzButton({ count, confirming, onConfirm, onCancel, onExecute }: {
  count: number;
  confirming: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onExecute: () => Promise<void>;
}) {
  if (!confirming) {
    return (
      <button
        onClick={onConfirm}
        disabled={count === 0}
        className="w-full flex items-center justify-center gap-2 bg-white/20 hover:bg-white/30 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl py-2.5 font-medium transition-colors text-sm"
      >
        <KassensturzIcon size={24} />
        Kassensturz
      </button>
    );
  }
  return (
    <div className="bg-white/20 rounded-xl p-3 space-y-2">
      <p className="text-sm text-center">
        {count} {count === 1 ? 'Eintrag wird' : 'Einträge werden'} archiviert und der Saldo zurückgesetzt.
      </p>
      <div className="flex gap-2">
        <button
          onClick={onCancel}
          className="flex-1 py-2 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-medium transition-colors"
        >
          Abbrechen
        </button>
        <button
          onClick={onExecute}
          className="flex-1 py-2 rounded-lg bg-white font-semibold text-slate-700 hover:bg-slate-50 text-sm transition-colors"
        >
          Kassensturz machen
        </button>
      </div>
    </div>
  );
}
