import { SERVER_BETRIEB } from '../supabaseClient';
import { aktuelleSitzung } from '../sitzung';

/** Schlüssel des Supabase-Betriebs. Der eigene Server hat eigene Schlüssel und nennt seinen bei der Anmeldung. */
export const VAPID_PUBLIC_KEY = 'BMSuFj2r-yNAEVrrB4lBRVMVu6Kd8ymeEWdGp1EUP4nghK2Q5V5EMwk9rwV71bElRSw1H35zg6GMOt2ziK7wjcs';

function pushSchluessel(): string | null {
  return SERVER_BETRIEB ? (aktuelleSitzung()?.pushSchluessel ?? null) : VAPID_PUBLIC_KEY;
}

function urlBase64ToUint8Array(b64: string): ArrayBuffer {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return new Uint8Array([...raw].map(c => c.charCodeAt(0))).buffer as ArrayBuffer;
}

export function isPushSupported(): boolean {
  // Ohne Schlüssel (Push auf dem eigenen Server nicht eingerichtet) gibt es keine Glocke
  return typeof window !== 'undefined' &&
    pushSchluessel() !== null &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;
}

export async function getCurrentSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function subscribeToPush(): Promise<PushSubscriptionJSON | null> {
  if (!isPushSupported()) return null;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return null;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(pushSchluessel()!),
  });
  return sub.toJSON();
}

export async function unsubscribeFromPush(): Promise<string | null> {
  const sub = await getCurrentSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  return endpoint;
}
