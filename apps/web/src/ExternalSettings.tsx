// What only chats cut off from the account have: paid models to pick with
// their limits, and the external agent's instructions and older memory.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Trash2 } from 'lucide-react';
import {
  DEFAULT_EXTERNAL_SETTINGS,
  EXTERNAL,
  EXTERNAL_PREPROMPT,
  type ExternalMemory,
  type ExternalSettings as Settings,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import {
  isPrivatemode,
  PRIVATEMODE_MODELS,
} from '../../../packages/domain/src/ai-connection';
import { onServices, servicesNow } from './ai-services';
import { modelHost } from '../../../packages/domain/src/fair-use';
import {
  externalOwn,
  forgetExternal,
  pick,
  refreshCredit,
  saveExternalSettings,
  usePaidModels,
  usePicked,
} from './paid-models';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, Field, type T } from './ui';
import { onVaultContent } from './vault-changes';

const money = (value: number) =>
  `$${value.toFixed(value > 0 && value < 0.1 ? 4 : 2)}`;
const fill = (text: string, values: Record<string, string>) =>
  Object.entries(values).reduce(
    (result, [name, value]) => result.replace(`{${name}}`, () => value),
    text,
  );
function creditText(status: ExternalStatus | null, t: T) {
  const credit = status?.credit;
  if (!credit) return t('externalCreditUnknown');
  return credit.limit === null || credit.remaining === null
    ? fill(t('externalCreditSpent'), { spent: money(credit.spent) })
    : fill(t('externalCreditLeft'), {
        remaining: money(credit.remaining),
        limit: money(credit.limit),
      });
}

/** The model for this place, where nothing but Privatemode can be picked. */
export function ModelBar({
  account,
  scope,
  busy,
  t,
}: {
  account: string;
  scope: AgentScope;
  busy: boolean;
  t: T;
}) {
  const chosen = usePicked('model', account, scope);
  const services = useSyncExternalStore(onServices, servicesNow);
  const offered = services.some(({ id }) => id === 'privatemode');
  if (!offered && !isPrivatemode(chosen)) return null;
  return (
    <div className="external-status">
      <label>
        {t('externalModelNow')}:{' '}
        <select
          value={isPrivatemode(chosen) ? chosen! : ''}
          disabled={busy}
          onChange={(event) =>
            pick('model', account, scope, event.target.value)
          }
        >
          <option value="">{t('externalModelLocal')}</option>
          <PrivatemodeOptions />
        </select>
      </label>
    </div>
  );
}
const PrivatemodeOptions = () => (
  <optgroup label="Privatemode">
    {PRIVATEMODE_MODELS.map((id) => (
      <option key={id} value={id}>
        {id}
      </option>
    ))}
  </optgroup>
);

/** The remaining credit, the model to pick and the cost; always visible. */
export function CreditBar({
  vault,
  scope,
  busy,
  t,
}: {
  vault: PrivateVaultController;
  scope: AgentScope;
  busy: boolean;
  t: T;
}) {
  const { status, runs } = usePaidModels();
  const { cost = 0, left = false } = runs[scope] ?? {};
  const picked = usePicked('model', vault.account, scope);
  const effort = usePicked('effort', vault.account, scope);
  const models = status?.models ?? [];
  const services = useSyncExternalStore(onServices, servicesNow);
  const sealed =
    isPrivatemode(picked) || services.some(({ id }) => id === 'privatemode');
  useEffect(() => {
    void refreshCredit(vault.account, 5_000);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible')
        void refreshCredit(vault.account, 60_000);
    }, 120_000);
    return () => clearInterval(timer);
  }, [vault]);
  const credit = status?.credit;
  return (
    <div className="external-status">
      <span>
        {t('externalCredit')}: <strong>{creditText(status, t)}</strong>
      </span>
      {credit?.resetAt && (
        <span>
          {fill(t('externalCreditReset'), {
            date: new Date(credit.resetAt).toLocaleDateString(),
          })}
        </span>
      )}
      <label>
        {t('externalModelNow')}:{' '}
        <select
          value={picked ?? ''}
          disabled={busy}
          onChange={(event) =>
            pick('model', vault.account, scope, event.target.value)
          }
        >
          <option value="">{t('externalModelLocal')}</option>
          {models.map(({ id, input, output }) => (
            <option key={id} value={id}>
              {`${id.replace(/^[a-z]+\./, '')} ($${input} / $${output})`}
            </option>
          ))}
          {sealed && <PrivatemodeOptions />}
          {picked &&
            !isPrivatemode(picked) &&
            !models.some(({ id }) => id === picked) && (
              <option value={picked}>{picked.replace(/^[a-z]+\./, '')}</option>
            )}
        </select>
      </label>
      <label title={t('externalEffortHint')}>
        {t('externalEffort')}:{' '}
        <select
          value={effort ?? ''}
          disabled={busy}
          onChange={(event) =>
            pick('effort', vault.account, scope, event.target.value)
          }
        >
          <option value="">{t('externalEffortAuto')}</option>
          <option value="low">{t('externalEffortLow')}</option>
          <option value="medium">{t('externalEffortMedium')}</option>
          <option value="high">{t('externalEffortHigh')}</option>
        </select>
      </label>
      {cost > 0 && (
        <span>
          {t('externalTaskCost')}: <strong>{money(cost)}</strong>
        </span>
      )}
      {left && <span role="status">{t('externalLeft')}</span>}
      {credit?.remaining === 0 && <span>{t('externalCreditNone')}</span>}
    </div>
  );
}

export function ExternalSettings({
  vault,
  scope,
  t,
}: {
  vault: PrivateVaultController;
  scope: AgentScope;
  t: T;
}) {
  const { status } = usePaidModels();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [memory, setMemory] = useState<ExternalMemory[]>([]);
  const [preprompt, setPreprompt] = useState('');
  const [maxCost, setMaxCost] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const load = (first: boolean) =>
      void externalOwn(vault)
        .then((own) => {
          if (!alive) return;
          setSettings(own.settings);
          setMemory(own.memory);
          // What is being typed is not replaced by later news.
          if (!first) return;
          setPreprompt(own.settings.preprompt ?? EXTERNAL_PREPROMPT);
          setMaxCost(String(own.settings.maxCost));
        })
        .catch((failure: unknown) => {
          if (alive) setError(errorText(failure));
        });
    load(true);
    const stop = onVaultContent(vault, () => load(false));
    return () => {
      alive = false;
      stop();
    };
  }, [vault]);
  if (!settings)
    return error ? (
      <p className="alert error" role="alert">
        {error}
      </p>
    ) : (
      <p role="status">…</p>
    );
  const save = (change: Partial<Settings>) => {
    const next = { ...DEFAULT_EXTERNAL_SETTINGS, ...settings, ...change };
    setSettings(next);
    saveExternalSettings(vault, next).catch((failure: unknown) =>
      setError(errorText(failure)),
    );
  };
  const saved = settings.preprompt ?? EXTERNAL_PREPROMPT;
  return (
    <>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {scope === 'external' && (
        <section>
          <Field label={t('externalPreprompt')}>
            <textarea
              className="external-preprompt"
              aria-label={t('externalPreprompt')}
              maxLength={EXTERNAL.preprompt}
              value={preprompt}
              onChange={(event) => setPreprompt(event.target.value)}
            />
          </Field>
          <div className="assistant-actions">
            <button
              type="button"
              className="secondary"
              disabled={!preprompt.trim() || preprompt.trim() === saved}
              onClick={() =>
                save({
                  preprompt:
                    preprompt.trim() === EXTERNAL_PREPROMPT
                      ? null
                      : preprompt.trim(),
                })
              }
            >
              {t('assistantSavePreprompt')}
            </button>
            {settings.preprompt !== null && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  save({ preprompt: null });
                  setPreprompt(EXTERNAL_PREPROMPT);
                }}
              >
                {t('externalPrepromptReset')}
              </button>
            )}
          </div>
        </section>
      )}
      <section>
        <h3>{t('externalModels')}</h3>
        <p className="subtle">{t('externalPaidHint')}</p>
        <Field label={t('externalMaxCost')}>
          <input
            type="number"
            min={0}
            max={1000}
            step={0.1}
            value={maxCost}
            onChange={(event) => setMaxCost(event.target.value)}
            onBlur={() => {
              const value = Number(maxCost);
              if (maxCost.trim() && value >= 0 && value <= 1_000)
                save({ maxCost: value });
              else setMaxCost(String(settings.maxCost));
            }}
          />
        </Field>
        {status?.models.length ? (
          <dl className="assistant-settings-list">
            {status.models.map(({ id, input, output }) => (
              <div key={id} style={{ display: 'contents' }}>
                <dt>{id}</dt>
                <dd>
                  {modelHost(id) && `${modelHost(id)} · `}
                  {fill(t('externalModelPrice'), {
                    input: `$${input}`,
                    output: `$${output}`,
                  })}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="subtle">{t('externalModelsNone')}</p>
        )}
      </section>
      {scope === 'external' && memory.length > 0 && (
        <section>
          <h3>{t('externalMemory')}</h3>
          <ul className="external-memory">
            {memory.map(({ id, text }) => (
              <li key={id}>
                <span>{text}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${t('externalMemoryDelete')}: ${text.slice(0, 60)}`}
                  title={t('externalMemoryDelete')}
                  onClick={() => {
                    setMemory(memory.filter((entry) => entry.id !== id));
                    forgetExternal(vault, [id]).catch((failure: unknown) =>
                      setError(errorText(failure)),
                    );
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
