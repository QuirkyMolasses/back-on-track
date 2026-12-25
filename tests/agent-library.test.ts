import { expect, it } from 'vitest';
import { libraryFor } from '../apps/web/src/agent-library';
import {
  agentLibrarySchema,
  LIBRARY,
} from '../packages/domain/src/agent-library';
import type { ExternalChat } from '../packages/domain/src/external-agent';

const at = '2026-12-23T10:00:00.000Z';
const research = (
  title: string,
  sections: ExternalChat['document']['sections'],
  change: Partial<ExternalChat> = {},
): ExternalChat => ({
  ...{ id: crypto.randomUUID(), title, created_at: at, updated_at: at },
  turns: [
    {
      ...{ question: 'Write it', answer: 'It is ready.', at, done: true },
      ...{ cost: 0, models: [], log: [] },
    },
  ],
  ...{ notes: ['Cells crack'], sources: [], document: { title: '', sections } },
  ...change,
});

it('gives the assistant documents, notes, answers and memory', () => {
  const { library, used } = libraryFor(
    [
      research('Batteries', [{ title: '1 Introduction', markdown: 'Ions' }], {
        sources: [{ title: 'Paper', url: 'https://example.org/p' }],
      }),
    ],
    [{ id: 'a', text: 'Studies chemistry', savedAt: at }],
    'anything',
  )!;
  expect(agentLibrarySchema.parse(library)).toEqual(library);
  expect(library.researches).toEqual([
    {
      ...{ title: 'Batteries', date: '2026-12-23', finished: true, notes: 1 },
      sections: ['1 Introduction'],
    },
  ]);
  for (const text of [
    '[Batteries › 1 Introduction]\nIons',
    'It is ready.',
    'Cells crack',
    'https://example.org/p',
  ])
    expect(library.excerpts).toContain(text);
  expect(library.memory).toBe('- Studies chemistry');
  expect(used).toEqual(['Batteries']);
});

it('chooses what fits the question when not everything fits', () => {
  const filler = 'word '.repeat(4_000);
  const { library, used } = libraryFor(
    [
      ...Array.from({ length: 50 }, (_, index) =>
        research(`Other ${index}`, [{ title: 'Text', markdown: filler }], {
          updated_at: '2026-12-24T10:00:00.000Z',
        }),
      ),
      research('Glacier melt', [{ title: 'Method', markdown: 'Radar' }]),
    ],
    [],
    'What did the glacier research use as its method?',
  )!;
  expect(agentLibrarySchema.parse(library)).toEqual(library);
  expect(library.researches).toHaveLength(LIBRARY.researches);
  expect(library.excerpts).toContain('[Glacier melt › Method]\nRadar');
  expect(used).toContain('Glacier melt');
  expect(libraryFor([], [], 'x')).toBeNull();
});
