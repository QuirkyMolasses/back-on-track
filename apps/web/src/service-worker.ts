/// <reference lib="webworker" />
import { externalInventoryUrl } from '../../../packages/domain/src/inventory-address';
const worker = self as unknown as ServiceWorkerGlobalScope;
interface PushPayload {
  version: 1;
  eventId: string;
  title: string;
  body: string;
  url: string;
  tag: string;
  documentSourceId?: string;
}
export function safePushPayload(
  raw: unknown,
  origin: string,
): PushPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (
    p.version !== 1 ||
    typeof p.eventId !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(p.eventId) ||
    typeof p.title !== 'string' ||
    p.title.length > 150 ||
    typeof p.body !== 'string' ||
    p.body.length > 500 ||
    typeof p.url !== 'string'
  )
    return null;
  try {
    const u = new URL(p.url, origin);
    if (u.username || u.password) return null;
    if (
      u.origin !== origin &&
      !(
        externalInventoryUrl(u.href) === u.href &&
        p.documentSourceId === 'web:' + u.href
      ) &&
      !/^https:\/\/ilias\.studium\.kit\.edu\/(?:goto\.php\/[a-z]+\/\d+)?$/.test(
        u.href,
      )
    )
      return null;
    return {
      version: 1,
      eventId: p.eventId,
      title: p.title,
      body: p.body,
      url: u.href,
      ...(typeof p.documentSourceId === 'string'
        ? { documentSourceId: p.documentSourceId }
        : {}),
      tag: `bot:${p.eventId}`,
    };
  } catch {
    return null;
  }
}
async function remember(id: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('back-on-track-push', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('seen');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('seen', 'readwrite');
      const store = transaction.objectStore('seen');
      const get = store.get(id);
      let fresh = false;
      get.onsuccess = () => {
        if (get.result === undefined) {
          store.put(Date.now(), id);
          fresh = true;
        }
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (c) {
            if (Number(c.value) < Date.now() - 30 * 86400000) c.delete();
            c.continue();
          }
        };
      };
      transaction.oncomplete = () => {
        db.close();
        resolve(fresh);
      };
      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
    };
  });
}
worker.addEventListener('install', () => {
  void worker.skipWaiting();
});
worker.addEventListener('activate', (event) => {
  event.waitUntil(worker.clients.claim());
});
// No fetch interception or HTML caching: auth fragments, API requests and deployments remain untouched.
worker.addEventListener('fetch', () => {});
worker.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let raw: unknown;
      try {
        raw = event.data?.json();
      } catch {
        return;
      }
      const payload = safePushPayload(raw, worker.location.origin);
      if (!payload) return;
      let fresh = true;
      try {
        fresh = await remember(payload.eventId);
      } catch {
        /* OS notification tags still suppress concurrent duplicates if storage is unavailable. */
      }
      if (fresh)
        await worker.registration.showNotification(payload.title, {
          body: payload.body,
          tag: payload.tag,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          data: {
            url: payload.url,
            eventId: payload.eventId,
            ...(payload.documentSourceId
              ? { documentSourceId: payload.documentSourceId }
              : {}),
          },
        });
    })(),
  );
});
worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const raw = event.notification.data as
        { url?: unknown; documentSourceId?: unknown } | undefined;
      if (typeof raw?.url !== 'string') return;
      const safe = safePushPayload(
        {
          version: 1,
          eventId: '00000000-0000-4000-8000-000000000000',
          title: '',
          body: '',
          url: raw.url,
          documentSourceId: raw.documentSourceId,
        },
        worker.location.origin,
      );
      if (!safe) return;
      // Reuse an open app tab for app links instead of opening another.
      const target = new URL(safe.url, worker.location.origin);
      if (target.origin === worker.location.origin) {
        const [open] = await worker.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        if (open) {
          // The page goes there itself (main.tsx): navigating would reload it.
          open.postMessage({ openHash: target.hash });
          await open.focus().catch(() => null);
          return;
        }
      }
      await worker.clients.openWindow(safe.url);
    })(),
  );
});
