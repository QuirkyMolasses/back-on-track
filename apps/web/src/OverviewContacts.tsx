import { Check, MessageCircle } from 'lucide-react';
import { markAnswered } from './native-app';
import { ago, useContacts } from './useContacts';
import type { T } from './ui';

/** In the Android app: when the picked people last wrote or called. */
export function OverviewContacts({ locale, t }: { locale: string; t: T }) {
  const { state, refresh } = useContacts();
  if (!state?.people.length) return null;
  const now = Date.now();
  const heard = (person: (typeof state.people)[number]) =>
    Math.max(person.lastMessage, person.lastCall);
  const people = [...state.people].sort(
    (a, b) =>
      Number(b.since > 0) - Number(a.since > 0) ||
      (a.since > 0 ? a.since - b.since : heard(b) - heard(a)),
  );
  return (
    <section className="panel overview-contacts" aria-label="Signal">
      <div className="overview-tile-head">
        <h2>
          <MessageCircle size={18} /> Signal
        </h2>
        <a href="#settings">{t('contactsManage')}</a>
      </div>
      {!state.access && <p className="negative">{t('contactsNoAccess')}</p>}
      <ul>
        {people.map((person) => (
          <li key={person.name}>
            <div>
              <strong>{person.name}</strong>
              <small className={person.since > 0 ? 'negative' : undefined}>
                {person.since > 0
                  ? t(
                      person.read
                        ? 'contactsReadSince'
                        : 'contactsWaitingSince',
                    ).replace('{time}', ago(person.since, now, locale))
                  : heard(person)
                    ? t(
                        person.lastCall > person.lastMessage
                          ? 'contactsCalled'
                          : 'contactsWrote',
                      ).replace('{time}', ago(heard(person), now, locale))
                    : t('contactsNothing')}
              </small>
            </div>
            {person.since > 0 && (
              <button
                type="button"
                className="secondary"
                aria-label={`${t('contactsAnswered')}: ${person.name}`}
                onClick={() => {
                  markAnswered(person.name);
                  refresh();
                }}
              >
                <Check size={16} /> {t('contactsAnswered')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
