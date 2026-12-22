import { useEffect, useState } from 'react';
import { Pause, Play, RotateCcw, Square, Timer } from 'lucide-react';
import {
  PHASE_MINUTES,
  phaseLengths,
  phaseMs,
  remainingTime,
  studyTimeByDay,
  todayInBerlin,
} from '../../../packages/domain/src/index';
import { usePomodoro } from './usePomodoro';
import type { T } from './ui';

export function durationText(seconds: number) {
  const value = Math.floor(Math.max(0, seconds));
  return `${Math.floor(value / 3600)}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
export function UnassignedStudyTime({ t }: { t: T }) {
  const timer = usePomodoro();
  if (!timer) return null;
  return (
    <span
      className="muted unassigned-study-time"
      title={t('effortCounterHint')}
    >
      {t('effortUnassigned')}{' '}
      <strong>{durationText(timer.unassignedStudyMs / 1000)}</strong>
    </span>
  );
}
function countdownText(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
export function PomodoroMini({ t }: { t: T }) {
  const timer = usePomodoro();
  if (!timer || timer.record.state.status !== 'running') return null;
  return (
    <div className="pomodoro-mini">
      <a href="#pomodoro">
        <Timer size={16} />
        <span>
          {t(
            timer.record.state.phase === 'study'
              ? 'pomodoroStudy'
              : 'pomodoroBreak',
          )}{' '}
          · {countdownText(remainingTime(timer.record.state, Date.now()))}
        </span>
      </a>
      <button
        className="icon-button"
        aria-label={t('pomodoroPause')}
        disabled={timer.foreign}
        onClick={() => void timer.act('pause')}
      >
        <Pause size={15} />
      </button>
    </div>
  );
}
export function PomodoroPage({ t }: { t: T }) {
  const timer = usePomodoro();
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const state = timer?.record.state;
  const time = state
    ? countdownText(remainingTime(state, Date.now()))
    : '25:00';
  useEffect(() => {
    const previous = document.title;
    document.title = `${time} · Pomodoro · Back on Track`;
    return () => {
      document.title = previous;
    };
  }, [time]);
  if (!timer || !state) return null;
  const days = studyTimeByDay(timer.record.intervals);
  const total = days.reduce((sum, day) => sum + day.seconds, 0);
  const today = days.find((day) => day.date === todayInBerlin())?.seconds ?? 0;
  const running = state.status === 'running';
  const parseDraft = (value: string) => {
    if (!/^\d{1,3}:\d{2}$/.test(value)) return null;
    const [minutes, seconds] = value.split(':').map(Number);
    const ms = (minutes! * 60 + seconds!) * 1000;
    return seconds! < 60 && ms <= phaseMs(state, state.phase) ? ms : null;
  };
  const invalid = draft !== null && parseDraft(draft) === null;
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Pomodoro</h1>
          <p>{t('pomodoroSubtitle')}</p>
        </div>
      </div>
      <section className="panel pomodoro-clock" aria-label={t('pomodoroTimer')}>
        <span className="eyebrow">
          {t(state.phase === 'study' ? 'pomodoroStudy' : 'pomodoroBreak')}
        </span>
        <label className="pomodoro-clock-label">
          <span className="sr-only">{t('pomodoroRemaining')}</span>
          <input
            className="pomodoro-countdown"
            type="text"
            inputMode="numeric"
            value={draft ?? time}
            aria-label={t('pomodoroRemaining')}
            aria-invalid={invalid || undefined}
            disabled={timer.foreign}
            onFocus={() => setDraft(time)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (draft !== null && parseDraft(draft) !== null)
                void timer.act({ remainingMs: parseDraft(draft)! });
              setDraft(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                setDraft(null);
                e.currentTarget.blur();
              }
            }}
          />
        </label>
        {invalid && (
          <p className="negative" role="alert">
            {t('pomodoroTimeRange')}
          </p>
        )}
        <p className="muted" role="status">
          {t(
            state.status === 'waiting'
              ? 'pomodoroWaiting'
              : running
                ? 'pomodoroRunning'
                : 'pomodoroPaused',
          )}
        </p>
        {timer.foreign ? (
          <div className="alert">
            <p>{t('pomodoroOtherDevice')}</p>
            <button
              className="primary"
              onClick={() => void timer.act('start', true)}
            >
              {t('pomodoroTakeover')}
            </button>
          </div>
        ) : (
          <div className="button-row pomodoro-buttons">
            <button
              className="primary"
              onClick={() => void timer.act(running ? 'pause' : 'start')}
            >
              {running ? <Pause size={17} /> : <Play size={17} />}
              {t(
                running
                  ? 'pomodoroPause'
                  : state.status === 'waiting'
                    ? 'pomodoroContinue'
                    : 'pomodoroStart',
              )}
            </button>
            <button
              className="secondary"
              onClick={() => void timer.act('stop')}
            >
              <Square size={16} />
              {t('pomodoroStop')}
            </button>
            <button
              className="secondary"
              onClick={() =>
                void timer.act({
                  remainingMs: Math.min(
                    phaseMs(state, state.phase),
                    remainingTime(state, Date.now()) + 60_000,
                  ),
                })
              }
            >
              {t('pomodoroRewind')}
            </button>
            <button
              className="secondary"
              onClick={() =>
                void timer.act({ remainingMs: phaseMs(state, state.phase) })
              }
            >
              <RotateCcw size={16} />
              {t('pomodoroRestart')}
            </button>
          </div>
        )}
        <p className="subtle">{t('pomodoroAccountingHint')}</p>
      </section>
      <section className="panel">
        <h2>{t('pomodoroLengths')}</h2>
        <div className="pomodoro-lengths">
          {(['study', 'break'] as const).map((phase) => (
            <PhaseLengthField
              key={`${phase}-${phaseMs(state, phase)}`}
              label={t(
                phase === 'study'
                  ? 'pomodoroStudyMinutes'
                  : 'pomodoroBreakMinutes',
              )}
              minutes={phaseMs(state, phase) / 60_000}
              range={PHASE_MINUTES[phase]}
              disabled={timer.foreign}
              onChange={(minutes) =>
                void timer.act({
                  lengths: {
                    ...phaseLengths(state),
                    [phase === 'study' ? 'studyMs' : 'breakMs']:
                      minutes * 60_000,
                  },
                })
              }
            />
          ))}
        </div>
        <p className="subtle">{t('pomodoroLengthsHint')}</p>
      </section>
      <div className="pomodoro-totals">
        <section className="panel">
          <h2>{t('pomodoroToday')}</h2>
          <strong>{durationText(today)}</strong>
        </section>
        <section className="panel">
          <h2>{t('pomodoroLifetime')}</h2>
          <strong>{durationText(total)}</strong>
        </section>
      </div>
      <section className="panel">
        <UnassignedStudyTime t={t} />
        <p className="muted">{t('effortCounterHint')}</p>
        <a href="#statistics">{t('effortTitle')}</a>
      </section>
      <section className="panel">
        <h2>{t('pomodoroSound')}</h2>
        <div className="pomodoro-sound-controls">
          <label className="field">
            <span>{t('pomodoroVolume')}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={timer.record.volume}
              onChange={(e) =>
                void timer.preferences(
                  Number(e.target.value),
                  timer.record.muted,
                )
              }
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={timer.record.muted}
              onChange={(e) =>
                void timer.preferences(timer.record.volume, e.target.checked)
              }
            />{' '}
            {t('pomodoroMute')}
          </label>
          <button className="secondary" onClick={() => timer.chime(true)}>
            {t('pomodoroTestSound')}
          </button>
          <button
            className="secondary"
            onClick={() => {
              if (!('Notification' in window)) {
                setNotice(t('pomodoroNotificationUnavailable'));
                return;
              }
              void Notification.requestPermission().then((permission) =>
                setNotice(
                  t(
                    permission === 'granted'
                      ? 'pomodoroNotificationsEnabled'
                      : 'pomodoroNotificationsDenied',
                  ),
                ),
              );
            }}
          >
            {t('pomodoroEnableNotifications')}
          </button>
        </div>
        {notice && <p role="status">{notice}</p>}
        <p className="subtle">{t('pomodoroBackgroundHint')}</p>
      </section>
      {timer.error && (
        <div className="alert warning" role="status">
          {timer.error === 'audio-blocked'
            ? t('pomodoroAudioBlocked')
            : timer.error === 'audio-unavailable'
              ? t('pomodoroAudioUnavailable')
              : timer.error}
          {timer.offline && <p>{t('pomodoroOfflineHint')}</p>}
        </div>
      )}
    </>
  );
}

/** Minutes of a study block or a break; saved when the value is valid. */
function PhaseLengthField({
  label,
  minutes,
  range,
  disabled,
  onChange,
}: {
  label: string;
  minutes: number;
  range: { min: number; max: number };
  disabled: boolean;
  onChange: (minutes: number) => void;
}) {
  const [value, setValue] = useState(String(minutes));
  const parsed = Number(value);
  const valid =
    /^\d+$/.test(value) && parsed >= range.min && parsed <= range.max;
  const save = () => {
    if (!valid) setValue(String(minutes));
    else if (parsed !== minutes) onChange(parsed);
  };
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={range.min}
        max={range.max}
        step={1}
        value={value}
        disabled={disabled}
        aria-invalid={!valid || undefined}
        onChange={(event) => setValue(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );
}
