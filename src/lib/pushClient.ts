import type { StoredPushSubscription } from '../types/app';
import {
  buildSubscriptionId,
  detectBrowserPushCapabilities,
  formatPushSubscriptionError,
  urlBase64ToUint8Array,
} from '../utils/pushNotifications';
import {
  fetchPushPublicKey,
  registerPushSubscriptionApi,
  unregisterPushSubscriptionApi,
} from './apiClient';
import { deletePushSubscription, savePushSubscription } from './firestoreStore';

const SW_ACTIVATION_TIMEOUT_MS = 15000;
const PUSH_SUBSCRIBE_TIMEOUT_MS = 15000;

let cachedSwRegistration: ServiceWorkerRegistration | null = null;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isRegistrationLive(
  reg: ServiceWorkerRegistration | null | undefined
): reg is ServiceWorkerRegistration {
  return Boolean(reg && (reg.active || reg.installing || reg.waiting));
}

export async function waitForServiceWorkerActive(
  registration: ServiceWorkerRegistration,
  timeoutMs = SW_ACTIVATION_TIMEOUT_MS
): Promise<ServiceWorkerRegistration> {
  if (registration.active?.state === 'activated' || registration.active) {
    return registration;
  }

  const worker = registration.installing || registration.waiting;
  if (!worker) {
    return await withTimeout(navigator.serviceWorker.ready, timeoutMs, 'Service worker activation');
  }

  return await withTimeout(
    new Promise<ServiceWorkerRegistration>((resolve, reject) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        worker.removeEventListener('statechange', onStateChange);
        resolve(registration);
      };
      const fail = (reason: string) => {
        if (settled) return;
        settled = true;
        worker.removeEventListener('statechange', onStateChange);
        reject(new Error(reason));
      };
      const onStateChange = () => {
        if (worker.state === 'activated' || registration.active) {
          finish();
        } else if (worker.state === 'redundant') {
          fail('Service worker became redundant before activating.');
        }
      };

      worker.addEventListener('statechange', onStateChange);
      if (worker.state === 'activated' || registration.active) {
        finish();
        return;
      }
      if (worker.state === 'redundant') {
        fail('Service worker became redundant before activating.');
        return;
      }
      // Also race against navigator.serviceWorker.ready in case another worker takes control first.
      navigator.serviceWorker.ready.then(
        (readyReg) => {
          if (!settled) {
            settled = true;
            worker.removeEventListener('statechange', onStateChange);
            resolve(readyReg);
          }
        },
        () => {}
      );
    }),
    timeoutMs,
    'Service worker activation'
  );
}

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (isRegistrationLive(cachedSwRegistration)) return cachedSwRegistration;
  cachedSwRegistration = null;
  try {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (isRegistrationLive(existing)) {
      cachedSwRegistration = existing;
      return existing;
    }
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    cachedSwRegistration = registration;
    return registration;
  } catch {
    return null;
  }
}

export async function getActiveBrowserPushSubscription(): Promise<PushSubscription | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = isRegistrationLive(cachedSwRegistration)
      ? cachedSwRegistration
      : await navigator.serviceWorker.getRegistration('/');
    if (!reg?.pushManager) return null;
    cachedSwRegistration = reg;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export interface EnablePushResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  subscription?: StoredPushSubscription;
  error?: string;
}

function keysEqual(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const view = new Uint8Array(a);
  if (view.length !== b.length) return false;
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

export async function enableBrowserPushNotifications(
  userId: string,
  accessToken: string
): Promise<EnablePushResult> {
  const caps = detectBrowserPushCapabilities();
  if (caps.requiresIOSInstall) {
    return {
      ok: false,
      permission: caps.permission,
      error:
        'On iPhone/iPad, tap Share → Add to Home Screen first, then open the installed app to enable notifications.',
    };
  }
  if (!caps.supported) {
    return {
      ok: false,
      permission: 'unsupported',
      error: 'This browser does not support Web Push notifications.',
    };
  }

  let permission: NotificationPermission = window.Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = window.Notification.permission;
    }
  }
  if (permission !== 'granted') {
    const iframeNote = caps.isInIframe
      ? 'Browser notifications are blocked inside an embedded preview frame. Open this app in its own browser tab to enable OS push notifications.'
      : 'Notifications are blocked in your browser settings. Allow notifications for this site in your browser address bar, then click Re-check Permission.';
    return {
      ok: false,
      permission,
      error:
        permission === 'denied'
          ? iframeNote
          : 'Notification permission was dismissed. Click Enable Notifications to allow alerts.',
    };
  }

  const keyInfo = await fetchPushPublicKey(accessToken);
  if (!keyInfo.configured || !keyInfo.publicKey) {
    return {
      ok: false,
      permission,
      error:
        keyInfo.message ||
        'Notification permission granted! Server Web Push VAPID keys are not set yet, so foreground browser notifications & sounds work now and background push will activate once VAPID keys are configured.',
    };
  }

  let registration: ServiceWorkerRegistration;
  try {
    cachedSwRegistration = null;
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    registration = await waitForServiceWorkerActive(reg, SW_ACTIVATION_TIMEOUT_MS);
    cachedSwRegistration = registration;
  } catch (err) {
    return {
      ok: false,
      permission,
      error: formatPushSubscriptionError(err, 'sw'),
    };
  }

  if (!registration.pushManager) {
    return {
      ok: false,
      permission,
      error: 'Push messaging is unavailable in this browser context.',
    };
  }

  let browserSub: PushSubscription;
  try {
    const appServerKey = urlBase64ToUint8Array(keyInfo.publicKey);
    const existingSub = await registration.pushManager.getSubscription();
    if (existingSub && !keysEqual(existingSub.options?.applicationServerKey, appServerKey)) {
      await existingSub.unsubscribe().catch(() => {});
    }

    const currentSub = await registration.pushManager.getSubscription();
    if (currentSub) {
      browserSub = currentSub;
    } else {
      try {
        browserSub = await withTimeout(
          registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey,
          }),
          PUSH_SUBSCRIBE_TIMEOUT_MS,
          'Push subscription'
        );
      } catch (firstErr) {
        const staleSub = await registration.pushManager.getSubscription().catch(() => null);
        if (staleSub) {
          await staleSub.unsubscribe().catch(() => {});
          browserSub = await withTimeout(
            registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: appServerKey,
            }),
            PUSH_SUBSCRIBE_TIMEOUT_MS,
            'Push subscription'
          );
        } else {
          throw firstErr;
        }
      }
    }
  } catch (err) {
    return {
      ok: false,
      permission,
      error: formatPushSubscriptionError(err, 'subscribe'),
    };
  }

  const json = browserSub.toJSON();
  const endpoint = json.endpoint || '';
  const p256dh = json.keys?.p256dh || '';
  const auth = json.keys?.auth || '';
  if (!endpoint || !p256dh || !auth) {
    return {
      ok: false,
      permission,
      error: 'Browser returned an incomplete push subscription.',
    };
  }

  const platform = caps.isIOS ? 'ios-pwa' : /android/i.test(navigator.userAgent) ? 'android-web' : 'desktop-web';
  const stored: StoredPushSubscription = {
    subscriptionId: buildSubscriptionId(userId, endpoint),
    userId,
    endpoint,
    keys: { p256dh, auth },
    platform,
    active: true,
  };

  await registerPushSubscriptionApi(accessToken, {
    endpoint,
    keys: { p256dh, auth },
    platform,
  });
  await savePushSubscription(stored);

  return {
    ok: true,
    permission,
    subscription: stored,
  };
}

export async function showForegroundBrowserNotification(params: {
  title: string;
  body: string;
  tag?: string;
  url?: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (window.Notification.permission !== 'granted') return false;
  try {
    if ('serviceWorker' in navigator) {
      const reg = isRegistrationLive(cachedSwRegistration)
        ? cachedSwRegistration
        : await navigator.serviceWorker.getRegistration('/');
      if (reg && reg.active && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, {
          body: params.body,
          icon: '/pwa-192x192.png',
          badge: '/badge-72x72.png',
          tag: params.tag || 'inbox2wa-alert',
          data: { url: params.url || '/' },
        });
        return true;
      }
    }
    const notif = new Notification(params.title, {
      body: params.body,
      icon: '/pwa-192x192.png',
      tag: params.tag || 'inbox2wa-alert',
    });
    notif.onclick = () => {
      window.focus();
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function disableBrowserPushNotifications(
  userId: string,
  accessToken: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const existing = await getActiveBrowserPushSubscription();
    if (existing) {
      const endpoint = existing.endpoint;
      await unregisterPushSubscriptionApi(accessToken, endpoint).catch(() => {});
      await deletePushSubscription(buildSubscriptionId(userId, endpoint)).catch(() => {});
      await existing.unsubscribe().catch(() => {});
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to disable push notifications.',
    };
  }
}
