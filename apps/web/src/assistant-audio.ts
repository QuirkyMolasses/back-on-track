import {
  ASSISTANT_RECORDING_SECONDS,
  ASSISTANT_SAMPLE_RATE,
} from '../../../packages/domain/src/assistant';
import { vaultEncode } from '../../../packages/domain/src/vault-crypto';

export async function recordMicrophone(
  signal: AbortSignal,
  onStart: (stop: () => void) => void,
): Promise<Blob> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1 },
  });
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    return await new Promise<Blob>((resolve, reject) => {
      const chunks: Blob[] = [];
      const stop = () => {
        if (recorder.state === 'recording') recorder.stop();
      };
      function cleanup() {
        signal.removeEventListener('abort', abort);
      }
      function abort() {
        cleanup();
        stop();
        reject(signal.reason);
      }
      signal.addEventListener('abort', abort, { once: true });
      recorder.ondataavailable = ({ data }) => {
        if (!signal.aborted && data.size) chunks.push(data);
      };
      recorder.onstop = () => {
        cleanup();
        resolve(new Blob(chunks, { type: recorder.mimeType }));
      };
      recorder.onerror = () => {
        cleanup();
        reject(new Error('The microphone recording failed.'));
      };
      try {
        recorder.start();
        onStart(stop);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

/**
 * Where to cut a long recording: pieces of at most `most` frames, each ending
 * at the quietest moment of its last third, so that no word is cut in two.
 */
export function quietCuts(
  pcm: Float32Array,
  most = ASSISTANT_SAMPLE_RATE * ASSISTANT_RECORDING_SECONDS,
  window = Math.round(ASSISTANT_SAMPLE_RATE / 5),
): [number, number][] {
  const pieces: [number, number][] = [];
  let start = 0;
  while (pcm.length - start > most) {
    let end = start + most;
    let least = Infinity;
    for (
      let at = start + Math.floor((most * 2) / 3);
      at + window <= start + most;
      at += Math.max(1, Math.floor(window / 2))
    ) {
      let loudness = 0;
      for (let index = at; index < at + window; index++)
        loudness += Math.abs(pcm[index]!);
      if (loudness < least) {
        least = loudness;
        end = at + Math.floor(window / 2);
      }
    }
    pieces.push([start, end]);
    start = end;
  }
  pieces.push([start, pcm.length]);
  return pieces;
}

function wavOf(pcm: Float32Array) {
  const count = pcm.length;
  const bytes = new Uint8Array(44 + count * 2);
  const wav = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('RIFF'), 0);
  bytes.set(new TextEncoder().encode('WAVEfmt '), 8);
  bytes.set(new TextEncoder().encode('data'), 36);
  wav.setUint32(4, bytes.length - 8, true);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, 1, true); // Mono
  wav.setUint32(24, ASSISTANT_SAMPLE_RATE, true);
  wav.setUint32(28, ASSISTANT_SAMPLE_RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    wav.setInt16(44 + i * 2, sample * (sample < 0 ? 32768 : 32767), true);
  }
  const base64 = vaultEncode(bytes).replaceAll('-', '+').replaceAll('_', '/');
  return base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
}

/** A recording of any length as short WAV files, in order. */
export async function recordingAsWavs(recording: Blob) {
  // Only decodes; the length given here limits nothing.
  const context = new OfflineAudioContext(1, 1, ASSISTANT_SAMPLE_RATE);
  const decoded = await context.decodeAudioData(await recording.arrayBuffer());
  const pcm = decoded.getChannelData(0);
  return quietCuts(pcm).map(
    ([start, end]) =>
      () =>
        wavOf(pcm.subarray(start, end)),
  );
}
