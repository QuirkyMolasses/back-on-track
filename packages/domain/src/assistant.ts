import { z } from 'zod';
import { agentRequestSchema } from './agent';

export const ASSISTANT_PREPROMPT_LIMIT = 4_000;
/** One piece of a recording; longer ones are sent in several. */
export const ASSISTANT_RECORDING_SECONDS = 30;
/** What the server says about a recording without words. */
export const NO_SPEECH = 'No speech could be transcribed from this recording.';
export const ASSISTANT_SAMPLE_RATE = 24_000;
const wavBytes = 44 + 2 * ASSISTANT_SAMPLE_RATE * ASSISTANT_RECORDING_SECONDS;
export const ASSISTANT_BODY_LIMIT = 2_000_000;
export const ASSISTANT_JSON_LIMIT = 60_000;
/**
 * Waiting for the model. A long message takes it a while to read before the
 * first word, so the start may take minutes; once it writes, it may pause
 * for at most the idle time. The whole reply is capped by the total.
 */
export const ASSISTANT_FIRST_RESPONSE_TIMEOUT = 300_000;
export const ASSISTANT_IDLE_TIMEOUT = 120_000;
export const ASSISTANT_TOTAL_TIMEOUT = 540_000;
/** The browser waits a little longer than the server. */
export const ASSISTANT_CLIENT_TIMEOUT = ASSISTANT_TOTAL_TIMEOUT + 15_000;

export const assistantTranscriptionRequestSchema = z.strictObject({
  kind: z.literal('transcription'),
  file: z.strictObject({
    data: z
      .base64()
      .min(60)
      .max(4 * Math.ceil(wavBytes / 3)),
    name: z.literal('recording.wav'),
    type: z.literal('audio/wav'),
  }),
});
export type AssistantTranscriptionRequest = z.infer<
  typeof assistantTranscriptionRequestSchema
>;
export const assistantTranscriptSchema = z.object({
  text: z.string().trim().min(1),
});

export const assistantSpeechRequestSchema = z.strictObject({
  kind: z.literal('speech'),
  input: z.string().min(1).max(8_000),
});
export type AssistantSpeechRequest = z.infer<
  typeof assistantSpeechRequestSchema
>;
export const assistantOutboundSchema = z.discriminatedUnion('kind', [
  assistantTranscriptionRequestSchema,
  assistantSpeechRequestSchema,
  agentRequestSchema,
]);
export type AssistantOutbound = z.infer<typeof assistantOutboundSchema>;
