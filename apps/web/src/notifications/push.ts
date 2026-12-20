import { pushSubscriptionSchema, type PushSubscriptionInput } from '@setubandh/shared';
import { deletePushSubscription, savePushSubscription } from '../api/notifications';

/**
 * Browser push on this device (M1-29, FR-NOT-02). The permission prompt only ever follows a
 * click on "Turn on"; nothing asks on page load.
 */
export type PushState =
  /** This browser has no service workers or Push API (or the page is not on https). */
  | 'unsupported'
  /** The server has no VAPID keys. */
  | 'unavailable'
  /** The person blocked notifications for this site in the browser. */
  | 'blocked'
  | 'off'
  | 'on';

export const SERVICE_WORKER_URL = '/sw.js';

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_URL);
  return existing ?? navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: '/' });
}

export async function pushState(publicKey: string | null): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (!publicKey) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_URL);
  const subscription = await reg?.pushManager.getSubscription();
  return subscription && Notification.permission === 'granted' ? 'on' : 'off';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Asks for permission (after a click), subscribes this browser and saves it on the server. */
export async function turnOnPush(publicKey: string): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') return 'blocked';
  if (permission !== 'granted') return 'off';
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const current = await reg.pushManager.getSubscription();
  const subscription =
    current ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    }));
  const body: PushSubscriptionInput = pushSubscriptionSchema.parse(subscription.toJSON());
  await savePushSubscription(body);
  return 'on';
}

export async function turnOffPush(): Promise<PushState> {
  const reg = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_URL);
  const subscription = await reg?.pushManager.getSubscription();
  if (subscription) {
    await deletePushSubscription(subscription.endpoint).catch(() => undefined);
    await subscription.unsubscribe();
  }
  return 'off';
}

/** The three actions the settings page uses, as one object so tests can replace them. */
export const pushDevice = { state: pushState, turnOn: turnOnPush, turnOff: turnOffPush };
