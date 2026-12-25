// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const signal = new AbortController().signal;
const encode = (text: string) => Buffer.from(text).toString('base64');
const listing =
  '<div class="result results_links"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2F">Example</a></div>';
/** A phone that answers like MainActivity.java. */
function phone(answer: (url: string, browsed: boolean) => object) {
  const results = new Map<string, string>();
  const work = (id: string, url: string, browsed: boolean) =>
    setTimeout(() => {
      results.set(id, JSON.stringify(answer(url, browsed)));
      window.dispatchEvent(new Event(`back-on-track:web-${id}`));
    });
  vi.stubGlobal('BackOnTrackAndroid', {
    download: (id: string, url: string) => work(id, url, false),
    browse: (id: string, url: string) => work(id, url, true),
    downloaded: (id: string) => results.get(id) ?? '',
  });
}
const page = (url: string, text: string, status = 200) => ({
  ...{ url, status, type: 'text/html', cut: false },
  data: encode(text),
});
beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

it('searches and reads on the phone itself, past a check page', async () => {
  const asked: string[] = [];
  phone((url, browsed) => {
    asked.push(`${browsed ? 'browse' : 'download'} ${new URL(url).hostname}`);
    if (browsed) return { html: listing };
    return url.includes('duckduckgo')
      ? page(url, 'Are you human?', 202)
      : page(url, '<title>Hours</title><main>Open 9–17 Ü</main>');
  });
  const web = await import('../apps/web/src/web-search');
  // No extension is asked for, and none is needed.
  const readers = await web.webReaders(null as never);
  expect(web.canReadWeb()).toBe(true);
  expect(
    await web.searchWithExtension(readers, 'opening hours', signal),
  ).toEqual([
    { title: 'Hours', url: 'https://example.org/', text: 'Open 9–17 Ü' },
  ]);
  expect(asked).toEqual([
    'download html.duckduckgo.com',
    'browse html.duckduckgo.com',
    'download example.org',
  ]);
});

it('says why a page could not be read, and stops when asked to', async () => {
  phone(() => ({ error: 'Not a public HTTPS address.' }));
  const web = await import('../apps/web/src/web-search');
  const readers = await web.webReaders(null as never);
  expect(
    await web.readLinksWithExtension(
      readers,
      ['https://nas.lan.example/'],
      signal,
    ),
  ).toEqual([
    { url: 'https://nas.lan.example/', error: 'Not a public HTTPS address.' },
  ]);
  await expect(
    web.searchWithExtension(readers, 'x', signal),
  ).rejects.toMatchObject({ reason: 'failed' });
  const stop = new AbortController();
  const running = web.searchWithExtension(readers, 'x', stop.signal);
  stop.abort(new Error('stopped'));
  await expect(running).rejects.toThrow('stopped');
});
