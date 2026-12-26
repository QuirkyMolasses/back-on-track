// Picks from the external agent's work what fits the assistant's task.
import { assistantChatSchema } from '../../../packages/domain/src/assistant-chats';
import { asResearch } from '../../../packages/domain/src/external-archive';
import { knowledgeOf, noteBox } from './knowledge';
import { z } from 'zod';
import {
  LIBRARY,
  libraryIndex,
  libraryMemory,
  researchParts,
  researchTitle,
  type AgentLibrary,
} from '../../../packages/domain/src/agent-library';
import {
  externalChatSchema,
  externalMemorySchema,
  type ExternalChat,
  type ExternalMemory,
} from '../../../packages/domain/src/external-agent';
import { openableDocuments, type Openable } from './agent-desk';
import { contextForQuestion, documentExcerpts } from './course-context';
import type { PrivateVaultController } from './private-vault-controller';

const storedSchema = z.object({
  chats: z.array(externalChatSchema),
  memory: z.array(externalMemorySchema),
});

/** `used` names the researches whose text is included. */
export function libraryFor(
  chats: ExternalChat[],
  memory: ExternalMemory[],
  about: string,
): { library: AgentLibrary; used: string[]; things: Openable[] } | null {
  if (!chats.length && !memory.length) return null;
  const newest = [...chats].sort((a, b) =>
    b.updated_at.localeCompare(a.updated_at),
  );
  const parts = newest.flatMap((chat) =>
    researchParts(chat).map((part, index) => ({
      ...part,
      id: `research:${chat.id.slice(0, 8)}/${index + 1}`,
      title: researchTitle(chat),
    })),
  );
  const excerpts = parts.flatMap(({ name, text }, index) =>
    documentExcerpts(text, index, 'global').map((excerpt) => ({
      ...excerpt,
      text: excerpt.text.replace(`[Source ${index}]`, () => `[${name}]`),
    })),
  );
  const chosen = contextForQuestion(
    excerpts,
    about,
    new Map(parts.map(({ name }, index) => [index, name])),
    LIBRARY.start,
  )
    // Chosen by how well they fit, but read in their own order.
    .map((excerpt, index) => ({ excerpt, index }))
    .sort((a, b) => a.excerpt.source - b.excerpt.source || a.index - b.index)
    .map(({ excerpt }) => excerpt);
  return {
    library: {
      researches: libraryIndex(newest),
      excerpts: chosen
        .map(({ text }) => text)
        .join('\n\n')
        .slice(0, LIBRARY.start),
      memory: libraryMemory(memory),
    },
    things: openableDocuments(
      excerpts,
      chosen,
      new Map(parts.map(({ name }, index) => [index, name])),
      new Map(),
    ).map((thing, index) => ({ ...thing, id: parts[index]!.id })),
    used: [...new Set(chosen.map(({ source }) => parts[source]!.title))],
  };
}

/** Never stops the assistant: without it, it answers from the rest. */
export const readLibrary = (vault: PrivateVaultController, about: string) =>
  Promise.all([
    vault.api('/api/external', 'GET'),
    vault.api('/api/assistant/chats', 'GET'),
    knowledgeOf('external').read(vault),
  ])
    .then(([raw, recorded, notes]) => {
      const { chats, memory } = storedSchema.parse(raw);
      const newer = z
        .object({ chats: z.array(assistantChatSchema) })
        .parse(recorded)
        .chats.filter(({ scope }) => scope === 'external');
      const moved = new Set(newer.map(({ id }) => id));
      const found = libraryFor(
        [...newer.map(asResearch), ...chats.filter(({ id }) => !moved.has(id))],
        memory,
        about,
      );
      const things = noteBox(vault, notes, 'external')
        .look(about)
        .things.slice(0, 40)
        .map((thing) => ({ ...thing, id: `research:${thing.id}` }));
      return found
        ? { ...found, things: [...found.things, ...things] }
        : things.length
          ? {
              library: { researches: [], excerpts: '', memory: '' },
              ...{ used: [], things },
            }
          : null;
    })
    .catch(() => null);
