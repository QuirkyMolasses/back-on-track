// Follow-up questions of the assistant. They are stored in the encrypted
// vault with the user's answers, shown in the chat and in the chat panel,
// and sent back to the assistant so it remembers what it learned.
import {
  assistantQuestionSchema,
  type AssistantQuestion,
} from '../../../packages/domain/src/agent-plans';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const PATH = '/api/assistant/questions';
const questionList = vaultList(
  PATH,
  'questions',
  assistantQuestionSchema,
  // An answer is content: it is never noted outside the encrypted vault.
  () => null,
);
export const readQuestions = questionList.read;

/** Records questions the assistant just asked; returns their ids and text. */
export async function recordQuestions(
  vault: PrivateVaultController,
  scope: string,
  chatId: string,
  texts: string[],
) {
  if (!texts.length) return [];
  const askedAt = new Date().toISOString();
  const questions: AssistantQuestion[] = texts.map((question) => ({
    id: crypto.randomUUID(),
    scope,
    chatId,
    question,
    askedAt,
    answer: null,
    answeredAt: null,
  }));
  await questionList.save(vault, questions);
  return questions.map(({ id, question }) => ({ id, text: question }));
}

/**
 * Shows the answer at once. `saved` resolves when the vault has it, which can
 * take seconds; nothing on screen should wait for it.
 */
export function answerQuestion(
  vault: PrivateVaultController,
  question: AssistantQuestion,
  answer: string,
) {
  const answered: AssistantQuestion = {
    ...question,
    answer,
    answeredAt: new Date().toISOString(),
  };
  return { answered, saved: questionList.save(vault, [answered]) };
}

export async function deleteQuestion(
  vault: PrivateVaultController,
  id: string,
) {
  await vault.api(PATH, 'DELETE', { id });
}

/** All stored questions, kept current when one is asked or answered. */
export const useQuestions = questionList.useList;

/** What the agent is told: the latest questions and their answers. */
export function questionsForAgent(questions: AssistantQuestion[]) {
  return questions
    .slice(0, 30)
    .map(({ question, answer }) => ({ question, answer }));
}
