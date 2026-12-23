// Everything an agent request contains, visible and (where safe) editable.
// Settings are stored encrypted on this device, like the custom instructions.
import { useEffect, useState } from 'react';
import {
  AGENT_CONTEXT,
  AGENT_MAX_TOKENS,
  AGENT_PROMPT,
  AGENT_SYSTEM_LIMIT,
  DEFAULT_AGENT_SETTINGS,
  agentSettingsSchema,
  type AgentSettings,
} from '../../../packages/domain/src/agent';
import type { AssistantOutbound } from '../../../packages/domain/src/assistant';
import type { AssistantModels } from './assistant-api';
import {
  readAgentSettings,
  readLastAgentRequest,
  saveAgentSettings,
} from './assistant-store';
import { TEAM_WORKERS } from '../../../packages/domain/src/model-access';
import { errorText, Field, type T } from './ui';

export function AgentRequestSettings({
  account,
  encryptionKey,
  models,
  busy,
  t,
}: {
  account: string;
  encryptionKey: CryptoKey;
  models: AssistantModels | null;
  busy: boolean;
  t: T;
}) {
  const [draft, setDraft] = useState<AgentSettings | null>(null);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void readAgentSettings(account, encryptionKey)
      .then((value) => {
        if (active) setDraft(value);
      })
      .catch((error: unknown) => {
        if (active) {
          setDraft(DEFAULT_AGENT_SETTINGS);
          setStatus(errorText(error));
        }
      });
    return () => {
      active = false;
    };
  }, [account, encryptionKey]);
  if (!draft) return <p role="status">…</p>;
  const change = (patch: Partial<AgentSettings>) => {
    setDraft({ ...draft, ...patch });
    setStatus('');
  };
  const valid = agentSettingsSchema.safeParse(draft).success;
  async function save(value: AgentSettings | null) {
    setSaving(true);
    try {
      await saveAgentSettings(account, encryptionKey, value);
      if (!value) setDraft(DEFAULT_AGENT_SETTINGS);
      setStatus(t('assistantSettingsSaved'));
    } catch (error) {
      setStatus(errorText(error));
    } finally {
      setSaving(false);
    }
  }
  const choices = models?.agentChoices ?? [];
  const disabled = busy || saving;
  return (
    <form
      className="assistant-agent-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void save(draft);
      }}
    >
      <Field label={t('assistantSystemPrompt')}>
        <textarea
          rows={8}
          maxLength={AGENT_SYSTEM_LIMIT}
          value={draft.systemPrompt}
          disabled={disabled}
          onChange={(event) => change({ systemPrompt: event.target.value })}
        />
      </Field>
      {draft.systemPrompt !== AGENT_PROMPT && (
        <button
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={() => change({ systemPrompt: AGENT_PROMPT })}
        >
          {t('assistantResetPrompt')}
        </button>
      )}
      <div className="assistant-settings-grid">
        <Field label={t('assistantModel')}>
          <select
            value={draft.model ?? ''}
            disabled={disabled}
            onChange={(event) => change({ model: event.target.value || null })}
          >
            <option value="">
              {t('assistantModelDefault')}
              {models ? ` (${models.agent})` : ''}
            </option>
            {choices.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
            {draft.model && !choices.includes(draft.model) && (
              <option value={draft.model}>{draft.model}</option>
            )}
          </select>
        </Field>
        <Field label={t('assistantMaxTokens')}>
          <input
            type="number"
            min={AGENT_MAX_TOKENS.min}
            max={AGENT_MAX_TOKENS.max}
            step={100}
            value={draft.maxTokens}
            disabled={disabled}
            onChange={(event) =>
              change({ maxTokens: event.target.valueAsNumber })
            }
          />
        </Field>
        <Field label={t('assistantContextLimit')}>
          <input
            type="number"
            min={AGENT_CONTEXT.min}
            max={AGENT_CONTEXT.max}
            step={1000}
            value={draft.contextLimit}
            disabled={disabled}
            onChange={(event) =>
              change({ contextLimit: event.target.valueAsNumber })
            }
          />
        </Field>
        <Field label={t('teamWorkers')}>
          <input
            type="number"
            min={TEAM_WORKERS.min}
            max={TEAM_WORKERS.max}
            step={1}
            value={draft.workers}
            disabled={disabled}
            onChange={(event) =>
              change({ workers: event.target.valueAsNumber })
            }
          />
        </Field>
      </div>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={draft.stream}
          disabled={disabled}
          onChange={(event) => change({ stream: event.target.checked })}
        />
        {t('assistantStream')}
      </label>
      <div className="assistant-actions">
        <button
          type="submit"
          className="secondary"
          disabled={disabled || !valid}
        >
          {t('assistantSaveSettings')}
        </button>
        <button
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={() => void save(null)}
        >
          {t('assistantResetSettings')}
        </button>
        {status && (
          <span className="subtle" role="status">
            {status}
          </span>
        )}
      </div>
      {!valid && (
        <p className="alert error" role="alert">
          {t('assistantSettingsInvalid')}
        </p>
      )}
    </form>
  );
}

/** The exact body the server sends to the AI service for this request. */
function providerBody(
  request: Extract<AssistantOutbound, { kind: 'agent' }>,
  models: AssistantModels | null,
) {
  return {
    model: request.model ?? models?.agent ?? '(server default)',
    store: request.store,
    max_tokens: request.max_tokens,
    ...(request.stream && { stream: true }),
    messages: [
      { role: 'system', content: request.system },
      {
        role: 'user',
        // Sent as one JSON text; shown expanded for reading.
        content: {
          instructions: request.instructions,
          task: request.task,
          reference: request.context,
        },
      },
    ],
  };
}

export function LastAgentRequest({
  account,
  encryptionKey,
  models,
  t,
}: {
  account: string;
  encryptionKey: CryptoKey;
  models: AssistantModels | null;
  t: T;
}) {
  const [shown, setShown] = useState<
    { createdAt: string; body: ReturnType<typeof providerBody> } | 'none' | null
  >(null);
  const [error, setError] = useState('');
  async function show() {
    setError('');
    try {
      const last = await readLastAgentRequest(account, encryptionKey);
      setShown(
        last && last.request.kind === 'agent'
          ? {
              createdAt: last.createdAt,
              body: providerBody(last.request, models),
            }
          : 'none',
      );
    } catch (failure) {
      setError(errorText(failure));
    }
  }
  return (
    <div className="assistant-last-request">
      <p className="subtle">{t('assistantLastRequestHint')}</p>
      <button type="button" className="secondary" onClick={() => void show()}>
        {t('assistantShowLastRequest')}
      </button>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {shown === 'none' && (
        <p className="subtle">{t('assistantNoLastRequest')}</p>
      )}
      {shown && shown !== 'none' && (
        <>
          <p className="assistant-settings-label">
            {new Date(shown.createdAt).toLocaleString()}
          </p>
          <pre
            className="assistant-request-json"
            aria-label={t('assistantLastRequest')}
          >
            {JSON.stringify(shown.body, null, 2)}
          </pre>
        </>
      )}
    </div>
  );
}
