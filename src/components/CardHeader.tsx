import React from 'react';

/**
 * Abstufung für die i-te von n Karten eines Screens: von dunklem zu hellerem
 * Petrol. Alle Töne haben mit weißer Schrift mindestens 4,5:1 Kontrast.
 */
export function cardShade(i: number, n: number): string {
  const l = n <= 1 ? 28 : 22 + (14 * i) / (n - 1);   // 22 % … 36 % Helligkeit
  return `hsl(195 65% ${l.toFixed(1)}%)`;
}

/** Farbige Kopfzeile der Karten (Fixkosten, Verträge, Dokumente) — überall gleich. */
export function CardHeader({ color, children, className = '' }: {
  color: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex items-center gap-2 pl-4 pr-3 py-2.5 min-h-[46px] text-white ${className}`}
      style={{ backgroundColor: color }}
    >
      {children}
    </div>
  );
}
