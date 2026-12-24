// The Android app (apps/android) shows this web app in a WebView, which has
// no notifications, no printing, no saving of files, and is frozen in the
// background. The app lends these to the page; here they take the shape the
// rest of the code already uses in browsers. In a browser nothing changes.
import androidVersion from '../../android/version.json';

type Bridge = {
  version(): number;
  notificationPermission(): NotificationPermission;
  requestNotificationPermission(): void;
  notify(tag: string, title: string, body: string, path: string): void;
  cancelNotification(tag: string): void;
  keepAlive(title: string, body: string, path: string, time: number): void;
  rest(): void;
  save(name: string, type: string, base64: string): void;
  print(name: string): void;
  colors(background: string, dark: boolean): void;
};
const bridge = () =>
  (globalThis as { BackOnTrackAndroid?: Bridge }).BackOnTrackAndroid;

export const APK = '/back-on-track.apk';
export const inAndroidApp = () => bridge() !== undefined;
/** The installed app is older than the one offered for download. */
export const androidUpdate = () => {
  const app = bridge();
  return app !== undefined && app.version() < androidVersion.code;
};

function show(title: string, options: NotificationOptions = {}) {
  const url = (options.data as { url?: unknown } | undefined)?.url;
  bridge()?.notify(
    options.tag ?? crypto.randomUUID(),
    title,
    options.body ?? '',
    typeof url === 'string' && url.startsWith('/') ? url : '/',
  );
}
class AppNotification extends EventTarget {
  static get permission(): NotificationPermission {
    return bridge()?.notificationPermission() ?? 'denied';
  }
  static requestPermission(): Promise<NotificationPermission> {
    return new Promise((resolve) => {
      window.addEventListener(
        'back-on-track:notification-permission',
        () => resolve(AppNotification.permission),
        { once: true },
      );
      bridge()?.requestNotificationPermission();
    });
  }
  constructor(title: string, options?: NotificationOptions) {
    super();
    show(title, options);
  }
}

/** Saves a file: a download in browsers, a "save as" screen in the app. */
export async function saveFile(name: string, content: Blob) {
  const app = bridge();
  if (app) {
    const bytes = new Uint8Array(await content.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    app.save(name, content.type.split(';')[0]!, btoa(binary));
    return;
  }
  const url = URL.createObjectURL(content);
  Object.assign(document.createElement('a'), {
    href: url,
    download: name,
  }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What the app has to stay awake for, the most telling first. */
const REASONS = ['pomodoro', 'answer', 'external'] as const;
export type Work = {
  title: string;
  body: string;
  path: string;
  /** The end of a countdown or the start of a count up. */
  time?: number;
};
const work = new Map<(typeof REASONS)[number], Work>();
let told = '';
/** Keeps the app running in the background until the reason is cleared. */
export function keepAwake(
  reason: (typeof REASONS)[number],
  describe: (() => Work) | null,
) {
  const app = bridge();
  if (!app) return;
  if (describe) work.set(reason, describe());
  else work.delete(reason);
  const first = REASONS.map((name) => work.get(name)).find(Boolean);
  // The timer calls this every second; the phone only hears of changes.
  const text = first ? JSON.stringify(first) : '';
  if (text === told) return;
  told = text;
  if (first)
    app.keepAlive(first.title, first.body, first.path, first.time ?? 0);
  else app.rest();
}
export const answering = (): Work => ({
  title: 'Back on Track',
  body:
    document.documentElement.lang === 'de'
      ? 'Der Assistent arbeitet …'
      : 'The assistant is working …',
  path: '/#assistant',
});

/** #rrggbb of a computed colour. */
export function hexColor(css: string) {
  const parts = css.match(/^rgba?\((\d+), (\d+), (\d+)/);
  return parts
    ? `#${parts
        .slice(1)
        .map((part) => Number(part).toString(16).padStart(2, '0'))
        .join('')}`
    : null;
}

export function setUpNativeApp() {
  if (!bridge()) return;
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    writable: true,
    value: AppNotification,
  });
  if (typeof ServiceWorkerRegistration !== 'undefined')
    Object.assign(ServiceWorkerRegistration.prototype, {
      showNotification: async (title: string, options?: NotificationOptions) =>
        show(title, options),
      getNotifications: async ({ tag }: GetNotificationOptions = {}) =>
        tag ? [{ close: () => bridge()?.cancelNotification(tag) }] : [],
    });
  window.print = () => bridge()?.print(document.title);
  const colors = () => {
    const color = hexColor(
      getComputedStyle(document.documentElement).backgroundColor,
    );
    if (color)
      bridge()?.colors(
        color,
        document.documentElement.dataset.theme === 'dark',
      );
  };
  new MutationObserver(colors).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  colors();
}
