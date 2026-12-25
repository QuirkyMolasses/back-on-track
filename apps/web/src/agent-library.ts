// Picks from the external agent's work what fits the assistant's task.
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
): { library: AgentLibrary; used: string[] } | null {
  if (!chats.length && !memory.length) return null;
  const newest = [...chats].sort((a, b) =>
    b.updated_at.localeCompare(a.updated_at),
  );
  const parts = newest.flatMap((chat) =>
    researchParts(chat).map((part) => ({
      ...part,
      title: researchTitle(chat),
    })),
  );
  const chosen = contextForQuestion(
    parts.flatMap(({ name, text }, index) =>
      documentExcerpts(text, index, 'global').map((excerpt) => ({
        ...excerpt,
        text: excerpt.text.replace(`[Source ${index}]`, () => `[${name}]`),
      })),
    ),
    about,
    new Map(parts.map(({ name }, index) => [index, name])),
    LIBRARY.excerpts,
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
        .slice(0, LIBRARY.excerpts),
      memory: libraryMemory(memory),
    },
    used: [...new Set(chosen.map(({ source }) => parts[source]!.title))],
  };
}

/** Never stops the assistant: without it, it answers from the rest. */
export const readLibrary = (vault: PrivateVaultController, about: string) =>
  vault
    .api('/api/external', 'GET')
    .then((raw) => {
      const { chats, memory } = storedSchema.parse(raw);
      return libraryFor(chats, memory, about);
    })
    .catch(() => null);
