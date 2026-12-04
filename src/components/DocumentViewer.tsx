import React, { useState, useEffect, lazy, Suspense } from 'react';
import { Download, X, File, FileText, FileImage } from 'lucide-react';
import { StoredDocument } from '../types';

// pdf.js ist groß — nur laden, wenn wirklich ein PDF geöffnet wird
const PdfViewer = lazy(() => import('./PdfViewer').then(m => ({ default: m.PdfViewer })));

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FileIcon({ mimeType, size = 20 }: { mimeType: string; size?: number }) {
  if (mimeType.startsWith('image/')) return <FileImage size={size} className="text-blue-500" />;
  if (mimeType === 'application/pdf') return <FileText size={size} className="text-red-500" />;
  return <File size={size} className="text-gray-400" />;
}

interface PreviewState {
  url: string;
  doc: StoredDocument;
}

/**
 * Dateien aus dem Bucket "documents" ansehen und herunterladen.
 * Genutzt in der Dokumentenablage und bei den Vertragsunterlagen.
 */
export function useDocumentViewer(onGetBlob: (storagePath: string) => Promise<Blob | null>) {
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [pdfFailed, setPdfFailed] = useState(false);

  // Object-URLs beim Schließen/Unmount freigeben, um Speicherlecks zu vermeiden
  useEffect(() => {
    return () => { if (preview) URL.revokeObjectURL(preview.url); };
  }, [preview]);

  async function loadTyped(doc: StoredDocument): Promise<string | null> {
    const blob = await onGetBlob(doc.storagePath);
    if (!blob) return null;
    const typedBlob = doc.mimeType ? new Blob([blob], { type: doc.mimeType }) : blob;
    return URL.createObjectURL(typedBlob);
  }

  // In-App-Vorschau: Blob laden → Object-URL → Modal (funktioniert auch in iOS-PWA)
  async function view(doc: StoredDocument) {
    setViewingId(doc.id);
    try {
      const url = await loadTyped(doc);
      if (!url) return;
      setPdfFailed(false);
      setPreview({ url, doc });
    } finally {
      setViewingId(null);
    }
  }

  // Echter Download über Object-URL-Anchor (kein window.open → nicht von iOS blockiert)
  async function download(doc: StoredDocument) {
    setDownloadingId(doc.id);
    try {
      const url = await loadTyped(doc);
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.name || 'dokument';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setDownloadingId(null);
    }
  }

  const modal = preview ? (
    <div className="fixed inset-0 z-50 bg-black/80 flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 flex-shrink-0"
           style={{ paddingTop: 'calc(env(safe-area-inset-top) + 0.75rem)' }}>
        <p className="text-white text-sm font-medium truncate pr-3">{preview.doc.name}</p>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            onClick={() => download(preview.doc)}
            className="p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
            aria-label="Herunterladen"
          >
            <Download size={20} />
          </button>
          <button
            onClick={() => setPreview(null)}
            className="p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
            aria-label="Schließen"
          >
            <X size={20} />
          </button>
        </div>
      </div>
      {/* Der PdfViewer scrollt selbst — sonst würden sich zwei Scroll-Container überlagern */}
      <div className={
        preview.doc.mimeType === 'application/pdf' && !pdfFailed
          ? 'flex-1 min-h-0'
          : 'flex-1 overflow-auto flex items-center justify-center p-2'
      }>
        {preview.doc.mimeType.startsWith('image/') ? (
          <img src={preview.url} alt={preview.doc.name} className="max-w-full max-h-full object-contain" />
        ) : preview.doc.mimeType === 'application/pdf' && !pdfFailed ? (
          <Suspense fallback={
            <div className="w-8 h-8 border-2 border-white/70 border-t-transparent rounded-full animate-spin" />
          }>
            <PdfViewer url={preview.url} onError={() => setPdfFailed(true)} />
          </Suspense>
        ) : (
          <div className="text-center text-white/80 px-6">
            <File size={52} className="mx-auto mb-4 opacity-60" />
            <p className="text-sm mb-4">Vorschau für diesen Dateityp nicht möglich.</p>
            <button
              onClick={() => download(preview.doc)}
              className="inline-flex items-center gap-2 bg-white text-slate-800 font-semibold px-4 py-2.5 rounded-xl"
            >
              <Download size={16} />
              Herunterladen
            </button>
          </div>
        )}
      </div>
    </div>
  ) : null;

  return { view, download, viewingId, downloadingId, modal };
}
