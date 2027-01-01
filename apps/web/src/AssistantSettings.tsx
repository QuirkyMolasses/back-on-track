import { ExternalSettings } from './ExternalSettings';
import { FairUseSection } from './FairUse';
import { usePrivateVault } from './PrivateVault';
import { useEffect, useState, type ReactNode } from 'react';
import { ASSISTANT_PREPROMPT_LIMIT } from '../../../packages/domain/src/assistant';
import { assistantModels, type AssistantModels } from './assistant-api';
import { Field, type T } from './ui';
import { AgentRequestSettings, LastAgentRequest } from './AgentRequestSettings';
import { type AgentScope } from '../../../packages/domain/src/agent';
import { mayUsePaid } from '../../../packages/domain/src/chat-models';
import { AgentDocuments, useAgentDocuments } from './AgentDocuments';

/** What the assistant is told and which model answers. */
export function AssistantSettings({
  account,
  encryptionKey,
  scope,
  scopeOptions,
  onScope,
  preprompt,
  onPreprompt,
  savedPreprompt,
  onSavePreprompt,
  sources,
  busy,
  t,
}: {
  account: string;
  encryptionKey: CryptoKey;
  scope: AgentScope;
  scopeOptions: ReactNode;
  onScope: (scope: string) => void;
  /** What is typed and not saved yet; null: nothing. */
  preprompt: string | null;
  onPreprompt: (value: string) => void;
  /** Null until it is read. */
  savedPreprompt: string | null;
  onSavePreprompt: (value: string) => void;
  sources: ReturnType<typeof useAgentDocuments>;
  busy: boolean;
  t: T;
}) {
  const vault = usePrivateVault().controller;
  const [models, setModels] = useState<AssistantModels | null>(null);
  useEffect(() => {
    let active = true;
    void assistantModels(account)
      .then((found) => {
        if (active) setModels(found);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [account]);
  const changed =
    preprompt !== null && preprompt.trim() !== (savedPreprompt ?? '');
  return (
    <div className="assistant-settings">
      <p className="subtle">{t('assistantSettingsHint')}</p>
      <FairUseSection account={account} t={t} />
      {scope !== 'external' && (
        <section>
          <h3>{t('assistantScopeSection')}</h3>
          <Field label={t('agentActiveProject')}>
            <select
              value={scope}
              disabled={busy}
              onChange={(event) => onScope(event.target.value)}
            >
              {scopeOptions}
            </select>
          </Field>
        </section>
      )}
      {mayUsePaid(scope) ? (
        vault && <ExternalSettings vault={vault} t={t} />
      ) : (
        <section>
          <h3>{t('assistantInstructionsSection')}</h3>
          <form
            className="assistant-preprompt"
            onSubmit={(event) => {
              event.preventDefault();
              if (changed) onSavePreprompt(preprompt);
            }}
          >
            <Field label={t('assistantPreprompt')}>
              <textarea
                aria-describedby="assistant-preprompt-hint"
                className="preprompt-field"
                aria-label={t('assistantPreprompt')}
                maxLength={ASSISTANT_PREPROMPT_LIMIT}
                value={preprompt ?? savedPreprompt ?? ''}
                onChange={(event) => onPreprompt(event.target.value)}
                disabled={busy || savedPreprompt === null}
              />
            </Field>
            <p id="assistant-preprompt-hint" className="subtle">
              {t('assistantPrepromptHint')}
            </p>
            <div className="assistant-actions">
              <button
                type="submit"
                className="secondary"
                disabled={busy || !changed}
              >
                {t('assistantSavePreprompt')}
              </button>
              {savedPreprompt && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => onSavePreprompt('')}
                >
                  {t('assistantRemovePreprompt')}
                </button>
              )}
            </div>
          </form>
        </section>
      )}
      <section>
        <h3>{t('assistantRequestSection')}</h3>
        <AgentRequestSettings
          account={account}
          encryptionKey={encryptionKey}
          models={models}
          busy={busy}
          t={t}
        />
      </section>
      <section>
        <h3>{t('assistantFixedSection')}</h3>
        <dl className="assistant-settings-list">
          <dt>{t('assistantProviderStorage')}</dt>
          <dd>{t('assistantProviderStorageOff')}</dd>
          <dt>{t('assistantTimeout')}</dt>
          <dd>{t('assistantTimeoutValue')}</dd>
          <dt>{t('assistantHistory')}</dt>
          <dd>{t('assistantHistoryValue')}</dd>
        </dl>
      </section>
      <section>
        <h3>{t('assistantLastRequest')}</h3>
        <LastAgentRequest
          account={account}
          encryptionKey={encryptionKey}
          models={models}
          t={t}
        />
      </section>
      <section>
        <h3>{t('assistantKnowledgeSection')}</h3>
        <p className="subtle">{t('assistantMemoryMode')}</p>
        <AgentDocuments sources={sources} disabled={busy} t={t} />
      </section>
    </div>
  );
}
