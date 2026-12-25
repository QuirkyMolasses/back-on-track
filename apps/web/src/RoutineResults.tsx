import { useState } from 'react';
import { Check, Repeat, ThumbsDown, ThumbsUp } from 'lucide-react';
import type { Project } from '../../../packages/domain/src/index';
import {
  quietRun,
  type RoutineRun,
} from '../../../packages/domain/src/project-routines';
import { GOAL } from '../../../packages/domain/src/goal-work';
import { AssistantDocumentCard } from './AssistantDocument';
import {
  giveFeedback,
  markRoutineRunsRead,
  routineMessages,
  useDailyRoutines,
  useRoutineRuns,
} from './daily-routines';
import { AgentSteps } from './AgentSteps';
import { Markdown } from './Markdown';
import { Fold } from './Fold';
import { usePrivateVault } from './PrivateVault';
import { errorText, type T } from './ui';
import './assistant.css';

/** Runs the day's tasks in the background; renders nothing. */
export function DailyRoutineRunner({
  projects,
  today,
  t,
}: {
  projects: Project[];
  today: string;
  t: T;
}) {
  const vault = usePrivateVault();
  const controller = vault.controller;
  useDailyRoutines({
    vault: controller,
    projects,
    today,
    assistant:
      controller && vault.assistantKey
        ? { account: controller.account, key: vault.assistantKey }
        : null,
    messages: routineMessages(t),
    notify: (count) => t('routineNotify').replace('{count}', String(count)),
  });
  return null;
}

/**
 * What the projects' daily tasks found, on the overview: unread results and
 * today's reminders, each to mark as read or done.
 */
export function RoutineResults({ locale, t }: { locale: string; t: T }) {
  const controller = usePrivateVault().controller;
  const runs = useRoutineRuns(controller);
  const [error, setError] = useState('');
  const unread = runs.filter((run) => run.readAt === null && !quietRun(run));
  if (!controller || !unread.length) return null;
  const read = (list: RoutineRun[]) => {
    setError('');
    markRoutineRunsRead(controller, list).catch((failure: unknown) =>
      setError(errorText(failure)),
    );
  };
  return (
    <section className="panel routine-results" aria-label={t('routineTitle')}>
      <div className="routine-results-head">
        <h2>
          <Repeat size={18} /> {t('routineTitle')}
        </h2>
        {unread.length > 1 && (
          <button
            type="button"
            className="secondary"
            onClick={() => read(unread)}
          >
            {t('routineReadAll')}
          </button>
        )}
      </div>
      {error && <p className="routine-error">{error}</p>}
      <ul>
        {unread.map((run) => {
          const reminder = run.pages.length === 0 && !run.goal;
          const fresh = run.pages.filter((page) => page.newText);
          return (
            <li key={run.id} aria-label={`${run.title} · ${run.project}`}>
              <Fold
                head={
                  <div className="routine-run-head">
                    <strong>{run.title}</strong>
                    <small>
                      {run.project} ·{' '}
                      {new Date(`${run.date}T12:00:00`).toLocaleDateString(
                        locale,
                        {
                          weekday: 'short',
                          day: 'numeric',
                          month: 'short',
                        },
                      )}
                    </small>
                  </div>
                }
              >
                {reminder ? (
                  run.note && <p>{run.note}</p>
                ) : run.summary ? (
                  <Markdown text={run.summary} />
                ) : (
                  <p className="subtle">
                    {fresh.length
                      ? t('routineNewLines')
                      : t('routineNothingNew')}
                  </p>
                )}
                {run.goal?.document && (
                  <AssistantDocumentCard document={run.goal.document} t={t} />
                )}
                {run.goal && run.goal.sources.length > 0 && (
                  <details>
                    <summary>{t('goalSources')}</summary>
                    <ul>
                      {run.goal.sources.map(({ title, url }) => (
                        <li key={url}>
                          <a href={url} target="_blank" rel="noreferrer">
                            {title || url}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {run.goal?.next && (
                  <p>
                    <strong>{t('goalNext')}:</strong> {run.goal.next}
                  </p>
                )}
                {run.goal?.notes && (
                  <details>
                    <summary>{t('goalNotes')}</summary>
                    <Markdown text={run.goal.notes} />
                  </details>
                )}
                <AgentSteps
                  steps={run.goal?.steps}
                  brief={run.goal?.brief}
                  t={t}
                />
                {run.goal && (
                  <Feedback
                    title={run.title}
                    submit={(feedback) => {
                      setError('');
                      giveFeedback(controller, run, feedback).catch(
                        (failure: unknown) => setError(errorText(failure)),
                      );
                    }}
                    t={t}
                  />
                )}
                {fresh.length > 0 && (
                  <details>
                    <summary>{t('routineShowNew')}</summary>
                    {fresh.map((page) => (
                      <div key={page.url} className="routine-page">
                        <a href={page.url} target="_blank" rel="noreferrer">
                          {page.title || page.url}
                        </a>
                        {page.first && (
                          <small> · {t('routineFirstCheck')}</small>
                        )}
                        <pre>{page.newText}</pre>
                      </div>
                    ))}
                  </details>
                )}
                {run.pages
                  .filter((page) => page.error)
                  .map((page) => (
                    <p key={page.url} className="routine-error">
                      {page.url}: {page.error}
                    </p>
                  ))}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => read([run])}
                >
                  <Check size={15} />{' '}
                  {t(reminder ? 'routineDone' : 'routineMarkRead')}
                </button>
              </Fold>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Says whether a session helped; both answers also mark it as read. */
function Feedback({
  title,
  submit,
  t,
}: {
  title: string;
  submit: (feedback: { helpful: boolean; text: string }) => void;
  t: T;
}) {
  const [text, setText] = useState('');
  return (
    <>
      <input
        aria-label={`${t('goalFeedback')}: ${title}`}
        placeholder={t('goalFeedback')}
        maxLength={GOAL.feedback}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="button-row">
        <button
          type="button"
          className="secondary"
          onClick={() => submit({ helpful: true, text: text.trim() })}
        >
          <ThumbsUp size={15} /> {t('goalHelpful')}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => submit({ helpful: false, text: text.trim() })}
        >
          <ThumbsDown size={15} /> {t('goalNotHelpful')}
        </button>
      </div>
    </>
  );
}
