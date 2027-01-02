// The model bar above every chat, and what only the external agent has: the
// limits of paid models, its instructions and its older memory.
import { useEffect, useState } from 'react';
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
  effortsOf,
  mayUsePaid,
  type OfferedModel,
} from '../../../packages/domain/src/chat-models';
import type { Conversation } from './assistant-runs';
import { effortText, HelperCount, ModelNow, shortName } from './AtWork';
import { runBy, servicesNow, usesKit, usualModel } from './ai-services';
import { isOff, mostEffort, OFF } from './model-pick';
import { modelHost } from '../../../packages/domain/src/fair-use';
import {
  externalOwn,
  forgetExternal,
  modelsAt,
  limitEffort,
  pickModel,
  refreshCredit,
  saveExternalSettings,
  showStandard,
  useModels,
} from './chat-models';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, Field, fill, type T } from './ui';
import { onVaultContent } from './vault-changes';

const money = (value: number) =>
  `$${value.toFixed(value > 0 && value < 0.1 ? 4 : 2)}`;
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

/**
 * The model of a place: the one to start with, and while a question is
 * answered the one at work. Credit and cost only where models cost money.
 */
export function ModelBar({
  account,
  encryptionKey,
  scope,
  chat,
  busy,
  t,
}: {
  account: string;
  encryptionKey: CryptoKey;
  scope: AgentScope;
  chat: Pick<Conversation, 'work' | 'helpers'>;
  busy: boolean;
  t: T;
}) {
  const { status, standard } = useModels();
  const paid = mayUsePaid(scope) && usesKit(servicesNow());
  const { offered, start } = modelsAt(account, [scope]);
  const [limits, setLimits] = useState(false);
  const { model = '', cost = 0, left = false } = chat.work ?? {};
  useEffect(() => {
    void showStandard(account, encryptionKey);
  }, [account, encryptionKey]);
  useEffect(() => {
    if (!paid) return;
    void refreshCredit(account, 5_000);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible')
        void refreshCredit(account, 60_000);
    }, 120_000);
    return () => clearInterval(timer);
  }, [account, paid]);
  const credit = paid ? status?.credit : null;
  const usual = usualModel(servicesNow(), standard);
  const all: OfferedModel[] = [
    ...(usual ? [{ id: usual, by: runBy(usual) }] : []),
    ...offered.filter(({ id }) => id !== usual),
    // One that is no longer offered stays to be seen, and changed.
    ...(start && !offered.some(({ id }) => id === start)
      ? [{ id: start, by: runBy(start) }]
      : []),
  ];
  /** Turned off, but picked for this place, it still answers here. */
  const here = start ?? usual;
  const shows = (id: string) => id === here || !isOff(account, id);
  const limitText = (id: string) => {
    if (isOff(account, id)) return t('modelOff');
    const most = mostEffort(account, id);
    return most ? effortText(most, t) : t('mostEffortNone');
  };
  const groups = new Map<string, OfferedModel[]>();
  for (const one of all.filter(({ id }) => id !== usual && shows(id)))
    groups.set(one.by, [...(groups.get(one.by) ?? []), one]);
  return (
    <div className="external-status">
      {paid && (
        <span>
          {t('externalCredit')}: <strong>{creditText(status, t)}</strong>
        </span>
      )}
      {credit?.resetAt && (
        <span>
          {fill(t('externalCreditReset'), {
            date: new Date(credit.resetAt).toLocaleDateString(),
          })}
        </span>
      )}
      <label title={t('modelStartHint')}>
        {t('externalModelNow')}:{' '}
        <select
          value={start ?? ''}
          disabled={busy}
          onChange={(event) => pickModel(account, scope, event.target.value)}
        >
          {(!usual || shows(usual)) && (
            <option value="">
              {usual
                ? `${shortName(usual)} (${runBy(usual)})`
                : t('externalModelLocal')}
            </option>
          )}
          {[...groups].map(([by, models]) => (
            <optgroup key={by} label={by}>
              {models.map(({ id, input, output }) => (
                <option key={id} value={id}>
                  {shortName(id)}
                  {input !== undefined && ` ($${input} / $${output})`}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="text-button"
        aria-expanded={limits}
        title={t('externalEffortHint')}
        onClick={() => setLimits(!limits)}
      >
        {t('mostEffort')}: {limitText(here ?? '')}
      </button>
      {busy && model && <ModelNow work={chat.work!} t={t} />}
      {chat.helpers.length > 0 && <HelperCount helpers={chat.helpers} t={t} />}
      {cost > 0 && (
        <span>
          {t('externalTaskCost')}: <strong>{money(cost)}</strong>
        </span>
      )}
      {left && <span role="status">{t('externalLeft')}</span>}
      {credit?.remaining === 0 && <span>{t('externalCreditNone')}</span>}
      {limits && (
        <fieldset className="effort-limits">
          <legend>{t('mostEffort')}</legend>
          <p className="hint">{t('externalEffortHint')}</p>
          {all.map(({ id, by }) => (
            <label key={id}>
              <span>
                {shortName(id)} <small>({by})</small>
              </span>
              <select
                aria-label={`${t('mostEffort')} · ${shortName(id)}`}
                value={
                  isOff(account, id) ? OFF : (mostEffort(account, id) ?? '')
                }
                onChange={(event) =>
                  // What could not be saved is shown as it was.
                  void limitEffort(account, id, event.target.value).catch(
                    () => {},
                  )
                }
              >
                <option value="">{t('mostEffortNone')}</option>
                {effortsOf(id).map((level) => (
                  <option key={level} value={level}>
                    {effortText(level, t)}
                  </option>
                ))}
                {/* The one this place starts with has to answer. */}
                <option value={OFF} disabled={id === here}>
                  {t('modelOff')}
                </option>
              </select>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

export function ExternalSettings({
  vault,
  t,
}: {
  vault: PrivateVaultController;
  t: T;
}) {
  const { status } = useModels();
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
      <section>
        <Field label={t('externalPreprompt')}>
          <textarea
            className="preprompt-field"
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
      {memory.length > 0 && (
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
