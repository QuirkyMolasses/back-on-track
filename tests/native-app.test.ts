// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { signInLink } from '../apps/web/src/AccessGate';

const phone = {
  version: vi.fn(() => 1),
  notificationPermission: vi.fn(() => 'default'),
  requestNotificationPermission: vi.fn(),
  notify: vi.fn(),
  cancelNotification: vi.fn(),
  keepAlive: vi.fn(),
  rest: vi.fn(),
  save: vi.fn(),
  print: vi.fn(),
  colors: vi.fn(),
};
const load = (inApp = true) => {
  if (inApp) vi.stubGlobal('BackOnTrackAndroid', phone);
  return import('../apps/web/src/native-app');
};
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

it('changes nothing in a browser', async () => {
  vi.stubGlobal('Notification', undefined);
  const app = await load(false);
  app.setUpNativeApp();
  const describe = vi.fn();
  app.keepAwake('answer', describe);
  expect(describe).not.toHaveBeenCalled();
  expect(globalThis.Notification).toBeUndefined();
  expect(app.inAndroidApp()).toBe(false);
});

it('lends the page notifications and asks the phone for permission', async () => {
  vi.stubGlobal('Notification', undefined);
  const app = await load();
  app.setUpNativeApp();
  expect(Notification.permission).toBe('default');
  const answer = Notification.requestPermission();
  phone.notificationPermission.mockReturnValue('granted');
  window.dispatchEvent(new Event('back-on-track:notification-permission'));
  expect(await answer).toBe('granted');
  new Notification('Break is over', {
    body: 'For 1 min',
    tag: 'pomodoro',
    data: { url: '/#pomodoro' },
  });
  new Notification('Elsewhere', {
    tag: 'x',
    data: { url: 'https://example.org' },
  });
  expect(phone.notify.mock.calls).toEqual([
    ['pomodoro', 'Break is over', 'For 1 min', '/#pomodoro'],
    ['x', 'Elsewhere', '', '/'],
  ]);
});

it('keeps the phone awake until the last reason is gone, without repeating itself', async () => {
  const app = await load();
  const timer = () => ({ title: 'T', body: 'B', path: '/#pomodoro', time: 5 });
  app.keepAwake('answer', app.answering);
  app.keepAwake('pomodoro', timer);
  app.keepAwake('pomodoro', timer);
  expect(phone.keepAlive).toHaveBeenCalledTimes(2);
  expect(phone.keepAlive).toHaveBeenLastCalledWith('T', 'B', '/#pomodoro', 5);
  app.keepAwake('pomodoro', null);
  expect(phone.keepAlive).toHaveBeenCalledTimes(3);
  expect(phone.rest).not.toHaveBeenCalled();
  app.keepAwake('answer', null);
  app.keepAwake('answer', null);
  expect(phone.rest).toHaveBeenCalledTimes(1);
});

it('hands files to the phone unchanged', async () => {
  const app = await load();
  const text = 'Prüfung – ok '.repeat(6000);
  const bytes = new TextEncoder().encode(text);
  await app.saveFile('notes.md', {
    type: 'text/markdown;charset=utf-8',
    arrayBuffer: async () => bytes.buffer,
  } as unknown as Blob);
  const [name, type, content] = phone.save.mock.calls[0] as unknown as string[];
  expect([name, type]).toEqual(['notes.md', 'text/markdown']);
  expect(Buffer.from(content!, 'base64').toString()).toBe(text);
});

it('reads colours', async () => {
  const { hexColor } = await load();
  expect(hexColor('rgb(248, 250, 8)')).toBe('#f8fa08');
  expect(hexColor('transparent')).toBeNull();
});

it('only follows sign-in links of this app', () => {
  const link = (text: string) =>
    signInLink(text, 'https://app.example', 'https://p.supabase.co');
  const good = 'https://p.supabase.co/auth/v1/verify?token=a&type=magiclink';
  expect(link(` ${good}\n`)).toBe(good);
  expect(link('https://app.example/#access_token=a')).not.toBeNull();
  expect(link('https://evil.example/auth/v1/verify')).toBeNull();
  expect(link('https://p.supabase.co/other')).toBeNull();
  expect(link('javascript:alert(1)')).toBeNull();
  expect(link('')).toBeNull();
});

it('loads a newer website, but never while something is written or running', async () => {
  const app = await load();
  const page = (script: string) =>
    `<html><head><script type="module" src="${script}"></script></head></html>`;
  let live = '/assets/old.js';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(page(live))),
  );
  document.head.innerHTML = '<script type="module" src="/assets/old.js">';
  const reload = vi.fn();
  await app.refreshWhenNewer(reload);
  expect(reload).not.toHaveBeenCalled();

  live = '/assets/new.js';
  for (const busy of ['<input type="email">', '<div role="dialog"></div>']) {
    document.body.innerHTML = busy;
    await app.refreshWhenNewer(reload);
  }
  document.body.innerHTML = '<textarea></textarea>';
  document.querySelector('textarea')!.value = 'Half a question';
  await app.refreshWhenNewer(reload);
  expect(reload).not.toHaveBeenCalled();

  document.body.innerHTML = '<textarea></textarea><input type="checkbox">';
  await app.refreshWhenNewer(reload);
  expect(reload).toHaveBeenCalledOnce();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

it('asks for news as soon as the app is in front again', async () => {
  const app = await load();
  app.setUpNativeApp();
  const focus = vi.fn();
  window.addEventListener('focus', focus);
  window.dispatchEvent(new Event('back-on-track:shown'));
  window.removeEventListener('focus', focus);
  expect(focus).toHaveBeenCalled();
});

it('offers the newest Android app: npm run build:android after raising its number', () => {
  const code = (path: string) =>
    (JSON.parse(readFileSync(path, 'utf8')) as { code: number }).code;
  expect(code('apps/web/public/android.json')).toBe(
    code('apps/android/version.json'),
  );
});
