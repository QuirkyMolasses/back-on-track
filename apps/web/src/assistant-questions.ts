// Follow-up questions of the assistant. They are stored in the encrypted
// vault with the user's answers, shown in the chat and in the chat panel,
// and sent back to the assistant so it remembers what it learned.
import { useEffect, useState } from 'react';
import { z } from 'zod';
import {
  assistantQuestionSchema,
  type AssistantQuestion,
} from '../../../packages/domain/src/agent-plans';
import type { PrivateVaultController } from './private-vault-controller';
import { followVault } from './vault-changes';

export const QUESTIONS_CHANGED = 'back-on-track:assistant-questions-changed';
const changed = () => window.dispatchEvent(new Event(QUESTIONS_CHANGED));

const PATH = '/api/assistant/questions';
const parse = (raw: unknown) =>
  z.object({ questions: z.array(assistantQuestionSchema) }).parse(raw)
    .questions;
export const readQuestions = async (vault: PrivateVaultController) =>
  parse(await vault.api(PATH, 'GET'));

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
  await vault.api(PATH, 'PUT', questions);
  changed();
  return questions.map(({ id, question }) => ({ id, text: question }));
}

export async function answerQuestion(
  vault: PrivateVaultController,
  question: AssistantQuestion,
  answer: string,
) {
  const answered = {
    ...question,
    answer,
    answeredAt: new Date().toISOString(),
  };
  await vault.api(PATH, 'PUT', [answered]);
  changed();
  return answered;
}

export async function deleteQuestion(
  vault: PrivateVaultController,
  id: string,
) {
  await vault.api(PATH, 'DELETE', { id });
  changed();
}

/** All stored questions, kept current when one is asked or answered. */
export function useQuestions(vault: PrivateVaultController | null) {
  const [questions, setQuestions] = useState<AssistantQuestion[]>([]);
  useEffect(() => {
    if (!vault) return;
    const { reload, stop } = followVault(vault, PATH, (raw) =>
      setQuestions(parse(raw)),
    );
    window.addEventListener(QUESTIONS_CHANGED, reload);
    return () => {
      stop();
      window.removeEventListener(QUESTIONS_CHANGED, reload);
    };
  }, [vault]);
  return questions;
}

/** What the agent is told: the latest questions and their answers. */
export function questionsForAgent(questions: AssistantQuestion[]) {
  return questions
    .slice(0, 30)
    .map(({ question, answer }) => ({ question, answer }));
}
