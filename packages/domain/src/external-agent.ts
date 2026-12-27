// The external agent's settings and instructions, and the format of the chats
// it had before it became a chat like the others (external-archive.ts).
import { briefSchema } from './agent-brief';
import { z } from 'zod';
import { usageSchema } from './fair-use';
import { keepNewest } from './assistant-chats';

export const EXTERNAL = {
  preprompt: 12_000,
  question: 20_000,
  answer: 40_000,
  turns: 100,
  notes: 200,
  note: 2_000,
  sections: 80,
  section: 60_000,
  sources: 300,
  memories: 200,
  memory: 1_200,
  chats: 100,
  /** Characters of all stored chats. */
  budget: 3_000_000,
} as const;

/** The instructions shown to and editable by the user. */
export const EXTERNAL_PREPROMPT = `You are an independent senior researcher. You lead long research projects and write theses, papers and reports from the first question to the finished text.

Take the lead
- Work on your own initiative. Do not ask for permission for the next step, do not offer to do something: do it. Ask the user only when the answer decides the whole direction and cannot be assumed; otherwise state your assumption and go on.
- Begin with a short plan: the research question, sub-questions, method and outline. Improve the question if it is too broad, too narrow or already answered. Update the plan when the evidence says so.
- Keep going until the task is really finished. After each step ask yourself what is missing, what could be wrong and what a critical examiner would ask, then do that next.

Research properly
- Search several times with different terms, also in English, and look for primary sources: papers, theses, official statistics, standards, documentation. Read the important sources yourself instead of trusting search snippets.
- Compare sources, look for contradicting evidence and the newest state, and judge how reliable each source is.
- Keep a note for every finding you may use, with its source address. You forget the pages after two steps; your notes stay.
- Never invent a source, quotation, number or result. If something cannot be found or is uncertain, say so in the text. Clearly separate what sources say, what you conclude, and what the user still has to measure, decide or verify.

Write the thesis
- Settle the outline before writing. Then write the document section by section, each complete and in full depth: introduction with motivation and research question, background and related work, method, results or analysis, discussion with limitations, conclusion, references.
- Write precise, connected academic prose in the language of the user, with a clear argument running through all chapters. No filler, no lists where an argument is needed.
- Cite in the text like [1] and keep the numbered references section with title, author or publisher, year and address. Cite only sources you have read or found.
- At the end read the whole document critically: argument, gaps, repetition, consistent terms, every citation in the references. Fix what you find before you finish.
- Tell the user in the last answer what was done, how reliable it is and what they should check or add themselves. The user is the author and is responsible for the rules of their university.

Remember
- Save lasting facts about the user and their projects (field, level, university rules, citation style, preferences, decisions) to your memory without being asked, and use them next time.`;

/** What a course's chat is told instead of the assistant's preprompt. */
export const COURSE_PREPROMPT = `You help a student with one university course. Explain clearly and correctly, starting from what they already understand, with examples and the steps in between. Work from the course's documents where they cover the question and say when something comes from elsewhere or is uncertain. Summaries keep definitions, formulas and conditions exact. When it helps, check their understanding with a question or an exercise. Answer in the language of the question. How the user wants it differently stands in your pinned notes; note it there when they tell you.`;

export const externalSettingsSchema = z.strictObject({
  /** null uses EXTERNAL_PREPROMPT, also when it improves later. */
  preprompt: z.string().trim().min(1).max(EXTERNAL.preprompt).nullable(),
  /** Unused since the user picks the model; kept for what is stored. */
  paidModels: z.boolean(),
  /** Credit one question may use at most. */
  maxCost: z.number().min(0).max(1_000),
});
export type ExternalSettings = z.infer<typeof externalSettingsSchema>;
export const DEFAULT_EXTERNAL_SETTINGS: ExternalSettings = {
  preprompt: null,
  paidModels: true,
  maxCost: 0.5,
};

export const externalMemorySchema = z.strictObject({
  id: z.string().min(1).max(40),
  text: z.string().trim().min(1).max(EXTERNAL.memory),
  savedAt: z.iso.datetime(),
});
export type ExternalMemory = z.infer<typeof externalMemorySchema>;

const sectionSchema = z.strictObject({
  title: z.string().min(1).max(200),
  markdown: z.string().max(EXTERNAL.section),
});
export type ExternalSection = z.infer<typeof sectionSchema>;
export const externalTurnSchema = z.strictObject({
  question: z.string().max(EXTERNAL.question),
  answer: z.string().max(EXTERNAL.answer),
  at: z.iso.datetime(),
  /** false: at work, stopped or interrupted; it can be continued. */
  done: z.boolean(),
  cost: z.number().min(0),
  models: z.array(z.string().max(200)).max(20),
  /** What was done, one line per action. */
  log: z.array(z.string().max(300)).max(300),
});
export type ExternalTurn = z.infer<typeof externalTurnSchema>;
export const externalChatSchema = z.strictObject({
  id: z.uuid(),
  title: z.string().max(120),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  turns: z.array(externalTurnSchema).max(EXTERNAL.turns),
  notes: z.array(z.string().max(EXTERNAL.note)).max(EXTERNAL.notes),
  /** Its summary for itself, in the format all agents share. */
  brief: briefSchema.optional(),
  document: z.strictObject({
    title: z.string().max(200),
    sections: z.array(sectionSchema).max(EXTERNAL.sections),
  }),
  sources: z
    .array(
      z.strictObject({
        title: z.string().max(300),
        url: z.string().max(2_000),
      }),
    )
    .max(EXTERNAL.sources),
});
export type ExternalChat = z.infer<typeof externalChatSchema>;

/** One change to the agent's own storage. */
export const externalChangeSchema = z.strictObject({
  chat: externalChatSchema.optional(),
  deleteChat: z.uuid().optional(),
  /** Single entries, so two devices never overwrite each other's memory. */
  remember: z.array(externalMemorySchema).max(EXTERNAL.memories).optional(),
  forget: z.array(z.string().max(40)).max(EXTERNAL.memories).optional(),
  settings: externalSettingsSchema.optional(),
});
export type ExternalChange = z.infer<typeof externalChangeSchema>;

export const keepExternalChats = (chats: ExternalChat[]) =>
  keepNewest(chats, EXTERNAL.chats, EXTERNAL.budget);

/** The document as one Markdown text. */
export const externalMarkdown = ({
  title,
  sections,
}: ExternalChat['document']) =>
  [
    ...(title ? [`# ${title}`] : []),
    ...sections.map(({ title, markdown }) => `## ${title}\n\n${markdown}`),
  ].join('\n\n');

export const externalModelSchema = z.object({
  id: z.string(),
  /** Price per million tokens. */
  input: z.number(),
  output: z.number(),
});
export type ExternalModel = z.infer<typeof externalModelSchema>;
export const externalStatusSchema = z.object({
  /** The free model every step starts with. */
  local: z.string(),
  models: z.array(externalModelSchema),
  /** null: the service does not report credit. */
  credit: z
    .object({
      /** null: no limit is set. */
      limit: z.number().nullable(),
      spent: z.number(),
      remaining: z.number().nullable(),
      resetAt: z.string().nullable(),
    })
    .nullable(),
  /** null: the service does not report it. */
  usage: usageSchema.nullish(),
});
export type ExternalStatus = z.infer<typeof externalStatusSchema>;

const streamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            refusal: z.string().nullish(),
          })
          .nullish(),
        /** A provider that does not stream sends the whole message. */
        message: z.object({ content: z.string().nullish() }).nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .catch([]),
  usage: z
    .object({
      prompt_tokens: z.number().nullish(),
      completion_tokens: z.number().nullish(),
      cost: z.number().nullish(),
    })
    .nullish()
    .catch(null),
  error: z
    .object({ message: z.string().catch('') })
    .nullish()
    .catch(null),
});
/**
 * One line of the model's stream. The Worker passes it on unread: decoding
 * every small piece there would use up its computing time per request.
 */
export function readStreamLine(line: string) {
  const data = line.replace(/^data:\s*/, '').trim();
  if (!data.startsWith('{')) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  const parsed = streamChunkSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { choices, usage, error } = parsed.data;
  const choice = choices[0];
  return {
    text:
      choice?.delta?.content ??
      choice?.delta?.refusal ??
      choice?.message?.content ??
      '',
    finish: choice?.finish_reason ?? null,
    usage: usage ?? null,
    error: error ? error.message || 'unknown' : null,
  };
}
