import { afterEach, expect, it, vi } from 'vitest';
import { agentQuestion, askHere } from './device-service';
import { chatTitle } from '../packages/domain/src/assistant-chats';
import {
  namedPhotos,
  photosIn,
  seesPhotos,
  withoutPhotos,
  withPhotos,
} from '../packages/domain/src/photos';

afterEach(() => vi.unstubAllGlobals());

it('keeps what is typed exactly beside the photos of a message', () => {
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const typed = '> quoted\n\nWhat is this? \n';
  const message = withPhotos(typed, ids);
  expect(photosIn(message)).toEqual(ids);
  expect(withoutPhotos(message)).toBe(typed);
  expect(namedPhotos(message, [ids[1]!])).toBe(
    '[Photo, not sent along]\n[Photo 1]\n> quoted\n\nWhat is this?',
  );
  expect(chatTitle(message)).toBe('What is this?');
  expect(chatTitle(withPhotos('', ids))).toBe('Photo');
});

it('knows the models that read images', () => {
  for (const id of ['glm-flash-latest', 'alias.complex-gpt', 'google.gemini-4'])
    expect(seesPhotos(id)).toBe(true);
  for (const id of ['glm-latest', 'gpt-oss-120b', 'alias.simple-local'])
    expect(seesPhotos(id)).toBe(false);
});

it('sends photos in the form the services take, and only JPEGs', async () => {
  const sent: { messages: { content: unknown }[] }[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    return Response.json({ choices: [{ message: { content: 'A cell' } }] });
  });
  const url = 'data:image/jpeg;base64,AAAA';
  await askHere(agentQuestion('[Photo 1]', { images: [url] }));
  expect(sent[0]!.messages[1]!.content).toEqual([
    { type: 'text', text: expect.stringContaining('[Photo 1]') },
    { type: 'image_url', image_url: { url } },
  ]);
  const other = { ...agentQuestion('x'), images: ['https://evil.example/a'] };
  expect((await askHere(other)).status).toBe(400);
  await askHere(agentQuestion('Text only'));
  expect(sent[1]!.messages[1]!.content).toEqual(expect.any(String));
});
