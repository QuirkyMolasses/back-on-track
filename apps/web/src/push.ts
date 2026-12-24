import { cloud } from './persistence';
import { z } from 'zod';
import { unbase64url } from '../../../packages/push/src/index';
import { inAndroidApp } from './native-app';
import { apiTransport, ApiResponseError } from './api-transport';
import { privateSessionFor, lockPrivateSession } from './private-session';
export { ApiResponseError };
export async function apiRequest(
  path: string,
  method = 'GET',
  body?: unknown,
  expectedAccount?: string,
): Promise<unknown> {
  if (!cloud) throw new Error('Supabase ist nicht konfiguriert.');
  const { data, error } = await cloud.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Bitte zuerst anmelden.');
  const account = data.session.user.id;
  if (expectedAccount && account !== expectedAccount)
    throw new Error(
      'Das Konto wurde gewechselt. Änderungen bleiben im ursprünglichen Konto gespeichert.',
    );
  const privateSession = privateSessionFor(account);
  if (
    !privateSession &&
    method !== 'GET' &&
    ![
      '/api/devices',
      '/api/integration/connections',
      '/api/reminders',
    ].includes(path)
  ) {
    const mode = z
      .object({
        accountId: z.string().uuid(),
        active: z.boolean(),
        requiresEncryption: z.boolean().default(false),
      })
      .parse(
        await apiTransport('/api/private-mode', 'GET', undefined, account),
      );
    if (mode.accountId !== account)
      throw new Error('The storage identity does not match this account.');
    if (mode.active || mode.requiresEncryption) {
      lockPrivateSession(account, true);
      throw new Error(
        'This account was encrypted on another device. Reload and unlock it before saving content.',
      );
    }
  }
  return privateSession
    ? privateSession(path, method, body)
    : apiTransport(path, method, body, account);
}
export function pushSupport() {
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return {
    available:
      isSecureContext &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window,
    needsHomeScreen: ios && !standalone,
  };
}
export async function enablePush(label: string) {
  const support = pushSupport();
  if (support.needsHomeScreen)
    throw new Error(
      'iPhone/iPad: In Safari „Teilen → Zum Home-Bildschirm“ wählen und die installierte App öffnen (iOS 16.4 oder neuer).',
    );
  if (inAndroidApp())
    throw new Error(
      'Die Android-App bekommt keine Push-Nachrichten vom Server. Timer, Antworten und Tagesübersicht meldet sie selbst.',
    );
  if (!support.available)
    throw new Error(
      'Dieser Browser unterstützt Web Push hier nicht. HTTPS und einen unterstützten Browser verwenden.',
    );
  // Request directly from the user's click, before network awaits (required by iOS).
  const permission = await Notification.requestPermission();
  if (permission !== 'granted')
    throw new Error(
      'Benachrichtigungen nicht erlaubt. Berechtigung in den Browser-/Systemeinstellungen ändern.',
    );
  const response = await fetch('/api/config', { cache: 'no-store' });
  const config: unknown = await response.json();
  if (
    !config ||
    typeof config !== 'object' ||
    !('vapidPublicKey' in config) ||
    typeof config.vapidPublicKey !== 'string'
  )
    throw new Error('VAPID noch nicht konfiguriert.');
  const registration = await navigator.serviceWorker.register('/sw.js', {
    scope: '/',
    updateViaCache: 'none',
  });
  await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: unbase64url(config.vapidPublicKey),
    }));
  try {
    const result = await apiRequest('/api/devices', 'POST', {
      label,
      subscription: subscription.toJSON(),
    });
    if (
      result &&
      typeof result === 'object' &&
      'id' in result &&
      typeof result.id === 'string'
    )
      localStorage.setItem('bot:push-device-id', result.id);
    return result;
  } catch (e) {
    if (e instanceof ApiResponseError && e.status === 410) {
      await subscription.unsubscribe();
      const fresh = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: unbase64url(config.vapidPublicKey),
      });
      try {
        const saved = await apiRequest('/api/devices', 'POST', {
          label,
          subscription: fresh.toJSON(),
        });
        if (
          saved &&
          typeof saved === 'object' &&
          'id' in saved &&
          typeof saved.id === 'string'
        )
          localStorage.setItem('bot:push-device-id', saved.id);
        return saved;
      } catch (error) {
        await fresh.unsubscribe();
        throw error;
      }
    }
    if (!existing) await subscription.unsubscribe();
    throw e;
  }
}
