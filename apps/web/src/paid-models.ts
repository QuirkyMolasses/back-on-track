// The choice between the free model and paid ones of other companies, with
// the limits the user set. Only chats without anything private get one.
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import {
  DEFAULT_EXTERNAL_SETTINGS,
  externalMemorySchema,
  externalSettingsSchema,
  type ExternalMemory,
  type ExternalSettings,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import type { ModelsContext } from '../../../packages/domain/src/paid-models';
import { externalStatus } from './assistant-api';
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
  /** The paid model at work now. */
  model: string | null;
  /** What the running or last question cost. */
  cost: number;
};
let shown: Shown = { status: null, model: null, cost: 0 };
const listeners = new Set<() => void>();
const show = (change: Partial<Shown>) => {
  shown = { ...shown, ...change };
  listeners.forEach((listener) => listener());
};
export const usePaidModels = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );

let askedAt = 0;
/** Credit and models; asked again only after `age` milliseconds. */
export async function refreshCredit(account: string, age = 0) {
  if (Date.now() - askedAt < age) return;
  askedAt = Date.now();
  try {
    show({
      status: await externalStatus(account, new AbortController().signal),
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

export async function modelChoice(vault: PrivateVaultController) {
  const [{ settings }] = await Promise.all([
    externalOwn(vault),
    refreshCredit(vault.account, 60_000),
  ]);
  let allowed = settings.paidModels;
  let model: string | null = null;
  let spent = 0;
  show({ model: null, cost: 0 });
  const remaining = () => shown.status?.credit?.remaining ?? null;
  const available = () =>
    allowed && spent < settings.maxCost && remaining() !== 0
      ? (shown.status?.models ?? [])
      : [];
  const switchTo = (id: string | null) => {
    model = id;
    show({ model: id });
  };
  return {
    settings,
    context: (): ModelsContext | undefined =>
      available().length
        ? {
            current: model ?? 'local',
            available: available().map(({ id, input, output }) => ({
              ...{ id, input, output },
            })),
            spent: Number(spent.toFixed(4)),
            limit: settings.maxCost,
            remaining: remaining(),
          }
        : undefined,
    /** true if another model works from now on. */
    pick(id: string) {
      const before = model;
      if (id === 'local' || id === shown.status?.local) switchTo(null);
      else if (available().some((other) => other.id === id)) switchTo(id);
      return model !== before;
    },
    /** The model for a request; back to the free one if it could cost more than is left. */
    model(characters: number, tokens: number) {
      const price = available().find(({ id }) => id === model);
      if (
        !price ||
        spent + highest(price, characters, tokens) >
          Math.min(settings.maxCost, spent + (remaining() ?? Infinity))
      )
        switchTo(null);
      return model ?? undefined;
    },
    charge(usage: Usage | null, characters: number, answered: number) {
      const price = shown.status?.models.find(({ id }) => id === model);
      if (!model || !price) return;
      // The service names the cost only for some models.
      const cost =
        usage?.cost ??
        ((usage?.input ?? characters / 3) * price.input +
          (usage?.output ?? answered / 3) * price.output) /
          1_000_000;
      spent += cost;
      const { status } = shown;
      const credit = status?.credit;
      show({
        cost: spent,
        // The service books costs with a delay.
        ...(status &&
          credit && {
            status: {
              ...status,
              credit: {
                ...credit,
                spent: credit.spent + cost,
                remaining:
                  credit.remaining === null
                    ? null
                    : Math.max(0, credit.remaining - cost),
              },
            },
          }),
      });
    },
    /** A paid model that fails is left; true if one was at work. */
    failed(error: unknown) {
      if (!model) return false;
      if (error instanceof Error && /credit/i.test(error.message)) {
        allowed = false;
        askedAt = 0;
        void refreshCredit(vault.account);
      }
      switchTo(null);
      return true;
    },
    end() {
      show({ model: null });
      if (spent > 0)
        setTimeout(() => void refreshCredit(vault.account), 60_000);
    },
  };
}
export type ModelChoice = Awaited<ReturnType<typeof modelChoice>>;
