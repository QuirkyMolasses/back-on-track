// Chats the external agent had before it became a chat like the others. They
// stay stored as they were; here they are read as ordinary chats and back.
import { AGENT_DOCUMENT } from './agent-document';
import type { AssistantChat } from './assistant-chats';
import { externalMarkdown, type ExternalChat } from './external-agent';
import { documentSections } from './long-document';

const sourceLine = ({ title, url }: { title: string; url: string }) =>
  `${title.slice(0, 200)} — ${url}`;

export function archivedChat(chat: ExternalChat): AssistantChat {
  const markdown = externalMarkdown(chat.document).slice(
    0,
    AGENT_DOCUMENT.markdown,
  );
  return {
    id: chat.id,
    scope: 'external',
    title: chat.title,
    created_at: chat.created_at,
    updated_at: chat.updated_at,
    turns: chat.turns.map(({ question, answer, at }, index) => ({
      ...{ question, answer, at },
      sources: [],
      // They belonged to the chat, so they are shown with its last answer.
      ...(index === chat.turns.length - 1 && {
        sources: chat.sources
          .map(sourceLine)
          .filter((line) => line.length <= 1_000)
          .slice(-100),
        ...(markdown.trim() && {
          document: {
            title: (chat.document.title || chat.title || 'Document').slice(
              0,
              AGENT_DOCUMENT.title,
            ),
            markdown,
          },
        }),
        ...(chat.brief && { brief: chat.brief }),
      }),
    })),
  };
}

/** A chat of the external agent, as the library reads researches. */
export function asResearch(chat: AssistantChat): ExternalChat {
  const document = [...chat.turns]
    .reverse()
    .find((turn) => turn.document)?.document;
  return {
    ...{ id: chat.id, title: chat.title, notes: [] },
    ...{ created_at: chat.created_at, updated_at: chat.updated_at },
    turns: chat.turns.map(({ question, answer, at }) => ({
      ...{ question, answer, at, done: true, cost: 0, models: [], log: [] },
    })),
    document: {
      title: document?.title ?? '',
      sections: document ? documentSections(document.markdown) : [],
    },
    sources: chat.turns.flatMap(({ sources }) =>
      sources.flatMap((source) => {
        const found = /^(.*) — (https?:\/\/\S+)$/.exec(source);
        return found ? [{ title: found[1]!, url: found[2]! }] : [];
      }),
    ),
  };
}
