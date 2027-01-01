// The questions ways of working are compared on.
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { ANSWER_LIMIT } from '../../../packages/domain/src/agent';
import { agentScopeSchema } from '../../../packages/domain/src/agent-scope';
import {
  assistantChatSchema,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import {
  testTaskSchema,
  type TestTask,
} from '../../../packages/domain/src/experiment';
import { listCourseDocuments } from './assistant-store';
import { documentPlace } from './document-place';
import type { Place } from './experiment-state';
import { forgetTask, taskList } from './experiments';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, Field, type Confirm, type T } from './ui';

type Draft = Omit<TestTask, 'id' | 'updatedAt' | 'title'> & {
  id?: string;
  title: string;
};
const empty = (place: Place): Draft => ({
  ...{ title: '', question: '', scope: agentScopeSchema.parse(place.scope) },
  ...{ place: place.name, documents: null, before: [] },
  ...{ expected: '', points: [] },
});
/** A question asked before, with the chat as it was then. */
function fromChat(chat: AssistantChat, turn: number, place: string): Draft {
  const before = chat.turns.slice(0, turn);
  const brief = before.at(-1)?.brief;
  return {
    ...empty({ scope: chat.scope, name: place }),
    question: chat.turns[turn]!.question,
    title: chat.turns[turn]!.question.replace(/\s+/g, ' ').slice(0, 80),
    before: before.map(({ question, answer }) => ({
      question,
      answer: answer.slice(0, ANSWER_LIMIT),
    })),
    ...(brief && { brief }),
    source: { chat: chat.id, turn },
  };
}

export function TestTasks({
  vault,
  encryptionKey,
  tasks,
  places,
  confirm,
  t,
}: {
  vault: PrivateVaultController;
  encryptionKey: CryptoKey;
  tasks: TestTask[];
  places: Place[];
  confirm: Confirm;
  t: T;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [chats, setChats] = useState<AssistantChat[] | null>(null);
  const [error, setError] = useState('');
  const [documents, setDocuments] = useState<{ id: string; name: string }[]>(
    [],
  );
  const fail = (failure: unknown) => setError(errorText(failure));
  const nameOf = (scope: string) =>
    places.find((place) => place.scope === scope)?.name;
  const scope = draft?.scope;
  useEffect(() => {
    if (!scope) return;
    let current = true;
    setDocuments([]);
    listCourseDocuments(vault.account, documentPlace(scope), encryptionKey)
      .then((found) => current && setDocuments(found))
      .catch(fail);
    return () => {
      current = false;
    };
  }, [scope, vault, encryptionKey]);
  const change = (changed: Partial<Draft>) =>
    setDraft((before) => before && { ...before, ...changed });
  const openChats = () =>
    vault
      .api('/api/assistant/chats', 'GET')
      .then((raw) =>
        setChats(
          z
            .object({ chats: z.array(assistantChatSchema) })
            .parse(raw)
            .chats.filter((chat) => nameOf(chat.scope)),
        ),
      )
      .catch(fail);
  const save = () => {
    const task = testTaskSchema.safeParse({
      ...draft,
      id: draft?.id ?? crypto.randomUUID(),
      title:
        draft?.title.trim() ||
        draft?.question.trim().replace(/\s+/g, ' ').slice(0, 80),
      points: draft?.points.map((point) => point.trim()).filter(Boolean),
      updatedAt: new Date().toISOString(),
    });
    if (!task.success) return setError(t('taskInvalid'));
    setError('');
    setDraft(null);
    taskList.save(vault, [task.data]).catch(fail);
  };
  return (
    <section className="panel" aria-label={t('tasksTitle')}>
      <h2>{t('tasksTitle')}</h2>
      <p className="subtle">{t('tasksText')}</p>
      <ul className="plain-list">
        {tasks.map((task) => (
          <li key={task.id}>
            <span>
              {task.title} <small>{task.place}</small>
            </span>
            <button
              type="button"
              className="text-button"
              aria-label={`${t('edit')}: ${task.title}`}
              onClick={() => setDraft(task)}
            >
              {t('edit')}
            </button>
            <button
              type="button"
              className="text-button"
              aria-label={`${t('delete')}: ${task.title}`}
              onClick={() =>
                confirm(t('taskDelete'), () => {
                  forgetTask(vault, task.id).catch(fail);
                })
              }
            >
              {t('delete')}
            </button>
          </li>
        ))}
      </ul>
      {!draft && (
        <div className="button-row">
          <button
            type="button"
            className="secondary"
            onClick={() => setDraft(empty(places[0]!))}
          >
            {t('taskNew')}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => void openChats()}
          >
            {t('taskFromChat')}
          </button>
        </div>
      )}
      {!draft && chats && (
        <Field label={t('taskPickQuestion')}>
          <select
            aria-label={t('taskPickQuestion')}
            defaultValue=""
            onChange={(event) => {
              const [chat, turn] = event.target.value.split('|');
              const found = chats.find(({ id }) => id === chat);
              if (!found) return;
              setDraft(fromChat(found, Number(turn), nameOf(found.scope)!));
              setChats(null);
            }}
          >
            <option value="" />
            {chats.map((chat) => (
              <optgroup
                key={chat.id}
                label={`${nameOf(chat.scope)}: ${chat.title}`}
              >
                {chat.turns.map(
                  ({ question }, turn) =>
                    question && (
                      <option key={turn} value={`${chat.id}|${turn}`}>
                        {question.replace(/\s+/g, ' ').slice(0, 100)}
                      </option>
                    ),
                )}
              </optgroup>
            ))}
          </select>
        </Field>
      )}
      {draft && (
        <form
          aria-label={t('taskNew')}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <Field label={t('taskQuestion')}>
            <textarea
              rows={4}
              value={draft.question}
              onChange={(event) => change({ question: event.target.value })}
            />
          </Field>
          {draft.before.length > 0 && (
            <p className="subtle">{t('taskWithChat')}</p>
          )}
          <div className="form-grid">
            <Field label={t('taskName')}>
              <input
                maxLength={200}
                value={draft.title}
                onChange={(event) => change({ title: event.target.value })}
              />
            </Field>
            <Field label={t('taskPlace')}>
              <select
                aria-label={t('taskPlace')}
                value={draft.scope}
                // A chat's own question stays in the place it belongs to.
                disabled={!!draft.source}
                onChange={(event) =>
                  change({
                    scope: agentScopeSchema.parse(event.target.value),
                    place: nameOf(event.target.value) ?? '',
                    documents: null,
                  })
                }
              >
                {places.map(({ scope, name }) => (
                  <option key={scope} value={scope}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {documents.length > 0 && (
            <fieldset className="choices">
              <legend>{t('taskDocuments')}</legend>
              {documents.map(({ id, name }) => {
                const chosen = draft.documents ?? documents.map(({ id }) => id);
                return (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={chosen.includes(id)}
                      onChange={(event) =>
                        change({
                          documents: event.target.checked
                            ? [...chosen, id]
                            : chosen.filter((one) => one !== id),
                        })
                      }
                    />
                    {name}
                  </label>
                );
              })}
            </fieldset>
          )}
          <Field label={t('taskExpected')}>
            <textarea
              rows={3}
              maxLength={20_000}
              value={draft.expected}
              onChange={(event) => change({ expected: event.target.value })}
            />
          </Field>
          <Field label={t('taskPoints')}>
            <textarea
              rows={3}
              value={draft.points.join('\n')}
              onChange={(event) =>
                change({ points: event.target.value.split('\n') })
              }
            />
          </Field>
          <div className="button-row">
            <button type="submit" className="primary">
              {t('taskSave')}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setDraft(null)}
            >
              {t('cancel')}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
