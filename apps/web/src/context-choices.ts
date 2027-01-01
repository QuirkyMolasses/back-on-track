// Which variant the user put to use, and where (packages/domain/src/decision.ts).
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import {
  contextChoiceSchema,
  plansFor,
  type ContextChoice,
  type Plans,
} from '../../../packages/domain/src/decision';
import type { Variant } from '../../../packages/domain/src/experiment';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const PATH = '/api/assistant/context-choices';
export const choiceList = vaultList(
  ...([PATH, 'choices', contextChoiceSchema, () => null] as const),
);
/** How requests are put together here; "Current" unless the user chose. */
export const chosenPlans = async (
  vault: PrivateVaultController | null,
  scope: AgentScope,
): Promise<Plans> =>
  plansFor(vault ? await choiceList.read(vault).catch(() => []) : [], scope);

const forget = async (
  vault: PrivateVaultController,
  choices: ContextChoice[],
) => {
  for (const { id } of choices) await vault.api(PATH, 'DELETE', { id });
};
export async function putToUse(
  vault: PrivateVaultController,
  { id: variant, name, plan }: Omit<Variant, 'updatedAt'>,
  where: ContextChoice['id'],
) {
  const before = await choiceList.read(vault);
  await choiceList.save(vault, [
    {
      ...{ id: where, variant: { id: variant, name, plan } },
      changedAt: new Date().toISOString(),
    },
  ]);
  // "Everything" takes the place of all others, "only subagents" of it.
  await forget(
    vault,
    before.filter(({ id }) =>
      where === 'all' ? id !== 'all' : where === 'subagents' && id === 'all',
    ),
  );
}
export const backToCurrent = async (vault: PrivateVaultController) =>
  forget(vault, await choiceList.read(vault));
