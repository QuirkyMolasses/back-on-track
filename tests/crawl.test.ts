// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  extractPage,
  KIT_ORIGIN,
  KIT_MEMBERSHIPS_URL,
} from '../packages/ilias/src/index';
import {
  crawlPages,
  discoverySeeds,
  discoveredCourses,
  snapshotsToBatch,
  type CrawlDependencies,
} from '../packages/ilias/src/crawl';
const parse = (html: string) =>
  new DOMParser().parseFromString(html, 'text/html');
const html = (file: string) =>
  readFileSync(resolve('tests/fixtures', file), 'utf8');
const first = () =>
  extractPage(
    parse(
      '<h1>Dashboard</h1><a href="/goto.php/crs/1">Favorit</a><a href="/ilias.php?baseClass=ilMembershipOverviewGUI">Meine Kurse und Gruppen</a>',
    ),
    KIT_ORIGIN + '/ilias.php?baseClass=ilDashboardGUI',
  );
function deps(fetcher: typeof fetch): CrawlDependencies {
  return {
    fetch: fetcher,
    parse,
    wait: vi.fn().mockResolvedValue(undefined),
    now: () => 10000000,
    cache: {},
  };
}
describe('course and session discovery', () => {
  it('uses the verified membership view when the open tab has no navigation link', () => {
    const page = extractPage(
      parse('<h1>Dashboard</h1><a href="/goto.php/crs/1">Favorit</a>'),
      KIT_ORIGIN + '/ilias.php?baseClass=ildashboardgui',
    );
    expect(discoverySeeds(page).map((s) => s.url)).toEqual([
      KIT_MEMBERSHIPS_URL,
    ]);
  });
  it('follows first-page pagination even when discovery starts directly in memberships', async () => {
    const page = extractPage(
      parse(html('ilias-memberships-outer-icons.html')),
      KIT_MEMBERSHIPS_URL,
    );
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(
          '<h1>Meine Kurse und Gruppen</h1><a href="/goto.php/crs/102">Weiterer Kurs</a>',
          { headers: { 'Content-Type': 'text/html' } },
        ),
      );
    const result = await crawlPages(page, discoverySeeds(page), deps(fetcher), {
      discovery: true,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(discoveredCourses(result.pages).courses.map((c) => c.id)).toEqual([
      'kit:crs:100',
      'kit:crs:101',
      'kit:crs:102',
    ]);
  });
  it('does not equate favorites with memberships or confuse groups and folders with courses', () => {
    const dashboard = discoveredCourses([first()]);
    expect(dashboard.coverage).toBe('visible-only');
    const memberships = extractPage(
      parse(html('ilias-memberships.html')),
      KIT_ORIGIN + '/ilias.php?baseClass=ilMembershipOverviewGUI',
    );
    const result = discoveredCourses([first(), memberships]);
    expect(result.coverage).toBe('memberships');
    expect(result.courses.map((c) => c.id)).toEqual([
      'kit:crs:1',
      'kit:crs:100',
      'kit:crs:101',
    ]);
  });
  it('extracts original upload, modification, document IDs and descriptions separately from ILIAS sessions', () => {
    const page = extractPage(
      parse(html('ilias-session.html')),
      KIT_ORIGIN + '/goto.php/sess/7',
    );
    const batch = snapshotsToBatch([page], '2026-10-27T12:00:00.000Z', true);
    expect(batch.courses[0]!.documents[0]).toMatchObject({
      uploadedOn: '2026-10-21',
      modifiedOn: '2026-10-23',
      objectId: '9981',
      documentId: '7712',
      format: 'pdf',
      description: 'Aufgaben zur Integration',
      folderPath: ['Woche 7'],
    });
    expect(batch.courses[0]!.documents[1]!.uploadedOn).toBeNull();
  });
  it('uses fresh parsed-metadata cache without another network request', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(html('ilias-session.html'), {
        headers: { 'Content-Type': 'text/html', ETag: 'fixture' },
      }),
    );
    const d = deps(fetcher);
    const seed = {
      url: KIT_ORIGIN + '/goto.php/sess/7',
      course: null,
      path: ['Woche 7'],
    };
    await crawlPages(first(), [seed], d);
    await crawlPages(first(), [seed], d);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(d.cache)).not.toContain('<html>');
  });
  it('uses conditional requests for stale cache and accepts 304 metadata reuse', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(html('ilias-session.html'), {
          headers: { 'Content-Type': 'text/html', ETag: 'fixture' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    const d = deps(fetcher);
    const seed = {
      url: KIT_ORIGIN + '/goto.php/sess/7',
      course: null,
      path: [],
    };
    await crawlPages(first(), [seed], d);
    d.now = () => 20000000;
    expect((await crawlPages(first(), [seed], d)).complete).toBe(true);
    expect(fetcher.mock.calls[1]![1].headers['If-None-Match']).toBe('fixture');
  });
  it('throttles serialized requests and stops immediately on rate limiting', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('<h1>Ordner</h1>', {
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response('', { status: 429, headers: { 'Retry-After': '1200' } }),
      );
    const d = deps(fetcher);
    const seeds = [1, 2, 3].map((i) => ({
      url: KIT_ORIGIN + '/goto.php/fold/' + i,
      course: null,
      path: [],
    }));
    const result = await crawlPages(first(), seeds, d);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(d.wait).toHaveBeenCalledWith(2000);
    expect(result.complete).toBe(false);
    expect(result.backoffUntil).toBe(d.now() + 1200000);
  });
  it.each([401, 403, 500])(
    'preserves partial sync on HTTP %s',
    async (status) => {
      const d = deps(vi.fn().mockResolvedValue(new Response('', { status })));
      const result = await crawlPages(
        first(),
        [{ url: KIT_ORIGIN + '/goto.php/fold/1', course: null, path: [] }],
        d,
      );
      expect(result.complete).toBe(false);
      expect(result.warnings.length).toBeGreaterThan(0);
    },
  );
  it('handles expired-session login HTML and unavailable network', async () => {
    const login = deps(
      vi.fn().mockResolvedValue(
        new Response('<input type="password">', {
          headers: { 'Content-Type': 'text/html' },
        }),
      ),
    );
    expect(
      (
        await crawlPages(
          first(),
          [{ url: KIT_ORIGIN + '/goto.php/fold/1', course: null, path: [] }],
          login,
        )
      ).warnings.join(' '),
    ).toContain('Anmeldung');
    const down = deps(
      vi.fn().mockRejectedValue(new Error('Network unavailable')),
    );
    expect(
      (
        await crawlPages(
          first(),
          [{ url: KIT_ORIGIN + '/goto.php/fold/1', course: null, path: [] }],
          down,
        )
      ).complete,
    ).toBe(false);
  });
});
