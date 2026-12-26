import { afterEach, expect, it, vi } from 'vitest';
import { transcript } from '../apps/web/src/ask';
import { quietCuts } from '../apps/web/src/assistant-audio';
import {
  assistantTranscriptionRequestSchema,
  NO_SPEECH,
} from '../packages/domain/src/assistant';

afterEach(() => vi.unstubAllGlobals());
const RATE = 24_000;
/** Speech of so many seconds with a pause at each of these seconds. */
function speech(seconds: number, pauses: number[]) {
  const pcm = new Float32Array(seconds * RATE).fill(0.5);
  for (const at of pauses) pcm.fill(0, (at - 0.3) * RATE, (at + 0.3) * RATE);
  return pcm;
}
const decodes = (pcm: Float32Array) =>
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = async () => ({ getChannelData: () => pcm });
    },
  );

it('cuts a long recording in its pauses and loses nothing', () => {
  const pcm = speech(75, [26, 52]);
  const cuts = quietCuts(pcm);
  expect(cuts).toHaveLength(3);
  expect(cuts[0]![0]).toBe(0);
  expect(cuts.at(-1)![1]).toBe(pcm.length);
  for (const [index, [start, end]] of cuts.entries()) {
    expect(end - start).toBeLessThanOrEqual(30 * RATE);
    if (index) expect(start).toBe(cuts[index - 1]![1]);
  }
  expect(Math.abs(cuts[0]![1] / RATE - 26)).toBeLessThan(0.3);
  expect(Math.abs(cuts[1]![1] / RATE - 52)).toBeLessThan(0.3);
  // Short ones stay whole, and without any pause it still ends.
  expect(quietCuts(speech(30, []))).toHaveLength(1);
  expect(quietCuts(speech(100, [])).length).toBeLessThanOrEqual(6);
});

it('joins the text of all pieces and leaves out silent ones', async () => {
  decodes(speech(75, [26, 52]));
  const words = ['First part.', null, 'Last part.'];
  let piece = 0;
  const text = await transcript(new Blob(['x']), async (data) => {
    // Every piece is one the server accepts.
    assistantTranscriptionRequestSchema.parse({
      kind: 'transcription',
      file: { data, name: 'recording.wav', type: 'audio/wav' },
    });
    const said = words[piece++];
    if (!said) throw new Error(NO_SPEECH);
    return said;
  });
  expect(text).toBe('First part. Last part.');
  expect(piece).toBe(3);
  // Nothing at all was said: that is told; other errors are not hidden.
  decodes(speech(2, []));
  const fails = (message: string) =>
    transcript(new Blob(['x']), async () => {
      throw new Error(message);
    });
  await expect(fails(NO_SPEECH)).rejects.toThrow(NO_SPEECH);
  await expect(fails('Offline')).rejects.toThrow('Offline');
});
