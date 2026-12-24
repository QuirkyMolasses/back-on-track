import { useState } from 'react';
import { Briefcase, Check, ExternalLink } from 'lucide-react';
import type { Application } from '../../../packages/domain/src/applications';
import {
  applicationList,
  prepareApplication,
  type PreparedApplication,
} from './applications';
import { Fold } from './Fold';
import { usePrivateVault } from './PrivateVault';
import { errorText, type T } from './ui';
import { WebSearchProblem } from './web-search';

type Work =
  | { phase: 'opening' | 'writing' }
  | { phase: 'done'; result: PreparedApplication }
  | { phase: 'failed'; error: string };

/**
 * What the daily checks found to apply to: the user says yes or no to each.
 * After a yes the form is filled in the user's browser; sending it stays
 * with the user.
 */
export function ApplicationOffers({ today, t }: { today: string; t: T }) {
  const vault = usePrivateVault();
  const controller = vault.controller;
  const applications = applicationList.useList(controller);
  const [work, setWork] = useState<Record<string, Work>>({});
  const [tabs, setTabs] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  const open = applications.filter(
    ({ status }) => status === 'found' || status === 'filled',
  );
  if (!controller || !open.length) return null;
  // One form at a time: each one brings its tab to the front.
  const busy = Object.values(work).some(
    ({ phase }) => phase === 'opening' || phase === 'writing',
  );

  const decide = (application: Application, status: Application['status']) => {
    setError('');
    applicationList
      .save(controller, [
        { ...application, status, decidedAt: new Date().toISOString() },
      ])
      .catch((failure: unknown) => setError(errorText(failure)));
  };

  async function prepare(application: Application) {
    if (!controller || busy) return;
    const step = (next: Work) =>
      setWork((current) => ({ ...current, [application.id]: next }));
    if (!vault.assistantKey) {
      step({ phase: 'failed', error: t('applicationLocked') });
      return;
    }
    step({ phase: 'opening' });
    try {
      const result = await prepareApplication({
        vault: controller,
        key: vault.assistantKey,
        application,
        tabId: tabs[application.id],
        today,
        notices: {
          filled: t('applicationNotice'),
          noForm: t('applicationNoFormNotice'),
        },
        onPhase: (phase) => step({ phase }),
      });
      setTabs((current) => ({ ...current, [application.id]: result.tabId }));
      step({ phase: 'done', result });
      if (result.found && application.status === 'found')
        decide(application, 'filled');
    } catch (failure) {
      step({
        phase: 'failed',
        error:
          failure instanceof WebSearchProblem
            ? t(
                failure.reason === 'extension'
                  ? 'applicationNoExtension'
                  : failure.reason === 'permission'
                    ? 'routineNoPermission'
                    : 'applicationFailed',
              ) + (failure.detail ? ` (${failure.detail})` : '')
            : errorText(failure),
      });
    }
  }

  return (
    <section
      className="panel routine-results"
      aria-label={t('applicationTitle')}
    >
      <div className="routine-results-head">
        <h2>
          <Briefcase size={18} /> {t('applicationTitle')}
        </h2>
      </div>
      {error && <p className="routine-error">{error}</p>}
      <ul>
        {open.map((application) => {
          const state = work[application.id];
          const working =
            state?.phase === 'opening' || state?.phase === 'writing';
          const started = application.status === 'filled' || state;
          return (
            <li key={application.id} aria-label={application.title}>
              <Fold
                head={
                  <div className="routine-run-head">
                    <strong>{application.title}</strong>
                    <small>
                      {[application.organization, application.project]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>
                }
              >
                {application.reason && <p>{application.reason}</p>}
                <a href={application.url} target="_blank" rel="noreferrer">
                  {t('applicationView')} <ExternalLink size={13} />
                </a>
                {application.status === 'found' && !state && (
                  <p>
                    <strong>{t('applicationAsk')}</strong>
                  </p>
                )}
                {working && (
                  <p role="status" className="subtle">
                    {t(
                      state.phase === 'opening'
                        ? 'applicationOpening'
                        : 'applicationWriting',
                    )}
                  </p>
                )}
                {state?.phase === 'failed' && (
                  <p role="alert" className="routine-error">
                    {state.error}
                  </p>
                )}
                {state?.phase === 'done' && (
                  <div role="status">
                    <p>
                      {!state.result.found
                        ? t('applicationNoForm')
                        : !state.result.known
                          ? t('applicationNothingKnown')
                          : t('applicationFilled').replace(
                              '{count}',
                              String(state.result.filled),
                            )}
                    </p>
                    {state.result.remark && <p>{state.result.remark}</p>}
                    {state.result.open.length > 0 && (
                      <details>
                        <summary>
                          {t('applicationOpen').replace(
                            '{count}',
                            String(state.result.open.length),
                          )}
                        </summary>
                        <ul>
                          {state.result.open.map((label, index) => (
                            <li key={index}>{label}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
                {application.status === 'filled' && !state && (
                  <p>{t('applicationWaiting')}</p>
                )}
                <div className="button-row">
                  {application.status === 'filled' && (
                    <button
                      type="button"
                      className="primary"
                      disabled={working}
                      onClick={() => decide(application, 'sent')}
                    >
                      <Check size={15} /> {t('applicationSent')}
                    </button>
                  )}
                  <button
                    type="button"
                    className={
                      application.status === 'filled' ? 'secondary' : 'primary'
                    }
                    disabled={busy}
                    onClick={() => void prepare(application)}
                  >
                    {t(started ? 'applicationAgain' : 'applicationYes')}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={() => decide(application, 'dismissed')}
                  >
                    {t('applicationNo')}
                  </button>
                </div>
              </Fold>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
