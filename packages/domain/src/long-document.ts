// Long documents, written section by section. One reply holds only a few
// pages; the app puts them together, so a document can be as long as needed.
import { z } from 'zod';

export const LONG_DOCUMENT = {
  sections: 80,
  section: 60_000,
  /** Sections in one reply. */
  perReply: 6,
} as const;

/** A section as the model returns it. */
export const offeredSectionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  markdown: z.string().max(LONG_DOCUMENT.section).default(''),
  /** Continue it instead of replacing it. */
  append: z.boolean().optional().catch(undefined),
  remove: z.boolean().optional().catch(undefined),
  /** Where a new one goes; at the end without it. */
  after: z.string().max(200).optional().catch(undefined),
});
export type OfferedSection = z.infer<typeof offeredSectionSchema>;
export type Section = { title: string; markdown: string };

/** What the agent sees of the document it is writing. */
export const outlineSchema = z.strictObject({
  title: z.string().max(200),
  sections: z
    .array(
      z.strictObject({
        title: z.string().max(200),
        words: z.number().int().min(0),
        ends: z.string().max(200),
      }),
    )
    .max(LONG_DOCUMENT.sections),
});

export const LONG_DOCUMENT_NOTE = `Write a long document (a thesis, a report, anything beyond about three pages) section by section: return "sections": [{"title": "1 Introduction", "markdown": "text without the title"}] (at most ${LONG_DOCUMENT.perReply} per reply) and once "documentTitle", in any reply, also together with "search", "read" or "open". The app keeps them; reference.writing lists what is there. The same title replaces a section, "append": true continues it, "remove": true deletes it, "after": "title" places a new one. Open a section by its id ("section:1") from reference.contents before you change it. The sections are the document: do not return "document" as well. A reply with sections is never the last one: the app asks you again. When the document is complete, answer without sections.`;

/** Splits a document at its second-level headings; the rest is kept. */
export function documentSections(markdown: string): Section[] {
  const parts = markdown.replace(/\r/g, '').split(/^## (?!#)/m);
  const intro = parts[0]!.replace(/^# [^\n]*\n?/, '').trim();
  return [
    ...(intro ? [{ title: '', markdown: intro }] : []),
    ...parts.slice(1).map((part) => {
      const end = part.indexOf('\n');
      return {
        title: (end < 0 ? part : part.slice(0, end)).trim().slice(0, 200),
        markdown: end < 0 ? '' : part.slice(end + 1).trim(),
      };
    }),
  ];
}

export const joinSections = (title: string, sections: Section[]) =>
  [
    ...(title ? [`# ${title}`] : []),
    ...sections.map((section) =>
      section.title
        ? `## ${section.title}\n\n${section.markdown}`
        : section.markdown,
    ),
  ].join('\n\n');

export function changeSections(
  sections: Section[],
  changes: OfferedSection[],
): Section[] {
  const next = [...sections];
  const find = (title: string) =>
    next.findIndex((item) => item.title.toLowerCase() === title.toLowerCase());
  for (const { title, markdown, append, remove, after } of changes) {
    const index = find(title);
    if (remove) {
      if (index >= 0) next.splice(index, 1);
      continue;
    }
    if (!markdown.trim()) continue;
    const before = index >= 0 ? next[index]!.markdown : '';
    const section = {
      title: index >= 0 ? next[index]!.title : title,
      markdown: (append && before
        ? // A text cut off inside a sentence goes on in the same line.
          `${before}${/[\p{L}\p{N},;(-]$/u.test(before) ? ' ' : '\n\n'}${markdown.trim()}`
        : markdown.trim()
      ).slice(0, LONG_DOCUMENT.section),
    };
    if (index >= 0) next[index] = section;
    else if (next.length < LONG_DOCUMENT.sections) {
      const place = after ? find(after) : -1;
      next.splice(place >= 0 ? place + 1 : next.length, 0, section);
    }
  }
  return next;
}
