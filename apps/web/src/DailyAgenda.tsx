import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import {
  dailyAgenda,
  type AgendaItem,
} from '../../../packages/domain/src/agent-plans';
import type { Project } from '../../../packages/domain/src/index';
import { AgendaQuestions } from './AgendaQuestions';
import { remindersDue } from '../../../packages/domain/src/reminders';
import { useQuestions } from './assistant-questions';
import { ReminderRows } from './Reminders';
import { reminderList } from './reminders';
import { usePrivateVault } from './PrivateVault';
import { usePhone } from './usePhone';
import type { T } from './ui';

/** Rows on a phone before the rest is asked for. */
const FIRST = 3;
const NOTIFIED = 'back-on-track:agenda-notified';

/**
 * The daily check-in on the overview: today's reminders, deliverables and
 * deadlines coming up and the assistant's open questions. It is worked out in this browser from
 * the decrypted projects; once a day it also shows a system notification
 * with the same summary (on this device only, nothing is sent anywhere).
 */
export function DailyAgenda({
  projects,
  today,
  locale,
  t,
}: {
  projects: Project[];
  today: string;
  locale: string;
  t: T;
}) {
  const items = dailyAgenda(projects, today);
  const phone = usePhone();
  const [all, setAll] = useState(false);
  const { controller } = usePrivateVault();
  const reminders = remindersDue(reminderList.useList(controller), today);
  const questions = useQuestions(controller).filter(
    ({ answer }) => answer === null,
  );
  const summary = agendaSummary(items, questions.length, reminders.length, t);

  useEffect(() => {
    if (!summary || localStorage.getItem(NOTIFIED) === today) return;
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'granted') return;
    localStorage.setItem(NOTIFIED, today);
    void navigator.serviceWorker
      ?.getRegistration()
      .then((registration) =>
        registration?.showNotification(t('agendaTitle'), {
          body: summary,
          tag: `agenda:${today}`,
          data: { url: '/#overview' },
          icon: '/icons/icon-192.png',
        }),
      )
      .catch(() => {});
  }, [summary, today, t]);

  const asking = (
    <AgendaQuestions projects={projects} today={today} locale={locale} t={t} />
  );
  // Stays in place while a task works with the last answer.
  const [asked, setAsked] = useState(false);
  if (questions.length && !asked) setAsked(true);
  if (!items.length && !reminders.length && !questions.length && !asked)
    return null;
  const shown = phone && !all ? items.slice(0, FIRST) : items;
  const when = (item: AgendaItem) =>
    item.days < 0
      ? t('agendaOverdue').replace('{days}', String(-item.days))
      : item.days === 0
        ? t('agendaToday')
        : item.days === 1
          ? t('agendaTomorrow')
          : new Date(`${item.date}T12:00:00`).toLocaleDateString(locale, {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
            });
  return (
    <section className="panel daily-agenda" aria-label={t('agendaTitle')}>
      <h2>
        <CalendarClock size={18} /> {t('agendaTitle')}
      </h2>
      <ReminderRows {...{ reminders, today, t }} />
      {items.length > 0 && (
        <ul>
          {shown.map((item) => (
            <li
              key={`${item.kind}:${item.projectId}:${item.title}:${item.date}`}
              className={item.days < 0 ? 'overdue' : undefined}
            >
              <span className="daily-agenda-when">{when(item)}</span>
              <span>
                <strong>
                  {item.kind === 'deadline'
                    ? t('agendaDeadline').replace('{project}', item.project)
                    : item.title}
                </strong>
                {item.kind === 'deliverable' && (
                  <small>
                    <span className="daily-agenda-dot"> · </span>
                    {item.project}
                  </small>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {shown.length < items.length && (
        <button
          type="button"
          className="text-button"
          onClick={() => setAll(true)}
        >
          {t('agendaMore').replace(
            '{count}',
            String(items.length - shown.length),
          )}
        </button>
      )}
      {asking}
    </section>
  );
}

/** One line for the daily notification; empty when there is nothing. */
export function agendaSummary(
  items: AgendaItem[],
  openQuestions: number,
  reminders: number,
  t: T,
) {
  const overdue = items.filter(({ days }) => days < 0).length;
  const soon = items.length - overdue;
  return [
    reminders &&
      t(reminders === 1 ? 'agendaReminder' : 'agendaReminders').replace(
        '{count}',
        String(reminders),
      ),
    overdue && t('agendaSummaryOverdue').replace('{count}', String(overdue)),
    soon && t('agendaSummarySoon').replace('{count}', String(soon)),
    openQuestions &&
      t(openQuestions === 1 ? 'agendaQuestion' : 'agendaQuestions').replace(
        '{count}',
        String(openQuestions),
      ),
  ]
    .filter(Boolean)
    .join(' · ');
}
