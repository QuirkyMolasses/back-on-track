import { z } from 'zod';
import { inline, readableWebAddress } from './web-search';

/**
 * Links in a question are opened by the browser extension: web pages are
 * read as text, PDF and Word files are handed to the app, which extracts
 * their text locally like an uploaded document.
 */
export const WEB_LINKS = {
  /** Links opened for one question. */
  count: 3,
  /** Characters of one page or file the agent receives. */
  pageChars: 20_000,
  /** Bytes of one linked file the extension downloads at most. */
  fileBytes: 15 * 1024 * 1024,
} as const;

const linkedUrl = z
  .string()
  .max(2_000)
  .refine((url) => readableWebAddress(url));

export const linkedPageSchema = z.strictObject({
  title: z.string().max(300),
  url: linkedUrl,
  text: z.string().max(WEB_LINKS.pageChars),
});
export type LinkedPage = z.infer<typeof linkedPageSchema>;

/** The public HTTPS links in a text, in order, without duplicates. */
export function linksInText(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/https:\/\/[^\s<>"'`]+/gi)) {
    // Punctuation that ends a sentence is not part of the address.
    let url = match[0].replace(/[.,;:!?]+$/, '');
    if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
    if (!readableWebAddress(url) || found.includes(url)) continue;
    found.push(url);
    if (found.length === WEB_LINKS.count) break;
  }
  return found;
}

/** A link on a page, with its text. */
export const pageLinkSchema = z.strictObject({
  text: z.string().max(300),
  url: linkedUrl,
});
export type PageLink = z.infer<typeof pageLinkSchema>;
const PAGE_LINKS = 400;

export const readLinksRequestSchema = z.strictObject({
  kind: z.literal('back-on-track/read-links'),
  version: z.literal(1),
  nonce: z.uuid(),
  urls: z.array(linkedUrl).min(1).max(WEB_LINKS.count),
  /** Also return the links of each page. */
  links: z.literal(true).optional(),
});
export type ReadLinksRequest = z.infer<typeof readLinksRequestSchema>;

export const linkedFileTypes = ['pdf', 'docx'] as const;
export const linkResultSchema = z.union([
  z.strictObject({
    url: linkedUrl,
    title: z.string().max(300),
    text: z.string().max(WEB_LINKS.pageChars),
    links: z.array(pageLinkSchema).max(PAGE_LINKS).optional(),
  }),
  z.strictObject({
    url: linkedUrl,
    file: z.strictObject({
      type: z.enum(linkedFileTypes),
      /** Base64 of the file's bytes. */
      data: z.string().max(Math.ceil(WEB_LINKS.fileBytes / 3) * 4 + 4),
    }),
  }),
  z.strictObject({ url: linkedUrl, error: z.string().max(200) }),
]);
export type LinkResult = z.infer<typeof linkResultSchema>;

export const readLinksResponseSchema = z.object({
  version: z.literal(1),
  nonce: z.uuid(),
  ok: z.boolean(),
  pages: z.array(linkResultSchema).max(WEB_LINKS.count).optional(),
  /** permission: web access is not allowed in the extension yet. */
  error: z.enum(['permission', 'failed']).optional(),
  detail: z.string().max(200).optional(),
});
export type ReadLinksResponse = z.infer<typeof readLinksResponseSchema>;

/** The public links of a page with their text, without duplicates. */
export function pageLinks(html: string, base: string): PageLink[] {
  const found = new Map<string, PageLink>();
  for (const match of html.matchAll(
    /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    // Parts of a card (title, company) are separate words, bold text is not.
    const text = inline(
      match[3]!.replace(/<(?!\/?(?:b|i|em|strong|mark)\b)[^>]*>/gi, ' '),
    ).slice(0, 300);
    if (text.length < 3) continue;
    let url: string;
    try {
      const target = new URL(inline(match[1] ?? match[2]!), base);
      target.hash = '';
      url = target.href;
    } catch {
      continue;
    }
    if (url.length > 2_000 || !readableWebAddress(url) || found.has(url))
      continue;
    found.set(url, { text, url });
    if (found.size === PAGE_LINKS) break;
  }
  return [...found.values()];
}
