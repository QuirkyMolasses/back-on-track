import { useState } from 'react';
import {
  Check,
  FolderPlus,
  MessageCircleQuestion,
  Plus,
  X,
} from 'lucide-react';
import type {
  AssistantQuestion,
  ProjectProposal,
} from '../../../packages/domain/src/agent-plans';
import type { T } from './ui';

/**
 * A project the assistant offers. The user can edit names and dates before
 * creating it; nothing is created without the button.
 */
export function ProjectProposalCard({
  proposal,
  status,
  today,
  disabled,
  onCreate,
  onDismiss,
  t,
}: {
  proposal: ProjectProposal;
  status?: 'created' | 'dismissed';
  today: string;
  disabled: boolean;
  onCreate: (proposal: ProjectProposal) => void;
  onDismiss: () => void;
  t: T;
}) {
  const [draft, setDraft] = useState<ProjectProposal>(() => ({
    ...proposal,
    startDate: proposal.startDate ?? today,
    deadline: proposal.deadline ?? null,
    routines: proposal.routines ?? [],
  }));
  const editable = !status;
  const setDeliverable = (
    index: number,
    change: Partial<ProjectProposal['deliverables'][number]>,
  ) =>
    setDraft((current) => ({
      ...current,
      deliverables: current.deliverables.map((deliverable, number) =>
        number === index ? { ...deliverable, ...change } : deliverable,
      ),
    }));
  const valid =
    draft.name.trim() &&
    draft.deliverables.every((d) => d.title.trim()) &&
    (!draft.deadline || !draft.startDate || draft.deadline >= draft.startDate);

  return (
    <section
      className={`assistant-plan${status ? ` ${status}` : ''}`}
      aria-label={t('assistantProjectOffer')}
    >
      <header>
        <FolderPlus size={16} />
        <strong>{t('assistantProjectOffer')}</strong>
        {status && (
          <small>
            {t(
              status === 'created'
                ? 'assistantProjectCreated'
                : 'assistantProjectDismissed',
            )}
          </small>
        )}
      </header>
      <div className="assistant-plan-fields">
        <label className="field">
          <span>{t('projectName')}</span>
          <input
            value={draft.name}
            maxLength={200}
            disabled={!editable}
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
          />
        </label>
        <label className="field">
          <span>{t('projectStart')}</span>
          <input
            type="date"
            value={draft.startDate ?? ''}
            disabled={!editable}
            onChange={(event) =>
              setDraft({ ...draft, startDate: event.target.value || today })
            }
          />
        </label>
        <label className="field">
          <span>{t('projectDeadline')}</span>
          <input
            type="date"
            value={draft.deadline ?? ''}
            disabled={!editable}
            onChange={(event) =>
              setDraft({ ...draft, deadline: event.target.value || null })
            }
          />
        </label>
      </div>
      <h4>{t('deliverables')}</h4>
      <ul className="assistant-plan-deliverables">
        {draft.deliverables.map((deliverable, index) => (
          <li key={index}>
            <input
              aria-label={t('title')}
              value={deliverable.title}
              maxLength={300}
              disabled={!editable}
              onChange={(event) =>
                setDeliverable(index, { title: event.target.value })
              }
            />
            <input
              type="date"
              aria-label={t('deliverableDue')}
              value={deliverable.due ?? ''}
              disabled={!editable}
              onChange={(event) =>
                setDeliverable(index, {
                  due: event.target.value || undefined,
                })
              }
            />
            {editable && (
              <button
                type="button"
                className="icon-button"
                aria-label={`${t('assistantProjectRemoveDeliverable')}: ${deliverable.title}`}
                onClick={() =>
                  setDraft({
                    ...draft,
                    deliverables: draft.deliverables.filter(
                      (_, number) => number !== index,
                    ),
                  })
                }
              >
                <X size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {draft.routines.length > 0 && (
        <>
          <h4>{t('routines')}</h4>
          <ul className="assistant-plan-routines">
            {draft.routines.map((routine, index) => (
              <li key={index}>
                <div>
                  <strong>{routine.title}</strong>
                  <small>
                    {' '}
                    ·{' '}
                    {routine.urls.length
                      ? t('routineSites').replace(
                          '{count}',
                          String(routine.urls.length),
                        )
                      : t('routineReminder')}
                  </small>
                  {routine.note && <p>{routine.note}</p>}
                  {routine.urls.map((url) => (
                    <a key={url} href={url} target="_blank" rel="noreferrer">
                      {url}
                    </a>
                  ))}
                </div>
                {editable && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${t('routineDelete')}: ${routine.title}`}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        routines: draft.routines.filter(
                          (_, number) => number !== index,
                        ),
                      })
                    }
                  >
                    <X size={14} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {editable && (
        <div className="button-row">
          <button
            type="button"
            className="text-button"
            onClick={() =>
              setDraft({
                ...draft,
                deliverables: [...draft.deliverables, { title: '' }],
              })
            }
          >
            <Plus size={14} /> {t('assistantProjectAddDeliverable')}
          </button>
          <span className="spacer" />
          <button type="button" className="secondary" onClick={onDismiss}>
            {t('assistantProjectDismiss')}
          </button>
          <button
            type="button"
            className="primary"
            disabled={disabled || !valid}
            onClick={() => onCreate({ ...draft, name: draft.name.trim() })}
          >
            <Check size={15} /> {t('assistantProjectCreate')}
          </button>
        </div>
      )}
    </section>
  );
}

/** A follow-up question with its stored answer, or a field to answer it. */
export function QuestionCard({
  text,
  stored,
  disabled,
  onAnswer,
  t,
}: {
  text: string;
  stored?: AssistantQuestion;
  disabled: boolean;
  onAnswer: (answer: string) => void;
  t: T;
}) {
  const [answer, setAnswer] = useState('');
  return (
    <section className="assistant-question" aria-label={t('assistantQuestion')}>
      <p>
        <MessageCircleQuestion size={15} />
        <strong>{text}</strong>
      </p>
      {stored?.answer ? (
        <p className="assistant-question-answer">{stored.answer}</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim()) onAnswer(answer.trim());
          }}
        >
          <input
            aria-label={`${t('assistantAnswerQuestion')}: ${text}`}
            placeholder={t('assistantAnswerPlaceholder')}
            value={answer}
            maxLength={4_000}
            disabled={disabled || !stored}
            onChange={(event) => setAnswer(event.target.value)}
          />
          <button
            type="submit"
            className="secondary"
            disabled={disabled || !stored || !answer.trim()}
          >
            {t('assistantAnswerQuestion')}
          </button>
        </form>
      )}
    </section>
  );
}
