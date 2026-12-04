import React, { useEffect, useState } from 'react';
import { CloudOff, RefreshCw } from 'lucide-react';

interface Props {
  syncing:  boolean;
  offline:  boolean;
  lastSync: string | null;
  /** Wird angezeigt, wenn alles aktuell ist */
  fallback: React.ReactNode;
}

function formatStand(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' }) + ', ' +
      d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Untertitel im Kopf: normalerweise die Namen. Dauert ein Abgleich spürbar
 * (> 1 s) oder ist der Server nicht erreichbar, steht hier stattdessen der Status —
 * so ist klar, ob die angezeigten Zahlen frisch sind.
 */
export function SyncStatus({ syncing, offline, lastSync, fallback }: Props) {
  // Kurze Abgleiche (30-s-Takt) nicht anzeigen, sonst flackert der Untertitel
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!syncing) { setSlow(false); return; }
    const t = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(t);
  }, [syncing]);

  if (offline && !syncing) {
    return (
      <p className="text-xs text-amber-600 flex items-center gap-1 whitespace-nowrap">
        <CloudOff size={11} /> Offline · Stand {formatStand(lastSync)}
      </p>
    );
  }
  if (slow) {
    return (
      <p className="text-xs text-gray-400 flex items-center gap-1 whitespace-nowrap">
        <RefreshCw size={11} className="animate-spin" /> Aktualisiere…
      </p>
    );
  }
  return <p className="text-xs text-gray-400">{fallback}</p>;
}
