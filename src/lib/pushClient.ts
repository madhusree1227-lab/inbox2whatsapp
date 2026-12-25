import type { StoredPushSubscription } from '../types/app';
import {
  buildSubscriptionId,
  detectBrowserPushCapabilities,
  urlBase64ToUint8Array,
} from '../utils/pushNotifications';
import {
  fetchPushPublicKey,
  registerPushSubscriptionApi,
  unregisterPushSubscriptionApi,
} from './apiClient';
import { deletePushSubscription, savePushSubscription } from './firestoreStore';

let cachedSwRegistration: ServiceWorkerRegistration | null = null;

export async function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (cachedSwRegistration) return cachedSwRegistration;
  try {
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
    const reg = cachedSwRegistration || (await navigator.serviceWorker.getRegistration('/'));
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

  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      error:
        permission === 'denied'
          ? 'Notifications are blocked in your browser settings. Allow notifications for this site in your browser address bar, then try again.'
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
        'Server Web Push VAPID keys are not configured yet. Permission is granted, and background push will activate once VAPID keys are set.',
    };
  }

  const registration = await registerNotificationServiceWorker();
  if (!registration?.pushManager) {
    return {
      ok: false,
      permission,
      error: 'Service worker could not be registered for push notifications.',
    };
  }

  const readyReg = await navigator.serviceWorker.ready;
  let browserSub = await readyReg.pushManager.getSubscription();
  if (!browserSub) {
    browserSub = await readyReg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyInfo.publicKey),
    });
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
