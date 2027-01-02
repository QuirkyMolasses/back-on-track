// Which AI services this account's keys open, and one request to them. It
// leaves this device for the service itself; the app's server has no part.
import { cacheSalt } from './cache-salt';
import { z } from 'zod';
import {
  aiAddress,
  aiServiceSchema,
  markedModel,
  plainModel,
  serviceOf,
  privatemodeEffort,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import {
  chatModelsOf,
  isKit,
  readModelList,
  isPrivatemode,
  PRIVATEMODE_URL,
} from '../../../packages/domain/src/own-models';
import { modelBy } from '../../../packages/domain/src/chat-models';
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
import { KIT_EXTERNAL_MODELS } from '../../../packages/domain/src/kit-models';
import { extensionFetch } from './direct-fetch';
import { checkRegularly, locked, pageHidden } from './page-sync';
import { phoneFetch, reachesServices } from './native-app';
import type { PrivateVaultController } from './private-vault-controller';
import { onVaultContent } from './vault-changes';
import { pairedExtensionIds } from './web-search';

const PATH = '/api/assistant/services';
export const NO_KEY =
  'Enter the key of the AI service under Settings → AI services first.';
export const NO_VOICE =
  'None of your APIs has a model for this. Enter its name under Settings → AI services → More settings.';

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
/** Changes of the services, one after the other. */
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
  inTurn(async () => {
    // KIT's rules go with its address.
    if (isKit(service) !== aiAddress(service.url))
      throw new Error('This address belongs to another entry.');
    const { listed, off, url } = byId(await refresh(), service.id) ?? {};
    await store(controller, {
      ...(url && origin(url) === origin(service.url) && { listed, off }),
      ...service,
    });
  });
export const removeService = (
  controller: PrivateVaultController,
  id: AiService['id'],
) =>
  inTurn(async () => {
    await controller.api(PATH, 'DELETE', { id });
    await refresh();
  });
const byId = (services: AiService[], id: AiService['id']) =>
  services.find((one) => one.id === id);

/** The saved keys, read anew; for a question that begins. */
export const loadServices = refresh;

async function opened(account: string) {
  if (vault?.account !== account)
    throw new ApiError(503, 'Unlock your account to use the assistant.');
  return refresh();
}
async function service(account: string, id: AiService['id']) {
  const found = byId(await opened(account), id);
  if (!found) throw new ApiError(503, NO_KEY);
  return found;
}

/** The device's own way to a service that refuses web pages. */
const deviceFetch = (from: PrivateVaultController) =>
  reachesServices()
    ? phoneFetch
    : extensionFetch(() => pairedExtensionIds(from));
/** Also when the whole address of a request was entered. */
const base = (url: string) =>
  new URL(url).href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
const providerOf = (
  service: AiService,
  from: PrivateVaultController,
  model = chatModelsOf(service)[0] ?? '',
): Provider => {
  const { key, transcriptionModel, speechModel, speechVoice } = service;
  return {
    ...{ key, model, transcriptionModel, speechModel, speechVoice },
    ...(isPrivatemode(service)
      ? { url: PRIVATEMODE_URL, fetch: sealedFetch(key) }
      : { url: base(service.url), fetch: deviceFetch(from) }),
  };
};
/** Questions only encrypted; its list of models is public to every key. */
const sealedFetch =
  (key: string): Provider['fetch'] =>
  async (url, init) =>
    url === `${PRIVATEMODE_URL}/models`
      ? fetch(url, init)
      : (await import('./privatemode')).privatemodeFetch(key)(url, init);

/** Who runs a model, as the user knows them. */
export const runBy = (id: string) =>
  isKit({ id: serviceOf(id) })
    ? modelBy(id)
    : (serviceWith(known, id)?.name ?? 'API');
/** The service that has this model. */
export const serviceWith = (services: AiService[], model: string) =>
  byId(services, serviceOf(model));
export const switchedOff = (services: AiService[], model: string) =>
  !!serviceWith(services, model)?.off?.includes(plainModel(model));
/** What is known of KIT's limits and credit only matters with its key. */
export const usesKit = (services: AiService[]) =>
  !services.length || services.some(isKit);

const changeService = (
  id: AiService['id'],
  change: (service: AiService) => AiService | null,
) =>
  inTurn(async () => {
    const from = vault;
    const now = byId(await refresh(), id);
    const changed = from && now && vault === from ? change(now) : null;
    if (changed) await store(from!, changed);
  });
const switches = new Map<AiService['id'], Map<string, boolean>>();
/**
 * Switches a model on or off, in every chat and on all devices. Those
 * switched while others are being saved are then saved together.
 */
export function switchModel(id: string, on: boolean) {
  const at = serviceOf(id);
  const mine = switches.get(at) ?? new Map<string, boolean>();
  switches.set(at, mine.set(plainModel(id), on));
  return changeService(at, (service) => {
    if (switches.get(at) === mine) switches.delete(at);
    const before = service.off ?? [];
    const off = [
      ...before.filter((one) => !mine.has(one)),
      ...[...mine].flatMap(([one, on]) => (on ? [] : [one])),
    ].slice(-2_000);
    return same(off, before) ? null : { ...service, off };
  });
}
const same = (one: unknown, other: unknown) =>
  JSON.stringify(one) === JSON.stringify(other);

// The first service keeps the place it had while it was the only one.
const loadedKey = (account: string, id: AiService['id']) =>
  `back-on-track:own-models:${account}${id === 'own' ? '' : `:${id}`}`;
const loadedSchema = z.object({ url: z.string(), at: z.number() });
/** When this device last loaded the list of this address; null: never. */
export function modelsLoadedAt(
  account: string,
  { id, url }: Pick<AiService, 'id' | 'url'>,
) {
  try {
    const last = loadedSchema.parse(
      JSON.parse(localStorage.getItem(loadedKey(account, id)) ?? 'null'),
    );
    return last.url === url ? last.at : null;
  } catch {
    return null;
  }
}
/**
 * Loads the models a service lists; how many, or null if it has no list. What
 * was switched off stays off, and a list that fails to load replaces none.
 */
export async function loadModels(account: string, id: AiService['id']) {
  const from = await service(account, id);
  const { url, key, fetch: ask } = providerOf(from, vault!);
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
  await changeService(id, (now) =>
    // Another address or key was entered meanwhile, or nothing is new.
    now.url !== from.url || now.key !== from.key || same(now.listed, listed)
      ? null
      : { ...now, listed },
  );
  try {
    localStorage.setItem(
      loadedKey(account, id),
      JSON.stringify({ url: from.url, at: Date.now() }),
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
const triedAt = new Map<string, number>();
/**
 * Now and then by itself, but only where it worked before: a phone would else
 * ask out of nowhere whether the address is allowed.
 */
async function keepLoaded() {
  const from = vault;
  for (const one of known) {
    if (!from || vault !== from || pageHidden()) return;
    const at =
      modelsLoadedAt(from.account, one) ??
      // These are asked without anyone's leave.
      (isPrivatemode(one) || isKit(one) ? 0 : null);
    const key = loadedKey(from.account, one.id);
    if (
      at === null ||
      Date.now() - at < LIST_AGE ||
      Date.now() - (triedAt.get(key) ?? 0) < RETRY_AGE
    )
      continue;
    triedAt.set(key, Date.now());
    // What fails is tried again later; the last list stays.
    await loadModels(from.account, one.id).catch(() => {});
  }
}

/** Every model that may answer in any chat, as the app names it. */
export const allModels = (services: AiService[]) =>
  services.flatMap((service) =>
    chatModelsOf(service).map((model) => markedModel(service.id, model)),
  );
/**
 * What answers where nothing is picked: the one named in the assistant's
 * settings, else the first one that is on. One of KIT named there counts only
 * while there is a key for KIT; any other is never replaced unasked.
 */
export function usualModel(services: AiService[], named?: string | null) {
  if (named && (!isKit({ id: serviceOf(named) }) || usesKit(services)))
    return named;
  const all = allModels(services);
  return all.find((id) => !switchedOff(services, id)) ?? all[0] ?? '';
}

/** What the settings of the assistant offer; fails before a key was entered. */
export async function serviceModels(account: string) {
  const services = await opened(account);
  const agent = usualModel(services);
  if (!agent) throw new ApiError(503, NO_KEY);
  return {
    agent,
    agentChoices: allModels(services).filter(
      (id) => !switchedOff(services, id),
    ),
  };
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
    local: chatModelsOf(kit)[0]!,
    models: await externalModels(providerOf(kit, vault!)),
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
    const services = await opened(account);
    if (request.kind !== 'agent') {
      const field =
        request.kind === 'speech' ? 'speechModel' : 'transcriptionModel';
      // KIT takes its own model where none is named.
      const voice = services.find((one) => one[field]) ?? services.find(isKit);
      if (!voice) throw new ApiError(503, services.length ? NO_VOICE : NO_KEY);
      return await askService(providerOf(voice, vault!), request, signal);
    }
    const id = request.model ?? usualModel(services);
    const at = serviceWith(services, id);
    if (!at) throw new ApiError(503, NO_KEY);
    const model = plainModel(id);
    const sealed = isPrivatemode(at);
    const salt = request.order && sealed && (await cacheSalt(vault!));
    const provider = providerOf(at, vault!, model);
    return await askService(
      { ...provider, ...(salt && { cacheSalt: salt }) },
      {
        ...{ ...request, model },
        ...(request.effort &&
          sealed && { effort: privatemodeEffort(model, request.effort) }),
      },
      signal,
      chatModelsOf(at),
      async (wanted) =>
        isKit(at) &&
        (await externalModels(provider)).some(({ id }) => id === wanted),
    );
  } catch (error) {
    if (error instanceof ApiError)
      return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
