import { z } from 'zod';
import { addDays, todayInBerlin } from './dates';

/**
 * Web search for the assistant. The browser extension searches and reads
 * the pages in the user's own browser (no search account, no key); the
 * agent then receives the page text as untrusted reference data.
 */
export const WEB_SEARCH = {
  /** Pages read for one question. */
  results: 3,
  /** Searches in one reply: what they find fits into the next request. */
  perReply: 5,
  /** Characters of page text the agent receives per page. */
  pageChars: 6_000,
  query: 300,
  /** Bytes read from one page at most. */
  pageBytes: 1_500_000,
} as const;

/** The search results page the extension reads. */
export const SEARCH_ENGINE = 'https://html.duckduckgo.com/html/';
/** Host access the extension needs: the search engine and the result pages. */
export const WEB_SEARCH_ORIGINS = ['https://*/*'];

export const webSourceSchema = z.strictObject({
  title: z.string().max(300),
  url: z
    .string()
    .max(2_000)
    .refine((url) => readableWebAddress(url)),
  text: z.string().max(WEB_SEARCH.pageChars),
});
export type WebSource = z.infer<typeof webSourceSchema>;

export const webSearchRequestSchema = z.strictObject({
  kind: z.literal('back-on-track/web-search'),
  version: z.literal(1),
  nonce: z.uuid(),
  query: z.string().trim().min(1).max(WEB_SEARCH.query),
});
export type WebSearchRequest = z.infer<typeof webSearchRequestSchema>;

export const webSearchResponseSchema = z.object({
  version: z.literal(1),
  nonce: z.uuid(),
  ok: z.boolean(),
  results: z.array(webSourceSchema).max(WEB_SEARCH.results).optional(),
  /** permission: web access is not allowed in the extension yet. */
  error: z.enum(['permission', 'failed']).optional(),
  /** A short technical reason for a failed search, shown to the user. */
  detail: z.string().max(200).optional(),
});
export type WebSearchResponse = z.infer<typeof webSearchResponseSchema>;

/**
 * Public HTTPS pages only: no credentials in the address, no IP addresses
 * and no local names, so a search result cannot point the browser at the
 * user's router or other devices.
 */
export function readableWebAddress(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    (url.port === '' || url.port === '443') &&
    host.includes('.') &&
    !/^[\d.]+$/.test(host) &&
    !host.startsWith('[') &&
    !/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(host)
  );
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
function decodeEntities(text: string) {
  return text.replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : '';
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}
export const inline = (html: string) =>
  decodeEntities(html.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();

/** Search results in the order the engine lists them, adverts left out. */
export function parseSearchResults(html: string) {
  const results: { title: string; url: string; snippet: string }[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b/).slice(1);
  for (const block of blocks) {
    if (/^[^>]*result--ad/.test(block)) continue;
    const link = block.match(
      /<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/,
    );
    if (!link) continue;
    const url = resultAddress(decodeEntities(link[1]!));
    if (!url || !readableWebAddress(url)) continue;
    // Adverts lead through the engine's own counter, also when unmarked.
    if (/(^|\.)duckduckgo\.com$/.test(new URL(url).hostname)) continue;
    if (results.some((result) => result.url === url)) continue;
    const snippet = block.match(
      /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/,
    );
    results.push({
      title: inline(link[2]!).slice(0, 300),
      url,
      snippet: snippet ? inline(snippet[1]!).slice(0, 600) : '',
    });
  }
  return results;
}

/** The engine links through a redirect; the real address is in `uddg`. */
function resultAddress(href: string) {
  try {
    const url = new URL(href, 'https://duckduckgo.com');
    if (url.hostname.endsWith('duckduckgo.com')) {
      if (url.pathname !== '/l/') return null;
      return url.searchParams.get('uddg');
    }
    return url.href;
  } catch {
    return null;
  }
}

/** The readable text of a page: title and body, without code and menus. */
export function pageText(html: string, limit: number = WEB_SEARCH.pageChars) {
  const title = inline(
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '',
  );
  const main =
    html.match(/<main[\s>][\s\S]*?<\/main>/i)?.[0] ??
    html.match(/<article[\s>][\s\S]*?<\/article>/i)?.[0] ??
    html.match(/<body[\s>][\s\S]*<\/body>/i)?.[0] ??
    html;
  const text = decodeEntities(
    main
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(
        /<(script|style|noscript|svg|template|iframe|nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi,
        ' ',
      )
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
  return { title: title.slice(0, 300), text: text.slice(0, limit) };
}

/**
 * Sent when the app can search and open pages: the agent decides whether it
 * needs the web and goes on, step by step, until it can answer well.
 */
export const AGENT_RESEARCH_NOTE = `The app can search the web and open pages for you, in several steps. If a good answer needs current or outside information that reference does not contain (news, prices, schedules, opening hours, recent events or releases, laws, facts you are not sure of), do not guess. To search, return "search": ["a short search query"], with up to ${WEB_SEARCH.perReply} queries that are searched at the same time; only words the user wrote, that are on the web pages you were given or that name the date of today or the next seven days are sent, others are dropped; so for "today" or "this weekend" write the date itself. To open pages in full, return "read": ["https://..."] with up to 3 addresses copied exactly from reference.addresses. Everything one reply asks for runs at the same time, so put what does not depend on each other into the same reply, from the first one on, instead of one search per reply. With either, "answer" is one short sentence saying what you are looking up. The app does it and asks you again with everything found in reference.web and reference.links. Go on until you have what a good answer needs: look for another angle or open the most promising page when something is missing or sources disagree. When two sources contradict each other on something that matters for the answer and can be checked (a place, time, price), open the primary source, such as the organiser's or provider's own page, before you answer; only if that does not settle it, give both and say so. Then answer without "search" and "read". There is no limit of steps: you decide how long to go on. A simple question needs few; when the user asks for thorough or open-ended research, go on for as long as you find something new, change the angle when a trail ends, and do not stop to ask whether to continue. Older pages leave the reference as you go on, so write down what matters at once (notes, brief). Also search when the user wants websites watched daily (jobs, flats, prices, news) but named no pages: find suitable pages yourself instead of asking for them. Do not search for general knowledge you are sure of, writing, other planning, or questions about the user's own documents, projects or memory.`;

export const searchQuerySchema = z.string().trim().min(2).max(WEB_SEARCH.query);

const words = (text: string) =>
  text.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.+#-]*/gu) ?? [];

/** The words of a public page, for later searches. */
export const pageWords = (text: string) => words(text);

/**
 * Today and the next seven days in words and numbers. Everyone knows the date,
 * so it says nothing about the user, and "today" finds little without it.
 */
export const dateWords = (today: string) =>
  Array.from({ length: 8 }, (_, days) => addDays(today, days)).flatMap(
    (date) => {
      const [year, month, day] = date.split('-').map(Number);
      const names = ['de', 'en', 'tr'].flatMap((language) =>
        [
          { weekday: 'long' as const },
          { month: 'long' as const },
          { month: 'short' as const },
        ].map((part) =>
          new Intl.DateTimeFormat(language, {
            ...part,
            timeZone: 'UTC',
          }).format(new Date(`${date}T00:00:00Z`)),
        ),
      );
      return words(
        [
          ...names,
          ...[date, date.split('-').reverse().join('.'), year, day],
          ...[`${day}.`, `${day}.${month}.`, `${day}.${month}.${year}`],
        ].join(' '),
      );
    },
  );

/**
 * The query actually sent to the search engine. Only words the user typed in
 * this chat, that stand on public pages read for it or that name a day of this
 * week may leave the browser, so
 * the agent's query keeps just those; what stands only in memory or documents
 * never reaches the search engine. Without any such word the question itself is
 * searched.
 */
export function searchQueryFrom(
  agentQuery: string,
  typed: string[],
  question: string,
  /** Words of public pages read for this question (`pageWords`). */
  found: ReadonlySet<string> = new Set(),
  today = todayInBerlin(),
) {
  const allowed = new Set([
    ...typed.flatMap(words),
    ...found,
    ...dateWords(today),
  ]);
  const kept = words(agentQuery).filter((word) => allowed.has(word));
  return (kept.length ? kept.join(' ') : question.trim()).slice(
    0,
    WEB_SEARCH.query,
  );
}
