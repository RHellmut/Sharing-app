import React, { useState, useEffect, lazy, Suspense } from 'react';
import { X } from 'lucide-react';
import { Expense } from '../types';
import { loadReceipt, LoadedReceipt } from '../storage';

// pdf.js ist groß — nur laden, wenn wirklich ein PDF-Beleg geöffnet wird
const PdfViewer = lazy(() => import('./PdfViewer').then(m => ({ default: m.PdfViewer })));

/**
 * Beleg einer Ausgabe öffnen: lädt ihn erst beim Antippen und liefert die
 * Vollbild-Ansicht (Bild oder PDF). Genutzt im Verlauf und in der Übersicht.
 */
export function useReceiptViewer(expense: Expense) {
  const [show, setShow] = useState(false);
  const [loaded, setLoaded] = useState<LoadedReceipt | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Nach dem Schließen verwerfen: so holt das nächste Öffnen eine ggf. geänderte Version
  useEffect(() => { if (!show) setLoaded(null); }, [show, expense]);

  // Frisch gewählter, noch nicht gespeicherter Beleg liegt als Data-URL vor
  const receipt: LoadedReceipt | null = expense.receiptImage
    ? { url: expense.receiptImage, isPdf: expense.receiptImage.startsWith('data:application/pdf') }
    : loaded;
  const hasReceipt = Boolean(expense.receiptImage || expense.hasReceipt);

  async function open() {
    setError(null);
    if (receipt) { setShow(true); return; }
    setLoading(true);
    const { data, error: err } = await loadReceipt(expense.id);
    setLoading(false);
    if (data) { setLoaded(data); setShow(true); }
    else setError(err ? `Beleg konnte nicht geladen werden: ${err}` : 'Kein Beleg gefunden.');
  }

  const viewer = show && receipt
    ? <ReceiptModal receipt={receipt} onClose={() => setShow(false)} />
    : null;

  return { hasReceipt, isPdf: receipt?.isPdf, open, loading, error, viewer };
}

function ReceiptModal({ receipt, onClose }: { receipt: LoadedReceipt; onClose: () => void }) {
  if (receipt.isPdf) {
    return (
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
            onClick={onClose}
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
    );
  }
  return (
    <div
      className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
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
  );
}
