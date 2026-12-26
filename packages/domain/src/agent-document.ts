import { z } from 'zod';

/**
 * Documents the assistant writes. They are Markdown: readable as plain
 * text, rendered as a formatted page in the app, opened by any notes app
 * (Obsidian, GitHub, Notion, VS Code) and printable to PDF.
 */
export const AGENT_DOCUMENT = {
  title: 200,
  /** Written section by section; one reply holds far less. */
  markdown: 2_000_000,
  /** What tabs opened before long documents can read. */
  before: { title: 120, markdown: 60_000 },
} as const;

export const agentDocumentSchema = z.strictObject({
  title: z.string().trim().min(1).max(AGENT_DOCUMENT.title),
  markdown: z.string().trim().min(1).max(AGENT_DOCUMENT.markdown),
});
export type AgentDocument = z.infer<typeof agentDocumentSchema>;
/** Tabs opened before long documents cannot read this one. */
export const longDocument = ({ title, markdown }: AgentDocument) =>
  markdown.length > AGENT_DOCUMENT.before.markdown ||
  title.length > AGENT_DOCUMENT.before.title;

/** Sent with every agent request, whatever system prompt the user has set. */
export const AGENT_DOCUMENT_NOTE =
  'When the task asks you to write, draft or create a document, file, summary sheet, notes, plan, letter or similar, also return "document": {"title": "short title", "markdown": "the complete document in Markdown"} next to answer and proposals. Then keep answer to one or two sentences about the document. Use headings, lists and tables where they help. Leave document out for ordinary questions. The app shows the document as a card with buttons to download it as PDF or Markdown, copy it, print it and add it to the documents of the project, and lists it permanently under Documents as "Written by the assistant". So never say that a document cannot be downloaded or exists only in the chat.';

/** A safe file name for a document: its title, without path characters. */
export function documentFileName(title: string, extension = 'md') {
  const base = title
    .normalize('NFC')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .trim();
  return `${base || 'Document'}.${extension}`;
}
