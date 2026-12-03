import React, { useState, useRef, useMemo } from 'react';
import { Camera, X, FileText } from 'lucide-react';
import { Expense, PersonId, CategoryId, Settings } from '../types';
import { USER_CATEGORIES } from '../constants';
import { CategoryIcon } from './CategoryIcon';

interface Props {
  settings:        Settings;
  onAdd:           (expense: Expense) => void;
  onDone:          () => void;
  initialExpense?: Expense;
  onUpdate?:       (expense: Expense) => void;
  /** Bisherige Ausgaben: liefern Beschreibungs-Vorschläge und die passende Kategorie */
  pastExpenses?:   Expense[];
  /** 'tab': über der Navigationsleiste; 'modal': Vollbild ohne Leiste */
  layout?:         'tab' | 'modal';
}

/** Wer auf diesem Gerät zuletzt bezahlt hat — meist die Person, der das Handy gehört. */
const LAST_PAID_BY_KEY = 'catriver_last_paid_by';
function lastPaidBy(): PersonId {
  try {
    const v = localStorage.getItem(LAST_PAID_BY_KEY);
    return v === 'person2' ? 'person2' : 'person1';
  } catch { return 'person1'; }
}

const normalize = (t: string) => t.trim().toLocaleLowerCase('de-DE');

function compressImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        // Max. 1500 px + 85 % Qualität → Kassenzettel-Text lesbar
        const MAX = 1500;
        let { width, height } = img;
        if (width > height ? width > MAX : height > MAX) {
          if (width > height) { height = (height * MAX) / width; width = MAX; }
          else { width = (width * MAX) / height; height = MAX; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d')!.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = reject;
      img.src = ev.target!.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function AddExpenseForm({ settings, onAdd, onDone, initialExpense, onUpdate, pastExpenses = [], layout = 'tab' }: Props) {
  const isEdit = !!initialExpense;
  const [description, setDescription] = useState(initialExpense?.description ?? '');
  const [amount, setAmount] = useState(initialExpense ? String(initialExpense.amount) : '');
  const [categoryId, setCategoryId] = useState<CategoryId>(initialExpense?.categoryId ?? 'sonstiges');
  const [paidBy, setPaidBy] = useState<PersonId>(() => initialExpense?.paidBy ?? lastPaidBy());
  // Kategorie nur automatisch vorschlagen, solange niemand selbst eine gewählt hat
  const [categoryTouched, setCategoryTouched] = useState(isEdit);
  const [splitMode, setSplitMode] = useState<'half' | 'custom'>(
    initialExpense ? (initialExpense.splitRatio === 0.5 ? 'half' : 'custom') : 'half'
  );
  const [p1Split, setP1Split] = useState(
    initialExpense ? Math.round(initialExpense.splitRatio * 100) : 50
  );
  const [date, setDate] = useState(initialExpense?.date ?? new Date().toISOString().split('T')[0]);
  const [notes, setNotes] = useState(initialExpense?.notes ?? '');
  const [receiptImage, setReceiptImage] = useState<string | undefined>(initialExpense?.receiptImage);
  // Beim Bearbeiten ist der Beleg meist nicht geladen (die Liste lädt ihn nicht mit).
  // hasReceipt merkt sich, dass einer existiert, damit Speichern ihn nicht löscht.
  const [hasReceipt, setHasReceipt] = useState(
    Boolean(initialExpense?.receiptImage || initialExpense?.hasReceipt),
  );
  const [imgLoading, setImgLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const handleImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImgLoading(true);
    try {
      if (file.type === 'application/pdf') {
        // PDFs werden nicht komprimiert, sondern direkt als Data-URL gespeichert
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload  = () => resolve(reader.result as string);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        setReceiptImage(dataUrl);
      } else {
        setReceiptImage(await compressImage(file));
      }
      setHasReceipt(true);
    }
    catch { alert('Beleg konnte nicht geladen werden.'); }
    finally { setImgLoading(false); }
  };

  const receiptIsPdf = receiptImage?.startsWith('data:application/pdf');

  // Beschreibung → Kategorie der jüngsten Ausgabe mit gleicher Beschreibung;
  // dazu die häufigsten Beschreibungen als Vorschlagsliste
  const { categoryByDescription, suggestions } = useMemo(() => {
    const byDesc = new Map<string, CategoryId>();
    const count  = new Map<string, { text: string; n: number }>();
    const sorted = [...pastExpenses]
      .filter(e => e.categoryId !== 'ausgleich')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const e of sorted) {
      const key = normalize(e.description);
      if (!key) continue;
      if (!byDesc.has(key)) byDesc.set(key, e.categoryId);
      const c = count.get(key);
      if (c) c.n++; else count.set(key, { text: e.description.trim(), n: 1 });
    }
    const top = [...count.values()].sort((a, b) => b.n - a.n).slice(0, 50).map(c => c.text);
    return { categoryByDescription: byDesc, suggestions: top };
  }, [pastExpenses]);

  const handleDescription = (value: string) => {
    setDescription(value);
    if (categoryTouched) return;
    const cat = categoryByDescription.get(normalize(value));
    if (cat) setCategoryId(cat);
  };

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!description.trim()) errs.description = 'Bitte eine Beschreibung eingeben';
    const n = parseFloat(amount.replace(',', '.'));
    if (isNaN(n) || n <= 0) errs.amount = 'Bitte einen gültigen Betrag eingeben';
    setErrors(errs);
    return !Object.keys(errs).length;
  };

  const handleSubmit = () => {
    if (!validate()) return;
    const n = parseFloat(amount.replace(',', '.'));
    const expense: Expense = {
      id:          isEdit ? initialExpense!.id : crypto.randomUUID(),
      description: description.trim(),
      amount:      Math.round(n * 100) / 100,
      categoryId,
      paidBy,
      splitRatio:  splitMode === 'half' ? 0.5 : p1Split / 100,
      date,
      notes:       notes.trim() || undefined,
      receiptImage,
      hasReceipt,
      createdAt:   isEdit ? initialExpense!.createdAt : new Date().toISOString(),
    };
    if (isEdit && onUpdate) { onUpdate(expense); } else {
      onAdd(expense);
      try { localStorage.setItem(LAST_PAID_BY_KEY, paidBy); } catch { /* privater Modus */ }
    }
    onDone();
  };

  return (
    <div className={`space-y-5 ${layout === 'tab' ? 'pb-24' : 'pb-6'}`}>
      {/* Amount */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Betrag *</label>
        <div className="relative">
          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 font-medium select-none">€</span>
          <input
            type="text"
            inputMode="decimal"
            autoFocus={!isEdit}
            value={amount}
            onChange={e => setAmount(e.target.value)}
            placeholder="0,00"
            className={`w-full border rounded-xl pl-9 pr-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-slate-500 ${errors.amount ? 'border-red-400' : 'border-gray-200'}`}
          />
        </div>
        {errors.amount && <p className="text-red-500 text-xs mt-1">{errors.amount}</p>}
      </div>

      {/* Description */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Beschreibung *</label>
        <input
          type="text"
          value={description}
          onChange={e => handleDescription(e.target.value)}
          list="expense-description-suggestions"
          autoComplete="off"
          placeholder="z.B. Wocheneinkauf Rewe"
          className={`w-full border rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-slate-500 ${errors.description ? 'border-red-400' : 'border-gray-200'}`}
        />
        <datalist id="expense-description-suggestions">
          {suggestions.map(t => <option key={t} value={t} />)}
        </datalist>
        {errors.description && <p className="text-red-500 text-xs mt-1">{errors.description}</p>}
      </div>

      {/* Category */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Kategorie</label>
        <div className="grid grid-cols-4 gap-2">
          {USER_CATEGORIES.map(cat => (
            <button
              key={cat.id}
              type="button"
              onClick={() => { setCategoryId(cat.id); setCategoryTouched(true); }}
              className={`flex flex-col items-center gap-1 p-2.5 rounded-xl border-2 transition-all ${
                categoryId === cat.id
                  ? 'border-slate-600 bg-slate-100'
                  : 'border-gray-100 bg-gray-50 hover:border-gray-200'
              }`}
            >
              <CategoryIcon cat={cat} imgClassName="w-7 h-7" />
              <span className="text-[10px] text-gray-600 leading-tight text-center">{cat.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Paid by */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Bezahlt von</label>
        <div className="flex gap-2">
          {(['person1', 'person2'] as PersonId[]).map(p => (
            <button
              key={p}
              type="button"
              onClick={() => setPaidBy(p)}
              className={`flex-1 py-3 rounded-xl font-medium transition-all border-2 ${
                paidBy === p
                  ? 'bg-slate-700 text-white border-slate-700'
                  : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
              }`}
            >
              {p === 'person1' ? settings.person1Name : settings.person2Name}
            </button>
          ))}
        </div>
      </div>

      {/* Split */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Aufteilung</label>
        <div className="flex gap-2 mb-3">
          {(['half', 'custom'] as const).map(mode => (
            <button
              key={mode}
              type="button"
              onClick={() => setSplitMode(mode)}
              className={`flex-1 py-2.5 rounded-xl font-medium transition-all border-2 ${
                splitMode === mode
                  ? 'bg-slate-700 text-white border-slate-700'
                  : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
              }`}
            >
              {mode === 'half' ? '50 / 50' : 'Individuell'}
            </button>
          ))}
        </div>

        {splitMode === 'custom' && (
          <div className="bg-gray-50 rounded-xl p-4 space-y-3">
            <div className="flex justify-between text-sm">
              <span className="font-medium text-gray-700">{settings.person1Name}</span>
              <span className="font-medium text-gray-700">{settings.person2Name}</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min="0"
                max="100"
                value={p1Split}
                onChange={e => setP1Split(Math.min(100, Math.max(0, +e.target.value)))}
                className="w-14 text-center border border-gray-200 rounded-lg py-1 text-sm focus:outline-none focus:ring-2 focus:ring-slate-500"
              />
              <input
                type="range"
                min="0"
                max="100"
                value={p1Split}
                onChange={e => setP1Split(+e.target.value)}
                className="flex-1 accent-slate-700"
              />
              <input
                type="number"
                min="0"
                max="100"
                value={100 - p1Split}
                onChange={e => setP1Split(100 - Math.min(100, Math.max(0, +e.target.value)))}
                className="w-14 text-center border border-gray-200 rounded-lg py-1 text-sm focus:outline-none focus:ring-2 focus:ring-slate-500"
              />
            </div>
            <div className="h-2 rounded-full overflow-hidden flex">
              <div className="bg-slate-600 h-full transition-all" style={{ width: `${p1Split}%` }} />
              <div className="bg-blue-400 flex-1 h-full" />
            </div>
            <div className="flex gap-3 text-xs text-gray-500">
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-slate-600 inline-block" />
                {settings.person1Name}
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-blue-400 inline-block" />
                {settings.person2Name}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Date */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Datum</label>
        <div className="relative">
          <div className="w-full border border-gray-200 rounded-xl px-4 py-3 bg-white text-gray-800 text-base select-none pointer-events-none">
            {new Date(date + 'T12:00:00').toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}
          </div>
          <input
            type="date"
            value={date}
            onChange={e => setDate(e.target.value)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>
      </div>

      {/* Receipt */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Beleg (optional)</label>
        {hasReceipt ? (
          <div className="relative">
            {!receiptImage ? (
              <div className="w-full flex items-center gap-3 border border-gray-200 rounded-xl p-4">
                <FileText size={28} className="text-slate-500 flex-shrink-0" />
                <span className="text-sm font-medium text-gray-700">Beleg vorhanden</span>
              </div>
            ) : receiptIsPdf ? (
              <div className="w-full flex items-center gap-3 border border-gray-200 rounded-xl p-4">
                <FileText size={28} className="text-red-500 flex-shrink-0" />
                <span className="text-sm font-medium text-gray-700">PDF-Beleg angehängt</span>
              </div>
            ) : (
              <img src={receiptImage} alt="Beleg" className="w-full max-h-52 object-cover rounded-xl" />
            )}
            <button
              type="button"
              onClick={() => { setReceiptImage(undefined); setHasReceipt(false); }}
              aria-label="Beleg entfernen"
              className="absolute top-2 right-2 bg-red-500 text-white rounded-full p-1 shadow"
            >
              <X size={14} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={imgLoading}
            className="w-full border-2 border-dashed border-gray-200 rounded-xl py-7 flex flex-col items-center gap-2 text-gray-400 hover:border-slate-400 hover:text-slate-500 transition-colors"
          >
            <Camera size={24} />
            <span className="text-sm">{imgLoading ? 'Wird geladen…' : 'Foto oder PDF auswählen'}</span>
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*,application/pdf"
          onChange={handleImage}
          className="hidden"
        />
      </div>

      {/* Notes */}
      <div>
        <label className="text-sm font-medium text-gray-600 block mb-1.5">Notizen (optional)</label>
        <textarea
          value={notes}
          onChange={e => setNotes(e.target.value)}
          placeholder="Weitere Informationen…"
          rows={2}
          className="w-full border border-gray-200 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-slate-500 resize-none"
        />
      </div>

      {/* Submit — bleibt beim Scrollen sichtbar. Im Tab scrollt das Dokument,
          darum fest über der Navigationsleiste; im Vollbild-Bearbeiten klebt er
          am unteren Rand des scrollenden Containers. */}
      <div
        className={layout === 'tab'
          ? 'fixed z-30 left-0 right-0 max-w-md mx-auto px-4 pt-3 pb-3 bg-gradient-to-t from-gray-50 via-gray-50 to-transparent'
          : 'sticky z-10 -mx-4 px-4 pt-3 pb-1 bg-gradient-to-t from-white via-white to-transparent'}
        style={{ bottom: layout === 'tab'
          ? 'calc(env(safe-area-inset-bottom) + 62px)' // direkt auf der Leiste (62 px + Safe Area)
          : 'calc(env(safe-area-inset-bottom) + 8px)' }}
      >
        <button
          type="button"
          onClick={handleSubmit}
          className="w-full bg-slate-700 hover:bg-slate-800 active:bg-slate-900 text-white rounded-xl py-4 font-semibold text-lg transition-colors shadow-md"
        >
          {isEdit ? 'Änderungen speichern' : 'Ausgabe hinzufügen'}
        </button>
      </div>
    </div>
  );
}
