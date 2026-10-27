import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { identifyLink, KIT_ORIGIN } from './index';
export interface FeedEntry {
  id: string;
  title: string;
  url: string;
  publishedAt: string | null;
}
export function validFeedUrl(raw: string) {
  try {
    const u = new URL(raw);
    return (
      u.origin === KIT_ORIGIN &&
      u.pathname === '/feed.php' &&
      !u.username &&
      !u.password &&
      !u.hash
    );
  } catch {
    return false;
  }
}
export function parseFeed(xml: string): FeedEntry[] {
  if (
    xml.length > 1_000_000 ||
    /<!DOCTYPE|<!ENTITY/i.test(xml) ||
    XMLValidator.validate(xml) !== true
  )
    throw new Error('Ungültiger oder zu großer Feed');
  const parsed: unknown = new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    trimValues: true,
  }).parse(xml);
  if (!parsed || typeof parsed !== 'object')
    throw new Error('Kein RSS/Atom-Feed');
  const root = parsed as Record<string, unknown>;
  const rss = root.rss as { channel?: { item?: unknown } } | undefined;
  const atom = root.feed as { entry?: unknown } | undefined;
  if (!rss && !atom) throw new Error('Kein RSS/Atom-Feed');
  const raw = rss?.channel?.item ?? atom?.entry ?? [];
  const entries = Array.isArray(raw) ? raw : [raw];
  return entries.slice(0, 500).flatMap((v: unknown) => {
    if (!v || typeof v !== 'object') return [];
    const item = v as Record<string, unknown>;
    const links = Array.isArray(item.link) ? item.link : [item.link];
    const materialLinks = new Set<string>();
    for (const candidate of links) {
      const href =
        typeof candidate === 'string'
          ? candidate
          : candidate && typeof candidate === 'object'
            ? '@_href' in candidate
              ? String(candidate['@_href'])
              : null
            : null;
      if (href && identifyLink(href, KIT_ORIGIN)) {
        materialLinks.add(identifyLink(href, KIT_ORIGIN)!.url);
      }
    }
    // ILIAS news may link to material from its description instead of the entry URL.
    for (const field of [item.description, item.summary, item.content]) {
      const text =
        typeof field === 'string'
          ? field
          : field && typeof field === 'object' && '#text' in field
            ? String(field['#text'])
            : '';
      for (const match of text.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
        const link = identifyLink(match[1]!.replace(/&amp;/g, '&'), KIT_ORIGIN);
        if (link) materialLinks.add(link.url);
      }
    }
    if (!materialLinks.size) return [];
    const title =
      typeof item.title === 'string'
        ? item.title
        : typeof item.title === 'object' && item.title && '#text' in item.title
          ? String(item.title['#text'])
          : 'ILIAS-Neuigkeit';
    const rawDate = item.pubDate ?? item.published;
    const date = typeof rawDate === 'string' ? new Date(rawDate) : null;
    const id =
      typeof item.guid === 'string'
        ? item.guid
        : typeof item.id === 'string'
          ? item.id
          : [...materialLinks][0]!;
    return [...materialLinks].map((link) => ({
      id: id.slice(0, 1000),
      title: title.replace(/<[^>]*>/g, '').slice(0, 300),
      url: link,
      publishedAt: date && !isNaN(date.getTime()) ? date.toISOString() : null,
    }));
  });
}
