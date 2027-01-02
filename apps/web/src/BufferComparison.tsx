import { useEffect, useRef, useState } from 'react';
import {
  bufferScenarioSchema,
  habitProgramBuffer,
} from '../../../packages/domain/src/index';
import { formatDate, type T } from './ui';
import type {
  BufferScenario,
  ExamBuffer,
} from '../../../packages/domain/src/index';
import { readCachedText, writeCachedText } from './private-local-cache';

type Option = BufferScenario['option'];
type Scenario<O extends Option> = { option: O; customDays: number };
const labels = {
  'week-each': 'bufferWeekEach',
  'week-first': 'bufferWeekFirst',
  'days-each': 'bufferDaysEach',
  'days-first': 'bufferDaysFirst',
  'days-plan': 'bufferDaysPlan',
} as const satisfies Record<Option, string>;

/** A saved choice, if it is one of the options offered here. */
function savedScenario<O extends Option>(
  text: string | null,
  options: readonly O[],
): Scenario<O> | null {
  const saved = bufferScenarioSchema.safeParse(JSON.parse(text ?? 'null'));
  const option = options.find((option) => option === saved.data?.option);
  return saved.success && option ? { ...saved.data, option } : null;
}
export function readBufferScenario<O extends Option>(
  storageKey: string,
  options: readonly O[],
): Scenario<O> {
  try {
    const saved = savedScenario(localStorage.getItem(storageKey), options);
    if (saved) return saved;
  } catch {
    /* Browser storage is optional. */
  }
  return { option: options[0]!, customDays: 7 };
}
export function useBufferScenario<O extends Option>(
  storageKey: string,
  options: readonly O[],
  account?: string,
) {
  const [scenario, setScenario] = useState<Scenario<O>>(() =>
    readBufferScenario(storageKey, options),
  );
  const slot = account ? `${storageKey}:${account}` : storageKey;
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    if (!account) return;
    let active = true;
    void readCachedText(slot, account)
      .then((value) => {
        if (value && active) {
          const saved = savedScenario(value, options);
          if (saved) setScenario(saved);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [account, slot, options]);
  const change = (next: Scenario<O>) => {
    setScenario(next);
    const value = JSON.stringify(next);
    // Local (signed-out) values are plain and saved synchronously, so a quick
    // remount reads the latest choice. Encrypted account writes stay ordered.
    if (!account) {
      void writeCachedText(slot, value).catch(() => {});
      return;
    }
    writes.current = writes.current
      .then(() => writeCachedText(slot, value, account))
      .catch(() => {});
  };
  return [scenario, change] as const;
}
export function scenarioBuffer(
  scenario: BufferScenario,
  freeDays?: string[],
): ExamBuffer {
  return habitProgramBuffer(scenario, freeDays);
}
export function BufferComparison<O extends Option>({
  options,
  scenario,
  onChange,
  t,
  locale,
  firstExamDate,
  disabled = false,
}: {
  options: readonly O[];
  scenario: Scenario<O>;
  onChange: (scenario: Scenario<O>) => void;
  t: T;
  locale: string;
  firstExamDate?: string | null;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const invalid =
    draft !== null &&
    (draft.trim() === '' ||
      !Number.isInteger(Number(draft)) ||
      Number(draft) < 0 ||
      Number(draft) > 730);
  return (
    <div className="overview-buffer">
      <label className="field">
        <span>{t('bufferScenario')}</span>
        <select
          disabled={disabled}
          value={scenario.option}
          aria-describedby="buffer-scenario-hint"
          onChange={(event) => {
            setDraft(null);
            onChange({
              ...scenario,
              option:
                options.find((option) => option === event.target.value) ??
                scenario.option,
            });
          }}
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {t(labels[option])}
            </option>
          ))}
        </select>
      </label>
      {scenario.option.startsWith('days-') && (
        <label className="field buffer-days">
          <span>{t('bufferNumberDays')}</span>
          <input
            disabled={disabled}
            type="number"
            min={0}
            max={730}
            step={1}
            value={draft ?? scenario.customDays}
            aria-label={t('bufferNumberDays')}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? 'buffer-days-error' : undefined}
            onChange={(event) => {
              const value = event.target.value;
              setDraft(value);
              if (
                value !== '' &&
                event.target.validity.valid &&
                Number.isInteger(Number(value))
              )
                onChange({ ...scenario, customDays: Number(value) });
            }}
            onBlur={() => setDraft(null)}
          />
          {invalid && (
            <small id="buffer-days-error" className="negative" role="alert">
              {t('bufferDaysRange')}
            </small>
          )}
        </label>
      )}
      <p id="buffer-scenario-hint" className="subtle">
        {t('bufferScenarioHint')}
      </p>
      {scenario.option === 'days-plan' && (
        <p className="subtle">{t('bufferPlanHint')}</p>
      )}
      {scenario.option.endsWith('-first') && firstExamDate !== undefined && (
        <p className="subtle" role="status">
          {firstExamDate
            ? `${t('bufferFirstExam')}: ${formatDate(firstExamDate, locale)}`
            : t('bufferMissingExam')}
        </p>
      )}
    </div>
  );
}
