import { ExternalSettings } from './ExternalSettings';
import { usePrivateVault } from './PrivateVault';
import { useEffect, useState, type ReactNode } from 'react';
import { ASSISTANT_PREPROMPT_LIMIT } from '../../../packages/domain/src/assistant';
import { assistantModels, type AssistantModels } from './assistant-api';
import { readPrepromptForSend } from './assistant-store';
import { Field, type Confirm, type T } from './ui';
import { AgentRequestSettings, LastAgentRequest } from './AgentRequestSettings';
import { AgentMemoryPanel, useAgentMemory } from './AgentMemoryPanel';
import { type AgentScope } from '../../../packages/domain/src/agent';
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
  memory,
  placeName,
  busy,
  confirm,
  t,
}: {
  account: string;
  encryptionKey: CryptoKey;
  scope: AgentScope;
  scopeOptions: ReactNode;
  onScope: (scope: string) => void;
  preprompt: string;
  onPreprompt: (value: string) => void;
  savedPreprompt: boolean;
  onSavePreprompt: (value: string) => void;
  sources: ReturnType<typeof useAgentDocuments>;
  memory: ReturnType<typeof useAgentMemory>;
  placeName: (place: string) => string;
  busy: boolean;
  confirm: Confirm;
  t: T;
}) {
  const vault = usePrivateVault().controller;
  const [current, setCurrent] = useState<string | null>(null);
  const [models, setModels] = useState<AssistantModels | null>(null);
  useEffect(() => {
    let active = true;
    void readPrepromptForSend(account, encryptionKey)
      .then((value) => {
        if (active) setCurrent(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [account, encryptionKey, savedPreprompt]);
  useEffect(() => {
    const controller = new AbortController();
    void assistantModels(account, controller.signal)
      .then(setModels)
      .catch(() => {});
    return () => controller.abort();
  }, [account]);
  return (
    <div className="assistant-settings">
      <p className="subtle">{t('assistantSettingsHint')}</p>
      {scope === 'external' ? (
        vault && <ExternalSettings vault={vault} t={t} />
      ) : (
        <>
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
          <section>
            <h3>{t('assistantInstructionsSection')}</h3>
            <p className="assistant-settings-label">
              {t('assistantCurrentPreprompt')}
            </p>
            <p className="assistant-settings-value">
              {current?.trim() ? current : t('assistantNoPreprompt')}
            </p>
            <form
              className="assistant-preprompt"
              onSubmit={(event) => {
                event.preventDefault();
                if (preprompt.trim()) onSavePreprompt(preprompt);
              }}
            >
              <Field label={t('assistantPreprompt')}>
                <textarea
                  aria-describedby="assistant-preprompt-hint"
                  rows={3}
                  maxLength={ASSISTANT_PREPROMPT_LIMIT}
                  value={preprompt}
                  onChange={(event) => onPreprompt(event.target.value)}
                  disabled={busy}
                />
              </Field>
              <p id="assistant-preprompt-hint" className="subtle">
                {t(
                  savedPreprompt
                    ? 'assistantPrepromptSaved'
                    : 'assistantPrepromptHint',
                )}
              </p>
              <div className="assistant-actions">
                <button
                  type="submit"
                  className="secondary"
                  disabled={busy || !preprompt.trim()}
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
        </>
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
          <dt>{t('assistantChatModel')}</dt>
          <dd>{models?.chat ?? t('assistantModelUnknown')}</dd>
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
        <AgentMemoryPanel
          memory={memory}
          placeName={placeName}
          confirm={confirm}
          busy={busy}
          t={t}
        />
      </section>
    </div>
  );
}
