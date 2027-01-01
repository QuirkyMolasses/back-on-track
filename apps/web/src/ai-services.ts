// Which AI services this account's keys open, and one request to them. It
// leaves this device for the service itself; the app's server has no part.
import { cacheSalt } from './cache-salt';
import { z } from 'zod';
import {
  aiServiceSchema,
  plainModel,
  serviceOf,
  privatemodeEffort,
  type AiService,
  type KitService,
  type OwnService,
} from '../../../packages/domain/src/ai-connection';
import {
  chatModelsOf,
  readModelList,
  isPrivatemode,
  PRIVATEMODE_URL,
} from '../../../packages/domain/src/own-models';
import { isExternal, modelBy } from '../../../packages/domain/src/chat-models';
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
import { checkRegularly, locked, pageHidden } from './page-sync';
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
  void refresh()
    .then(keepLoaded)
    .catch(() => {});
  const stop = onVaultContent(controller, load);
  const stopLists = checkRegularly(() => void keepLoaded());
  return () => {
    stop();
    stopLists();
    if (vault !== controller) return;
    vault = null;
    known = [];
    listeners.forEach((listener) => listener());
  };
}
async function store(controller: PrivateVaultController, service: AiService) {
  await controller.api(PATH, 'PUT', aiServiceSchema.parse(service));
  await refresh();
}
let changes: Promise<unknown> = Promise.resolve();
/** Changes of the user's own service, one after the other. */
function inTurn<T>(change: () => Promise<T>) {
  const work = changes.then(() => locked('back-on-track:own-service', change));
  changes = work.catch(() => {});
  return work;
}
const origin = (url: string) => URL.parse(url)?.origin;
/**
 * Saves what was entered. The models loaded from the same address, and which
 * of them are off, stay as they are at that moment.
 */
export const saveService = (
  controller: PrivateVaultController,
  service: AiService,
) =>
  service.id !== 'own'
    ? store(controller, service)
    : inTurn(async () => {
        const { listed, off, url } = ownService(await refresh()) ?? {};
        await store(controller, {
          ...(url && origin(url) === origin(service.url) && { listed, off }),
          ...service,
        });
      });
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

/** The device's own way to a service that refuses web pages. */
const deviceFetch = (from: PrivateVaultController) =>
  reachesServices()
    ? phoneFetch
    : extensionFetch(() => pairedExtensionIds(from));
/** Also when the whole address of a request was entered. */
const base = (url: string) =>
  new URL(url).href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
const kitProvider = (kit: KitService, from: PrivateVaultController) => ({
  ...{ ...kit, url: base(kit.url), fetch: deviceFetch(from) },
  model: kitModels(kit)[0]!,
});
const ownProvider = (
  own: OwnService,
  model: string,
  from: PrivateVaultController,
): Provider => ({
  ...{ key: own.key, model },
  ...(isPrivatemode(own)
    ? { url: PRIVATEMODE_URL, fetch: sealedFetch(own.key) }
    : { url: base(own.url), fetch: deviceFetch(from) }),
});
/** Questions only encrypted; its list of models is public to every key. */
const sealedFetch =
  (key: string): Provider['fetch'] =>
  async (url, init) =>
    url === `${PRIVATEMODE_URL}/models`
      ? fetch(url, init)
      : (await import('./privatemode')).privatemodeFetch(key)(url, init);

/** Who runs a model, as the user knows them. */
export const runBy = (id: string) =>
  serviceOf(id) === 'own' ? (ownService(known)?.name ?? 'API') : modelBy(id);
export const ownService = (services: AiService[]) =>
  services.find((one) => one.id === 'own') as OwnService | undefined;

const changeOwn = (change: (own: OwnService) => OwnService | null) =>
  inTurn(async () => {
    const from = vault;
    const own = ownService(await refresh());
    const changed = from && own && vault === from ? change(own) : null;
    if (changed) await store(from!, changed);
  });
let switches = new Map<string, boolean>();
/**
 * Switches one of its models on or off, in every chat and on all devices.
 * Those switched while others are being saved are then saved together.
 */
export function switchOwn(id: string, on: boolean) {
  switches.set(id, on);
  const mine = switches;
  return changeOwn((own) => {
    if (switches === mine) switches = new Map();
    const off = [
      ...(own.off ?? []).filter((one) => !mine.has(one)),
      ...[...mine].flatMap(([one, on]) => (on ? [] : [one])),
    ].slice(-2_000);
    return same(off, own.off ?? []) ? null : { ...own, off };
  });
}
const same = (one: unknown, other: unknown) =>
  JSON.stringify(one) === JSON.stringify(other);

const loadedKey = (account: string) => `back-on-track:own-models:${account}`;
const loadedSchema = z.object({ url: z.string(), at: z.number() });
/** When this device last loaded the list of this address; null: never. */
export function modelsLoadedAt(account: string, url: string) {
  try {
    const last = loadedSchema.parse(
      JSON.parse(localStorage.getItem(loadedKey(account)) ?? 'null'),
    );
    return last.url === url ? last.at : null;
  } catch {
    return null;
  }
}
/**
 * Loads the models the user's own service lists; how many, or null if it has
 * no list. What was switched off stays off, and a list that fails to load
 * replaces none.
 */
export async function loadOwnModels(account: string) {
  const own = await service(account, 'own');
  const { url, key, fetch: ask } = ownProvider(own, '', vault!);
  const reply = await ask(`${url}/models`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (reply.status === 401 || reply.status === 403)
    throw new Error('The service refused this key.');
  // Overloaded or broken is not the same as having no list.
  if (reply.status === 429 || reply.status >= 500)
    throw new Error(
      `The service could not send its models now (HTTP ${reply.status}).`,
    );
  const listed = reply.ok
    ? readModelList(await reply.json().catch(() => null))
    : null;
  if (!listed) return null;
  await changeOwn((now) =>
    // Another address or key was entered meanwhile, or nothing is new.
    now.url !== own.url || now.key !== own.key || same(now.listed, listed)
      ? null
      : { ...now, listed },
  );
  try {
    localStorage.setItem(
      loadedKey(account),
      JSON.stringify({ url: own.url, at: Date.now() }),
    );
  } catch {
    // Without storage the list is only loaded when the user asks for it.
  }
  listeners.forEach((listener) => listener());
  return listed.length;
}
/** Providers add models every few days. */
const LIST_AGE = 12 * 3_600_000;
const RETRY_AGE = 3_600_000;
let triedAt = 0;
/**
 * Now and then by itself, but only where it worked before: a phone would else
 * ask out of nowhere whether the address is allowed.
 */
async function keepLoaded() {
  const own = ownService(known);
  const at =
    vault && own
      ? (modelsLoadedAt(vault.account, own.url) ??
        // The page asks it by itself, without anyone's leave.
        (isPrivatemode(own) ? 0 : null))
      : null;
  if (
    at === null ||
    pageHidden() ||
    Date.now() - at < LIST_AGE ||
    Date.now() - triedAt < RETRY_AGE
  )
    return;
  triedAt = Date.now();
  // What fails is tried again later; the last list stays.
  await loadOwnModels(vault!.account).catch(() => {});
}
/**
 * Those KIT hosts itself; the first one answers unless another is picked. One
 * of another company named in the settings does not count: these are offered
 * in every chat.
 */
export const kitModels = ({ model, chatModel }: KitService) => [
  ...new Set(
    [model, ...(chatModel ? [chatModel] : []), ...KIT_OWN_MODELS].filter(
      (id) => !isExternal(id),
    ),
  ),
];

/** The models named in the settings; null before a key was entered. */
export async function serviceModels(account: string) {
  const kit = await service(account, 'kit');
  const models = kitModels(kit);
  return { agent: models[0]!, agentChoices: models };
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
    local: kitModels(kit)[0]!,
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
    const at = request.kind === 'agent' ? serviceOf(request.model) : 'kit';
    if (request.kind === 'agent' && at === 'own') {
      const own = await service(account, 'own');
      const model = plainModel(request.model!);
      const salt =
        request.order && isPrivatemode(own) && (await cacheSalt(vault!));
      return await askService(
        {
          ...ownProvider(own, model, vault!),
          ...(salt && { cacheSalt: salt }),
        },
        {
          ...{ ...request, model },
          ...(request.effort &&
            isPrivatemode(own) && {
              effort: privatemodeEffort(model, request.effort),
            }),
        },
        signal,
        chatModelsOf(own),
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
