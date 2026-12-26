// What notes can link to besides notes, as the memory window shows it: the
// recorded chats and the documents on this device.
import { useEffect, useMemo, useState } from 'react';
import type {
  AgentScope,
  MemoryPlace,
} from '../../../packages/domain/src/agent-scope';
import type { AssistantChat } from '../../../packages/domain/src/assistant-chats';
import { listCourseDocuments } from './assistant-store';
import { useSavedChats } from './ChatSidebar';
import { documentPlace } from './document-place';
import { mayReadChat } from './old-chats';
import { usePrivateVault } from './PrivateVault';
import type { T } from './ui';

export type ShownElement = { title: string; chat?: AssistantChat };

/** By the ids the agent uses (agent-desk.ts, old-chats.ts). */
export function useMemoryElements(
  scope: AgentScope,
  places: MemoryPlace[],
  t: T,
) {
  const { controller, assistantKey } = usePrivateVault();
  const { chats } = useSavedChats(t);
  const [documents, setDocuments] = useState<{ id: string; name: string }[]>(
    [],
  );
  const wanted = [...new Set<MemoryPlace>([scope, 'global', ...places])]
    .map((place) =>
      place === 'global' ? place : documentPlace(place as AgentScope),
    )
    .sort()
    .join('\n');
  const account = controller?.account;
  useEffect(() => {
    if (!account || !assistantKey) return;
    let gone = false;
    Promise.all(
      wanted
        .split('\n')
        .map((place) => listCourseDocuments(account, place, assistantKey)),
    )
      .then((lists) => {
        if (!gone) setDocuments(lists.flat());
      })
      // Links to them are then shown as not available here.
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [account, assistantKey, wanted]);
  return useMemo(
    () =>
      new Map<string, ShownElement>([
        ...documents.map(
          ({ id, name }) =>
            [`document:${id.slice(0, 8)}`, { title: name }] as const,
        ),
        ...(chats ?? [])
          .filter((chat) => mayReadChat(scope, chat.scope))
          .map(
            (chat) =>
              [
                `chat:${chat.id.slice(0, 8)}`,
                { title: chat.title || t('assistantHistoryUntitled'), chat },
              ] as const,
          ),
      ]),
    [documents, chats, scope, t],
  );
}
