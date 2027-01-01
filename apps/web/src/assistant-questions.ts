// Follow-up questions of the assistant. They are stored in the encrypted
// vault with the user's answers, shown in the chat and in the chat panel,
// and sent back to the assistant so it remembers what it learned.
import { z } from 'zod';
import {
  assistantQuestionSchema,
  type AssistantQuestion,
} from '../../../packages/domain/src/agent-plans';
import { GOAL } from '../../../packages/domain/src/goal-work';
import { newQuestions } from '../../../packages/domain/src/project-routines';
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
const parseQuestions = (raw: unknown) =>
  z.object({ questions: z.array(assistantQuestionSchema) }).parse(raw)
    .questions;

/** Records questions; `saved` resolves when the vault has them. */
function noteQuestions(
  vault: PrivateVaultController,
  scope: string,
  chatId: string,
  texts: string[],
) {
  if (!texts.length) return { asked: [], saved: Promise.resolve() };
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
  return {
    asked: questions.map(({ id, question }) => ({ id, text: question })),
    saved: questionList.save(vault, questions),
  };
}
/** Records questions the assistant just asked; returns their ids and text. */
export async function recordQuestions(
  ...asking: Parameters<typeof noteQuestions>
) {
  const { asked, saved } = noteQuestions(...asking);
  await saved;
  return asked;
}

/**
 * Questions asked while the agent works. It never waits for an answer; with
 * each step it gets those that were given meanwhile, wherever that was.
 */
export function questionsWhileWorking(options: {
  vault: PrivateVaultController;
  scope: string;
  chatId: string;
  /** Those this chat may see. */
  known: AssistantQuestion[];
  asked?: (questions: { id: string; text: string }[]) => void;
}) {
  const { vault, scope, chatId } = options;
  let known = options.known;
  const mine: { id: string; text: string }[] = [];
  const reach = (question: AssistantQuestion) =>
    scope === 'personal' || question.scope === scope;
  return {
    ask(texts: string[]) {
      const open = known.filter(({ answer }) => answer === null).length;
      const fresh = newQuestions(texts, [
        ...known.map(({ question }) => question),
        ...mine.map(({ text }) => text),
      ]).slice(
        0,
        Math.min(GOAL.questions, Math.max(0, GOAL.openQuestions - open)),
      );
      if (!fresh.length) return;
      const { asked, saved } = noteQuestions(vault, scope, chatId, fresh);
      saved.catch(() => {});
      mine.push(...asked);
      options.asked?.([...mine]);
    },
    async current() {
      known = await vault
        .peek(PATH)
        .then((raw) => parseQuestions(raw).filter(reach))
        .catch(() => known);
      return questionsForAgent(known);
    },
    mine: () => mine,
  };
}
export type WorkingQuestions = ReturnType<typeof questionsWhileWorking>;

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
  const open = ({ answer }: AssistantQuestion) => answer === null;
  // An open one is never left out: it would be asked again.
  return [...questions]
    .sort((a, b) => Number(open(b)) - Number(open(a)))
    .slice(0, 30)
    .map((one) => ({
      ...{ question: one.question, answer: one.answer },
      ...(open(one) && { open: true as const }),
    }));
}
