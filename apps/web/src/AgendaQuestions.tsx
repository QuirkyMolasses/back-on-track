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
  const questions = all.filter(({ answer }) => answer === null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [work, setWork] = useState<Record<string, Work>>({});
  const jobs = Object.entries(work);
  if (!controller || (!questions.length && !jobs.length)) return null;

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

  const settle = async (question: AssistantQuestion, answer: string | null) => {
    setBusy(true);
    setError('');
    try {
      const { routine } = origin(question);
      if (answer !== null) await answerQuestion(controller, question, answer);
      // A daily task would ask a deleted question again tomorrow.
      else if (routine)
        await answerQuestion(controller, question, t('agendaQuestionSkipped'));
      else await deleteQuestion(controller, question.id);
      const waiting = questions.some(
        ({ id, chatId }) => id !== question.id && chatId === question.chatId,
      );
      if (!waiting) goOn(question);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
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
                  disabled={busy}
                  onAnswer={(answer) => void settle(question, answer)}
                  t={t}
                />
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  aria-label={`${t('agendaQuestionDismiss')}: ${question.question}`}
                  onClick={() => void settle(question, null)}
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
