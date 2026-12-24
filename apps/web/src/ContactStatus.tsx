import { Check } from 'lucide-react';
import { markAnswered, type Contact } from './native-app';
import { ago } from './useContacts';
import type { T } from './ui';

/** When a person last wrote or called, and whether they wait for an answer. */
export function ContactStatus({
  person,
  onAnswered,
  locale,
  t,
}: {
  person: Contact;
  onAnswered: () => void;
  locale: string;
  t: T;
}) {
  const now = Date.now();
  const heard = Math.max(person.lastMessage, person.lastCall);
  if (person.since <= 0)
    return (
      <small className="subtle">
        {heard
          ? t(
              person.lastCall > person.lastMessage
                ? 'contactsCalled'
                : 'contactsWrote',
            ).replace('{time}', ago(heard, now, locale))
          : t('contactsNothing')}
      </small>
    );
  return (
    <div className="contact-waiting">
      <small className="negative">
        {t(person.read ? 'contactsReadSince' : 'contactsWaitingSince').replace(
          '{time}',
          ago(person.since, now, locale),
        )}
      </small>
      <button
        type="button"
        className="secondary"
        aria-label={`${t('contactsAnswered')}: ${person.name}`}
        onClick={() => {
          markAnswered(person.name);
          onAnswered();
        }}
      >
        <Check size={16} /> {t('contactsAnswered')}
      </button>
    </div>
  );
}
