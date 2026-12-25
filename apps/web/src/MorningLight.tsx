import { AlarmClock, Flashlight } from 'lucide-react';
import {
  saveWakeLight,
  testWakeLight,
  wakeLight,
  type WakeLight,
} from './native-app';
import { clock, minutesOf, usePhone } from './useContacts';
import { Field, type T } from './ui';

const RISES = [30, 60, 120, 300, 600, 900];

/** The flashlight brightens with every morning alarm. Android app only. */
export function MorningLight({ locale, t }: { locale: string; t: T }) {
  const { state, refresh } = usePhone(wakeLight);
  if (!state) return null;
  const change = (fields: Partial<WakeLight>) => {
    saveWakeLight({ ...state, ...fields });
    refresh();
  };
  const next =
    state.next > 0 &&
    new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
    }).format(state.next);
  return (
    <section className="panel morning-light" aria-label={t('lightTitle')}>
      <h2>
        <AlarmClock size={20} /> {t('lightTitle')}
      </h2>
      <p>{t('lightText')}</p>
      {state.levels === 0 ? (
        <p className="alert warning">{t('lightNone')}</p>
      ) : (
        <>
          {state.levels === 1 && (
            <p className="alert warning">{t('lightNoLevels')}</p>
          )}
          <label className="morning-light-switch">
            <input
              type="checkbox"
              checked={state.on}
              onChange={(event) => {
                change({ on: event.target.checked });
                // The button that turns the light off is a notification.
                if (event.target.checked) void Notification.requestPermission();
              }}
            />
            {t('lightOn')}
          </label>
          {state.on && (
            <>
              <p role="status">
                {next
                  ? t(state.lights ? 'lightNext' : 'lightNextOutside').replace(
                      '{time}',
                      next,
                    )
                  : t('lightNoAlarm')}
              </p>
              <div className="contact-fields">
                {state.levels > 1 && (
                  <Field label={t('lightRise')}>
                    <select
                      value={state.seconds}
                      onChange={(event) =>
                        change({ seconds: Number(event.target.value) })
                      }
                    >
                      {[...new Set([...RISES, state.seconds])]
                        .sort((a, b) => a - b)
                        .map((seconds) => (
                          <option key={seconds} value={seconds}>
                            {seconds < 60
                              ? `${seconds} s`
                              : `${seconds / 60} min`}
                          </option>
                        ))}
                    </select>
                  </Field>
                )}
                {(['from', 'to'] as const).map((edge) => (
                  <Field
                    key={edge}
                    label={t(edge === 'from' ? 'lightFrom' : 'lightTo')}
                  >
                    <input
                      type="time"
                      required
                      value={clock(state[edge])}
                      onChange={(event) =>
                        event.target.value &&
                        change({ [edge]: minutesOf(event.target.value) })
                      }
                    />
                  </Field>
                ))}
              </div>
            </>
          )}
          <button type="button" className="secondary" onClick={testWakeLight}>
            <Flashlight size={16} /> {t('lightTest')}
          </button>
          <p className="subtle">{t('lightLimits')}</p>
        </>
      )}
    </section>
  );
}
