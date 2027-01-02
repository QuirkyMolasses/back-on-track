// The recorded chats a chat may open, word for word: its own earlier messages
// and the other chats within its reach. Only their titles are handed over;
// the agent opens or finds what it needs (agent-desk.ts).
import { z } from 'zod';
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import {
  assistantChatSchema,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import { archivedChat } from '../../../packages/domain/src/external-archive';
import { externalChatSchema } from '../../../packages/domain/src/external-agent';
import { namedPhotos } from '../../../packages/domain/src/photos';
import {
  keptReportSchema,
  reportId,
  runLine,
  type KeptReport,
} from '../../../packages/domain/src/subagents';
import { textParts, type Openable } from './agent-desk';
import type { PrivateVaultController } from './private-vault-controller';

/**
 * The same reach as for memories: the general assistant reads every chat, a
 * project or course its own ones. Everyone reads the external agent's work,
 * which itself sees nothing else.
 */
export const mayReadChat = (scope: AgentScope, chat: AgentScope) =>
  chat === scope || chat === 'external' || scope === 'personal';

const transcript = ({ turns }: AssistantChat) =>
  turns
    .map(({ at, question, answer, document }) =>
      [
        `[${at.slice(0, 16).replace('T', ' ')} UTC] User: ${namedPhotos(question)}`,
        `Assistant: ${answer}`,
        ...(document
          ? [`Document "${document.title}":\n${document.markdown}`]
          : []),
      ].join('\n\n'),
    )
    .join('\n\n');

/** Newest first; `current` is the chat that asks. */
export const chatThings = (
  chats: AssistantChat[],
  scope: AgentScope,
  current?: string,
): Openable[] =>
  chats
    .filter((chat) => chat.turns.length && mayReadChat(scope, chat.scope))
    .sort(
      (a, b) =>
        Number(b.id === current) - Number(a.id === current) ||
        b.updated_at.localeCompare(a.updated_at),
    )
    .map((chat) => ({
      id: `chat:${chat.id.slice(0, 8)}`,
      title:
        `${chat.id === current ? 'This chat' : `Chat in ${chat.scope}`}, ${chat.updated_at.slice(0, 10)}: ${chat.title}`.slice(
          0,
          160,
        ),
      parts: textParts(transcript(chat)),
    }));

/** What subagents reported for earlier questions; those of this chat first. */
export const reportThings = (
  reports: KeptReport[],
  scope: AgentScope,
  current?: string,
): Openable[] =>
  reports
    .filter((report) => mayReadChat(scope, report.scope))
    .sort(
      (a, b) =>
        Number(b.chatId === current) - Number(a.chatId === current) ||
        b.at.localeCompare(a.at),
    )
    .map(({ id, at, title, task, text, run }) => ({
      id: reportId(id),
      title: `Report, ${at.slice(0, 10)}: ${title}`.slice(0, 160),
      parts: textParts(
        [
          text,
          ...(run
            ? [
                `Counted by the app: ${runLine(run)}`,
                ...(run.unchecked
                  ? [`Found but not opened:\n${run.unchecked.join('\n')}`]
                  : []),
              ]
            : []),
          `The task was: ${task}`,
        ].join('\n\n'),
      ),
    }));

/** Keeps one; that it cannot be kept does not stop the work. */
export const keepReport =
  (
    vault: PrivateVaultController,
    { scope, chatId }: Pick<KeptReport, 'scope' | 'chatId'>,
  ) =>
  (report: Omit<KeptReport, 'scope' | 'chatId' | 'at'>) =>
    void Promise.resolve(
      vault.api('/api/assistant/reports', 'PUT', [
        { ...report, scope, chatId, at: new Date().toISOString() },
      ]),
    ).catch(() => {});

/** Never stops the assistant: without them, it answers from the rest. */
export const readOldChats = async (
  vault: PrivateVaultController,
  scope: AgentScope,
  current?: string,
): Promise<Openable[]> => {
  const chats = Promise.all([
    vault.api('/api/assistant/chats', 'GET'),
    vault.api('/api/external', 'GET'),
  ]).then(([recorded, archive]) => {
    const { chats } = z
      .object({ chats: z.array(assistantChatSchema) })
      .parse(recorded);
    const known = new Set(chats.map(({ id }) => id));
    const older = z
      .object({ chats: z.array(externalChatSchema) })
      .parse(archive)
      .chats.filter(({ id }) => !known.has(id))
      .map(archivedChat);
    return chatThings([...chats, ...older], scope, current);
  });
  const reports = Promise.resolve(
    vault.api('/api/assistant/reports', 'GET'),
  ).then((kept) =>
    reportThings(
      z.object({ reports: z.array(keptReportSchema) }).parse(kept).reports,
      scope,
      current,
    ),
  );
  const read = await Promise.allSettled([chats, reports]);
  return read.flatMap((part) =>
    part.status === 'fulfilled' ? part.value : [],
  );
};
