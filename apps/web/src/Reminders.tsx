import { useState } from 'react';
import { BellRing, Check, X } from 'lucide-react';
import {
  reminderDone,
  remindersOfChat,
  type Reminder,
} from '../../../packages/domain/src/reminders';
import { usePrivateVault } from './PrivateVault';
import { reminderList } from './reminders';
import { errorText, type T } from './ui';

/** The reminders themselves, each to mark as done. */
export function ReminderRows({
  reminders,
  today,
  t,
}: {
  reminders: Reminder[];
  today: string;
  t: T;
}) {
  const { controller } = usePrivateVault();
  const [error, setError] = useState('');
  if (!controller) return null;
  const save = (reminder: Reminder) => {
    setError('');
    reminderList
      .save(controller, [reminder])
      .catch((failure: unknown) => setError(errorText(failure)));
  };
  return (
    <>
      {reminders.length > 0 && (
        <ul className="reminders">
          {reminders.map((reminder) => {
            const { id, text, date, everyDays } = reminder;
            const now = () => new Date().toISOString();
            return (
              <li key={id}>
                <div>
                  <strong>{text}</strong>
                  <small>
                    {[
                      date === today
                        ? t('agendaToday')
                        : new Date(`${date}T12:00:00`).toLocaleDateString(
                            document.documentElement.lang || undefined,
                            {
                              weekday: 'short',
                              day: 'numeric',
                              month: 'short',
                            },
                          ),
                      everyDays &&
                        (everyDays > 1
                          ? t('routineEvery').replace(
                              '{days}',
                              String(everyDays),
                            )
                          : t('routineEveryDay')),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
                {date <= today && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`${t('routineDone')}: ${text}`}
                    onClick={() => save(reminderDone(reminder, today, now()))}
                  >
                    <Check size={15} /> {t('routineDone')}
                  </button>
                )}
                {(everyDays || date > today) && (
                  <button
                    type="button"
                    className="icon-button"
                    title={t('remindersStop')}
                    aria-label={`${t('remindersStop')}: ${text}`}
                    onClick={() => save({ ...reminder, doneAt: now() })}
                  >
                    <X size={15} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </>
  );
}

/** What this chat has set, also for later days. */
export function ChatReminders({
  chatId,
  ...shown
}: {
  chatId: string;
  today: string;
  t: T;
}) {
  const reminders = remindersOfChat(
    reminderList.useList(usePrivateVault().controller),
    chatId,
  );
  if (!reminders.length) return null;
  return (
    <section
      className="panel routine-results"
      aria-label={shown.t('remindersTitle')}
    >
      <div className="routine-results-head">
        <h2>
          <BellRing size={18} /> {shown.t('remindersTitle')}
        </h2>
      </div>
      <ReminderRows reminders={reminders} {...shown} />
    </section>
  );
}
