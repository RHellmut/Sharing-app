/**
 * Erkennt, dass ein neuerer Build online ist, obwohl beim Start (schlechtes Netz)
 * die gespeicherte Fassung geladen wurde. Ziel: Eine neue Version erscheint
 * immer beim (Neu-)Öffnen der App.
 *
 * - Direkt nach dem Start (noch keine Eingabe gemacht): automatisch neu laden.
 * - Später (App aus dem Hintergrund geholt, Nutzer ist schon dabei): onAvailable
 *   melden — die App zeigt dann einen Hinweis zum Neuladen.
 */
const CACHE = 'catriver-cost-v3';            // wie in public/sw.js
const AUTO_RELOAD_WINDOW_MS = 15_000;
const RELOADED_KEY = 'catriver_reloaded_for';


async function fetchLatestBuild(): Promise<string | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch('/version.json', { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) return null;
    const data = await res.json() as { build?: string };
    return data.build ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Neue Startseite in den Speicher legen, damit das Neuladen sie sicher bekommt */
async function primeShell(): Promise<void> {
  try {
    const res = await fetch('/', { cache: 'no-store' });
    if (res.ok && 'caches' in window) await (await caches.open(CACHE)).put('/', res);
  } catch { /* dann lädt der Service Worker selbst */ }
}

export function startUpdateCheck(onAvailable: (reload: () => void) => void): () => void {
  if (import.meta.env.DEV) return () => {};
  const startedAt = Date.now();
  let interacted = false;
  const markInteracted = () => { interacted = true; };
  window.addEventListener('pointerdown', markInteracted, { once: true });
  window.addEventListener('keydown', markInteracted, { once: true });

  const reload = async () => {
    await primeShell();
    window.location.reload();
  };

  const check = async () => {
    const latest = await fetchLatestBuild();
    if (!latest || latest === __BUILD_TIME__) return;
    const early = !interacted && Date.now() - startedAt < AUTO_RELOAD_WINDOW_MS;
    // Schutz vor einer Neulade-Schleife, falls der Server kurz noch den alten Build liefert
    let alreadyTried = false;
    try { alreadyTried = sessionStorage.getItem(RELOADED_KEY) === latest; } catch { /* egal */ }
    if (early && !alreadyTried) {
      try { sessionStorage.setItem(RELOADED_KEY, latest); } catch { /* egal */ }
      await reload();
    } else {
      onAvailable(() => { void reload(); });
    }
  };

  void check();
  const onVisible = () => { if (!document.hidden) void check(); };
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pointerdown', markInteracted);
    window.removeEventListener('keydown', markInteracted);
  };
}
