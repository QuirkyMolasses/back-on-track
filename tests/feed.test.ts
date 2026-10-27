import { describe, it, expect } from 'vitest';
import { parseFeed, validFeedUrl } from '../packages/ilias/src/feed';
describe('opt-in authorized feed adapter', () => {
  it('extracts canonical material links from news descriptions without treating the news date as upload time', () => {
    const result = parseFeed(
      '<rss><channel><item><title>Neues Material</title><link>https://ilias.studium.kit.edu/goto.php/crs/100</link><description><![CDATA[<a href="https://ilias.studium.kit.edu/goto.php/file/7">Übung 7</a>]]></description></item></channel></rss>',
    );
    expect(
      result.some(
        (v) => v.url === 'https://ilias.studium.kit.edu/goto.php/file/7',
      ),
    ).toBe(true);
  });
  it('accepts only observed KIT feed.php URLs and rejects arbitrary fetch targets', () => {
    expect(
      validFeedUrl(
        'https://ilias.studium.kit.edu/feed.php?ref_id=100&hash=fixture',
      ),
    ).toBe(true);
    expect(validFeedUrl('https://evil.test/feed.php')).toBe(false);
    expect(validFeedUrl('https://ilias.studium.kit.edu/logout.php')).toBe(
      false,
    );
    expect(validFeedUrl('http://127.0.0.1/feed.php')).toBe(false);
  });
  it('parses RSS and preserves publication time without manufacturing file upload time', () => {
    const entries = parseFeed(
      '<rss version="2.0"><channel><item><guid>fixture</guid><title>Übung 7.pdf</title><link>https://ilias.studium.kit.edu/goto.php/file/701</link><pubDate>Tue, 27 Oct 2026 12:00:00 GMT</pubDate></item></channel></rss>',
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.publishedAt).toBe('2026-10-27T12:00:00.000Z');
    expect(entries[0]).not.toHaveProperty('uploadedOn');
  });
  it('parses Atom links and ignores off-origin entries', () => {
    const entries = parseFeed(
      '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>one</id><title>Vorlesung 1</title><link href="https://ilias.studium.kit.edu/goto.php/file/1"/></entry><entry><title>Unsafe</title><link href="https://evil.test/file/1"/></entry></feed>',
    );
    expect(entries).toHaveLength(1);
  });
  it('rejects login HTML, external entities and malformed XML', () => {
    for (const value of [
      '<html><body>Login</body></html>',
      '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss/>',
      '<rss>',
    ])
      expect(() => parseFeed(value)).toThrow();
  });
});
