// The free model or a paid one of another company, as the user picked it for
// this chat, within the limits they set. Only cut off chats get the choice.
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import {
  COURSE_PREPROMPT,
  DEFAULT_EXTERNAL_SETTINGS,
  EXTERNAL_PREPROMPT,
  externalMemorySchema,
  externalSettingsSchema,
  type ExternalMemory,
  type ExternalSettings,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import { effortSchema } from '../../../packages/domain/src/paid-models';
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import { externalStatus } from './assistant-api';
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
  /**
   * The running or last question of each place: what it cost, and whether the
   * free model had to take over from the picked one.
   */
  runs: Record<string, { cost: number; left: boolean }>;
};
let shown: Shown = { status: null, runs: {} };
let account = '';
const listeners = new Set<() => void>();
const show = (change: Partial<Shown>) => {
  shown = { ...shown, ...change };
  if (shown.status) shown.status = { ...shown.status, ...usageNow(account) };
  listeners.forEach((listener) => listener());
};
onUsage(() => show({}));
export const usePaidModels = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );

type Pick = 'model' | 'effort';
const pickKey = (what: Pick, owner: string, scope: AgentScope) =>
  `back-on-track:${what}:${owner}:${scope}`;
/**
 * What was picked for this place in this browser. No model is the free one, no
 * effort what the model does by itself.
 */
function picked(what: Pick, owner: string, scope: AgentScope) {
  try {
    return localStorage.getItem(pickKey(what, owner, scope));
  } catch {
    return null;
  }
}
export function pick(
  what: Pick,
  owner: string,
  scope: AgentScope,
  value: string,
) {
  try {
    if (value) localStorage.setItem(pickKey(what, owner, scope), value);
    else localStorage.removeItem(pickKey(what, owner, scope));
  } catch {
    // Without storage nothing can be picked.
  }
  show({ runs: { ...shown.runs, [scope]: { cost: 0, left: false } } });
}
export const usePicked = (what: Pick, owner: string, scope: AgentScope) => {
  usePaidModels();
  return picked(what, owner, scope);
};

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
      status: await externalStatus(owner, new AbortController().signal),
    });
  } catch {
    // The last known credit stays; the next refresh tries again.
    askedAt = 0;
  }
}

export type Usage = { input: number; output: number; cost: number | null };

/** What a step costs at most: about three characters are one token. */
const highest = (
  price: { input: number; output: number },
  characters: number,
  tokens: number,
) =>
  // Storing the input for the next request costs a quarter more at KIT.
  ((characters / 3) * price.input * 1.25 + tokens * price.output) / 1_000_000;

export async function modelChoice(
  vault: PrivateVaultController,
  scope: AgentScope,
) {
  const [{ settings }] = await Promise.all([
    externalOwn(vault),
    refreshCredit(vault.account, 60_000),
  ]);
  let model = picked('model', vault.account, scope);
  const effort = effortSchema.safeParse(picked('effort', vault.account, scope));
  let spent = 0;
  const report = (left: boolean) =>
    show({ runs: { ...shown.runs, [scope]: { cost: spent, left } } });
  let left = false;
  report(left);
  const price = () => shown.status?.models.find(({ id }) => id === model);
  /** The free model does the rest of this question. */
  const leave = () => {
    model = null;
    report((left = true));
  };
  return {
    instructions:
      scope === 'external'
        ? (settings.preprompt ?? EXTERNAL_PREPROMPT)
        : COURSE_PREPROMPT,
    /** Also for the free model when it takes over. */
    effort: effort.data,
    /** The picked model; the free one if a request could cost more than is left. */
    model(characters: number, tokens: number) {
      if (!model) return undefined;
      const known = price();
      const remaining = shown.status?.credit?.remaining ?? Infinity;
      if (
        !known ||
        highest(known, characters, tokens) >
          Math.min(settings.maxCost - spent, remaining)
      )
        leave();
      return model ?? undefined;
    },
    /** What an answer cost: KIT says it, else it is estimated. */
    charge(usage: Usage | null, characters: number, answered: number) {
      const known = price();
      if (!known) return 0;
      const cost =
        usage?.cost ??
        ((usage?.input ?? characters / 3) * known.input +
          (usage?.output ?? answered / 3) * known.output) /
          1_000_000;
      spent += cost;
      report(left);
      return cost;
    },
    /** A paid model that fails is left; true if one was at work. */
    failed() {
      if (!model) return false;
      leave();
      return true;
    },
  };
}
export type ModelChoice = Awaited<ReturnType<typeof modelChoice>>;
