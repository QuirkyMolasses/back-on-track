import { z } from 'zod';
import { readableWebAddress } from './web-search';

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

export const readLinksRequestSchema = z.strictObject({
  kind: z.literal('back-on-track/read-links'),
  version: z.literal(1),
  nonce: z.uuid(),
  urls: z.array(linkedUrl).min(1).max(WEB_LINKS.count),
});
export type ReadLinksRequest = z.infer<typeof readLinksRequestSchema>;

export const linkedFileTypes = ['pdf', 'docx'] as const;
export const linkResultSchema = z.union([
  z.strictObject({
    url: linkedUrl,
    title: z.string().max(300),
    text: z.string().max(WEB_LINKS.pageChars),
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
