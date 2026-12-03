// Browser side of push notifications: feature detection and (un)subscribing this device.

export type PushSupport =
  | { ok: true }
  | {
      ok: false;
      reason: 'unsupported' | 'insecure' | 'no-service-worker' | 'denied' | 'ios-not-installed';
    };

function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent);
}

function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return { ok: false, reason: 'insecure' };
  // iPhone only allows push for apps added to the Home Screen.
  if (isIos() && !isStandalone()) return { ok: false, reason: 'ios-not-installed' };
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return { ok: false, reason: 'unsupported' };
  }
  if (Notification.permission === 'denied') return { ok: false, reason: 'denied' };
  return { ok: true };
}

/** VAPID keys are URL-safe base64; PushManager wants raw bytes. */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js');
}

/** This device's current subscription, if any. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Asks permission (must follow a tap) and subscribes. Returns the JSON to send the server. */
export async function subscribeThisDevice(publicKey: string): Promise<PushSubscriptionJSON> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted')
    throw new Error(
      'Notifications weren’t allowed. You can change this in your browser’s site settings.',
    );
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
  return sub.toJSON();
}

export async function unsubscribeThisDevice(): Promise<string | null> {
  const sub = await currentSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  return endpoint;
}

/**
 * After signing in: if this device gets notifications, make sure they're now the signed-in
 * person's. The server stops sending anyone else's alerts to it; if it wasn't subscribed to this
 * person's alerts, drop the browser subscription so Settings shows notifications as off.
 * Best effort: never blocks signing in.
 */
export async function claimThisDevice(claim: (endpoint: string) => Promise<{ mine: boolean }>) {
  try {
    const sub = await currentSubscription();
    if (!sub) return;
    const { mine } = await claim(sub.endpoint);
    if (!mine) await sub.unsubscribe();
  } catch {
    // Notifications are optional; signing in still works.
  }
}
