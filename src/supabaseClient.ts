import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { erstelleServerClient, type ServerClient } from './serverClient';

/**
 * Zwei Betriebsarten, beim Bauen gewählt:
 * - Supabase (wie bisher): VITE_SUPABASE_URL und VITE_SUPABASE_ANON_KEY gesetzt.
 * - Eigener Server: VITE_BACKEND=server. Die App spricht dann mit der API
 *   unter derselben Adresse (server/), mit Anmeldung je Person.
 *
 * In beiden Fällen heißt der Client "supabase" und hat für die App dieselbe
 * Schnittstelle; storage.ts merkt den Unterschied nicht.
 */
export const SERVER_BETRIEB = import.meta.env.VITE_BACKEND === 'server';

/** Nur im Betrieb mit eigenem Server: Anmeldung, Abmeldung, Passwort */
export const serverClient: ServerClient | null = SERVER_BETRIEB ? erstelleServerClient() : null;

function erstelleSupabase(): SupabaseClient {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !key) {
    throw new Error(
      'Supabase ist nicht konfiguriert. ' +
      'Bitte VITE_SUPABASE_URL und VITE_SUPABASE_ANON_KEY als ' +
      'Umgebungsvariablen setzen (siehe .env.example).',
    );
  }
  return createClient(url, key);
}

export const supabase: SupabaseClient = serverClient
  ? (serverClient as unknown as SupabaseClient)
  : erstelleSupabase();
