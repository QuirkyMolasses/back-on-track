// What the experimental agent answers to a chat: the same question, history,
// preprompt, documents, memory and models, but requests put together its own
// way (EXPERIMENTAL in packages/domain/src/context-plan.ts). It works on a copy
// of the vault, so nothing it writes reaches the real one.
import { EXPERIMENTAL } from '../../../packages/domain/src/context-plan';
import { answerTurn, type Question } from './ask';
import {
  conversation,
  experimentKey,
  runTurn,
  stopTurn,
  type Conversation,
} from './assistant-runs';
import { privateContentApi } from './private-content-api';
import { PrivateContentDatabase } from './private-content-db';
import type { PrivateVaultController } from './private-vault-controller';

/** A copy in memory. Passwords and keys are not in it. */
export async function copyOf(vault: PrivateVaultController) {
  const { tables } = await vault.inspect();
  const { account } = vault;
  const database = new PrivateContentDatabase(account, { version: 1, tables });
  const api = async (path: string, method = 'GET', body?: unknown) =>
    privateContentApi(database, path, method, body);
  return {
    ...{ account, unlocked: true, revision: 1, listeners: new Set() },
    ...{ api, peek: (path: string) => api(path) },
  } as unknown as PrivateVaultController;
}

/** The newest question of a chat: the one at work, else the last answered. */
export function newest({ draft, turns }: Conversation) {
  if (draft?.question) return { index: turns.length, question: draft.question };
  const last = turns.at(-1);
  return last ? { index: turns.length - 1, question: last.question } : null;
}
type Asked = { index: number; question: string };
/** Which questions of the chat its own turns answer, by its own chat. */
const asked = new Map<string, number[]>();
export const askedOf = (own: Conversation) => asked.get(own.chatId) ?? [];
/** The last one it was given; its words are only kept with its chat. */
const latest = (own: Conversation): Asked | undefined => {
  const all = askedOf(own);
  return all.length
    ? {
        index: all.at(-1)!,
        question:
          own.turns[all.length - 1]?.question ??
          own.draft?.question ??
          own.failed?.question ??
          '',
      }
    : undefined;
};
/** Messages added meanwhile are part of a question once it is answered. */
const isSame = (one: Asked | undefined, other: Asked) =>
  one?.index === other.index && other.question.startsWith(one.question);

/** Answers the newest question of a chat, unless it has or is at it. */
export function keepUp(
  main: string,
  wanted: Question,
  options: {
    /** Also a question that was answered before it was opened. */
    last?: boolean;
    again?: boolean;
  } = {},
) {
  const chat = conversation(main);
  const { chatId } = chat;
  const key = experimentKey(main, chatId);
  const own = conversation(key);
  const next = newest(chat);
  if (own.phase !== 'idle') {
    // The real one was stopped or asked anew: there is nothing to compare.
    const current = latest(own);
    if (current && !(next && next.index > current.index))
      if (!next || !isSame(current, next)) letGo(main, chatId);
    return;
  }
  if (!next || (!options.again && isSame(latest(own), next))) return;
  // Looking through old chats asks nothing.
  if (!chat.draft && !askedOf(own).length && !options.last && !options.again)
    return;
  asked.set(own.chatId, [
    ...askedOf(own).slice(0, own.turns.length),
    next.index,
  ]);
  const turns = chat.turns.slice(0, next.index);
  const { question } = next;
  void runTurn(key, {
    ...{ question, recording: null, scopeName: wanted.scopeName },
    // Only shown, never stored.
    record: async () => {},
    work: async (signal, progress) => {
      let added: string[] = [];
      return answerTurn(
        {
          ...wanted,
          vault: wanted.vault && (await copyOf(wanted.vault)),
        },
        {
          ...{ chatId, question, turns, signal, plan: EXPERIMENTAL },
          progress: {
            ...progress,
            additions: {
              ...progress.additions,
              // What the user adds to the real question counts here too.
              open: () => {},
              take: () => {
                const now = conversation(main);
                if (now.chatId === chatId && now.turns.length === next.index)
                  added = now.added;
                return added;
              },
              close: () => true,
            },
          },
        },
      );
    },
  });
}
/** Stops it and forgets the question, so that it can be asked again. */
export function letGo(main: string, chatId: string) {
  const key = experimentKey(main, chatId);
  const own = conversation(key);
  if (own.phase === 'idle') return;
  stopTurn(key);
  asked.set(own.chatId, askedOf(own).slice(0, own.turns.length));
}
