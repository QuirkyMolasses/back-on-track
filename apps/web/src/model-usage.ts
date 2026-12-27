// Counts what this browser uses of KIT's models, and knows what the account's
// other devices used. Kept here at once and in the encrypted vault soon after.
import { z } from 'zod';
import {
  countAnswer,
  correctSpent,
  modelUsageSchema,
  sumUsage,
  type ModelUsage,
} from '../../../packages/domain/src/model-usage';
import type { PrivateVaultController } from './private-vault-controller';
import { followVault } from './vault-changes';

const PATH = '/api/assistant/usage';
/** A long research answers often; the vault need not hear of each. */
const SAVE_AFTER = 60_000;
const keyOf = (account: string) => `back-on-track:usage:${account}`;
const listeners = new Set<() => void>();
export const onUsage = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const changed = () => listeners.forEach((listener) => listener());

let vault: PrivateVaultController | null = null;
let stored: { account: string; entries: ModelUsage[] } | null = null;
/** Without storage, this tab counts for itself. */
const fallback = new Map<string, ModelUsage>();
let timer: ReturnType<typeof setTimeout> | undefined;

function own(account: string): ModelUsage | null {
  try {
    const parsed = modelUsageSchema.safeParse(
      JSON.parse(localStorage.getItem(keyOf(account)) ?? 'null'),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Below.
  }
  return fallback.get(account) ?? null;
}
const entries = (account: string) => {
  const mine = own(account);
  return [
    ...(stored?.account === account ? stored.entries : []).filter(
      ({ id }) => id !== mine?.id,
    ),
    ...(mine ? [mine] : []),
  ];
};
export const usageNow = (account: string) =>
  sumUsage(entries(account), new Date());

async function save() {
  clearTimeout(timer);
  timer = undefined;
  const mine = vault && own(vault.account);
  // What cannot be saved now is still here and saved with the next answer.
  if (vault && mine) await vault.api(PATH, 'PUT', [mine]).catch(() => {});
}

export function countUsage(
  account: string,
  used: { tokens: number; cost: number },
) {
  const next = countAnswer(own(account), used, new Date(), () =>
    crypto.randomUUID(),
  );
  fallback.set(account, next);
  try {
    localStorage.setItem(keyOf(account), JSON.stringify(next));
  } catch {
    // Private mode: counted in this tab.
  }
  timer ??= setTimeout(() => void save(), SAVE_AFTER);
  changed();
}

/** Takes over what the user read on KIT's own page. */
export async function setSpent(account: string, spent: number) {
  if (!vault || vault.account !== account) return;
  const entry = correctSpent(entries(account), spent, new Date(), () =>
    crypto.randomUUID(),
  );
  await vault.api(PATH, 'PUT', [entry]);
  stored = {
    account,
    entries: [...(stored?.entries ?? []), entry],
  };
  changed();
}

/** Follows the other devices as long as the account is open. */
export function followUsage(controller: PrivateVaultController) {
  vault = controller;
  const { stop } = followVault(controller, PATH, (raw, from) => {
    const list = z.object({ usage: z.array(modelUsageSchema) }).safeParse(raw);
    if (!list.success) return;
    stored = { account: controller.account, entries: list.data.usage };
    // An answer that was counted just before the browser was closed.
    const mine = own(controller.account);
    if (
      from === 'server' &&
      mine &&
      list.data.usage.find(({ id }) => id === mine.id)?.updatedAt !==
        mine.updatedAt
    )
      timer ??= setTimeout(() => void save(), 5_000);
    changed();
  });
  return () => {
    stop();
    if (timer) void save();
    if (vault === controller) vault = null;
  };
}
