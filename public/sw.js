'use strict';

// inBox2Whatsapp Service Worker for Web Push notifications and PWA installability.
// Handles push events when the app is in the background or closed, and opens the
// corresponding email when the user clicks a notification.

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Minimal safe pass-through fetch handler for PWA installability.
// Never intercepts API routes, OAuth endpoints, or Firestore traffic.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(
    fetch(req).catch(() => new Response('', { status: 503, statusText: 'Offline' }))
  );
});

function safeSameOriginPath(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/')) return '/';
  if (rawUrl.startsWith('//')) return '/';
  return rawUrl;
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { body: event.data.text() };
    }
  }

  const priority = String(payload.priority || 'IMPORTANT').toUpperCase();
  const title = typeof payload.title === 'string' && payload.title.trim()
    ? payload.title.trim()
    : priority === 'CRITICAL'
      ? 'Critical Email Alert'
      : 'New Email Alert';

  const sender = typeof payload.sender === 'string' ? payload.sender.trim() : '';
  const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  const preview = typeof payload.preview === 'string' ? payload.preview.trim() : '';
  const body = typeof payload.body === 'string' && payload.body.trim()
    ? payload.body.trim()
    : [sender, subject, preview].filter(Boolean).join(' — ') || 'Open inBox2Whatsapp to view this message.';

  const emailId = typeof payload.emailId === 'string' ? payload.emailId : '';
  const gmailMessageId = typeof payload.gmailMessageId === 'string' ? payload.gmailMessageId : '';
  const receivedAt = typeof payload.receivedAt === 'string' ? payload.receivedAt : new Date().toISOString();
  const parsedTime = new Date(receivedAt).getTime();
  const targetUrl = safeSameOriginPath(
    typeof payload.url === 'string'
      ? payload.url
      : emailId
        ? `/?openEmail=${encodeURIComponent(emailId)}`
        : '/'
  );

  const isCritical = priority === 'CRITICAL';
  const tag = typeof payload.tag === 'string' && payload.tag
    ? payload.tag
    : gmailMessageId
      ? `email-${gmailMessageId}`
      : `alert-${Date.now()}`;

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/badge-72x72.png',
    tag,
    renotify: isCritical,
    requireInteraction: isCritical,
    vibrate: isCritical ? [220, 100, 220, 100, 320] : [120, 60, 120],
    timestamp: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
    data: {
      url: targetUrl,
      emailId,
      gmailMessageId,
      priority,
      sender,
      subject,
      preview,
      receivedAt,
    },
  };

  const notifyClients = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clientList) => {
      for (const client of clientList) {
        client.postMessage({
          type: 'INBOX2WA_PUSH_RECEIVED',
          payload: {
            title,
            body,
            priority,
            sender,
            subject,
            preview,
            emailId,
            gmailMessageId,
            receivedAt,
            url: targetUrl,
          },
        });
      }
    });

  event.waitUntil(Promise.all([self.registration.showNotification(title, options), notifyClients]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = safeSameOriginPath(data.url || '/');
  const emailId = typeof data.emailId === 'string' ? data.emailId : '';
  const gmailMessageId = typeof data.gmailMessageId === 'string' ? data.gmailMessageId : '';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.postMessage({
            type: 'INBOX2WA_OPEN_EMAIL',
            emailId,
            gmailMessageId,
          });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
