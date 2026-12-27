import { expect, it } from 'vitest';
import {
  conversation,
  conversationKey,
  hold,
  newChat,
  openChat,
  openChats,
  runTurn,
  showChat,
  stopTurn,
} from '../apps/web/src/assistant-runs';

const at = '2026-12-27T10:00:00.000Z';
const record = (title: string) => ({
  ...{ id: crypto.randomUUID(), scope: 'personal' as const, title },
  ...{ created_at: at, updated_at: at, turns: [] },
});
/** A question whose answer comes when it is told to. */
function question(key: string, text: string, saved = async () => {}) {
  let answer = () => {};
  let fail = () => {};
  const { chatId } = conversation(key);
  const done = hold(chatId, () =>
    runTurn(
      key,
      {
        ...{ question: text, recording: null, scopeName: 'Own' },
        record: saved,
        work: (_, progress) =>
          new Promise((resolve, reject) => {
            progress.draft(text, '');
            answer = () =>
              resolve({ question: text, answer: 'Yes', sources: [] });
            fail = () => reject(new Error('No service'));
          }),
      },
      chatId,
    ),
  );
  return { chatId, done, answer: () => answer(), fail: () => fail() };
}
const list = (account: string) =>
  openChats(account).map(({ title, answering }) => [title, answering]);

it('lists every chat at work, on screen or not, until it is saved', async () => {
  const account = crypto.randomUUID();
  const key = conversationKey(account, 'personal');
  const first = question(key, 'First');
  newChat(key);
  const second = question(key, 'Second');
  newChat(key);
  expect(list(account)).toEqual([
    ['First', true],
    ['Second', true],
  ]);
  first.answer();
  await first.done;
  expect(list(account)).toEqual([['Second', true]]);
  // What failed is not lost: it is there to be opened and asked again.
  second.fail();
  await second.done;
  expect(list(account)).toEqual([['Second', false]]);
  showChat(key, second.chatId);
  expect(conversation(key).failed?.question).toBe('Second');
});

it('keeps an answer that could not be saved', async () => {
  const account = crypto.randomUUID();
  const key = conversationKey(account, 'personal');
  const asked = question(key, 'Mine', () => Promise.reject(new Error('Full')));
  asked.answer();
  await asked.done;
  newChat(key);
  expect(list(account)).toEqual([['Mine', false]]);
  showChat(key, asked.chatId);
  expect(conversation(key).turns[0]!.reply.text).toBe('Yes');
});

it('does not list a chat whose only question was stopped', () => {
  const account = crypto.randomUUID();
  const key = conversationKey(account, 'personal');
  question(key, 'Never mind');
  expect(stopTurn(key)).toBe('Never mind');
  expect(list(account)).toEqual([]);
});

it('keeps two interrupted chats that go on at the same time', async () => {
  const account = crypto.randomUUID();
  const key = conversationKey(account, 'personal');
  const one = record('One');
  let begin = () => {};
  openChat(key, one);
  // Its work waits for its turn when the next one is opened.
  const waiting = hold(one.id, () => new Promise<void>((go) => (begin = go)));
  openChat(key, record('Two'));
  expect(openChats(account).map(({ chatId }) => chatId)).toEqual([one.id]);
  showChat(key, one.id);
  expect(conversation(key).chatId).toBe(one.id);
  begin();
  await waiting;
});
