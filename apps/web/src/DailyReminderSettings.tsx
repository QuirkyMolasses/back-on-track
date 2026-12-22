import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from './push';
import { errorText, type T } from './ui';

const reminderSchema = z.object({
  enabled: z.boolean(),
  minuteOfDay: z.number().int().min(0).max(1439),
  timeZone: z.string(),
});
type Reminder = z.infer<typeof reminderSchema>;

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/**
 * The daily check-in push. The server stores only on/off, the time and the
 * time zone; the notification says that the check-in is ready, and the
 * deadlines themselves appear in the app.
 */
export function DailyReminderSettings({ t }: { t: T }) {
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let alive = true;
    apiRequest('/api/reminders')
      .then((value) => {
        if (alive) setReminder(reminderSchema.parse(value));
      })
      // Without a readable setting (e.g. an older server) the panel stays away.
      .catch(() => {
        if (alive) setUnavailable(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  const save = async (next: Reminder) => {
    setReminder(next);
    setError('');
    setSaved(false);
    try {
      setReminder(
        reminderSchema.parse(await apiRequest('/api/reminders', 'PUT', next)),
      );
      setSaved(true);
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  if (unavailable) return null;
  return (
    <section className="panel daily-reminder" aria-label={t('reminderTitle')}>
      <h2>
        <BellRing size={18} /> {t('reminderTitle')}
      </h2>
      <p className="subtle">{t('reminderHint')}</p>
      {reminder && (
        <div className="daily-reminder-fields">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={reminder.enabled}
              onChange={(event) =>
                void save({
                  ...reminder,
                  enabled: event.target.checked,
                  timeZone:
                    Intl.DateTimeFormat().resolvedOptions().timeZone ||
                    reminder.timeZone,
                })
              }
            />{' '}
            {t('reminderEnabled')}
          </label>
          <label className="field">
            <span>{t('reminderTime')}</span>
            <input
              type="time"
              value={clock(reminder.minuteOfDay)}
              disabled={!reminder.enabled}
              onChange={(event) => {
                const [hours, minutes] = event.target.value
                  .split(':')
                  .map(Number);
                if (Number.isInteger(hours) && Number.isInteger(minutes))
                  void save({
                    ...reminder,
                    minuteOfDay: hours! * 60 + minutes!,
                  });
              }}
            />
          </label>
        </div>
      )}
      {saved && (
        <p className="subtle" role="status">
          {t('reminderSaved')}
        </p>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
