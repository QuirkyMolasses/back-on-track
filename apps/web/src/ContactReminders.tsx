import { useState } from 'react';
import { BellRing, Plus, Trash2 } from 'lucide-react';
import {
  openPhoneSettings,
  saveContacts,
  testAlarm,
  type Contact,
} from './native-app';
import { ContactStatus } from './ContactStatus';
import { clock, minutesOf, useContacts } from './useContacts';
import { Field, type T } from './ui';

const WAITS = [15, 30, 60, 120, 240];
const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const LONGEST = 600;
/** Every usable number is saved at once; others are dropped on leaving. */
function Seconds({
  value,
  onChange,
}: {
  value: number;
  onChange: (seconds: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={LONGEST}
      value={text ?? value}
      onChange={(event) => {
        setText(event.target.value);
        const seconds = Number(event.target.value);
        if (Number.isInteger(seconds) && seconds >= 1 && seconds <= LONGEST)
          onChange(seconds);
      }}
      onBlur={() => setText(null)}
    />
  );
}

/** Whom the phone watches in Signal, and when it reminds. Android app only. */
export function ContactReminders({ locale, t }: { locale: string; t: T }) {
  const { state, refresh } = useContacts();
  const [name, setName] = useState('');
  if (!state) return null;
  const { people } = state;
  const save = (next: Parameters<typeof saveContacts>[0]) => {
    saveContacts(next);
    refresh();
  };
  const add = (person: string) => {
    const text = person.trim();
    if (!text || people.some((other) => same(other.name, text))) return;
    save([
      ...people,
      { name: text, minutes: 60, quietFrom: 23 * 60, quietTo: 8 * 60 },
    ]);
    setName('');
  };
  const change = (person: Contact, fields: Partial<Contact>) =>
    save(
      people.map((other) =>
        other === person ? { ...other, ...fields } : other,
      ),
    );
  const others = state.seen.filter(
    (seen) => !people.some((person) => same(person.name, seen)),
  );
  return (
    <section
      className="panel contact-reminders"
      aria-label={t('contactsTitle')}
    >
      <h2>
        <BellRing size={20} /> {t('contactsTitle')}
      </h2>
      <p>{t('contactsText')}</p>
      {!state.installed && (
        <p className="alert warning">{t('contactsNotInstalled')}</p>
      )}
      {state.nameless && (
        <p className="alert warning">{t('contactsNameless')}</p>
      )}
      {state.access && state.listening === false && (
        <div className="alert warning">
          <p>{t('contactsNotListening')}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => openPhoneSettings('notifications')}
          >
            {t('contactsAccessOpen')}
          </button>
        </div>
      )}
      {state.access && state.overlay === false && (
        <div className="alert warning">
          <p>{t('contactsOverlay')}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => openPhoneSettings('overlay')}
          >
            {t('contactsOverlayOpen')}
          </button>
        </div>
      )}
      {state.access && state.usage === false && (
        <div className="alert warning">
          <p>{t('contactsUsage')}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => openPhoneSettings('usage')}
          >
            {t('contactsUsageOpen')}
          </button>
        </div>
      )}
      {!state.access && (
        <div className="alert warning contact-access">
          <strong>{t('contactsAccessTitle')}</strong>
          <ol>
            <li>{t('contactsAccessTry')}</li>
            <li>{t('contactsAccessRestricted')}</li>
            <li>{t('contactsAccessAgain')}</li>
          </ol>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => openPhoneSettings('notifications')}
            >
              {t('contactsAccessOpen')}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => openPhoneSettings('app')}
            >
              {t('contactsAccessApp')}
            </button>
          </div>
        </div>
      )}
      <ul>
        {people.map((person) => (
          <li key={person.name}>
            <div className="contact-head">
              <strong>{person.name}</strong>
              <button
                type="button"
                className="icon-button"
                aria-label={`${t('delete')}: ${person.name}`}
                onClick={() => save(people.filter((other) => other !== person))}
              >
                <Trash2 size={17} />
              </button>
            </div>
            <ContactStatus
              person={person}
              onAnswered={refresh}
              locale={locale}
              t={t}
            />
            <div className="contact-fields">
              <Field label={t('contactsWait')}>
                <select
                  value={person.minutes}
                  onChange={(event) =>
                    change(person, { minutes: Number(event.target.value) })
                  }
                >
                  {[...new Set([...WAITS, person.minutes])]
                    .sort((a, b) => a - b)
                    .map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {minutes < 60 ? `${minutes} min` : `${minutes / 60} h`}
                      </option>
                    ))}
                </select>
              </Field>
              {person.seconds !== undefined && (
                <Field label={t('contactsRings')}>
                  <Seconds
                    value={person.seconds}
                    onChange={(seconds) => change(person, { seconds })}
                  />
                </Field>
              )}
              <Field label={t('contactsQuietFrom')}>
                <input
                  type="time"
                  required
                  value={clock(person.quietFrom)}
                  onChange={(event) =>
                    event.target.value &&
                    change(person, { quietFrom: minutesOf(event.target.value) })
                  }
                />
              </Field>
              <Field label={t('contactsQuietTo')}>
                <input
                  type="time"
                  required
                  value={clock(person.quietTo)}
                  onChange={(event) =>
                    event.target.value &&
                    change(person, { quietTo: minutesOf(event.target.value) })
                  }
                />
              </Field>
            </div>
          </li>
        ))}
      </ul>
      <form
        className="contact-add"
        onSubmit={(event) => {
          event.preventDefault();
          add(name);
        }}
      >
        <Field label={t('contactsName')}>
          <input
            value={name}
            maxLength={200}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <button className="secondary" disabled={!name.trim()}>
          <Plus size={16} /> {t('contactsAdd')}
        </button>
      </form>
      {others.length > 0 && (
        <div className="contact-seen">
          <small>{t('contactsSeen')}</small>
          {others.map((other) => (
            <button
              type="button"
              className="secondary"
              key={other}
              onClick={() => add(other)}
            >
              <Plus size={14} /> {other}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className="secondary"
        onClick={() => {
          // Android shows nothing before notifications are allowed.
          void Notification.requestPermission().then(() =>
            testAlarm(people[0]?.name ?? 'Test'),
          );
        }}
      >
        <BellRing size={16} /> {t('contactsTest')}
      </button>
      <p className="subtle">{t('contactsLimits')}</p>
    </section>
  );
}
