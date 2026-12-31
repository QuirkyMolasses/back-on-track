// The models of the service the user entered: what its own list says about
// them, what each is for, and which are switched off.
import { z } from 'zod';
import type { OwnService } from './ai-connection';
import { seesPhotos } from './photos';

/**
 * Entered as the user's own service, Privatemode is asked in its own way:
 * encrypted on the device, and read only inside its enclaves.
 */
export const PRIVATEMODE_URL = 'https://api.privatemode.ai/v1';
export const isPrivatemode = (service: Pick<OwnService, 'url'> | undefined) =>
  /(^|\.)privatemode\.ai$/.test(
    URL.parse(service?.url ?? '')?.hostname.replace(/\.$/, '') ?? '',
  );
/** What a model is made for; only `chat` can answer in a chat. */
export const modelUseSchema = z.enum([
  ...(['chat', 'embedding', 'rerank', 'moderation', 'transcription'] as const),
  ...(['speech', 'image', 'video', 'other'] as const),
]);
export type ModelUse = z.infer<typeof modelUseSchema>;

export const listedModelSchema = z.strictObject({
  id: z.string().min(1).max(190),
  use: modelUseSchema,
  /** The provider's own words. */
  about: z.string().max(200).optional(),
  /** Whether it reads images, where the provider says so. */
  photos: z.boolean().optional(),
});
export type ListedModel = z.infer<typeof listedModelSchema>;
/** The largest providers list a few hundred. */
export const LISTED_MOST = 600;

const words = z.string().trim().min(1).optional().catch(undefined);
const kinds = z.array(z.string()).optional().catch(undefined);
/** Providers add different things to a model's name; whatever is missing stays unknown. */
const entrySchema = z.object({
  id: z.string().trim().min(1).max(190),
  type: words,
  description: words,
  info: z
    .object({ meta: z.object({ description: words }) })
    .optional()
    .catch(undefined),
  architecture: z
    .object({ input_modalities: kinds, output_modalities: kinds })
    .optional()
    .catch(undefined),
  capabilities: z
    .object({
      completion_chat: z.boolean().optional().catch(undefined),
      vision: z.boolean().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

/** What names say, where the provider says nothing. */
const BY_NAME: [ModelUse, RegExp][] = [
  ['embedding', /embed|\b(bge|e5|gte)-/],
  ['rerank', /rerank/],
  ['moderation', /moderation|guard\b/],
  ['transcription', /whisper|transcri|\b(stt|asr)\b/],
  ['speech', /\btts\b|realtime|speech/],
  ['video', /\b(sora|veo)\b/],
  [
    'image',
    /dall-e|gpt-image|chatgpt-image|imagen|\bflux\b|stable-diffusion|sdxl/,
  ],
  ['other', /^(davinci|babbage)-|^gpt-3\.5-turbo-instruct/],
];
function madeFor(entry: z.infer<typeof entrySchema>): ModelUse {
  const type = entry.type?.toLowerCase();
  const said = modelUseSchema.safeParse(type).data;
  if (said) return said;
  const out = entry.architecture?.output_modalities;
  if (out && !out.includes('text'))
    return out.includes('image') ? 'image' : 'other';
  const named = BY_NAME.find(([, name]) => name.test(entry.id.toLowerCase()));
  if (named) return named[0];
  return entry.capabilities?.completion_chat === false ? 'other' : 'chat';
}

/** The first sentences of a description, without its links and line breaks. */
function shortened(text: string) {
  const plain = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= 200) return plain;
  const start = plain.slice(0, 199);
  const end = start.lastIndexOf('. ');
  return end > 40 ? start.slice(0, end + 1) : `${start.trimEnd()}…`;
}

/** The models a service names; null if its reply is no such list. */
export function readModelList(reply: unknown): ListedModel[] | null {
  const list = z
    .union([
      z.array(z.unknown()),
      z.object({ data: z.array(z.unknown()) }).transform(({ data }) => data),
    ])
    .safeParse(reply).data;
  const models = new Map<string, ListedModel>();
  for (const raw of list ?? []) {
    const entry = entrySchema.safeParse(raw).data;
    if (!entry) continue;
    const about = entry.description ?? entry.info?.meta.description;
    const photos =
      entry.architecture?.input_modalities?.includes('image') ??
      entry.capabilities?.vision;
    models.set(entry.id, {
      ...{ id: entry.id, use: madeFor(entry) },
      ...(about && { about: shortened(about) }),
      ...(photos !== undefined && { photos }),
    });
  }
  return models.size ? [...models.values()].slice(0, LISTED_MOST) : null;
}

/** What to tell the user about a model without a description. */
export const PURPOSES = [
  ...(['code', 'thinking', 'quick', 'general'] as const),
];
export function chatPurpose(id: string): (typeof PURPOSES)[number] {
  const name = id.toLowerCase();
  if (/code|coder|codestral|devstral/.test(name)) return 'code';
  if (/(^|\/)o[134]\b|reason|think|magistral|\b(r1|qwq)\b/.test(name))
    return 'thinking';
  if (
    /(?<!ge)mini|nano|flash|haiku|lite|small|tiny|instant|\b[1-9]b\b/.test(name)
  )
    return 'quick';
  return 'general';
}

/** Those that can answer in a chat: from the list, and the typed ones. */
export const chatModelsOf = ({ listed = [], models }: OwnService) => [
  ...new Set([
    ...listed.flatMap(({ id, use }) => (use === 'chat' ? [id] : [])),
    ...models,
  ]),
];
/** The provider's word counts first, then the user's, then the name. */
export function ownSeesPhotos(service: OwnService, id: string) {
  const entry = service.listed?.find((one) => one.id === id);
  return (
    entry?.photos ??
    (service.photos || ((!!entry || isPrivatemode(service)) && seesPhotos(id)))
  );
}
