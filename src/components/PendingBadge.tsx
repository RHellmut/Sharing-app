import React from 'react';
import { CloudUpload } from 'lucide-react';

/** Kennzeichnet eine Ausgabe, die auf dem Gerät gesichert, aber noch nicht auf dem Server ist. */
export function PendingBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800"
      title="Auf dem Gerät gesichert, wird übertragen"
    >
      <CloudUpload size={11} />
      wird gespeichert
    </span>
  );
}
