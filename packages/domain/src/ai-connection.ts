// How a device reaches an AI service by itself. The keys lie in the encrypted
// vault; no server of this app takes part in it or sees a request.
import { z } from 'zod';
import type { Effort } from './paid-models';

/**
 * The only services the extension and the phone send requests to. A free
 * address would let injected code send anything anywhere through them.
 */
export const AI_HOSTS = ['ki-toolbox.scc.kit.edu'] as const;
export const aiAddress = (address: string) => {
  const url = URL.parse(address);
  return (
    url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    (AI_HOSTS as readonly string[]).includes(url.hostname)
  );
};

const name = z.string().trim().min(1).max(200);
const optionalName = z.string().trim().max(200).optional();
const key = z.string().trim().min(8).max(500);
export const kitServiceSchema = z.strictObject({
  id: z.literal('kit'),
  url: z.string().trim().max(300).refine(aiAddress),
  key,
  /** Answers in every chat; the other is offered beside it. */
  model: name,
  chatModel: optionalName,
  transcriptionModel: optionalName,
  speechModel: optionalName,
  speechVoice: optionalName,
});
export const privatemodeServiceSchema = z.strictObject({
  id: z.literal('privatemode'),
  key,
});
export const aiServiceSchema = z.discriminatedUnion('id', [
  kitServiceSchema,
  privatemodeServiceSchema,
]);
export type KitService = z.infer<typeof kitServiceSchema>;
export type AiService = z.infer<typeof aiServiceSchema>;

/** Encrypted on the device and read only inside Privatemode's enclaves. */
export const PRIVATEMODE_MODELS = [
  'glm-latest',
  'glm-flash-latest',
  'gpt-oss-120b',
] as const;
export const isPrivatemode = (model: string | null | undefined) =>
  (PRIVATEMODE_MODELS as readonly string[]).includes(model ?? '');
/**
 * GLM knows no "medium" and would take it for its longest thinking.
 * https://docs.privatemode.ai/models/overview/ (28 December 2026)
 */
export const privatemodeEffort = (model: string, effort: Effort): Effort =>
  model.startsWith('glm') && effort === 'medium' ? 'high' : effort;

/** Between the page and the extension, over one port for each request. */
export const AI_PORT = 'back-on-track/ai';
export const aiPortRequestSchema = z.strictObject({
  type: z.literal('request'),
  url: z.string().max(400).refine(aiAddress),
  method: z.enum(['GET', 'POST']),
  headers: z.record(z.string().max(60), z.string().max(1_000)),
  /** Base64 of the body's bytes. */
  body: z.string().max(30_000_000).optional(),
});
export type AiPortRequest = z.infer<typeof aiPortRequestSchema>;
export const aiPortReplySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('head'),
    status: z.number().int().min(200).max(599),
    contentType: z.string(),
  }),
  z.object({ type: z.literal('data'), data: z.string() }),
  z.object({ type: z.literal('end') }),
  z.object({
    type: z.literal('error'),
    reason: z.enum(['permission', 'failed']),
    detail: z.string().max(200).optional(),
  }),
]);
export type AiPortReply = z.infer<typeof aiPortReplySchema>;
