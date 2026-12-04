import React, { useState, useEffect, lazy, Suspense } from 'react';
import { FolderOpen, FilePlus, Download, Trash2, FileText, FileImage, File, X, Eye, Pencil } from 'lucide-react';
import { StoredDocument, DocumentLocation, DocumentCategory } from '../types';

// pdf.js ist groß — nur laden, wenn wirklich ein PDF geöffnet wird
const PdfViewer = lazy(() => import('./PdfViewer').then(m => ({ default: m.PdfViewer })));

interface Props {
  documents: StoredDocument[];
  onAdd: (name: string, location: DocumentLocation, category: DocumentCategory, file: File) => Promise<void>;
  onUpdate: (id: string, name: string, location: DocumentLocation, category: DocumentCategory) => void;
  onDelete: (id: string) => void;
  onGetBlob: (storagePath: string) => Promise<Blob | null>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FileIcon({ mimeType, size = 20 }: { mimeType: string; size?: number }) {
  if (mimeType.startsWith('image/')) return <FileImage size={size} className="text-blue-500" />;
  if (mimeType === 'application/pdf') return <FileText size={size} className="text-red-500" />;
  return <File size={size} className="text-gray-400" />;
}

// Reihenfolge bestimmt sowohl die Reihenfolge in der Ansicht als auch die
// Auswahl im Upload- und Bearbeiten-Dialog
const DOC_LOCATIONS: { id: DocumentLocation; label: string }[] = [
  { id: 'stuttgart',     label: 'Stuttgart' },
  { id: 'fatschenbrunn', label: 'Fatschenbrunn' },
];

const DOC_CATEGORIES: { id: DocumentCategory; label: string }[] = [
  { id: 'vertraege',      label: 'Verträge' },
  { id: 'zaehlerstaende', label: 'Zählerstände' },
  { id: 'sonstiges',      label: 'Sonstige Dateien' },
];

// Zuletzt angesehener Ort bleibt auf diesem Gerät eingestellt
const LOCATION_KEY = 'catriver_doc_location';
function savedLocation(): DocumentLocation {
  try { return localStorage.getItem(LOCATION_KEY) === 'fatschenbrunn' ? 'fatschenbrunn' : 'stuttgart'; }
  catch { return 'stuttgart'; }
}

/** Auswahl-Kacheln für Ort bzw. Kategorie in den Dialogen */
function ChoiceGrid<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-gray-500 mb-1.5">{label}</label>
      <div className={`grid gap-2 ${options.length === 2 ? 'grid-cols-2' : 'grid-cols-3'}`}>
        {options.map(o => (
          <button
            key={o.id}
            type="button"
            onClick={() => onChange(o.id)}
            className={`py-2.5 px-1 rounded-xl text-xs font-medium leading-tight transition-all ${
              value === o.id ? 'bg-slate-700 text-white' : 'bg-gray-100 text-gray-600'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

interface PreviewState {
  url: string;
  doc: StoredDocument;
}

export function DocumentsTab({ documents, onAdd, onUpdate, onDelete, onGetBlob }: Props) {
  const [showUpload, setShowUpload] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState('');
  const [location, setLocationState] = useState<DocumentLocation>(savedLocation);
  const setLocation = (l: DocumentLocation) => {
    setLocationState(l);
    try { localStorage.setItem(LOCATION_KEY, l); } catch { /* privater Modus */ }
  };
  const [uploadLocation, setUploadLocation] = useState<DocumentLocation>(location);
  const [category, setCategory] = useState<DocumentCategory>('vertraege');
  const [uploading, setUploading] = useState(false);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [pdfFailed, setPdfFailed] = useState(false);
  const [editingDoc, setEditingDoc] = useState<StoredDocument | null>(null);
  const [editName, setEditName] = useState('');
  const [editLocation, setEditLocation] = useState<DocumentLocation>('stuttgart');
  const [editCategory, setEditCategory] = useState<DocumentCategory>('vertraege');

  // Object-URLs beim Schließen/Unmount freigeben, um Speicherlecks zu vermeiden
  useEffect(() => {
    return () => { if (preview) URL.revokeObjectURL(preview.url); };
  }, [preview]);

  function resetUploadForm() {
    setShowUpload(false);
    setSelectedFile(null);
    setFileName('');
    setCategory('vertraege');
  }

  function openUpload() {
    setUploadLocation(location); // Standard: der gerade angezeigte Ort
    setShowUpload(true);
  }

  async function handleUpload() {
    if (!selectedFile) return;
    setUploading(true);
    try {
      await onAdd(fileName.trim() || selectedFile.name, uploadLocation, category, selectedFile);
      setLocation(uploadLocation); // dorthin wechseln, wo die Datei jetzt liegt
      resetUploadForm();
    } finally {
      setUploading(false);
    }
  }

  // In-App-Vorschau: Blob laden → Object-URL → Modal (funktioniert auch in iOS-PWA)
  async function handleView(doc: StoredDocument) {
    setViewingId(doc.id);
    try {
      const blob = await onGetBlob(doc.storagePath);
      if (!blob) return;
      const typedBlob = doc.mimeType ? new Blob([blob], { type: doc.mimeType }) : blob;
      const url = URL.createObjectURL(typedBlob);
      setPdfFailed(false);
      setPreview({ url, doc });
    } finally {
      setViewingId(null);
    }
  }

  // Echter Download über Object-URL-Anchor (kein window.open → nicht von iOS blockiert)
  async function handleDownload(doc: StoredDocument) {
    setDownloadingId(doc.id);
    try {
      const blob = await onGetBlob(doc.storagePath);
      if (!blob) return;
      const typedBlob = doc.mimeType ? new Blob([blob], { type: doc.mimeType }) : blob;
      const url = URL.createObjectURL(typedBlob);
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

  function closePreview() {
    setPreview(null); // useEffect-Cleanup gibt die URL frei
  }

  function openEdit(doc: StoredDocument) {
    setEditingDoc(doc);
    setEditName(doc.name);
    setEditLocation(doc.location);
    setEditCategory(doc.category);
  }

  function closeEdit() {
    setEditingDoc(null);
    setEditName('');
  }

  function handleSaveEdit() {
    if (!editingDoc || !editName.trim()) return;
    onUpdate(editingDoc.id, editName, editLocation, editCategory);
    closeEdit();
  }

  function handleDelete(id: string) {
    setDeletingId(id);
    onDelete(id);
    setTimeout(() => setDeletingId(null), 500);
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-gray-800">Dokumentenablage</h2>
        <button
          onClick={openUpload}
          className="flex items-center gap-1.5 bg-slate-700 text-white text-sm font-medium px-3 py-2 rounded-xl hover:bg-slate-800 transition-colors"
        >
          <FilePlus size={16} />
          Hochladen
        </button>
      </div>

      {/* Ort */}
      <div className="flex gap-2">
        {DOC_LOCATIONS.map(l => {
          const count = documents.filter(d => d.location === l.id).length;
          return (
            <button
              key={l.id}
              onClick={() => setLocation(l.id)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-medium transition-all ${
                location === l.id ? 'bg-slate-700 text-white shadow-sm' : 'bg-gray-100 text-gray-600'
              }`}
            >
              {l.label} <span className="opacity-70">({count})</span>
            </button>
          );
        })}
      </div>

      {DOC_CATEGORIES.map(cat => {
        const catDocs = documents.filter(d => d.location === location && d.category === cat.id);
        return (
          <div key={cat.id} className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-50 flex items-center gap-2">
              <FolderOpen size={16} className="text-amber-500" />
              <h3 className="text-sm font-semibold text-gray-700">{cat.label}</h3>
              <span className="ml-auto text-xs text-gray-400">{catDocs.length}</span>
            </div>
            {catDocs.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-gray-400">
                Keine Dateien
              </div>
            ) : (
              <div className="divide-y divide-gray-50">
                {catDocs.map(doc => (
                  <div key={doc.id} className="px-4 py-3 flex items-center gap-3">
                    <button
                      onClick={() => handleView(doc)}
                      className="flex items-center gap-3 flex-1 min-w-0 text-left"
                    >
                      <div className="flex-shrink-0">
                        <FileIcon mimeType={doc.mimeType} size={20} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-gray-800 font-medium leading-tight" style={{ wordBreak: 'break-word' }}>
                          {doc.name}
                        </p>
                        <p className="text-xs text-gray-400 mt-0.5">
                          {formatBytes(doc.sizeBytes)} · {new Date(doc.createdAt).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' })}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-0.5 flex-shrink-0">
                      <button
                        onClick={() => handleView(doc)}
                        disabled={viewingId === doc.id}
                        className="p-2 text-gray-400 hover:text-slate-600 hover:bg-slate-50 rounded-lg transition-colors disabled:opacity-40"
                        aria-label="Ansehen"
                      >
                        {viewingId === doc.id
                          ? <div className="w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" />
                          : <Eye size={16} />
                        }
                      </button>
                      <button
                        onClick={() => handleDownload(doc)}
                        disabled={downloadingId === doc.id}
                        className="p-2 text-gray-400 hover:text-slate-600 hover:bg-slate-50 rounded-lg transition-colors disabled:opacity-40"
                        aria-label="Herunterladen"
                      >
                        {downloadingId === doc.id
                          ? <div className="w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" />
                          : <Download size={16} />
                        }
                      </button>
                      <button
                        onClick={() => openEdit(doc)}
                        className="p-2 text-gray-400 hover:text-slate-600 hover:bg-slate-50 rounded-lg transition-colors"
                        aria-label="Bearbeiten"
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        onClick={() => handleDelete(doc.id)}
                        disabled={deletingId === doc.id}
                        className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-40"
                        aria-label="Löschen"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {documents.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-gray-400">
          <FolderOpen size={52} className="mb-3 opacity-25" />
          <p className="font-medium text-gray-500">Noch keine Dokumente</p>
          <p className="text-sm mt-1">Tippe auf <strong>Hochladen</strong> um zu starten</p>
        </div>
      )}

      {/* Vorschau-Modal */}
      {preview && (
        <div className="fixed inset-0 z-50 bg-black/80 flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 flex-shrink-0"
               style={{ paddingTop: 'calc(env(safe-area-inset-top) + 0.75rem)' }}>
            <p className="text-white text-sm font-medium truncate pr-3">{preview.doc.name}</p>
            <div className="flex items-center gap-1 flex-shrink-0">
              <button
                onClick={() => handleDownload(preview.doc)}
                className="p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
                aria-label="Herunterladen"
              >
                <Download size={20} />
              </button>
              <button
                onClick={closePreview}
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
                  onClick={() => handleDownload(preview.doc)}
                  className="inline-flex items-center gap-2 bg-white text-slate-800 font-semibold px-4 py-2.5 rounded-xl"
                >
                  <Download size={16} />
                  Herunterladen
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Umbenennen-Modal */}
      {editingDoc && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end justify-center">
          <div className="bg-white rounded-t-2xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-gray-800">Datei bearbeiten</h3>
              <button
                onClick={closeEdit}
                className="p-2 rounded-xl hover:bg-gray-100 text-gray-500 transition-colors"
                aria-label="Schließen"
              >
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Name</label>
              <input
                type="text"
                value={editName}
                onChange={e => setEditName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleSaveEdit(); }}
                placeholder="Dateiname…"
                autoFocus
                className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-slate-300"
              />
            </div>

            <ChoiceGrid label="Ort" options={DOC_LOCATIONS} value={editLocation} onChange={setEditLocation} />
            <ChoiceGrid label="Kategorie" options={DOC_CATEGORIES} value={editCategory} onChange={setEditCategory} />

            <button
              onClick={handleSaveEdit}
              disabled={!editName.trim()}
              className="w-full bg-slate-700 text-white font-semibold py-3 rounded-xl hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              Speichern
            </button>
          </div>
        </div>
      )}

      {/* Upload Modal */}
      {showUpload && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end justify-center">
          <div className="bg-white rounded-t-2xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-gray-800">Dokument hochladen</h3>
              <button
                onClick={resetUploadForm}
                className="p-2 rounded-xl hover:bg-gray-100 text-gray-500 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* File picker */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Datei</label>
              <label className="block w-full border-2 border-dashed border-gray-200 rounded-xl p-4 text-center cursor-pointer hover:border-slate-400 transition-colors">
                <input
                  type="file"
                  className="hidden"
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) { setSelectedFile(f); setFileName(f.name); }
                  }}
                />
                {selectedFile ? (
                  <div className="flex items-center justify-center gap-2 text-slate-700 flex-wrap">
                    <FileIcon mimeType={selectedFile.type} size={18} />
                    <span className="text-sm font-medium break-all">{selectedFile.name}</span>
                    <span className="text-xs text-gray-400">({formatBytes(selectedFile.size)})</span>
                  </div>
                ) : (
                  <span className="text-gray-400 text-sm">Tippen zum Auswählen</span>
                )}
              </label>
            </div>

            {/* Name */}
            <div>
              <label className="block text-xs font-medium text-gray-500 mb-1.5">Name (optional)</label>
              <input
                type="text"
                value={fileName}
                onChange={e => setFileName(e.target.value)}
                placeholder="Dateiname…"
                className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-slate-300"
              />
            </div>

            <ChoiceGrid label="Ort" options={DOC_LOCATIONS} value={uploadLocation} onChange={setUploadLocation} />
            <ChoiceGrid label="Kategorie" options={DOC_CATEGORIES} value={category} onChange={setCategory} />

            <button
              onClick={handleUpload}
              disabled={!selectedFile || uploading}
              className="w-full bg-slate-700 text-white font-semibold py-3 rounded-xl hover:bg-slate-800 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {uploading ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Wird hochgeladen…
                </>
              ) : 'Hochladen'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
