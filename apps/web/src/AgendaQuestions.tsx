import { useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import type { PrivateVaultController } from './private-vault-controller';
import { QuestionCard } from './AssistantPlans';
import { answerQuestion, deleteQuestion } from './assistant-questions';
import { errorText, type T } from './ui';
import './assistant.css';

/**
 * What the assistant still wants to know, to answer on the overview. The
 * answers are kept in the vault; the assistant reads them with its next task.
 */
export function AgendaQuestions({
  controller,
  questions,
  projectName,
  locale,
  t,
}: {
  controller: PrivateVaultController;
  questions: AssistantQuestion[];
  /** The project a question belongs to, if any. */
  projectName: (scope: string) => string | undefined;
  locale: string;
  t: T;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = (action: Promise<unknown>) => {
    setBusy(true);
    setError('');
    action
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="agenda-questions">
      <button
        type="button"
        className="text-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MessageCircleQuestion size={15} />{' '}
        {t('agendaQuestions').replace('{count}', String(questions.length))}
      </button>
      {open && (
        <>
          <p className="subtle">{t('agendaQuestionsHint')}</p>
          {error && (
            <p role="alert" className="negative">
              {error}
            </p>
          )}
          <ul>
            {questions.map((question) => (
              <li key={question.id}>
                <small className="subtle">
                  {[
                    projectName(question.scope),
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
                  onAnswer={(answer) =>
                    save(answerQuestion(controller, question, answer))
                  }
                  t={t}
                />
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  aria-label={`${t('agendaQuestionDismiss')}: ${question.question}`}
                  onClick={() => save(deleteQuestion(controller, question.id))}
                >
                  {t('agendaQuestionDismiss')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
