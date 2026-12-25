import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  pageText,
  parseSearchResults,
  readableWebAddress,
} from '../packages/domain/src/web-search';
import { agentContextSchema } from '../packages/domain/src/agent';
import { answerWebSearch } from '../apps/extension/src/web-search';
import {
  searchWithExtension,
  WebSearchProblem,
} from '../apps/web/src/web-search';

afterEach(() => {
  vi.unstubAllGlobals();
});

const target = (url: string) =>
  `//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}&amp;rut=abc`;
const listing = `
<div class="result results_links result--ad">
  <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad=1">Advert</a>
</div>
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="${target('https://example.org/eigen?x=1&y=2')}">Eigen<b>values</b> &amp; vectors</a>
  </h2>
  <a class="result__snippet" href="${target('https://example.org/eigen?x=1&y=2')}">An <b>eigenvalue</b> is a scalar.</a>
</div>
<div class="result results_links web-result">
  <a rel="nofollow" class="result__a" href="${target('http://insecure.example/page')}">Plain HTTP</a>
</div>
<div class="result results_links web-result">
  <a rel="nofollow" class="result__a" href="${target('https://second.example/')}">Second</a>
  <a class="result__snippet" href="#">Second summary</a>
</div>`;

describe('web search parsing', () => {
  it('lists real results in order, without adverts or plain HTTP', () => {
    expect(parseSearchResults(listing)).toEqual([
      {
        title: 'Eigenvalues & vectors',
        url: 'https://example.org/eigen?x=1&y=2',
        snippet: 'An eigenvalue is a scalar.',
      },
      {
        title: 'Second',
        url: 'https://second.example/',
        snippet: 'Second summary',
      },
    ]);
  });

  it('keeps the readable text of a page and drops code and menus', () => {
    const page = pageText(
      `<html><head><title>Eigen &#8211; Basics</title><style>p{}</style></head>
      <body><nav>Home | About</nav><script>alert(1)</script>
      <main><h1>Eigenvalues</h1><p>Solve det(A &minus; λI) = 0.</p><p>Then&nbsp;check.</p></main>
      <footer>© 2026</footer></body></html>`,
    );
    expect(page.title).toBe('Eigen – Basics');
    expect(page.text).toContain('Eigenvalues\nSolve det(A');
    expect(page.text).toContain('Then check.');
    expect(page.text).not.toMatch(/alert|Home \| About|2026/);
    expect(pageText('<p>' + 'a'.repeat(9_000) + '</p>').text).toHaveLength(
      6_000,
    );
  });

  it('reads only public HTTPS addresses', () => {
    expect(readableWebAddress('https://example.org/a')).toBe(true);
    for (const address of [
      'http://example.org/',
      'https://192.168.1.1/',
      'https://[::1]/',
      'https://router.local/',
      'https://localhost/',
      'https://user:secret@example.org/',
      'https://example.org:8443/',
      'https://intranet/',
      'not a url',
    ])
      expect(readableWebAddress(address), address).toBe(false);
  });

  it('lets the agent receive only checked pages, up to a limit', () => {
    const context = {
      global: { documents: '', memory: [] },
      project: { documents: '', memory: [] },
    };
    const page = { title: 'A', url: 'https://example.org/', text: 'x' };
    expect(
      agentContextSchema.safeParse({ ...context, web: [page] }).success,
    ).toBe(true);
    expect(
      agentContextSchema.safeParse({
        ...context,
        web: [{ ...page, url: 'https://10.0.0.1/' }],
      }).success,
    ).toBe(false);
    expect(
      agentContextSchema.safeParse({ ...context, web: Array(16).fill(page) })
        .success,
    ).toBe(false);
  });
});

describe('extension web search', () => {
  const request = {
    kind: 'back-on-track/web-search' as const,
    version: 1 as const,
    nonce: '00000000-0000-4000-8000-000000000009',
    query: 'eigenvalues',
  };
  const html = (body: string) =>
    new Response(body, { headers: { 'content-type': 'text/html' } });

  it('needs the web permission first', async () => {
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(false) },
    });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await answerWebSearch(request)).toEqual({
      version: 1,
      nonce: request.nonce,
      ok: false,
      error: 'permission',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('searches without cookies and reads the first pages', async () => {
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(true) },
    });
    const fetch = vi.fn(async (url: string) => {
      const address = new URL(url);
      if (address.hostname === 'html.duckduckgo.com') {
        expect(address.searchParams.get('q')).toBe('eigenvalues');
        return Object.defineProperty(html(listing), 'url', { value: url });
      }
      if (address.hostname === 'example.org')
        return Object.defineProperty(
          html('<title>Eigen page</title><main><p>Full text.</p></main>'),
          'url',
          { value: url },
        );
      return Object.defineProperty(new Response('', { status: 500 }), 'url', {
        value: url,
      });
    });
    vi.stubGlobal('fetch', fetch);
    const response = await answerWebSearch(request);
    expect(response.ok).toBe(true);
    expect(response.results).toEqual([
      {
        title: 'Eigen page',
        url: 'https://example.org/eigen?x=1&y=2',
        text: 'Full text.',
      },
      // A page that fails keeps the engine's summary.
      {
        title: 'Second',
        url: 'https://second.example/',
        text: 'Second summary',
      },
    ]);
    for (const [, options] of fetch.mock.calls as unknown as [
      string,
      RequestInit,
    ][])
      expect(options.credentials).toBe('omit');
  });
});

describe('when the engine answers with a check page', () => {
  const checkPage = async (url: string) =>
    Object.defineProperty(
      new Response('<html>Please confirm you are human</html>', {
        status: 202,
        headers: { 'content-type': 'text/html' },
      }),
      'url',
      { value: url },
    );
  const request = {
    kind: 'back-on-track/web-search' as const,
    version: 1 as const,
    nonce: '00000000-0000-4000-8000-000000000010',
    query: 'eigenvalues',
  };
  const tabs = (page: string) => {
    const listeners = new Set<(id: number, change: object) => void>();
    return {
      create: vi.fn(async ({ active }: { active: boolean }) => {
        expect(active).toBe(false);
        setTimeout(() =>
          listeners.forEach((listener) => listener(7, { status: 'complete' })),
        );
        return { id: 7 };
      }),
      get: vi.fn(async () => ({ status: 'loading' })),
      remove: vi.fn(async () => {}),
      onUpdated: {
        addListener: (listener: (id: number, change: object) => void) =>
          listeners.add(listener),
        removeListener: (listener: (id: number, change: object) => void) =>
          listeners.delete(listener),
      },
      page,
    };
  };

  it('reads the results in an inactive tab and closes it', async () => {
    const tab = tabs(listing);
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(true) },
      tabs: tab,
      scripting: {
        executeScript: vi.fn(async () => [{ result: tab.page }]),
      },
    });
    vi.stubGlobal('fetch', checkPage);
    const response = await answerWebSearch(request);
    expect(response.ok).toBe(true);
    // The pages themselves still answered with the check page, so the
    // engine's summaries stand in for them.
    expect(response.results?.map(({ url }) => url)).toEqual([
      'https://example.org/eigen?x=1&y=2',
      'https://second.example/',
    ]);
    expect(tab.remove).toHaveBeenCalledWith(7);
  });

  it('reports a failed search with its reason when the tab shows none either', async () => {
    const tab = tabs('<html>Please confirm you are human</html>');
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(true) },
      tabs: tab,
      scripting: {
        executeScript: vi.fn(async () => [{ result: tab.page }]),
      },
    });
    vi.stubGlobal('fetch', checkPage);
    const response = await answerWebSearch(request);
    expect(response).toMatchObject({
      ok: false,
      error: 'failed',
      detail: expect.stringMatching(/no results/),
    });
    expect(tab.remove).toHaveBeenCalledWith(7);
  });
});

describe('app web search', () => {
  it('asks the paired extension and returns its pages', async () => {
    const sendMessage = vi.fn(
      async (id: string, message: { nonce: string; query: string }) => {
        if (id === 'old') return undefined;
        expect(message.query).toBe('What are eigenvalues?');
        return {
          version: 1,
          nonce: message.nonce,
          ok: true,
          results: [{ title: 'A', url: 'https://example.org/', text: 'x' }],
        };
      },
    );
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    await expect(
      searchWithExtension(
        ['old', 'new'],
        '  What are\n eigenvalues?',
        new AbortController().signal,
      ),
    ).resolves.toEqual([
      { title: 'A', url: 'https://example.org/', text: 'x' },
    ]);
  });

  it('names the missing extension or permission', async () => {
    vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });
    await expect(
      searchWithExtension([], 'q', new AbortController().signal),
    ).rejects.toEqual(new WebSearchProblem('extension'));
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (_id: string, message: { nonce: string }) => ({
          version: 1,
          nonce: message.nonce,
          ok: false,
          error: 'permission',
        })),
      },
    });
    const problem = await searchWithExtension(
      ['id'],
      'q',
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect(problem).toBeInstanceOf(WebSearchProblem);
    expect((problem as WebSearchProblem).reason).toBe('permission');
  });
});

it('leaves out adverts that are not marked as such', () => {
  const result = (target: string) =>
    `<div class="result results_links"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}">Title</a></div>`;
  expect(
    parseSearchResults(
      result('https://duckduckgo.com/y.js?ad_domain=shop.example') +
        result('https://example.org/'),
    ).map(({ url }) => url),
  ).toEqual(['https://example.org/']);
});
