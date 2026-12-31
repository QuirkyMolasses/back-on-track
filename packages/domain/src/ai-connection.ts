// How a device reaches an AI service by itself. The keys lie in the encrypted
// vault; no server of this app takes part in it or sees a request.
import { z } from 'zod';
import type { Effort } from './chat-models';
import { listedModelSchema, LISTED_MOST, PRIVATEMODE_URL } from './own-models';

/**
 * The services the extension and the phone send requests to unasked. For any
 * other address they ask the user themselves, out of the page's reach: else
 * injected code could send anything anywhere through them.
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

/** Any address the user may allow: encrypted, and without a login in it. */
export const serviceAddress = (address: string) => {
  const url = URL.parse(address);
  return url?.protocol === 'https:' && !url.username && !url.password;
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
/** Any service with the usual `chat/completions`, entered by the user. */
export const ownServiceSchema = z.strictObject({
  id: z.literal('own'),
  /** What the user calls it. */
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().max(300).refine(serviceAddress),
  key,
  /** Typed by the user, for a service without a list or a model not in it. */
  models: z.array(z.string().trim().min(1).max(190)).max(20),
  /** What the service itself lists, as last loaded. */
  listed: z.array(listedModelSchema).max(LISTED_MOST).optional(),
  /** Switched off by the user; kept also while the service lists it no more. */
  off: z.array(z.string().max(190)).max(2_000).optional(),
  /** Whether its models read images. */
  photos: z.boolean().optional(),
});
export const aiServiceSchema = z.discriminatedUnion('id', [
  kitServiceSchema,
  ownServiceSchema,
]);
export type KitService = z.infer<typeof kitServiceSchema>;
export type OwnService = z.infer<typeof ownServiceSchema>;
export type AiService = z.infer<typeof aiServiceSchema>;

/** What Privatemode offered while it had an entry of its own, without the mark `own:`. */
const EARLIER_MODELS = ['glm-latest', 'glm-flash-latest', 'gpt-oss-120b'];
export const isEarlierModel = (id: string) => EARLIER_MODELS.includes(id);
/** A key saved in that entry, as the user's own service. */
export function earlierPrivatemode(row: unknown): OwnService | null {
  const saved = z
    .object({ id: z.literal('privatemode'), key })
    .safeParse(row).data;
  return saved
    ? {
        ...{ id: 'own', name: 'Privatemode', url: PRIVATEMODE_URL },
        ...{ key: saved.key, models: EARLIER_MODELS },
      }
    : null;
}
/** Its models carry a mark, as another service may use the same names. */
const OWN = 'own:';
export const ownModel = (model: string) => OWN + model;
export const plainModel = (id: string) =>
  id.startsWith(OWN) ? id.slice(OWN.length) : id;
/**
 * The service a model is asked at. Those beside KIT were chosen by the user
 * for private things too, so the app never leaves them for another by itself.
 */
export const serviceOf = (model: string | null | undefined): AiService['id'] =>
  model?.startsWith(OWN) ? 'own' : 'kit';
/** GLM knows no "medium" and would take it for its longest thinking. */
export const privatemodeEffort = (model: string, effort: Effort): Effort =>
  model.startsWith('glm') && effort === 'medium' ? 'low' : effort;

/** Between the page and the extension, over one port for each request. */
export const AI_PORT = 'back-on-track/ai';
export const aiPortRequestSchema = z.strictObject({
  type: z.literal('request'),
  url: z.string().max(400).refine(serviceAddress),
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
