import { useEffect, useState } from 'react';
import {
  Bell,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Timer,
} from 'lucide-react';
import {
  PHASE_MINUTES,
  inOvertime,
  overtimeTime,
  phaseLengths,
  phaseMs,
  remainingTime,
  studyTimeByDay,
  todayInBerlin,
  type PomodoroState,
} from '../../../packages/domain/src/index';
import { usePomodoro } from './usePomodoro';
import { Modal, type T } from './ui';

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
/** The time left, or with a plus how long the phase has been over. */
function timerText(state: PomodoroState) {
  const now = Date.now();
  return inOvertime(state)
    ? `+${countdownText(Math.floor(overtimeTime(state, now) / 1000) * 1000)}`
    : countdownText(remainingTime(state, now));
}
function countdownText(ms: number) {
  const seconds = Math.ceil(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
const phaseName = (state: PomodoroState) =>
  state.phase === 'study'
    ? inOvertime(state)
      ? 'pomodoroStudyOver'
      : 'pomodoroStudy'
    : inOvertime(state)
      ? 'pomodoroBreakOver'
      : 'pomodoroBreak';
export function PomodoroMini({ t }: { t: T }) {
  const timer = usePomodoro();
  if (!timer) return null;
  const { state } = timer.record;
  const overtime = inOvertime(state);
  if (state.status !== 'running' && !overtime) return null;
  return (
    <div className={`pomodoro-mini${overtime ? ' overtime' : ''}`}>
      <a href="#pomodoro">
        <Timer size={16} />
        <span>
          {t(phaseName(state))} · {timerText(state)}
        </span>
      </a>
      {overtime ? (
        <button
          className="icon-button"
          aria-label={t('pomodoroEndPhase')}
          title={t('pomodoroEndPhase')}
          disabled={timer.foreign}
          onClick={() => void timer.act('next')}
        >
          <SkipForward size={15} />
        </button>
      ) : (
        <button
          className="icon-button"
          aria-label={t('pomodoroPause')}
          disabled={timer.foreign}
          onClick={() => void timer.act('pause')}
        >
          <Pause size={15} />
        </button>
      )}
    </div>
  );
}
const ASKED = 'back-on-track:pomodoro-notifications-asked';
/** Before the first timer: nobody was asked yet and the browser can ask. */
const shouldAsk = () =>
  typeof Notification !== 'undefined' &&
  Notification.permission === 'default' &&
  localStorage.getItem(ASKED) === null;

export function PomodoroPage({ t }: { t: T }) {
  const timer = usePomodoro();
  const [draft, setDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  /** The start that waits for the answer about notifications. */
  const [asking, setAsking] = useState<{ takeover: boolean } | null>(null);
  const state = timer?.record.state;
  const [editing, setEditing] = useState(false);
  const time = state ? timerText(state) : '25:00';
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
  const overtime = inOvertime(state);
  // A study phase that was never started has nothing to end.
  const untouched =
    state.status === 'paused' &&
    state.phase === 'study' &&
    state.remainingMs === phaseMs(state, 'study');
  const endPhase = (
    <button
      className={overtime ? 'primary' : 'secondary'}
      onClick={() => void timer.act('next')}
    >
      <SkipForward size={16} />
      {t('pomodoroEndPhase')}
    </button>
  );
  const parseDraft = (value: string) => {
    if (!/^\d{1,3}:\d{2}$/.test(value)) return null;
    const [minutes, seconds] = value.split(':').map(Number);
    const ms = (minutes! * 60 + seconds!) * 1000;
    return seconds! < 60 && ms <= phaseMs(state, state.phase) ? ms : null;
  };
  const invalid = draft !== null && parseDraft(draft) === null;
  const start = (takeover = false) => {
    if (shouldAsk()) setAsking({ takeover });
    else void timer.act('start', takeover);
  };
  /** The timer starts whatever the answer is; it is asked only once. */
  const answer = async (allow: boolean) => {
    const takeover = asking?.takeover ?? false;
    localStorage.setItem(ASKED, 'true');
    setAsking(null);
    // The click also unlocks the sound, before the browser's own question.
    timer.enableSound();
    if (allow) await Notification.requestPermission().catch(() => {});
    await timer.act('start', takeover);
  };
  return (
    <>
      {asking && (
        <Modal title={t('pomodoroAskTitle')} onClose={() => setAsking(null)}>
          <p>{t('pomodoroAskText')}</p>
          <div className="button-row">
            <button className="primary" onClick={() => void answer(true)}>
              <Bell size={16} /> {t('pomodoroAskAllow')}
            </button>
            <button className="secondary" onClick={() => void answer(false)}>
              {t('pomodoroAskLater')}
            </button>
          </div>
        </Modal>
      )}
      <div className="page-heading">
        <div>
          <h1>Pomodoro</h1>
          <p>{t('pomodoroSubtitle')}</p>
        </div>
      </div>
      <section
        className={`panel pomodoro-clock${overtime ? ' overtime' : ''}`}
        aria-label={t('pomodoroTimer')}
      >
        <span className="eyebrow">{t(phaseName(state))}</span>
        <label className="pomodoro-clock-label">
          <span className="sr-only">{t('pomodoroRemaining')}</span>
          <input
            className="pomodoro-countdown"
            type="text"
            inputMode="numeric"
            value={draft ?? time}
            aria-label={t(overtime ? 'pomodoroOvertime' : 'pomodoroRemaining')}
            aria-invalid={invalid || undefined}
            disabled={timer.foreign || overtime}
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
            overtime && state.status !== 'paused'
              ? running
                ? state.phase === 'study'
                  ? 'pomodoroStudyOvertime'
                  : 'pomodoroBreakOvertime'
                : 'pomodoroWaiting'
              : running
                ? 'pomodoroRunning'
                : 'pomodoroPaused',
          )}
        </p>
        {timer.foreign ? (
          <div className="alert">
            <p>{t('pomodoroOtherDevice')}</p>
            <button className="primary" onClick={() => start(true)}>
              {t('pomodoroTakeover')}
            </button>
          </div>
        ) : (
          <div className="button-row pomodoro-buttons">
            {overtime && endPhase}
            <button
              className={overtime ? 'secondary' : 'primary'}
              onClick={() => (running ? void timer.act('pause') : start())}
            >
              {running ? <Pause size={17} /> : <Play size={17} />}
              {t(
                running
                  ? 'pomodoroPause'
                  : state.status === 'waiting' && !overtime
                    ? 'pomodoroContinue'
                    : 'pomodoroStart',
              )}
            </button>
            {!overtime && !untouched && endPhase}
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
        <p className="pomodoro-lengths-line">
          {t('pomodoroStudy')} {phaseMs(state, 'study') / 60_000} min ·{' '}
          {t('pomodoroBreak')} {phaseMs(state, 'break') / 60_000} min
          <button
            type="button"
            className="text-button"
            aria-expanded={editing}
            aria-label={t('pomodoroEditLengths')}
            onClick={() => setEditing(!editing)}
          >
            <Pencil size={13} />{' '}
            {t(editing ? 'pomodoroEditDone' : 'pomodoroEdit')}
          </button>
        </p>
        <p className="subtle">{t('pomodoroAccountingHint')}</p>
      </section>
      {editing && (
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
      )}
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
