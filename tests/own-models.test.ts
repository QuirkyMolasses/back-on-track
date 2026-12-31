import { expect, it } from 'vitest';
import {
  chatPurpose,
  ownSeesPhotos,
  readModelList,
} from '../packages/domain/src/own-models';
import { offeredModels } from '../packages/domain/src/chat-models';

it('reads what different providers say about their models', () => {
  // OpenRouter, Mistral, Together (a bare list), Open WebUI, and OpenAI's bare names.
  expect(
    readModelList({
      data: [
        {
          id: 'maker/one',
          description: `Good at [long texts](https://x.example).\nAnd more. ${'x'.repeat(300)}`,
          architecture: {
            input_modalities: ['text', 'image'],
            output_modalities: ['text'],
          },
        },
        { id: 'painter', architecture: { output_modalities: ['image'] } },
        {
          id: 'mistral-x',
          description: null,
          capabilities: { completion_chat: true, vision: false },
        },
        { id: 'inner', info: { meta: { description: 'For law' } } },
        { name: 'without an id' },
      ],
    }),
  ).toEqual([
    {
      ...{ id: 'maker/one', use: 'chat', photos: true },
      about: expect.stringMatching(/^Good at long texts\. And more\. x+…$/),
    },
    { id: 'painter', use: 'image' },
    { id: 'mistral-x', use: 'chat', photos: false },
    { id: 'inner', use: 'chat', about: 'For law' },
  ]);
  expect(
    readModelList([
      { id: 'a', type: 'chat' },
      { id: 'b', type: 'embedding' },
    ])!.map(({ use }) => use),
  ).toEqual(['chat', 'embedding']);
  for (const nothing of [null, {}, { data: [] }, 'text', { error: 'no' }])
    expect(readModelList(nothing)).toBeNull();
});

it.each([
  ...[
    ['gpt-5-mini', 'chat'],
    ['meta/llama-3-70b-instruct', 'chat'],
    ['text-embedding-3-large', 'embedding'],
    ['BAAI/bge-m3', 'embedding'],
    ['whisper-1', 'transcription'],
    ['gpt-4o-mini-tts', 'speech'],
    ['gpt-image-1', 'image'],
    ['omni-moderation-latest', 'moderation'],
    ['babbage-002', 'other'],
  ],
])('tells by its name that %s is for %s', (id, use) => {
  expect(readModelList([{ id }])![0]!.use).toBe(use);
});

it('says what a model without a description is for', () => {
  expect(
    ['qwen-3-coder', 'o3', 'claude-haiku-5', 'gemini-3-pro', 'gpt-5'].map(
      chatPurpose,
    ),
  ).toEqual(['code', 'thinking', 'quick', 'general', 'general']);
});

it('offers only models that can chat, and knows which read photos', () => {
  const own = {
    ...{ id: 'own' as const, name: 'Acme', key: 'k'.repeat(8) },
    url: 'https://acme.example/v1',
    models: ['typed'],
    listed: [
      { id: 'claude-x', use: 'chat' as const },
      { id: 'gpt-x', use: 'chat' as const, photos: false },
      { id: 'embed', use: 'embedding' as const },
    ],
  };
  const offered = offeredModels('personal', {
    ...{ kit: ['kit'], privatemode: false, own, external: [] },
  });
  expect(offered.map(({ id }) => id)).toEqual([
    ...['kit', 'own:claude-x', 'own:gpt-x', 'own:typed'],
  ]);
  const sees = (id: string, photos = false) =>
    ownSeesPhotos({ ...own, photos }, id);
  expect([sees('claude-x'), sees('gpt-x', true)]).toEqual([true, false]);
  expect([sees('typed'), sees('typed', true)]).toEqual([false, true]);
});
