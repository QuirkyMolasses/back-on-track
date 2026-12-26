import { useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import type { Project } from '../../../packages/domain/src/index';
import { QuestionCard } from './AssistantPlans';
import {
  answerQuestion,
  deleteQuestion,
  useQuestions,
} from './assistant-questions';
import { isWorking } from './goal-work';
import { continueRoutine } from './daily-routines';
import { usePrivateVault } from './PrivateVault';
import { errorText, type T } from './ui';
import './assistant.css';

type Work = {
  title: string;
  phase: 'working' | 'done' | 'failed';
  again: () => void;
};

/**
 * What the assistant and the daily tasks want to know, answered right on the
 * overview. Once a task has all its answers it goes on at once; questions
 * from a chat are used by the assistant with its next message.
 */
export function AgendaQuestions({
  projects,
  today,
  locale,
  t,
}: {
  projects: Project[];
  today: string;
  locale: string;
  t: T;
}) {
  const { controller, assistantKey } = usePrivateVault();
  const all = useQuestions(controller);
  /** Skipped here; the vault deletes them a moment later. */
  const [skipped, setSkipped] = useState<string[]>([]);
  const questions = all.filter(
    ({ id, answer }) => answer === null && !skipped.includes(id),
  );
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState('');
  const [work, setWork] = useState<Record<string, Work>>({});
  const jobs = Object.entries(work);
  if (!controller || (!questions.length && !jobs.length && !saving && !error))
    return null;

  /** The daily task that asked, if it was one; see recordQuestions there. */
  const origin = (question: AssistantQuestion) => {
    const project = projects.find(
      ({ id }) => question.scope === `project:${id}`,
    );
    const routine = project?.routines?.find(({ id }) => id === question.chatId);
    return { project, routine };
  };

  const goOn = (question: AssistantQuestion) => {
    const { project, routine } = origin(question);
    if (!project || !routine || !assistantKey) return;
    // The session at work gets the answer with its next step.
    if (isWorking(routine.id)) return;
    const show = (phase: Work['phase']) =>
      setWork((current) => ({
        ...current,
        [routine.id]: { title: routine.title, phase, again: run },
      }));
    const run = () => {
      show('working');
      continueRoutine({
        vault: controller,
        project,
        routine,
        today,
        assistant: { account: controller.account, key: assistantKey },
        signal: new AbortController().signal,
      }).then(
        () => show('done'),
        () => show('failed'),
      );
    };
    run();
  };

  // Saving takes seconds; the next question can be answered meanwhile.
  const settle = (question: AssistantQuestion, answer: string | null) => {
    const { routine } = origin(question);
    const waiting = questions.some(
      ({ id, chatId }) => id !== question.id && chatId === question.chatId,
    );
    let saved: Promise<void>;
    if (answer !== null)
      saved = answerQuestion(controller, question, answer).saved;
    // A daily task would ask a deleted question again tomorrow.
    else if (routine)
      saved = answerQuestion(
        controller,
        question,
        t('agendaQuestionSkipped'),
      ).saved;
    else {
      setSkipped((ids) => [...ids, question.id]);
      saved = deleteQuestion(controller, question.id);
    }
    setError('');
    setSaving((count) => count + 1);
    saved
      .then(
        () => {
          if (!waiting) goOn(question);
        },
        (failure: unknown) => {
          setSkipped((ids) => ids.filter((id) => id !== question.id));
          setError(errorText(failure));
        },
      )
      .finally(() => setSaving((count) => count - 1));
  };

  return (
    <div className="agenda-questions">
      {questions.length > 0 && (
        <button
          type="button"
          className="agenda-questions-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <MessageCircleQuestion size={17} />{' '}
          {questions.length === 1
            ? t('agendaQuestion')
            : t('agendaQuestions').replace('{count}', String(questions.length))}
        </button>
      )}
      {saving > 0 && (
        <p role="status" className="agenda-work">
          {t('agendaAnswerSaving')}
        </p>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
      {open && questions.length > 0 && (
        <ul>
          {questions.map((question) => {
            const { project, routine } = origin(question);
            return (
              <li key={question.id}>
                <small>
                  {[
                    routine?.title ?? t('agendaQuestionChat'),
                    project?.name,
                    new Date(question.askedAt).toLocaleDateString(locale, {
                      day: 'numeric',
                      month: 'long',
                    }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                <QuestionCard
                  text={question.question}
                  stored={question}
                  disabled={false}
                  onAnswer={(answer) => settle(question, answer)}
                  t={t}
                />
                <button
                  type="button"
                  className="text-button"
                  aria-label={`${t('agendaQuestionDismiss')}: ${question.question}`}
                  onClick={() => settle(question, null)}
                >
                  {t('agendaQuestionDismiss')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {jobs.map(([id, { title, phase, again }]) => (
        <p key={id} role="status" className="agenda-work">
          {t(
            phase === 'working'
              ? 'agendaContinuing'
              : phase === 'done'
                ? 'agendaContinued'
                : 'agendaContinueFailed',
          ).replace('{title}', () => title)}{' '}
          {phase === 'failed' && (
            <button type="button" className="text-button" onClick={again}>
              {t('agendaContinueAgain')}
            </button>
          )}
        </p>
      ))}
    </div>
  );
}
