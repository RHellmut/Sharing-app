/**
 * Anbindung an den eigenen Server (server/), als Ersatz für den Supabase-Client.
 *
 * Der Client spricht dieselbe Sprache wie supabase-js, soweit die App sie
 * nutzt: from(tabelle).select/insert/update/upsert/delete mit eq/in/order/
 * single, storage.from(bucket).upload/download/remove/createSignedUrl und
 * channel(...).on(...).subscribe(). So bleibt storage.ts für beide
 * Betriebsarten gleich, samt dem Muster aus Snapshot, Rollback und setOpError.
 *
 * Fehler kommen wie bei Supabase als { data: null, error } zurück:
 * - Server lehnt ab (Regel der Tabelle, doppelter Schlüssel): error.code ist
 *   ein SQLSTATE mit 5 Zeichen. Daran erkennt der Ausgang (outbox.ts), dass
 *   erneutes Senden nicht hilft.
 * - Netzfehler, Server nicht erreichbar, nicht angemeldet: error.code ist
 *   leer. Eine neue Ausgabe bleibt dann auf dem Gerät und wird später gesendet.
 *
 * Diese Datei nutzt nichts von Vite und kein DOM außer fetch und
 * EventSource, damit die Tests in server/ sie direkt laden können.
 */

/**
 * Fehler einer Anfrage. Ein echter Error wie bei supabase-js: storage.ts
 * wirft ihn an manchen Stellen weiter und liest dann `err.message`.
 */
export class ServerFehler extends Error {
  code: string;
  /** HTTP-Status, nur wenn der Server die Anfrage selbst abgelehnt hat (4xx außer 401) */
  status?: number;

  constructor(message: string, code = '', status?: number) {
    super(message);
    this.name = 'ServerFehler';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export interface ServerErgebnis<T> {
  data: T | null;
  error: ServerFehler | null;
}

export interface Konto {
  name: string;
  person: 'person1' | 'person2';
}

export interface Sitzung {
  konto: Konto;
  /** Öffentlicher Schlüssel für Web Push; null, wenn Push auf dem Server aus ist */
  pushSchluessel: string | null;
}

/** Zustand beim Start: angemeldet, nicht angemeldet oder Server nicht erreichbar */
export type SitzungsAuskunft =
  | { art: 'angemeldet'; sitzung: Sitzung }
  | { art: 'abgemeldet' }
  | { art: 'unerreichbar' };

interface EreignisQuelle {
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: string }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  readyState: number;
  close(): void;
}

export interface ServerClientOptionen {
  /** Adresse des Servers; leer = dieselbe Adresse wie die App */
  basis?: string;
  holen?: typeof fetch;
  /** Nur für Tests: eigene Quelle für den Live-Abgleich */
  ereignisQuelle?: (adresse: string) => EreignisQuelle;
}

type Zeile = Record<string, unknown>;
type Filter = ['eq' | 'in', string, unknown];
type Aktion = 'select' | 'insert' | 'update' | 'upsert' | 'delete';
type Rueckruf = () => void;

const NICHT_ERREICHBAR = 'Der Server ist nicht erreichbar.';

export function erstelleServerClient(optionen: ServerClientOptionen = {}) {
  const basis = (optionen.basis ?? '').replace(/\/+$/, '');
  const holen: typeof fetch = optionen.holen ?? ((...args) => fetch(...args));
  const beiAbmeldung = new Set<Rueckruf>();
  const beiAnmeldung = new Set<Rueckruf>();

  /** Ein Aufruf des Servers. Wirft nie: Netzfehler kommen als status 0 zurück. */
  async function ruf(pfad: string, init: RequestInit = {}): Promise<{ status: number; antwort: Response | null; grund?: string }> {
    try {
      const antwort = await holen(basis + pfad, { credentials: 'same-origin', ...init });
      if (antwort.status === 401 && pfad !== '/api/anmelden') {
        for (const r of [...beiAbmeldung]) r();
      }
      return { status: antwort.status, antwort };
    } catch (err: unknown) {
      const e = err as { name?: string; message?: string } | null;
      return { status: 0, antwort: null, grund: `${e?.name ?? 'FetchError'}: ${e?.message ?? NICHT_ERREICHBAR}` };
    }
  }

  async function fehlerAus(antwort: Response | null, status: number, grund?: string): Promise<ServerFehler> {
    if (!antwort) return new ServerFehler(grund ?? NICHT_ERREICHBAR);
    let meldung = `Der Server antwortet mit ${status}.`;
    let code = '';
    try {
      const koerper = await antwort.json() as { fehler?: { message?: string; code?: string } };
      if (koerper.fehler?.message) meldung = koerper.fehler.message;
      if (koerper.fehler?.code) code = koerper.fehler.code;
    } catch { /* keine JSON-Antwort: die allgemeine Meldung reicht */ }
    // 401 und 5xx ohne Status: Für die App ist das "später noch einmal", keine Ablehnung
    const abgelehnt = status >= 400 && status < 500 && status !== 401;
    return abgelehnt ? new ServerFehler(meldung, code, status) : new ServerFehler(meldung);
  }

  const json = (koerper: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(koerper),
  });

  /* ── Tabellen ─────────────────────────────────────────────────────────── */

  class Abfrage implements PromiseLike<ServerErgebnis<any>> {
    tabelle: string;
    aktion: Aktion | null = null;
    werte: Zeile | Zeile[] | undefined;
    spalten: string | undefined;
    filter: Filter[] = [];
    sortierung: { spalte: string; aufsteigend: boolean } | undefined;
    einzeln = false;

    constructor(tabelle: string) {
      this.tabelle = tabelle;
    }

    /** Als erster Aufruf: lesen. Nach insert/update/delete: geänderte Zeilen zurückgeben. */
    select(spalten = '*'): this {
      if (!this.aktion) this.aktion = 'select';
      this.spalten = spalten;
      return this;
    }
    insert(werte: Zeile | Zeile[]): this { this.aktion = 'insert'; this.werte = werte; return this; }
    update(werte: Zeile): this { this.aktion = 'update'; this.werte = werte; return this; }
    upsert(werte: Zeile | Zeile[]): this { this.aktion = 'upsert'; this.werte = werte; return this; }
    delete(): this { this.aktion = 'delete'; return this; }
    eq(spalte: string, wert: unknown): this { this.filter.push(['eq', spalte, wert]); return this; }
    in(spalte: string, werte: unknown[]): this { this.filter.push(['in', spalte, werte]); return this; }
    order(spalte: string, opt: { ascending?: boolean } = {}): this {
      this.sortierung = { spalte, aufsteigend: opt.ascending !== false };
      return this;
    }
    single(): this { this.einzeln = true; return this; }

    async ausfuehren(): Promise<ServerErgebnis<any>> {
      const { status, antwort, grund } = await ruf('/api/db', json({
        tabelle: this.tabelle,
        aktion: this.aktion ?? 'select',
        werte: this.werte,
        spalten: this.spalten,
        filter: this.filter,
        sortierung: this.sortierung,
      }));
      if (!antwort || status !== 200) return { data: null, error: await fehlerAus(antwort, status, grund) };
      let daten: Zeile[] | null;
      try {
        daten = (await antwort.json() as { daten: Zeile[] | null }).daten;
      } catch {
        return { data: null, error: new ServerFehler('Die Antwort des Servers ist unvollständig.') };
      }
      if (!this.einzeln) return { data: daten, error: null };
      if (!daten || daten.length !== 1) {
        // wie PostgREST bei .single(): genau eine Zeile erwartet
        return { data: null, error: new ServerFehler('Genau eine Zeile erwartet.', 'PGRST116', 406) };
      }
      return { data: daten[0], error: null };
    }

    then<A = ServerErgebnis<any>, B = never>(
      erfuellt?: ((wert: ServerErgebnis<any>) => A | PromiseLike<A>) | null,
      abgelehnt?: ((grund: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
      return this.ausfuehren().then(erfuellt, abgelehnt);
    }
  }

  /* ── Dateien ──────────────────────────────────────────────────────────── */

  const dateiPfad = (bereich: string, pfad: string) =>
    `/api/dateien/${bereich}/${pfad.split('/').map(encodeURIComponent).join('/')}`;

  function ablage(bereich: string) {
    return {
      async upload(pfad: string, inhalt: Blob, opt: { contentType?: string } = {}): Promise<ServerErgebnis<{ path: string }>> {
        const typ = opt.contentType || inhalt.type || 'application/octet-stream';
        const { status, antwort, grund } = await ruf(dateiPfad(bereich, pfad), {
          method: 'PUT', headers: { 'Content-Type': typ }, body: inhalt,
        });
        if (!antwort || status !== 201) return { data: null, error: await fehlerAus(antwort, status, grund) };
        return { data: { path: pfad }, error: null };
      },
      async download(pfad: string): Promise<ServerErgebnis<Blob>> {
        const { status, antwort, grund } = await ruf(dateiPfad(bereich, pfad));
        if (!antwort || status !== 200) return { data: null, error: await fehlerAus(antwort, status, grund) };
        try {
          return { data: await antwort.blob(), error: null };
        } catch (err: unknown) {
          return { data: null, error: new ServerFehler(err instanceof Error ? err.message : String(err)) };
        }
      },
      async remove(pfade: string[]): Promise<ServerErgebnis<{ name: string }[]>> {
        const { status, antwort, grund } = await ruf(`/api/dateien/${bereich}/entfernen`, json({ pfade }));
        if (!antwort || status !== 200) return { data: null, error: await fehlerAus(antwort, status, grund) };
        return { data: pfade.map(name => ({ name })), error: null };
      },
      /** Der eigene Server kennt keine Links ohne Anmeldung: die Adresse gilt nur im angemeldeten Browser. */
      async createSignedUrl(pfad: string, _sekunden: number): Promise<ServerErgebnis<{ signedUrl: string }>> {
        return { data: { signedUrl: basis + dateiPfad(bereich, pfad) }, error: null };
      },
    };
  }

  /* ── Live-Abgleich ────────────────────────────────────────────────────── */

  const kanaele = new Set<Kanal>();
  let quelle: EreignisQuelle | null = null;
  let warSchonOffen = false;
  let neuerVersuch: ReturnType<typeof setTimeout> | null = null;

  const alleRueckrufe = () => { for (const k of kanaele) k.alle(); };

  function verbinden() {
    if (neuerVersuch) { clearTimeout(neuerVersuch); neuerVersuch = null; }
    quelle?.close();
    quelle = null;
    if (!kanaele.size) return;
    const fabrik = optionen.ereignisQuelle
      ?? ((adresse: string) => new EventSource(adresse) as unknown as EreignisQuelle);
    const q = fabrik(basis + '/api/ereignisse');
    quelle = q;
    q.onopen = () => {
      // Nach einer Unterbrechung können Änderungen fehlen: alles neu laden
      if (warSchonOffen) alleRueckrufe();
      warSchonOffen = true;
    };
    q.onmessage = e => {
      try {
        const { tabelle } = JSON.parse(e.data) as { tabelle?: string };
        if (tabelle) for (const k of kanaele) k.melde(tabelle);
      } catch { /* unlesbare Zeile: ignorieren */ }
    };
    q.onerror = () => {
      // Bei kurzen Aussetzern verbindet sich der Browser selbst neu. Hat er
      // aufgegeben (z.B. Antwort 401 oder 503), versuchen wir es später wieder.
      if (q.readyState === 2 && quelle === q && !neuerVersuch) {
        neuerVersuch = setTimeout(() => { neuerVersuch = null; verbinden(); }, 15_000);
      }
    };
  }

  class Kanal {
    rueckrufe = new Map<string, Rueckruf[]>();
    on(_art: string, opt: { table: string }, rueckruf: Rueckruf): this {
      this.rueckrufe.set(opt.table, [...(this.rueckrufe.get(opt.table) ?? []), rueckruf]);
      return this;
    }
    subscribe(): this {
      kanaele.add(this);
      verbinden();
      return this;
    }
    melde(tabelle: string) { for (const r of this.rueckrufe.get(tabelle) ?? []) r(); }
    alle() { for (const liste of this.rueckrufe.values()) for (const r of liste) r(); }
  }

  /* ── Anmeldung ────────────────────────────────────────────────────────── */

  return {
    from: (tabelle: string) => new Abfrage(tabelle),
    storage: { from: ablage },
    channel: (_name: string) => new Kanal(),
    async removeChannel(kanal: unknown): Promise<void> {
      kanaele.delete(kanal as Kanal);
      if (!kanaele.size) verbinden(); // schließt die Verbindung
    },

    /** Wird gerufen, sobald der Server eine Anfrage mit "nicht angemeldet" beantwortet */
    beiAbmeldung(rueckruf: Rueckruf): () => void {
      beiAbmeldung.add(rueckruf);
      return () => { beiAbmeldung.delete(rueckruf); };
    },
    /** Wird nach einer erfolgreichen Anmeldung gerufen */
    beiAnmeldung(rueckruf: Rueckruf): () => void {
      beiAnmeldung.add(rueckruf);
      return () => { beiAnmeldung.delete(rueckruf); };
    },

    /** Mit Frist: Eine hängende Verbindung zählt nach `fristMs` als "nicht erreichbar". */
    async sitzung(fristMs = 15_000): Promise<SitzungsAuskunft> {
      const abbruch = new AbortController();
      const frist = setTimeout(() => abbruch.abort(), fristMs);
      try {
        const { status, antwort } = await ruf('/api/sitzung', { signal: abbruch.signal });
        if (status === 401) return { art: 'abgemeldet' };
        if (!antwort || status !== 200) return { art: 'unerreichbar' };
        const koerper = await antwort.json() as { konto: Konto; push?: { schluessel?: string | null } };
        return { art: 'angemeldet', sitzung: { konto: koerper.konto, pushSchluessel: koerper.push?.schluessel ?? null } };
      } catch {
        return { art: 'unerreichbar' };
      } finally {
        clearTimeout(frist);
      }
    },

    async anmelden(name: string, passwort: string): Promise<{ konto: Konto | null; fehler?: string; warte?: number }> {
      const { status, antwort, grund } = await ruf('/api/anmelden', json({ name, passwort }));
      if (!antwort) return { konto: null, fehler: `Keine Verbindung zum Server. (${grund ?? ''})` };
      if (status !== 200) {
        const koerper = await antwort.json().catch(() => ({})) as { fehler?: { message?: string; warte?: number } };
        return { konto: null, fehler: koerper.fehler?.message ?? `Der Server antwortet mit ${status}.`, warte: koerper.fehler?.warte };
      }
      const { konto } = await antwort.json() as { konto: Konto };
      // Live-Abgleich neu aufbauen und alles frisch laden
      warSchonOffen = false;
      verbinden();
      alleRueckrufe();
      for (const r of [...beiAnmeldung]) r();
      return { konto };
    },

    async abmelden(): Promise<boolean> {
      const { status } = await ruf('/api/abmelden', { method: 'POST' });
      return status === 204;
    },

    /**
     * abo: Adresse des Push-Abos dieses Geräts (oder null). Der Server löscht
     * die Abos der anderen Geräte des Kontos, die damit abgemeldet sind.
     */
    async passwortAendern(alt: string, neu: string, abo: string | null = null): Promise<{ ok: boolean; fehler?: string }> {
      const { status, antwort, grund } = await ruf('/api/konto/passwort', json({ alt, neu, abo }));
      if (status === 200) return { ok: true };
      const f = await fehlerAus(antwort, status, grund);
      return { ok: false, fehler: f.message };
    },
  };
}

export type ServerClient = ReturnType<typeof erstelleServerClient>;
