// The models of a place, the one picked there, and the one at work.
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import {
  DEFAULT_EXTERNAL_SETTINGS,
  EXTERNAL_PREPROMPT,
  externalMemorySchema,
  externalSettingsSchema,
  type ExternalMemory,
  type ExternalSettings,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import type { Usage } from '../../../packages/domain/src/measure';
import {
  plainModel,
  serviceOf,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import {
  AGENT_MODELS,
  effortsOf,
  mayUsePaid,
  offeredModels,
  type Effort,
  type ModelsContext,
} from '../../../packages/domain/src/chat-models';
import {
  ownSeesPhotos,
  isPrivatemode,
} from '../../../packages/domain/src/own-models';
import { seesPhotos } from '../../../packages/domain/src/photos';
import {
  agentScopeSchema,
  type AgentScope,
} from '../../../packages/domain/src/agent-scope';
import {
  externalModelStatus as externalStatus,
  kitModels,
  loadServices,
  onServices,
  ownService,
  servicesNow,
  switchOwn,
} from './ai-services';
import { readAgentSettings } from './assistant-store';
import {
  keepModel,
  keepMostEffort,
  isOff,
  mostEffort,
  OFF,
  pickedModel,
} from './model-pick';
import { onUsage, usageNow } from './model-usage';
import type { PrivateVaultController } from './private-vault-controller';

const PATH = '/api/external';
const storedSchema = z.object({
  memory: z.array(externalMemorySchema).catch([]),
  settings: externalSettingsSchema.nullable().catch(null),
});
export async function externalOwn(
  vault: PrivateVaultController,
): Promise<{ memory: ExternalMemory[]; settings: ExternalSettings }> {
  const { memory, settings } = storedSchema.parse(await vault.api(PATH, 'GET'));
  return { memory, settings: settings ?? DEFAULT_EXTERNAL_SETTINGS };
}
export const saveExternalSettings = (
  vault: PrivateVaultController,
  settings: ExternalSettings,
) =>
  vault.api(PATH, 'PUT', { settings: externalSettingsSchema.parse(settings) });
export const forgetExternal = (vault: PrivateVaultController, ids: string[]) =>
  vault.api(PATH, 'PUT', { forget: ids });

type Shown = {
  status: ExternalStatus | null;
  /** The model named in the assistant's settings, for places without a pick. */
  standard: string | null;
};
let shown: Shown = { status: null, standard: null };
let account = '';
const listeners = new Set<() => void>();
const show = (change: Partial<Shown>) => {
  shown = { ...shown, ...change };
  if (shown.status) shown.status = { ...shown.status, ...usageNow(account) };
  listeners.forEach((listener) => listener());
};
onUsage(() => show({}));
onServices(() => show({}));
export const useModels = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );

export function pickModel(owner: string, scope: AgentScope, id: string) {
  keepModel(owner, scope, id);
  show({});
}
export async function limitEffort(owner: string, model: string, most: string) {
  const own = serviceOf(model) === 'own';
  keepMostEffort(owner, model, own && most === OFF ? '' : most);
  show({});
  if (own) await switchOwn(plainModel(model), most !== OFF);
}
/** Shows which model answers where none was picked. */
export const showStandard = (owner: string, key: CryptoKey) =>
  readAgentSettings(owner, key)
    .then(({ model }) => show({ standard: model }))
    .catch(() => {});

let askedAt = 0;
/** Models and credit; asked again only after `age` milliseconds. */
export async function refreshCredit(owner: string, age = 0) {
  if (owner !== account) {
    account = owner;
    askedAt = 0;
    show({ status: null });
  }
  if (Date.now() - askedAt < age) return show({});
  askedAt = Date.now();
  try {
    show({
      status: await externalStatus(owner),
    });
  } catch {
    // The last known credit stays; the next refresh tries again.
    askedAt = 0;
  }
}

/** What a place offers with these keys, and the model it starts with. */
export function modelsAt(
  owner: string,
  scopes: AgentScope[],
  services = servicesNow(),
) {
  const kit = services.find((one) => one.id === 'kit');
  const own = kit ? kitModels(kit) : [];
  const offered = offeredModels(scopes[0]!, {
    kit: own,
    own: ownService(services),
    external: shown.status?.models ?? [],
  });
  const wanted =
    scopes.map((scope) => pickedModel(owner, scope)).find(Boolean) ?? null;
  // One that is not offered here any more does not count, such as a model of
  // another company in a course. Those of a service beside KIT are never
  // replaced unasked.
  const start =
    wanted &&
    (serviceOf(wanted) !== 'kit' ||
      mayUsePaid(scopes[0]!) ||
      offered.some(({ id }) => id === wanted))
      ? wanted
      : null;
  return { offered, start, own };
}

/** What a step costs at most: about three characters are one token. */
const highest = (
  price: { input: number; output: number },
  characters: number,
  tokens: number,
) =>
  // Storing the input for the next request costs a quarter more at KIT.
  ((characters / 3) * price.input * 1.25 + tokens * price.output) / 1_000_000;

/** What the user sees of the models while a question is answered. */
export type ModelWork = {
  /** At work now; empty for the service's own choice. */
  model: string;
  /** How long it thinks; missing: as it does by itself. */
  effort?: Effort;
  cost: number;
  /** The free model had to take over from a paid one. */
  left: boolean;
};

/** After this long, KIT is tried again, or the service that stood in for it. */
const STAND_IN = 10 * 60_000;

/** The models of one question or session: the one at work, and the others. */
export async function modelChoice(options: {
  account: string;
  key: CryptoKey;
  vault: PrivateVaultController | null;
  /** The place it works for, and places whose pick counts without one. */
  scopes: AgentScope[];
  onWork?: (work: ModelWork) => void;
  /** For comparing: this model answers, and the agent cannot change it. */
  pinned?: {
    model: string;
    helperModel?: string;
    effort?: Effort;
    /** Without any preprompt. */
    plain?: true;
  };
}) {
  const { vault, scopes, pinned } = options;
  const paidHere = vault && mayUsePaid(scopes[0]!);
  const [own, settings, services] = await Promise.all([
    paidHere ? externalOwn(vault).then(({ settings }) => settings) : null,
    readAgentSettings(options.account, options.key),
    loadServices().catch(() => servicesNow()),
    paidHere ? refreshCredit(options.account, 60_000) : null,
  ]);
  const place = modelsAt(options.account, scopes, services);
  if (pinned) {
    for (const id of [pinned.model, pinned.helperModel ?? pinned.model])
      if (!place.offered.some((one) => one.id === id))
        throw new Error(`“${plainModel(id)}” cannot be used here.`);
    place.start = pinned.model;
  }
  const free = [...place.own, ...(settings.model ? [settings.model] : [])];
  const standard = settings.model ?? place.own[0] ?? '';
  const allowed = place.offered;
  const paid = (id: string | null) =>
    id !== null && serviceOf(id) === 'kit' && !free.includes(id);
  /** For the user's own service they said so themselves. */
  const mine = ownService(services);
  const sees = (id: string) =>
    serviceOf(id) === 'own'
      ? !!mine && ownSeesPhotos(mine, plainModel(id))
      : seesPhotos(id);
  /** All models of this question together. */
  let spent = 0;
  /** The most that requests on their way may still cost. */
  let reserved = 0;
  /** Failed while this question was answered; not offered to it again. */
  const broken = new Set<string>();
  /** There are photos in the question: only models that read them will do. */
  let looking = false;
  /** Until then the user's own service is not asked to stand in for KIT. */
  let ownDown = 0;
  // One the user turned off is only used where they picked it themselves. Read
  // anew each time, as they may do so while it works.
  const usable = () =>
    allowed.filter(
      ({ id }) =>
        !broken.has(id) &&
        (!looking || sees(id)) &&
        (id === (place.start ?? standard) || !isOff(options.account, id)),
    );

  function agent(
    start: string | null,
    onWork?: (work: ModelWork) => void,
    think?: Effort,
    /** Where it goes on when a model it changed to fails. */
    home = start,
  ): ModelChoice {
    let now = start;
    let left = false;
    /** The level the agent took; without one the most that is allowed. */
    let wish = think;
    let held = 0;
    /** The user's own service works in place of this model of KIT. */
    let standing: { from: string | null; until: number } | null = null;
    const release = () => {
      reserved -= held;
      held = 0;
    };
    // Read anew each time: the user may change the limit while it works.
    const effort = () => {
      const model = now ?? standard;
      const most = mostEffort(options.account, model);
      if (!wish) return most;
      const levels = effortsOf(model, most);
      return levels.includes(wish) ? wish : levels.at(-1);
    };
    const report = () => {
      const level = effort();
      onWork?.({
        ...{ model: now ?? standard, cost: spent, left },
        ...(level && { effort: level }),
      });
    };
    const price = () => shown.status?.models.find(({ id }) => id === now);
    /** One without costs does the rest. */
    const leave = () => {
      now = home = paid(home) ? null : home;
      left = true;
    };
    /**
     * Another model that reads the photos. Unasked, it is never a paid one,
     * and of no other service, but from KIT to Privatemode, which learns
     * nothing: only the agent decides that.
     */
    const reader = () => {
      const model = now ?? standard;
      const at = serviceOf(model);
      const free = usable().filter(({ id }) => id !== model && !paid(id));
      return (
        free.find(({ id }) => serviceOf(id) === at) ??
        (at === 'kit' && isPrivatemode(mine)
          ? free.find(({ id }) => serviceOf(id) === 'own')
          : undefined)
      );
    };
    /**
     * KIT is paused or cannot be reached: the first model of the user's own
     * service that is switched on goes on. The other way round it never
     * happens unasked, because KIT can read what it gets.
     */
    const standIn = () => {
      if (serviceOf(now ?? standard) !== 'kit' || Date.now() < ownDown)
        return false;
      const next = usable().find(({ id }) => serviceOf(id) === 'own');
      if (!next) return false;
      standing = { from: now, until: Date.now() + STAND_IN };
      now = next.id;
      report();
      return true;
    };
    const see = () => {
      const model = now ?? standard;
      if (!looking || (sees(model) && !broken.has(model))) return;
      const next = reader();
      if (!next)
        throw new Error(
          'None of the models allowed here can read the photos. Pick another model above the chat, or send the text without them.',
        );
      now = next.id;
      wish = undefined;
    };
    return {
      /** Instead of the assistant's preprompt. */
      instructions: pinned?.plain
        ? ''
        : own
          ? (own.preprompt ?? EXTERNAL_PREPROMPT)
          : null,
      /** The model of the next request; undefined: the service's own. */
      next(characters: number, tokens: number) {
        release();
        if (standing && Date.now() >= standing.until) {
          now = standing.from;
          standing = null;
        }
        see();
        if (paid(now)) {
          const known = price();
          const most = known ? highest(known, characters, tokens) : 0;
          const remaining = shown.status?.credit?.remaining ?? Infinity;
          if (
            !known ||
            most > Math.min((own?.maxCost ?? 0) - spent, remaining) - reserved
          )
            leave();
          else reserved += held = most;
          see();
        }
        report();
        return {
          model: now ?? settings.model ?? undefined,
          effort: effort(),
          by: paid(now) ? ('company' as const) : serviceOf(now),
        };
      },
      /** What an answer cost: KIT says it, else it is estimated. */
      charge(usage: Usage | null, characters: number, answered: number) {
        release();
        const known = paid(now) ? price() : undefined;
        if (!known) return 0;
        const cost =
          usage?.cost ??
          ((usage?.input ?? characters / 3) * known.input +
            (usage?.output ?? answered / 3) * known.output) /
            1_000_000;
        spent += cost;
        report();
        return cost;
      },
      /** Leaves a model that failed; false if there is no other to go on with. */
      failed(down = false) {
        release();
        const failing = now ?? standard;
        if (standing && down) {
          // Neither of them: the work waits for KIT.
          now = standing.from;
          standing = null;
          ownDown = Date.now() + STAND_IN;
          report();
          return false;
        }
        standing = null;
        if (paid(now)) leave();
        else if (now !== home) now = home;
        // It may not read photos after all: another one can try.
        else if (looking && !down && reader()) now = failing;
        else return down && standIn();
        broken.add(failing);
        report();
        return true;
      },
      /** The agent's own wish; false if it changes nothing or is not allowed. */
      change(id: string) {
        if (id === (now ?? standard) || !usable().some((one) => one.id === id))
          return false;
        now = id;
        standing = null;
        wish = undefined;
        left = false;
        report();
        return true;
      },
      /** Takes a level, at most the highest allowed; false if nothing changes. */
      think(level: Effort) {
        const before = effort();
        wish = level;
        if (effort() === before) return false;
        report();
        return true;
      },
      look(photos: boolean) {
        looking = photos;
      },
      sees: () => sees(now ?? standard),
      now: () => now ?? standard,
      effort,
      context: (): ModelsContext | undefined =>
        allowed.length && !pinned
          ? {
              current: now ?? standard,
              ...(effort() && { effort: effort() }),
              available: usable()
                .slice(0, AGENT_MODELS)
                .map((one) => ({
                  ...one,
                  efforts: effortsOf(
                    one.id,
                    mostEffort(options.account, one.id),
                  ),
                })),
              ...(own && { left: Math.max(0, own.maxCost - spent) }),
            }
          : undefined,
      /** For a subagent: a model of its own, the same limit for the costs. */
      fork({ model, effort: level }, onWork) {
        if (pinned) model = pinned.helperModel ?? pinned.model;
        return agent(
          usable().some(({ id }) => id === model) ? model! : now,
          (work) => {
            onWork(work);
            report();
          },
          level ?? wish,
          now,
        );
      },
    };
  }
  return agent(place.start, options.onWork, pinned?.effort);
}
/** For work on a project: its own pick, else that of the general assistant. */
export const projectModels = (
  options: Omit<Parameters<typeof modelChoice>[0], 'scopes'>,
  projectId: string,
) =>
  modelChoice({
    ...options,
    scopes: [agentScopeSchema.parse(`project:${projectId}`), 'personal'],
  });
export type ModelChoice = {
  instructions: string | null;
  next: (
    characters: number,
    tokens: number,
  ) => {
    model: string | undefined;
    effort: Effort | undefined;
    by: AiService['id'] | 'company';
  };
  charge: (usage: Usage | null, characters: number, answered: number) => number;
  /** `down`: the service was not reached, whatever the model. */
  failed: (down?: boolean) => boolean;
  /** Whether the question has photos. */
  look: (photos: boolean) => void;
  /** Whether the model at work reads them. */
  sees: () => boolean;
  change: (id: string) => boolean;
  think: (level: Effort) => boolean;
  now: () => string;
  effort: () => Effort | undefined;
  context: () => ModelsContext | undefined;
  fork: (
    wanted: { model?: string; effort?: Effort },
    onWork: (work: ModelWork) => void,
  ) => ModelChoice;
};
