// What can be done with a chat's composer and question cards, the same for
// every chat.
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import { QUESTION_LIMIT } from '../../../packages/domain/src/agent';
import { tooLong } from './AddedMessages';
import type { useAgentDocuments } from './AgentDocuments';
import type { Reach } from './ask';
import { answerQuestion } from './assistant-questions';
import { addToTurn, type Conversation } from './assistant-runs';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, type T } from './ui';

/** What the page shows as chosen is what the question may use. */
export const chosenReach =
  (sources: ReturnType<typeof useAgentDocuments>) =>
  (signal: AbortSignal): Promise<Reach> =>
    sources.approved(signal);

/** Sends what is in the composer, or adds it to the running answer. */
export function submitMessage(options: {
  key: string;
  chat: Conversation;
  text: string;
  send: () => void;
  /** It was added: the composer empties. */
  added: () => void;
  problem: (text: string) => void;
  t: T;
}) {
  const { key, chat, text, t } = options;
  if (tooLong(text)) return;
  if (chat.phase === 'idle') return options.send();
  if (!chat.canAdd || !text.trim()) return;
  const outcome = addToTurn(key, text);
  if (outcome === 'added') options.added();
  options.problem(outcome === 'full' ? t('addedFull') : '');
}

/**
 * Saves the answer to a question of the assistant and goes on with it. A
 * skipped one (null) is only noted, so the assistant does not ask it again.
 */
export function answerCard(options: {
  key: string;
  chat: Conversation;
  vault: PrivateVaultController | null;
  questions: AssistantQuestion[];
  id: string;
  answer: string | null;
  send: (message: string, known: AssistantQuestion[]) => void;
  problem: (text: string) => void;
  t: T;
}) {
  const { key, chat, vault, questions, id, answer, t } = options;
  const stored = questions.find((question) => question.id === id);
  if (!vault || !stored) return;
  const { answered, saved } = answerQuestion(
    vault,
    stored,
    answer ?? t('agendaQuestionSkipped'),
  );
  saved.catch((failure: unknown) => options.problem(errorText(failure)));
  if (answer === null) return;
  const message = t('assistantAnswerSent')
    .replace('{question}', () => stored.question)
    .replace('{answer}', () => answer)
    .slice(0, QUESTION_LIMIT);
  // While another answer is coming it is added to that one. If that is no
  // longer possible, the assistant gets it with the next message.
  if (chat.phase !== 'idle') {
    addToTurn(key, message);
    return;
  }
  options.send(
    message,
    // The list updates a moment later; send the answer already.
    questions.map((question) => (question.id === id ? answered : question)),
  );
}
