// The one way a question is worked on, whatever chat it comes from. Chats
// differ only in their reach: the memories and documents they hand over.
import {
  AGENT_PLANS,
  projectsForAgent,
  type AssistantQuestion,
} from '../../../packages/domain/src/agent-plans';
import type { Brief } from '../../../packages/domain/src/agent-brief';
import {
  memoryAccess,
  QUESTION_LIMIT,
  withAdded,
  type AgentScope,
  type MemoryPlace,
} from '../../../packages/domain/src/agent';
import { NO_SPEECH } from '../../../packages/domain/src/assistant';
import { tooLongText } from './AddedMessages';
import type { Project } from '../../../packages/domain/src/index';
import type { Section } from '../../../packages/domain/src/long-document';
import {
  documentSections,
  LONG_DOCUMENT,
} from '../../../packages/domain/src/long-document';
import { mayUsePaid } from '../../../packages/domain/src/chat-models';
import { recordingAsWavs } from './assistant-audio';
import { transcribeAssistantRecording } from './assistant-api';
import {
  chatRecord,
  conversation,
  hold,
  latestBrief,
  openChat,
  runTurn,
  STOPPED,
} from './assistant-runs';
import { readQuestions } from './assistant-questions';
import {
  listCourseDocuments,
  readAgentSettings,
  readCourseDocumentForSend,
} from './assistant-store';
import { openableDocuments } from './agent-desk';
import { answerInChat, gatherForQuestion } from './chat-answer';
import { chatsChanged } from './chats-changed';
import {
  documentContext,
  documentExcerpts,
  startingExcerpts,
} from './course-context';
import { documentPlace } from './document-place';
import { memoryList } from './memory';
import { copyOldMemory } from './old-memory';
import { modelChoice } from './chat-models';
import { keepMeasured, meter } from './measure';
import {
  alone,
  markChat,
  markedChats,
  pendingKeeper,
  readPending,
} from './pending-work';
import type { PrivateVaultController } from './private-vault-controller';
import type { T } from './ui';
import { forgetOldStates, readWorkState, type WorkState } from './work-state';

/** What a chat hands over of its documents. */
export type Reach = {
  excerpts: ReturnType<typeof documentExcerpts>;
  sourceNames: Map<number, string>;
  sourceIds: Map<number, string>;
};
export type Place = { scope: string; name: string };

/** The reach without a page that shows it: nothing there is unticked. */
export async function readReach(
  account: string,
  key: CryptoKey,
  scope: AgentScope,
): Promise<Reach> {
  const place = documentPlace(scope);
  const documents = await listCourseDocuments(account, place, key);
  const texts = await Promise.all(
    documents.map(({ id }) =>
      readCourseDocumentForSend(account, place, key, id),
    ),
  );
  return {
    excerpts: texts.flatMap((text, index) =>
      documentExcerpts(text, index + 1, 'project'),
    ),
    sourceNames: new Map(documents.map(({ name }, index) => [index + 1, name])),
    sourceIds: new Map(documents.map(({ id }, index) => [index + 1, id])),
  };
}

export type Asking = {
  account: string;
  encryptionKey: CryptoKey;
  /** Accounts keep chats in their vault; local use only on screen. */
  vault: PrivateVaultController | null;
  scope: AgentScope;
  scopeName: string;
  /** Projects this chat may know. */
  projects: Project[];
  /** Places it may read and sort memories into. */
  workspaces: Place[];
  today: string;
  t: T;
};

/** The text of a recording, piece by piece; silent pieces are left out. */
export async function transcript(
  recording: Blob,
  transcribe: (wav: string) => Promise<string>,
) {
  const texts: string[] = [];
  let silent: unknown;
  for (const piece of await recordingAsWavs(recording))
    try {
      texts.push((await transcribe(piece())).trim());
    } catch (error) {
      if (!(error instanceof Error && error.message === NO_SPEECH)) throw error;
      silent = error;
    }
  const text = texts.filter(Boolean).join(' ');
  if (!text && silent) throw silent;
  return text;
}

/** Asks in the chat a workspace shows; the work outlives every page. */
export function ask(
  key: string,
  wanted: Asking & {
    question: string | Blob;
    questions: AssistantQuestion[];
    reach: (signal: AbortSignal) => Promise<Reach>;
    /** Done along with it, such as saving changed instructions. */
    meanwhile?: () => Promise<unknown>;
    /** What was said in the chat this one was opened beside. */
    before?: { question: string; answer: string }[];
    /** Interrupted work it goes on with. */
    resumed?: {
      brief?: Brief;
      writing?: { title: string; sections: Section[] };
      state?: WorkState;
    };
  },
) {
  const { account, encryptionKey, vault, scope, scopeName, t, today } = wanted;
  const own = <V extends { scope: string }>(list: V[]) =>
    list.filter((item) => item.scope === scope);
  // A chat other companies may work for knows nothing beside its own.
  const options = mayUsePaid(scope)
    ? {
        ...wanted,
        projects: [],
        workspaces: own(wanted.workspaces),
        questions: own(wanted.questions),
      }
    : wanted;
  const { chatId, turns } = conversation(key);
  const typed = typeof options.question === 'string' ? options.question : null;
  // Words the user typed in this chat; see searchQueryFrom.
  const typedBefore = turns.flatMap(({ question }) =>
    question ? [question] : [],
  );
  const lastDocument = [...turns].reverse().find(({ reply }) => reply.document)
    ?.reply.document;
  const before = options.before ?? options.resumed?.state?.before ?? [];
  const run = () => {
    let keeper: ReturnType<typeof pendingKeeper> | undefined;
    let unfinished = false;
    return runTurn(
      key,
      {
        question: typed,
        recording: options.question instanceof Blob ? options.question : null,
        scopeName,
        record: async (current) => {
          if (!vault) return;
          await vault.api(
            '/api/assistant/chats',
            'PUT',
            chatRecord(scope, current),
          );
          keeper?.end(true, unfinished);
          chatsChanged();
        },
        work: async (signal, progress) => {
          let question = typed ?? '';
          if (options.question instanceof Blob) {
            question = await transcript(options.question, (wav) =>
              transcribeAssistantRecording(account, encryptionKey, wav, signal),
            );
            signal.throwIfAborted();
            progress.phase('sending');
          }
          progress.draft(question, '');
          // Handed back to be shortened, instead of losing its end.
          if (question.length > QUESTION_LIMIT)
            throw new Error(tooLongText(question, t));
          if (vault && question.trim()) {
            keeper = pendingKeeper(
              vault,
              {
                ...{ id: chatId, scope, question },
                ...(options.resumed?.brief && { brief: options.resumed.brief }),
                ...(options.resumed?.writing && {
                  writing: options.resumed.writing,
                }),
              },
              encryptionKey,
            );
            // Also what it has not read yet survives a closed tab.
            progress.additions.watch((added) =>
              keeper?.update({ question: withAdded(question, added) }, true),
            );
            signal.addEventListener('abort', () =>
              keeper?.end(signal.reason === STOPPED),
            );
          }
          let begun = false;
          const taken = meter();
          taken.watch('', '', progress.steps);
          try {
            // The same question after a failure goes on where it was.
            const kept =
              options.resumed?.state ??
              (vault && (await readWorkState(encryptionKey, account, chatId)));
            const state = kept?.question === question ? kept : null;
            if (state) progress.steps.restore(state.steps);
            // Independent of each other: they run at once.
            const [reach, settings, gathered, models] = await Promise.all([
              options.reach(signal),
              readAgentSettings(account, encryptionKey),
              gatherForQuestion({
                ...{ vault, scope, chatId, question, typedBefore },
                places: options.workspaces.map(
                  (place) => place.scope as MemoryPlace,
                ),
                ...{ signal, progress, t },
              }),
              modelChoice({
                ...{ account, key: encryptionKey, vault },
                ...{ scopes: [scope], onWork: progress.models },
              }),
              options.meanwhile?.(),
            ]);
            const { excerpts, sourceNames, sourceIds } = reach;
            const selected = startingExcerpts(
              excerpts,
              question,
              sourceNames,
              settings.contextLimit,
            );
            const sections = lastDocument
              ? documentSections(lastDocument.markdown)
              : [];
            begun = true;
            const result = await answerInChat({
              resume: state?.loop,
              resumed: Boolean(options.resumed),
              save: (loop) => keeper?.keep(loop, progress.steps.list(), before),
              ...{ account, encryptionKey, vault, scope, chatId, question },
              ...{ typedBefore, sourceNames, gathered, signal, progress, t },
              place: scopeName,
              earlier: [
                ...before,
                ...turns.map(({ question, reply }) => ({
                  question: question ?? '',
                  answer: reply.text,
                })),
              ],
              context: {
                ...documentContext(selected),
                memoryPlaces: memoryAccess(
                  scope,
                  mayUsePaid(scope) ? scopeName : t('agentGlobalMemory'),
                  options.workspaces as Parameters<typeof memoryAccess>[2],
                ),
                today,
                ...(options.projects.length && {
                  projects: projectsForAgent(options.projects, today),
                }),
              },
              questions: options.questions,
              projects: options.projects.map(({ id, name }) => ({ id, name })),
              documents: selected.map(({ source }) => source),
              things: openableDocuments(
                excerpts,
                selected,
                sourceNames,
                sourceIds,
              ),
              brief: options.resumed?.brief ?? latestBrief(turns),
              writing:
                options.resumed?.writing ??
                // The document of this chat can be changed part by part.
                (sections.length > 1 &&
                sections.length <= LONG_DOCUMENT.sections
                  ? { title: lastDocument!.title, sections }
                  : undefined),
              models,
              meter: taken,
              keep: (change) => keeper?.update(change),
            });
            unfinished = Boolean(result.unfinished);
            return result;
          } catch (error) {
            // Given back to the composer; only a closed tab goes on by itself,
            // and work that could not even be taken up again.
            if (!signal.aborted) keeper?.end(begun || !options.resumed, true);
            throw error;
          } finally {
            if (!vault || vault.unlocked)
              keepMeasured(account, {
                ...{ id: crypto.randomUUID(), question, place: scopeName },
                at: new Date().toISOString(),
                ...(options.resumed && { partly: true as const }),
                measured: taken.done(),
              });
          }
        },
      },
      chatId,
    );
  };
  void hold(chatId, () => (vault ? alone(account, chatId, run) : run()));
}

/** Goes on with what a closed tab or a lock interrupted on this device. */
export async function resumeAnswers(
  options: Pick<
    Asking,
    'account' | 'encryptionKey' | 'today' | 't' | 'projects'
  > & { vault: PrivateVaultController; workspaces: Place[] },
) {
  const { account, encryptionKey, vault, t } = options;
  void copyOldMemory(vault, encryptionKey, (notes) =>
    memoryList.save(vault, notes),
  );
  void forgetOldStates(account).catch(() => {});
  for (const id of markedChats(account)) {
    if (resuming.has(id)) continue;
    resuming.add(id);
    // Waits for a tab that is still at work on it.
    void alone(account, id, async () => {
      const waiting = markedChats(account).includes(id) && vault.unlocked;
      if (!waiting) return null;
      const [pending, chats, questions, state] = await Promise.all([
        readPending(vault),
        vault.api('/api/assistant/chats', 'GET') as Promise<{
          chats: Parameters<typeof openChat>[1][];
        }>,
        readQuestions(vault).catch(() => []),
        readWorkState(encryptionKey, account, id),
      ]);
      const work = pending.find((item) => item.id === id);
      if (!work) {
        markChat(account, id, false);
        return null;
      }
      return {
        work,
        questions,
        state,
        chat: chats.chats.find((chat) => chat.id === id) ?? {
          ...{ id, scope: work.scope, title: '', turns: [] },
          ...{ created_at: work.savedAt, updated_at: work.savedAt },
        },
      };
    })
      .then((found) => {
        if (!found || !vault.unlocked) return;
        const { work, chat, questions, state } = found;
        const { scope } = work;
        const place = options.workspaces.find((item) => item.scope === scope);
        const key = `${account}|${scope}`;
        openChat(key, chat);
        const { brief, writing } = work;
        const all = scope === 'personal';
        ask(key, {
          ...{ account, encryptionKey, vault, scope, t, today: options.today },
          scopeName:
            place?.name ??
            t(scope === 'external' ? 'externalAgent' : 'agentPersonal'),
          projects: options.projects.filter(
            ({ id }) => all || scope === `project:${id}`,
          ),
          workspaces: all ? options.workspaces : place ? [place] : [],
          question: work.question,
          questions: questions
            .filter((question) => all || question.scope === scope)
            .slice(0, AGENT_PLANS.questions),
          reach: () => readReach(account, encryptionKey, scope),
          resumed: {
            ...(brief && { brief }),
            ...(writing && { writing }),
            ...(state && { state: { ...state, question: work.question } }),
          },
        });
      })
      .catch(() => {})
      .finally(() => resuming.delete(id));
  }
}
const resuming = new Set<string>();
