import { useEffect, useRef, useState } from 'react';
import {
  habitProgramSchema as scenarioSchema,
  habitProgramBuffer,
} from '../../../packages/domain/src/index';
import { formatDate, type T } from './ui';
import type { ExamBuffer } from '../../../packages/domain/src/index';
import { readCachedText, writeCachedText } from './private-local-cache';

type Scenario = import('../../../packages/domain/src/index').HabitProgram;
export function readBufferScenario(storageKey: string): Scenario {
  try {
    const saved = scenarioSchema.safeParse(
      JSON.parse(localStorage.getItem(storageKey) ?? 'null'),
    );
    if (saved.success) return saved.data;
  } catch {
    /* Browser storage is optional. */
  }
  return { option: 'week-each', customDays: 7 };
}
export function useBufferScenario(storageKey: string, account?: string) {
  const [scenario, setScenario] = useState<Scenario>(() =>
    readBufferScenario(storageKey),
  );
  const slot = account ? `${storageKey}:${account}` : storageKey;
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    if (!account) return;
    let active = true;
    void readCachedText(slot, account)
      .then((value) => {
        if (value && active) {
          const parsed = scenarioSchema.safeParse(JSON.parse(value));
          if (parsed.success) setScenario(parsed.data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [account, slot]);
  const change = (next: Scenario) => {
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
export function scenarioBuffer(scenario: Scenario): ExamBuffer {
  return habitProgramBuffer(scenario);
}
export function BufferComparison({
  scenario,
  onChange,
  t,
  locale,
  firstExamDate,
  disabled = false,
}: {
  scenario: Scenario;
  onChange: (scenario: Scenario) => void;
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
              option: scenarioSchema.shape.option.parse(event.target.value),
            });
          }}
        >
          <option value="week-each">{t('bufferWeekEach')}</option>
          <option value="week-first">{t('bufferWeekFirst')}</option>
          <option value="days-each">{t('bufferDaysEach')}</option>
          <option value="days-first">{t('bufferDaysFirst')}</option>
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
