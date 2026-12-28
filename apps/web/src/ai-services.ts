// Which AI services this account's keys open, and one request to them. It
// leaves this device for the service itself; the app's server has no part.
import { z } from 'zod';
import {
  aiServiceSchema,
  isPrivatemode,
  privatemodeEffort,
  PRIVATEMODE_MODELS,
  type AiService,
  type KitService,
} from '../../../packages/domain/src/ai-connection';
import {
  askService,
  type Provider,
} from '../../../packages/domain/src/ai-service';
import { ApiError } from '../../../packages/domain/src/api-error';
import type { AssistantOutbound } from '../../../packages/domain/src/assistant';
import {
  type ExternalModel,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import {
  KIT_EXTERNAL_MODELS,
  KIT_OWN_MODELS,
} from '../../../packages/domain/src/kit-models';
import { extensionFetch } from './direct-fetch';
import { phoneFetch, reachesServices } from './native-app';
import type { PrivateVaultController } from './private-vault-controller';
import { onVaultContent } from './vault-changes';
import { pairedExtensionIds } from './web-search';

const PATH = '/api/assistant/services';
export const NO_KEY =
  'Enter the key of the AI service under Settings → AI services first.';

let vault: PrivateVaultController | null = null;
let known: AiService[] = [];
const listeners = new Set<() => void>();
export const onServices = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const servicesNow = () => known;

const parse = (raw: unknown) =>
  z.object({ services: z.array(aiServiceSchema) }).parse(raw).services;
async function refresh() {
  const from = vault;
  const services = from ? parse(await from.peek(PATH)) : [];
  if (vault !== from) return known;
  known = services;
  listeners.forEach((listener) => listener());
  return services;
}
/** Uses the keys of this vault as long as it is open. */
export function followServices(controller: PrivateVaultController) {
  vault = controller;
  const load = () => void refresh().catch(() => {});
  load();
  const stop = onVaultContent(controller, load);
  return () => {
    stop();
    if (vault !== controller) return;
    vault = null;
    known = [];
    listeners.forEach((listener) => listener());
  };
}
export async function saveService(
  controller: PrivateVaultController,
  service: AiService,
) {
  await controller.api(PATH, 'PUT', aiServiceSchema.parse(service));
  await refresh();
}
export async function removeService(
  controller: PrivateVaultController,
  id: AiService['id'],
) {
  await controller.api(PATH, 'DELETE', { id });
  await refresh();
}

/** The saved keys, read anew; for a question that begins. */
export const loadServices = refresh;

async function service<I extends AiService['id']>(account: string, id: I) {
  if (vault?.account !== account)
    throw new ApiError(503, 'Unlock your account to use the assistant.');
  const found = (await refresh()).find((one) => one.id === id);
  if (!found) throw new ApiError(503, NO_KEY);
  return found as Extract<AiService, { id: I }>;
}

function kitProvider(kit: KitService, from: PrivateVaultController): Provider {
  return {
    ...kit,
    url: kit.url.replace(/\/+$/, ''),
    fetch: reachesServices()
      ? phoneFetch
      : extensionFetch(() => pairedExtensionIds(from)),
  };
}
/** Those KIT hosts itself; the first one answers unless another is picked. */
export const kitModels = ({ model, chatModel }: KitService) => [
  ...new Set([model, ...(chatModel ? [chatModel] : []), ...KIT_OWN_MODELS]),
];

/** The models named in the settings; null before a key was entered. */
export async function serviceModels(account: string) {
  const kit = await service(account, 'kit');
  return { agent: kit.model, agentChoices: kitModels(kit) };
}

const listSchema = z.object({ data: z.array(z.object({ id: z.string() })) });
/** They change rarely; asked at most every ten minutes. */
let listed: { url: string; at: number; ids: Set<string> } | null = null;
/** The models of other companies KIT offers now, cheapest first. */
async function externalModels(provider: Provider): Promise<ExternalModel[]> {
  let list = listed?.url === provider.url ? listed : null;
  if (!list || Date.now() - list.at > 600_000) {
    const reply = await provider
      .fetch(`${provider.url}/models`, {
        headers: { Authorization: `Bearer ${provider.key}` },
        signal: AbortSignal.timeout(10_000),
      })
      .then(async (response) =>
        response.ok ? listSchema.safeParse(await response.json()) : null,
      )
      .catch(() => null);
    // KIT's list fails now and then while the models work. The last one
    // known, or all of KIT's, is then closer to the truth than none.
    if (reply?.success)
      listed = list = {
        ...{ url: provider.url, at: Date.now() },
        ids: new Set(reply.data.data.map(({ id }) => id)),
      };
  }
  return KIT_EXTERNAL_MODELS.filter(({ id }) => !list || list.ids.has(id));
}
export async function externalModelStatus(
  account: string,
): Promise<ExternalStatus> {
  const kit = await service(account, 'kit');
  // The credit is counted by the app: see model-usage.ts.
  return {
    local: kit.model,
    models: await externalModels(kitProvider(kit, vault!)),
    credit: null,
  };
}

/** One request, answered in the form the rest of the app reads. */
export async function serve(
  account: string,
  request: AssistantOutbound,
  signal: AbortSignal,
): Promise<Response> {
  try {
    if (request.kind === 'agent' && isPrivatemode(request.model)) {
      const { key } = await service(account, 'privatemode');
      const { privatemodeFetch } = await import('./privatemode');
      const model = request.model!;
      return await askService(
        {
          ...{ url: 'https://api.privatemode.ai/v1', key, model },
          fetch: privatemodeFetch(key),
        },
        {
          ...request,
          ...(request.effort && {
            effort: privatemodeEffort(model, request.effort),
          }),
        },
        signal,
        [...PRIVATEMODE_MODELS],
      );
    }
    const kit = await service(account, 'kit');
    const provider = kitProvider(kit, vault!);
    return await askService(
      provider,
      request,
      signal,
      kitModels(kit),
      async (model) =>
        (await externalModels(provider)).some(({ id }) => id === model),
    );
  } catch (error) {
    if (error instanceof ApiError)
      return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
