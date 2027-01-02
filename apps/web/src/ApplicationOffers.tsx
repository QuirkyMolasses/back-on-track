import { useState } from 'react';
import { Briefcase, Check, ExternalLink, Loader2, Send } from 'lucide-react';
import type {
  Application,
  ApplicationDraft,
} from '../../../packages/domain/src/applications';
import {
  applicationProblem,
  prepare,
  usePreparing,
} from './application-runner';
import {
  applicationList,
  draftList,
  sendApplication,
  showApplication,
} from './applications';
import { ApplicationDesigns } from './ApplicationDesigns';
import { AssistantDocumentCard } from './AssistantDocument';
import { Fold } from './Fold';
import { usePrivateVault } from './PrivateVault';
import { errorText, type T } from './ui';

/**
 * Applications the assistant has found. One yes of the user starts preparing,
 * a second one, after looking at what was written, sends it.
 */
export function ApplicationOffers({ today, t }: { today: string; t: T }) {
  const vault = usePrivateVault();
  const controller = vault.controller;
  const applications = applicationList.useList(controller);
  const drafts = draftList.useList(controller);
  const preparing = usePreparing();
  const [sending, setSending] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [agreed, setAgreed] = useState<Record<string, number[]>>({});
  const [error, setError] = useState('');
  const open = applications.filter(
    ({ status }) => status === 'found' || status === 'filled',
  );
  if (!controller || !open.length) return null;
  const failed = (failure: unknown) => setError(errorText(failure));
  const note = (id: string, text: string) =>
    setNotes((current) => ({ ...current, [id]: text }));

  const decide = (application: Application, status: Application['status']) => {
    setError('');
    applicationList
      .save(controller, [
        { ...application, status, decidedAt: new Date().toISOString() },
      ])
      .catch(failed);
  };

  const start = (application: Application) => {
    note(application.id, '');
    setAgreed((current) => ({ ...current, [application.id]: [] }));
    if (!vault.assistantKey) note(application.id, t('applicationLocked'));
    else
      prepare({
        ...{ vault: controller, key: vault.assistantKey, application },
        ...{ today, t },
      });
  };

  async function send(application: Application, draft: ApplicationDraft) {
    if (!controller || sending) return;
    const { id } = application;
    setSending(id);
    note(id, '');
    try {
      const { submitted, missing } = await sendApplication(
        controller,
        draft,
        agreed[id] ?? [],
      );
      if (submitted === 'missing')
        note(id, `${t('applicationMissing')} ${missing.join(', ')}`);
      else if (submitted === 'steps') note(id, t('applicationSteps'));
      else {
        await draftList.save(controller, [{ ...draft, submitted: true }]);
        if (submitted === 'sent') decide(application, 'sent');
      }
    } catch (failure) {
      note(id, applicationProblem(failure, t));
    } finally {
      setSending(null);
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
          const { id } = application;
          const state = preparing[id];
          const working = state !== undefined && state.phase !== 'failed';
          const draft = drafts.find((item) => item.id === id);
          const ready = Boolean(draft?.found && draft.known) && !working;
          const boxes = agreed[id] ?? [];
          return (
            <li key={id} aria-label={application.title}>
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
                {working && (
                  <p role="status" className="subtle">
                    <Loader2 size={13} className="spin" />{' '}
                    {t(
                      state.phase === 'queued'
                        ? 'applicationQueued'
                        : state.phase === 'opening'
                          ? 'applicationOpening'
                          : state.phase === 'finding'
                            ? 'applicationFinding'
                            : state.phase === 'documents'
                              ? 'applicationDocuments'
                              : 'applicationWriting',
                    )}
                  </p>
                )}
                {state?.phase === 'failed' && (
                  <p role="alert" className="routine-error">
                    {state.error}
                  </p>
                )}
                {!draft && !state && (
                  <p>
                    <strong>{t('applicationStart')}</strong>
                  </p>
                )}
                {draft && !working && (
                  <div>
                    {!draft.found ? (
                      <p>{t('applicationNoForm')}</p>
                    ) : !draft.known ? (
                      <p>{t('applicationNothingKnown')}</p>
                    ) : null}
                    {draft.remark && <p>{draft.remark}</p>}
                    {draft.documents.map((document, index) => (
                      <AssistantDocumentCard
                        key={index}
                        document={document}
                        t={t}
                      />
                    ))}
                    <ApplicationDesigns
                      vault={controller}
                      draft={draft}
                      t={t}
                    />
                    {draft.attached.length > 0 && (
                      <p>
                        {t('applicationAttached')} {draft.attached.join(', ')}
                      </p>
                    )}
                    {draft.filled.length > 0 && (
                      <details>
                        <summary>
                          {t('applicationFilled').replace(
                            '{count}',
                            String(draft.filled.length),
                          )}
                        </summary>
                        <dl className="application-values">
                          {draft.filled.map(({ label, value }, index) => (
                            <div key={index}>
                              <dt>{label}</dt>
                              <dd>{value}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    )}
                    {draft.open.length > 0 && (
                      <details>
                        <summary>
                          {t('applicationOpen').replace(
                            '{count}',
                            String(draft.open.length),
                          )}
                        </summary>
                        <ul>
                          {draft.open.map((label, index) => (
                            <li key={index}>{label}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {ready && !draft.submitted && (
                      <>
                        {draft.consents.length > 0 && (
                          <fieldset className="application-consents">
                            <legend>{t('applicationConsents')}</legend>
                            {draft.consents.map((consent) => (
                              <label key={consent.id}>
                                <input
                                  type="checkbox"
                                  checked={boxes.includes(consent.id)}
                                  onChange={(event) =>
                                    setAgreed((current) => ({
                                      ...current,
                                      [id]: event.target.checked
                                        ? [...boxes, consent.id]
                                        : boxes.filter(
                                            (box) => box !== consent.id,
                                          ),
                                    }))
                                  }
                                />{' '}
                                {consent.label}
                              </label>
                            ))}
                          </fieldset>
                        )}
                        <p>
                          <strong>{t('applicationAsk')}</strong>
                        </p>
                      </>
                    )}
                    {draft.submitted && <p>{t('applicationUnsure')}</p>}
                  </div>
                )}
                {notes[id] && (
                  <p role="alert" className="routine-error">
                    {notes[id]}
                  </p>
                )}
                {sending === id && (
                  <p role="status" className="subtle">
                    {t('applicationSending')}
                  </p>
                )}
                <div className="button-row">
                  {ready && draft && !draft.submitted && (
                    <button
                      type="button"
                      className="primary"
                      disabled={sending !== null}
                      onClick={() => void send(application, draft)}
                    >
                      <Send size={15} /> {t('applicationYes')}
                    </button>
                  )}
                  {application.status === 'filled' && (
                    <button
                      type="button"
                      className={draft?.submitted ? 'primary' : 'secondary'}
                      disabled={working || sending === id}
                      onClick={() => decide(application, 'sent')}
                    >
                      <Check size={15} /> {t('applicationSent')}
                    </button>
                  )}
                  {draft && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={working || sending !== null}
                      onClick={() =>
                        void showApplication(
                          controller,
                          draft,
                          t(
                            draft.found
                              ? 'applicationNotice'
                              : 'applicationNoFormNotice',
                          ),
                        ).catch((failure: unknown) =>
                          note(id, applicationProblem(failure, t)),
                        )
                      }
                    >
                      {t('applicationShow')}
                    </button>
                  )}
                  {!draft?.submitted && (
                    <button
                      type="button"
                      className={draft?.found ? 'secondary' : 'primary'}
                      disabled={working || sending !== null}
                      onClick={() => start(application)}
                    >
                      {t(draft ? 'applicationAgain' : 'applicationPrepare')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={sending === id}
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
