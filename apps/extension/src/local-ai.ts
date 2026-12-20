import { importerStorage } from './private-storage';
import { z } from 'zod';
import {
  DISCOVERY_KINDS,
  discoveryModelInput,
  sourcePlanSchema,
  parseSourcePlan,
  type DiscoveryPage,
  type SourcePlan,
} from '../../../packages/domain/src/material-discovery';
import type { SourceDiscoverer } from './source-discovery';
import { isSolutionDocument } from '../../../packages/domain/src/document-filters';
import { materialKind } from '../../../packages/domain/src/material-summary';
import {
  localClassificationIdentity,
  localClassificationKey,
  LOCAL_CLASSIFICATION_VERSION,
  type SyncBatch,
  type LocalClassificationPatch,
} from '../../../packages/domain/src/index';
import {
  defaultLocalAISettings,
  inferenceResponseSchema,
  localAISettingsSchema,
  localAIWorkSchema,
  modelCatalogSchema,
  localAIRuntimeSchema,
  type LocalAIRuntime,
  type LocalAISettings,
  type LocalAIWork,
  sourceDiscoveryResponseSchema,
} from './local-ai-protocol';

const MAX_QUEUE = 500;
const MAX_CACHE = 2000;
const OFFSCREEN = 'local-ai-offscreen.html';
const cacheSchema = z
  .array(z.object({ key: z.string(), inputKey: z.string(), at: z.number() }))
  .max(MAX_CACHE);
type Cache = z.infer<typeof cacheSchema>;
type State = { queue: LocalAIWork[]; cache: Cache };
type Send = (body: {
  accountId: string;
  requestId: string;
  items: LocalClassificationPatch[];
}) => Promise<unknown>;
let serial: Promise<unknown> = Promise.resolve();
let draining: Promise<void> | null = null;
let creating: Promise<void> | null = null;
let inFlightNonce: string | null = null;
let sourceDiscoveryActive = false;
const sourceCacheSchema = z
  .array(
    z.object({
      accountId: z.string().uuid(),
      modelId: z.string(),
      inputKey: z.string(),
      plan: sourcePlanSchema,
    }),
  )
  .max(200);
async function sourceInputKey(page: DiscoveryPage) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      2,
      discoveryModelInput(page),
      page.links.map((link) => link.id),
    ]),
  );
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
}

export async function beginLocalSourceDiscovery(
  accountId: string,
): Promise<SourceDiscoverer | undefined> {
  const settings = await localAISettings();
  if (!settings.enabled || !settings.modelId) return undefined;
  sourceDiscoveryActive = true;
  if (draining) await draining;
  await closeLocalAI();
  const modelId = settings.modelId;
  return {
    modelId,
    invalidate: async (page: DiscoveryPage) => {
      const inputKey = await sourceInputKey(page);
      const state = await importerStorage.get('localAISourceCache');
      const cache = sourceCacheSchema.catch([]).parse(state.localAISourceCache);
      await importerStorage.set({
        localAISourceCache: cache.filter(
          (item) =>
            !(
              item.accountId === accountId &&
              item.modelId === modelId &&
              item.inputKey === inputKey
            ),
        ),
      });
    },
    discover: async (page: DiscoveryPage) => {
      const active = await localAISettings();
      const paired = await importerStorage.get('connectionAccount');
      if (
        !active.enabled ||
        active.modelId !== modelId ||
        paired.connectionAccount !== accountId
      )
        throw new Error(
          'Lokale Quellenprüfung unterbrochen. Modellwahl oder Verbindung wurde geändert.',
        );
      const inputKey = await sourceInputKey(page);
      const state = await importerStorage.get('localAISourceCache');
      const cache = sourceCacheSchema.catch([]).parse(state.localAISourceCache);
      const cached = cache.find(
        (item) =>
          item.accountId === accountId &&
          item.modelId === modelId &&
          item.inputKey === inputKey,
      );
      if (cached) {
        await importerStorage.set({
          localAIStatus:
            'Gespeicherte Quellenprüfung wird wiederverwendet. Unveränderte Kurslinks brauchen keinen neuen Modelllauf.',
        });
        return parseSourcePlan(JSON.stringify(cached.plan), page);
      }
      const plans: { plan: SourcePlan; offset: number }[] = [];
      // Bound prompts for the 4k runtime context, while still checking every link.
      for (
        let offset = 0;
        offset < Math.max(1, page.links.length);
        offset += 16
      ) {
        const input = { ...page, links: page.links.slice(offset, offset + 16) };
        await ensureOffscreen();
        const nonce = crypto.randomUUID();
        inFlightNonce = nonce;
        await importerStorage.set({
          localAIStatus:
            page.stage === 'destination'
              ? 'Lokales Modell prüft das geöffnete Ziel: Materialeinträge erreicht oder weiteren Link folgen …'
              : 'Lokales Modell sucht Materialquellen: Vorlesungen, Übungen, Übungsblätter, Tutorien und Tutoriumsblätter …',
        });
        const response = sourceDiscoveryResponseSchema.parse(
          await timed(
            chrome.runtime.sendMessage({
              kind: 'back-on-track/local-ai-source-discovery',
              version: 1,
              nonce,
              modelId,
              page: input,
            }),
            10 * 60000,
          ),
        );
        if (response.nonce !== nonce || !response.ok || !response.plan)
          throw new Error(
            response.error ?? 'Materialquellen konnten nicht bestimmt werden.',
          );
        plans.push({
          plan: parseSourcePlan(JSON.stringify(response.plan), input),
          offset,
        });
        inFlightNonce = null;
      }
      const mapKeys = (keys: string[], offset: number) =>
        keys.map((key) => 'link-' + (Number(key.slice(5)) + offset));
      const plan = sourcePlanSchema.parse({
        destination: (() => {
          const kinds = [
            ...new Set(plans.flatMap(({ plan }) => plan.destination.kinds)),
          ];
          return {
            status: kinds.length
              ? 'materials'
              : plans.some((p) => p.plan.destination.status === 'unknown')
                ? 'unknown'
                : 'navigate',
            kinds,
          };
        })(),
        sources: Object.fromEntries(
          DISCOVERY_KINDS.map((kind) => {
            const keys = [
              ...new Set(
                plans.flatMap(({ plan, offset }) =>
                  mapKeys(plan.sources[kind].keys, offset),
                ),
              ),
            ];
            return [
              kind,
              {
                status: keys.length
                  ? 'found'
                  : plans.every(
                        (p) => p.plan.sources[kind].status === 'not_present',
                      )
                    ? 'not_present'
                    : 'unknown',
                keys,
              },
            ];
          }),
        ),
        inspect: [
          ...new Set(
            plans.flatMap(({ plan, offset }) => mapKeys(plan.inspect, offset)),
          ),
        ],
      });
      const current = await localAISettings();
      const connection = await importerStorage.get('connectionAccount');
      if (
        !current.enabled ||
        current.modelId !== modelId ||
        connection.connectionAccount !== accountId
      )
        throw new Error(
          'Lokale Quellenprüfung unterbrochen. Einstellungen wurden geändert.',
        );
      if (
        plan.destination.status !== 'unknown' &&
        (DISCOVERY_KINDS.every(
          (kind) => plan.sources[kind].status !== 'unknown',
        ) ||
          plan.inspect.length)
      )
        await importerStorage.set({
          localAISourceCache: [
            ...cache.filter(
              (item) =>
                !(
                  item.accountId === accountId &&
                  item.modelId === modelId &&
                  item.inputKey === inputKey
                ),
            ),
            { accountId, modelId, inputKey, plan },
          ].slice(-200),
        });
      return plan;
    },
  };
}
export async function endLocalSourceDiscovery() {
  await closeLocalAI();
  sourceDiscoveryActive = false;
}

function key(
  item: Pick<
    LocalAIWork,
    'accountId' | 'modelId' | 'courseSourceId' | 'target' | 'sourceId'
  >,
) {
  return (
    item.accountId +
    '/' +
    item.modelId +
    '/' +
    localClassificationIdentity(item)
  );
}
async function changeState<T>(
  change: (state: State) => T | Promise<T>,
): Promise<T> {
  const next = serial.then(async () => {
    const raw = await importerStorage.get(['localAIQueue', 'localAICache']);
    const state: State = {
      queue: z
        .array(localAIWorkSchema)
        .max(MAX_QUEUE)
        .catch([])
        .parse(raw.localAIQueue),
      cache: cacheSchema.catch([]).parse(raw.localAICache),
    };
    const result = await change(state);
    await importerStorage.set({
      localAIQueue: state.queue,
      localAICache: state.cache,
    });
    return result;
  });
  serial = next.catch(() => {});
  return next;
}
export async function localAISettings() {
  const state = await importerStorage.get('localAISettings');
  return localAISettingsSchema
    .catch(defaultLocalAISettings)
    .parse(state.localAISettings);
}
async function ensureOffscreen() {
  if (!chrome.offscreen || !chrome.runtime.getContexts)
    throw new Error(
      'Dieser Browser unterstützt keine lokale Zuordnung im Hintergrund.',
    );
  if (creating) return creating;
  creating = (async () => {
    const existing = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN)],
    });
    if (!existing.length)
      await chrome.offscreen.createDocument({
        url: OFFSCREEN,
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification:
          'Ein Web-Worker ordnet ILIAS-Material mit einem lokalen WebGPU-Modell zu.',
      });
  })().finally(() => {
    creating = null;
  });
  return creating;
}
export async function closeLocalAI() {
  inFlightNonce = null;
  if (chrome.offscreen) await chrome.offscreen.closeDocument().catch(() => {});
}
async function timed<T>(promise: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                'Lokale Zuordnung dauert zu lange. Der nächste Versuch verwendet bereits geladene Modelldateien.',
              ),
            ),
          timeout,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function probeLocalAI() {
  if (draining || sourceDiscoveryActive)
    return 'Lokale Zuordnung läuft bereits. Das Ergebnis erscheint hier automatisch.';
  try {
    await ensureOffscreen();
    const nonce = crypto.randomUUID();
    const result = inferenceResponseSchema.parse(
      await timed(
        chrome.runtime.sendMessage({
          kind: 'back-on-track/local-ai-probe',
          version: 1,
          nonce,
        }),
        15000,
      ),
    );
    if (result.nonce !== nonce || !result.ok)
      throw new Error(result.error ?? 'WebGPU nicht verfügbar.');
    return 'WebGPU verfügbar. Ob das gewählte Modell in den Grafikspeicher passt, zeigt der erste Lauf.';
  } finally {
    await closeLocalAI();
  }
}
export async function configureLocalAI(raw: LocalAISettings) {
  const settings = localAISettingsSchema.parse(raw);
  if (settings.enabled && !settings.modelId)
    throw new Error('Bitte zuerst ein Modell auswählen.');
  if (settings.modelId) {
    const catalog = modelCatalogSchema.parse(
      await (await fetch(chrome.runtime.getURL('local-ai-models.json'))).json(),
    );
    if (!catalog.some((model) => model.id === settings.modelId))
      throw new Error(
        'Dieses Modell ist nicht in der Modellliste der Erweiterung enthalten.',
      );
  }
  await importerStorage.set({
    localAISettings: settings,
    localAIStatus: settings.enabled
      ? 'Aktiviert. Materialquellen werden bei der nächsten Synchronisation zuerst lokal gesucht. Danach zählt der Parser die Inhalte.'
      : 'Lokale KI deaktiviert. Normale Synchronisation bleibt aktiv.',
  });
  await closeLocalAI();
  await changeState((state) => {
    for (const item of state.queue) item.retryAt = 0;
  });
}
export async function localAIState() {
  const settings = await localAISettings();
  const state = await importerStorage.get([
    'localAIStatus',
    'localAIQueue',
    'connectionAccount',
  ]);
  const queue = z.array(localAIWorkSchema).catch([]).parse(state.localAIQueue);
  // Ask the actual offscreen engine. Persisted status can outlive an interrupted
  // worker or closed browser and must never claim a model is still running.
  let runtime: LocalAIRuntime = {
    modelId: null,
    phase: 'idle',
    progress: null,
  };
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN)],
    });
    if (contexts.length) {
      const nonce = crypto.randomUUID();
      const response = z
        .object({ nonce: z.string().uuid() })
        .passthrough()
        .parse(
          await timed(
            chrome.runtime.sendMessage({
              kind: 'back-on-track/local-ai-runtime',
              nonce,
            }),
            2000,
          ),
        );
      if (response.nonce === nonce)
        runtime = localAIRuntimeSchema.parse(response);
    }
  } catch {
    // A helper can close between getContexts() and the response.
  }
  return {
    settings,
    runtime,
    message:
      typeof state.localAIStatus === 'string'
        ? state.localAIStatus
        : 'Noch kein Modell ausgewählt. Normale Synchronisation ist verfügbar.',
    pending: queue.filter(
      (item) =>
        item.accountId === state.connectionAccount &&
        item.modelId === settings.modelId,
    ).length,
  };
}

export async function enqueueLocalAI(accountId: string, batch: SyncBatch) {
  const settings = await localAISettings();
  if (!settings.enabled || !settings.modelId) return;
  const candidates: LocalAIWork[] = [];
  for (const course of batch.courses) {
    for (const [target, entries] of [
      ['document', course.documents],
      ['folder', course.folders ?? []],
    ] as const) {
      for (const entry of entries) {
        if (isSolutionDocument(entry) || materialKind(entry.title)) continue;
        const folderPath = 'folderPath' in entry ? entry.folderPath : [];
        candidates.push({
          accountId,
          modelId: settings.modelId,
          courseSourceId: course.id,
          target,
          sourceId: entry.id,
          title: entry.title,
          folderPath,
          inputKey: localClassificationKey({ title: entry.title, folderPath }),
          attempts: 0,
          retryAt: 0,
        });
      }
    }
  }
  if (!candidates.length) return;
  await changeState((state) => {
    const queue = new Map(state.queue.map((item) => [key(item), item]));
    for (const candidate of candidates) {
      const id = key(candidate);
      if (
        state.cache.some(
          (cached) =>
            cached.key === id && cached.inputKey === candidate.inputKey,
        )
      )
        continue;
      if (queue.get(id)?.inputKey === candidate.inputKey) continue;
      if (queue.size < MAX_QUEUE || queue.has(id)) queue.set(id, candidate);
    }
    state.queue = [...queue.values()];
  });
}

export async function localAIProgress(
  nonce: string,
  phase: Exclude<LocalAIRuntime['phase'], 'idle'>,
  progress: number,
) {
  if (nonce !== inFlightNonce) return;
  await importerStorage.set({
    localAIStatus:
      phase === 'downloading'
        ? 'Modell wird heruntergeladen … ' + Math.round(progress * 100) + ' %'
        : phase === 'loading'
          ? 'Lokales Modell wird vorbereitet … ' +
            Math.round(progress * 100) +
            ' %'
          : phase === 'ready'
            ? 'Modell geladen. Ergebnisse werden gespeichert …'
            : phase === 'discovering'
              ? 'Lokales Modell sucht die Materialquellen im Kurs …'
              : 'Neue Materialien werden auf diesem Gerät zugeordnet …',
  });
}
export async function resetLocalAIRetry() {
  await importerStorage.remove('localAISourceCache');
  await changeState((state) => {
    for (const item of state.queue) item.retryAt = 0;
  });
}

/** Runs independently of ILIAS scans. Persist each result before network upload. */
export async function flushLocalAI(accountId: string, send: Send) {
  if (sourceDiscoveryActive) return;
  if (draining) return draining;
  const settings = await localAISettings();
  if (!settings.enabled || !settings.modelId) return;
  if (draining) return draining;
  draining = (async () => {
    let completed = 0;
    let failed = false;
    try {
      // Dispose an engine orphaned by a stopped/restarted extension worker.
      await closeLocalAI();
      for (let turn = 0; turn < 6; turn++) {
        const currentSettings = await localAISettings();
        const connection = await importerStorage.get('connectionAccount');
        if (
          !currentSettings.enabled ||
          currentSettings.modelId !== settings.modelId ||
          connection.connectionAccount !== accountId
        )
          break;
        let group = await changeState((state) => {
          const candidates = state.queue.filter(
            (item) =>
              item.accountId === accountId &&
              item.modelId === settings.modelId &&
              item.retryAt <= Date.now(),
          );
          const ready = candidates.find(
            (item) => item.result && item.requestId,
          );
          return ready
            ? candidates.filter((item) => item.requestId === ready.requestId)
            : candidates.filter((item) => !item.result).slice(0, 6);
        });
        if (!group.length) break;
        try {
          if (!group[0]!.result) {
            await ensureOffscreen();
            const nonce = crypto.randomUUID();
            inFlightNonce = nonce;
            await importerStorage.set({
              localAIStatus: 'Lokales Modell wird vorbereitet …',
            });
            const response = inferenceResponseSchema.parse(
              await timed(
                chrome.runtime.sendMessage({
                  kind: 'back-on-track/local-ai-inference',
                  version: 1,
                  nonce,
                  modelId: settings.modelId,
                  items: group.map((item) => ({
                    title: item.title,
                    folderPath: item.folderPath,
                  })),
                }),
                10 * 60000,
              ),
            );
            inFlightNonce = null;
            if (
              response.nonce !== nonce ||
              !response.ok ||
              response.kinds?.length !== group.length
            )
              throw new Error(response.error ?? 'Ungültige lokale Zuordnung.');
            const requestId = crypto.randomUUID();
            group = group.map((item, index) => ({
              ...item,
              requestId,
              result: {
                version: LOCAL_CLASSIFICATION_VERSION,
                modelId: settings.modelId!,
                inputKey: item.inputKey,
                kind: response.kinds![index]!,
              },
            }));
            await changeState((state) => {
              for (const item of group) {
                const current = state.queue.find(
                  (pending) =>
                    key(pending) === key(item) &&
                    pending.inputKey === item.inputKey,
                );
                if (current)
                  Object.assign(current, { result: item.result, requestId });
              }
            });
          }
          // The input or account may have changed while the model was running.
          const enabled = await localAISettings();
          const paired = await importerStorage.get('connectionAccount');
          if (
            !enabled.enabled ||
            enabled.modelId !== settings.modelId ||
            paired.connectionAccount !== accountId
          )
            break;
          group = await changeState((state) =>
            group.filter((item) =>
              state.queue.some(
                (current) =>
                  key(current) === key(item) &&
                  current.inputKey === item.inputKey &&
                  current.requestId === item.requestId,
              ),
            ),
          );
          if (!group.length) continue;
          const response = z.object({ applied: z.array(z.string()) }).parse(
            await send({
              accountId,
              requestId: group[0]!.requestId!,
              items: group.map((item) => ({
                courseSourceId: item.courseSourceId,
                sourceId: item.sourceId,
                target: item.target,
                classification: item.result!,
              })),
            }),
          );
          completed += response.applied.length;
          await changeState((state) => {
            for (const item of group) {
              state.cache = state.cache.filter(
                (cached) => cached.key !== key(item),
              );
              state.cache.push({
                key: key(item),
                inputKey: item.inputKey,
                at: Date.now(),
              });
            }
            state.cache = state.cache.slice(-MAX_CACHE);
            state.queue = state.queue.filter(
              (current) =>
                !group.some(
                  (item) =>
                    key(current) === key(item) &&
                    current.inputKey === item.inputKey &&
                    current.requestId === item.requestId,
                ),
            );
          });
        } catch {
          const active = await localAISettings();
          if (!active.enabled || active.modelId !== settings.modelId) break;
          failed = true;
          await changeState((state) => {
            for (const item of group) {
              const current = state.queue.find(
                (pending) =>
                  key(pending) === key(item) &&
                  pending.inputKey === item.inputKey,
              );
              if (current) {
                current.attempts++;
                current.retryAt =
                  Date.now() +
                  Math.min(60, 5 * 2 ** Math.min(current.attempts - 1, 4)) *
                    60000;
              }
            }
          });
          await importerStorage.set({
            localAIStatus:
              'Lokale Zuordnung wartet auf Modell, WebGPU oder Verbindung. Die Synchronisation bleibt gespeichert. Neuer Versuch in einigen Minuten.',
          });
          break;
        }
      }
      if (!failed && completed)
        await importerStorage.set({
          localAIStatus:
            completed +
            ' Einträge lokal zugeordnet und gespeichert. Unveränderte Einträge werden wiederverwendet.',
        });
    } finally {
      await closeLocalAI();
    }
  })().finally(() => {
    draining = null;
  });
  return draining;
}
