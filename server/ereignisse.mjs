// Live-Abgleich zwischen den Geräten: Nach jeder Änderung erfahren alle
// verbundenen Apps, welche Tabelle sich geändert hat, und laden sie neu.
// Das ersetzt Supabase Realtime. Technik: Server-Sent Events, eine offene
// Antwort je Gerät.

export function erstelleEreignisse({ maxVerbindungen = 40, pulsMs = 25_000 } = {}) {
  const offene = new Set();

  const puls = setInterval(() => {
    // Kommentarzeile: hält die Verbindung durch Zwischenstationen offen.
    for (const antwort of offene) antwort.write(": puls\n\n");
  }, pulsMs);
  puls.unref();

  return {
    anzahl: () => offene.size,
    // Hängt eine Antwort an. false, wenn schon zu viele offen sind.
    verbinden(anfrage, antwort) {
      if (offene.size >= maxVerbindungen) return false;
      antwort.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      antwort.write("retry: 3000\n\n");
      offene.add(antwort);
      const weg = () => offene.delete(antwort);
      anfrage.on("close", weg);
      antwort.on("error", weg);
      return true;
    },
    melde(tabellen) {
      for (const tabelle of new Set(tabellen)) {
        const zeile = `data: ${JSON.stringify({ tabelle })}\n\n`;
        for (const antwort of offene) antwort.write(zeile);
      }
    },
    schliessen() {
      clearInterval(puls);
      for (const antwort of offene) antwort.end();
      offene.clear();
    },
  };
}
