// The Android app (apps/android) shows this web app in a WebView, which has
// no notifications, no printing, no saving of files, and is frozen in the
// background. The app lends these to the page; here they take the shape the
// rest of the code already uses in browsers. In a browser nothing changes.
import { z } from 'zod';
import type { StudySource } from '../../../packages/domain/src/study-signal';
import type { Download } from '../../../packages/domain/src/web-reader';
import type { AiPortRequest } from '../../../packages/domain/src/ai-connection';
import { ApiError } from '../../../packages/domain/src/api-error';
import { DENIED, NO_WAY_OWN, portable } from './direct-fetch';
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
  // Since version 2:
  contacts?(): string;
  saveContacts?(people: string): void;
  answered?(name: string): void;
  testAlarm?(name: string): void;
  openSettings?(screen: PhoneScreen): void;
  updatesAllowed?(): boolean;
  update?(): void;
  // Since version 4:
  studying?(until: number, own: boolean): void;
  studySource?(reader: string, key: string): void;
  // Since version 6:
  light?(): string;
  saveLight?(settings: string): void;
  testLight?(): void;
  // Since version 7:
  download?(id: string, url: string, timeout: number): void;
  browse?(id: string, url: string): void;
  downloaded?(id: string): string;
  // Since version 16:
  ask?(id: string, request: string): void;
  stopAsking?(id: string): void;
};
type ServiceRequest = Omit<AiPortRequest, 'type'>;
export type PhoneScreen =
  'notifications' | 'app' | 'install' | 'overlay' | 'usage';
const bridge = () =>
  (globalThis as { BackOnTrackAndroid?: Bridge }).BackOnTrackAndroid;

export const APK = '/back-on-track.apk';
export const inAndroidApp = () => bridge() !== undefined;
/** The installed app is older than the one offered for download. */
export const androidUpdate = () => {
  const app = bridge();
  return app !== undefined && app.version() < androidVersion.code;
};

/** Newer versions install themselves once the user allowed it. */
export const canUpdateItself = () => bridge()?.update !== undefined;
export const updatesAllowed = () => bridge()?.updatesAllowed?.() ?? false;
export const updateNow = () => bridge()?.update?.();
export const openPhoneSettings = (screen: PhoneScreen) =>
  bridge()?.openSettings?.(screen);

const contactSchema = z.object({
  name: z.string(),
  /** How long a message may wait before the phone reminds. */
  minutes: z.number(),
  /** How long the alarm rings; apps before version 3 do not know it. */
  seconds: z.number().optional(),
  /** Minutes of the day; equal values mean no quiet hours. */
  quietFrom: z.number(),
  quietTo: z.number(),
  /** Times in milliseconds; 0 for never. */
  lastMessage: z.number(),
  lastCall: z.number(),
  lastAnswer: z.number(),
  since: z.number(),
  read: z.boolean(),
});
export type Contact = z.infer<typeof contactSchema>;
const contactsSchema = z.object({
  access: z.boolean(),
  installed: z.boolean(),
  // Since version 8: whether Android passes notifications on right now, and
  // whether Signal leaves the names out of them.
  listening: z.boolean().optional(),
  nameless: z.boolean().optional(),
  /** Since version 9: whether the question may open over other apps. */
  overlay: z.boolean().optional(),
  /** Since version 11: whether the app can see that Signal is open. */
  usage: z.boolean().optional(),
  people: z.array(contactSchema),
  /** Others who wrote since the app started. */
  seen: z.array(z.string()),
});
export type Contacts = z.infer<typeof contactsSchema>;
/** Signal contacts the phone watches; null outside the app. */
export function contacts(): Contacts | null {
  const text = bridge()?.contacts?.();
  if (text === undefined) return null;
  const parsed = contactsSchema.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
}
export const saveContacts = (
  people: Pick<
    Contact,
    'name' | 'minutes' | 'seconds' | 'quietFrom' | 'quietTo'
  >[],
) => bridge()?.saveContacts?.(JSON.stringify(people));
export const markAnswered = (name: string) => bridge()?.answered?.(name);
export const testAlarm = (name: string) => bridge()?.testAlarm?.(name);

const wakeLightSchema = z.object({
  on: z.boolean(),
  /** Until the light is at its brightest. */
  seconds: z.number(),
  /** Alarms between these minutes of the day get the light. */
  from: z.number(),
  to: z.number(),
  /** 0 without a flashlight, 1 if it knows only on and off. */
  levels: z.number(),
  /** The next alarm of any clock app, in milliseconds; 0 for none. */
  next: z.number(),
  /** That alarm gets the light. */
  lights: z.boolean(),
});
export type WakeLight = z.infer<typeof wakeLightSchema>;
/** The flashlight with morning alarms; null outside the app. */
export function wakeLight(): WakeLight | null {
  const text = bridge()?.light?.();
  if (text === undefined) return null;
  const parsed = wakeLightSchema.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : null;
}
export const saveWakeLight = ({ on, seconds, from, to }: WakeLight) =>
  bridge()?.saveLight?.(JSON.stringify({ on, seconds, from, to }));
export const testWakeLight = () => bridge()?.testLight?.();

/** The phone can read the web itself, without the browser extension. */
export const readsTheWeb = () => bridge()?.download !== undefined;

/** Starts work on the phone and waits for its result. */
function fromPhone(start: (app: Bridge, id: string) => void, timeout: number) {
  return new Promise<unknown>((resolve, reject) => {
    const app = bridge()!;
    const id = crypto.randomUUID();
    const event = `back-on-track:web-${id}`;
    const timer = setTimeout(() => {
      window.removeEventListener(event, ready);
      reject(new Error('The phone did not answer.'));
    }, timeout + 10_000);
    const ready = () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(app.downloaded!(id)));
      } catch (error) {
        reject(error as Error);
      }
    };
    window.addEventListener(event, ready, { once: true });
    start(app, id);
  });
}
const failedSchema = z.object({ error: z.string() });
const downloadedSchema = z.object({
  url: z.string(),
  status: z.number(),
  type: z.string(),
  cut: z.boolean(),
  data: z.string(),
});
/** A public page or file, downloaded by the phone without cookies. */
export const phoneDownload: Download = async (url, timeout) => {
  const result = await fromPhone(
    (app, id) => app.download!(id, url, timeout),
    timeout,
  );
  const failed = failedSchema.safeParse(result);
  if (failed.success) throw new Error(failed.data.error);
  const { data, ...reply } = downloadedSchema.parse(result);
  return {
    ...reply,
    bytes: Uint8Array.from(atob(data), (char) => char.charCodeAt(0)),
  };
};
/** The HTML of a results page, loaded like in a browser tab. */
export async function phoneBrowse(url: string) {
  const result = await fromPhone((app, id) => app.browse!(id, url), 20_000);
  const failed = failedSchema.safeParse(result);
  if (failed.success) throw new Error(failed.data.error);
  return z.object({ html: z.string() }).parse(result).html;
}

/** The app sends requests to the AI service itself, without any server. */
export const reachesServices = () => bridge()?.ask !== undefined;
const partSchema = z.object({
  status: z.number().optional(),
  type: z.string().optional(),
  data: z.string().optional(),
  end: z.boolean().optional(),
  error: z.string().optional(),
});
/** Like fetch(); the answer arrives in pieces while the service writes it. */
export async function phoneFetch(url: string, init: RequestInit) {
  const app = bridge()!;
  const { method, headers, body } = await portable(url, init);
  const request: ServiceRequest = { url, method, headers, body };
  const signal = init.signal;
  signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const event = `back-on-track:web-${id}`;
  return new Promise<Response>((resolve, reject) => {
    let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
    const close = () => {
      window.removeEventListener(event, read);
      signal?.removeEventListener('abort', stop);
    };
    const fail = (error: unknown) => {
      close();
      if (stream) stream.error(error);
      else reject(error as Error);
    };
    const stop = () => {
      app.stopAsking!(id);
      fail(signal!.reason);
    };
    const read = () => {
      // Several pieces can wait behind one event.
      for (let text; (text = app.downloaded!(id));) {
        const part = partSchema.parse(JSON.parse(text));
        if (part.error !== undefined) {
          app.stopAsking!(id);
          return fail(
            part.error === 'Not allowed.'
              ? new ApiError(400, DENIED)
              : // An app from before other addresses were possible.
                part.error === 'Not a known AI service.'
                ? new ApiError(503, NO_WAY_OWN)
                : new TypeError(part.error),
          );
        }
        if (part.status !== undefined)
          resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start: (controller) => void (stream = controller),
                cancel: () => {
                  close();
                  app.stopAsking!(id);
                },
              }),
              {
                status: part.status,
                headers: { 'Content-Type': part.type ?? '' },
              },
            ),
          );
        if (part.data)
          stream?.enqueue(
            Uint8Array.from(atob(part.data), (char) => char.charCodeAt(0)),
          );
        if (part.end) {
          close();
          app.stopAsking!(id);
          return stream?.close();
        }
      }
    };
    window.addEventListener(event, read);
    signal?.addEventListener('abort', stop, { once: true });
    app.ask!(id, JSON.stringify(request));
  });
}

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
const REASONS = ['pomodoro', 'answer', 'external', 'experiment'] as const;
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
let toldStudy = '';
/**
 * Until then the phone holds back "… wrote to you"; 0 when no study time runs.
 * It ends the wait by itself, even if the page is gone by then. `own`: the
 * timer runs in this app, not on another device.
 */
export function holdMessages(until: number, own: boolean) {
  const text = `${until} ${own}`;
  if (text === toldStudy) return;
  toldStudy = text;
  bridge()?.studying?.(until, own);
}
/** Lets the phone ask for the study time of other devices; null after signing out. */
export const followStudyTime = (source: StudySource | null) =>
  bridge()?.studySource?.(source?.reader ?? '', source?.key ?? '');
export const canFollowStudyTime = () => bridge()?.studySource !== undefined;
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

/** The page's own script; its name changes with every version. */
const scriptOf = (page: Document) =>
  page.querySelector('script[type="module"][src]')?.getAttribute('src');
/**
 * The app can stay in memory for days. When it comes back, it loads a newer
 * version of the website, unless something is running or being written.
 */
export async function refreshWhenNewer(
  reload: () => void = () => location.reload(),
) {
  const writing = () =>
    work.size > 0 ||
    document.querySelector('dialog[open], [role="dialog"]') !== null ||
    [...document.querySelectorAll('textarea')].some(({ value }) => value) ||
    // Any text field: signing in, for example, means leaving for the e-mail.
    document.querySelector(
      'input:not([type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="search"], [type="hidden"])',
    ) !== null;
  if (writing()) return;
  try {
    const response = await fetch('/', { cache: 'no-store' });
    if (!response.ok) return;
    const newest = scriptOf(
      new DOMParser().parseFromString(await response.text(), 'text/html'),
    );
    if (newest && newest !== scriptOf(document) && !writing()) reload();
  } catch {
    // Offline: the open version goes on.
  }
}

export function setUpNativeApp() {
  if (!bridge()) return;
  if (import.meta.env.PROD)
    window.addEventListener(
      'back-on-track:shown',
      () => void refreshWhenNewer(),
    );
  // Coming back to the app does not always give the page the focus, which is
  // what makes it ask for news; without it that takes up to half a minute.
  window.addEventListener('back-on-track:shown', () =>
    window.dispatchEvent(new Event('focus')),
  );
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
