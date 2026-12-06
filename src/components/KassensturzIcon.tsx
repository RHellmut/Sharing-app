import React, { useId } from 'react';

/** Hand mit zwei Euro-Münzen — Symbol für den Kassensturz. Hand in currentColor, Münzen golden. */
export function KassensturzIcon({ size = 24 }: { size?: number }) {
  const grad = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <defs>
        <linearGradient id={grad} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset="1" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <circle cx="9.5" cy="10.5" r="4" fill={`url(#${grad})`} stroke="#b45309" strokeWidth="1.4" />
      <circle cx="19.5" cy="8.5" r="6.5" fill={`url(#${grad})`} stroke="#b45309" strokeWidth="1.5" />
      <circle cx="19.5" cy="8.5" r="4.6" stroke="#b45309" strokeWidth="0.8" opacity="0.5" />
      <text
        x="19.6" y="11.6" textAnchor="middle" fontSize="8.5" fontWeight="800" fill="#92400e"
        fontFamily="-apple-system, 'Segoe UI', Roboto, sans-serif"
      >€</text>
      <g transform="translate(1,4) scale(1.2)" stroke="currentColor" strokeWidth="1.9">
        <path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17" />
        <path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" />
        <path d="m2 16 6 6" />
      </g>
    </svg>
  );
}
