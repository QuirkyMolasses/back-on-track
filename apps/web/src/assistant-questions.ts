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

export const QUESTIONS_CHANGED = 'back-on-track:assistant-questions-changed';
const changed = () => window.dispatchEvent(new Event(QUESTIONS_CHANGED));

export async function readQuestions(vault: PrivateVaultController) {
  return z
    .object({ questions: z.array(assistantQuestionSchema) })
    .parse(await vault.api('/api/assistant/questions', 'GET')).questions;
}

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
  await vault.api('/api/assistant/questions', 'PUT', questions);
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
  await vault.api('/api/assistant/questions', 'PUT', [answered]);
  changed();
  return answered;
}

export async function deleteQuestion(
  vault: PrivateVaultController,
  id: string,
) {
  await vault.api('/api/assistant/questions', 'DELETE', { id });
  changed();
}

/** All stored questions, kept current when one is asked or answered. */
export function useQuestions(vault: PrivateVaultController | null) {
  const [questions, setQuestions] = useState<AssistantQuestion[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const reload = () => setVersion((v) => v + 1);
    window.addEventListener(QUESTIONS_CHANGED, reload);
    return () => window.removeEventListener(QUESTIONS_CHANGED, reload);
  }, []);
  useEffect(() => {
    if (!vault) return;
    let alive = true;
    let synced = false;
    const parse = (raw: unknown) =>
      z.object({ questions: z.array(assistantQuestionSchema) }).parse(raw)
        .questions;
    // This device's copy at once, then the synced one.
    vault
      .peek('/api/assistant/questions')
      .then((raw) => {
        if (alive && !synced) setQuestions(parse(raw));
      })
      .catch(() => {});
    readQuestions(vault)
      .then((list) => {
        synced = true;
        if (alive) setQuestions(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [vault, version]);
  return questions;
}

/** What the agent is told: the latest questions and their answers. */
export function questionsForAgent(questions: AssistantQuestion[]) {
  return questions
    .slice(0, 30)
    .map(({ question, answer }) => ({ question, answer }));
}
