// Reminders the assistant has set, stored in the encrypted vault.
import {
  changedReminders,
  reminderSchema,
  remindersForAgent,
  type OfferedReminder,
  type Reminder,
} from '../../../packages/domain/src/reminders';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

export const reminderList = vaultList(
  '/api/assistant/reminders',
  'reminders',
  reminderSchema,
  ({ doneAt }) => (doneAt ? { doneAt } : null),
);

/** What a chat is told; null: it cannot set any now. */
export const readReminders = (vault: PrivateVaultController, scope: string) =>
  reminderList
    .read(vault)
    .then((reminders) => remindersForAgent(reminders, scope))
    .catch(() => null);

/** Stores what the agent set, changed or took off. */
export async function recordReminders(
  vault: PrivateVaultController,
  offers: OfferedReminder[],
  from: Pick<Reminder, 'scope' | 'chatId'>,
  today: string,
) {
  if (!offers.length) return;
  await reminderList.save(
    vault,
    changedReminders(
      offers,
      await reminderList.read(vault),
      from,
      today,
      new Date().toISOString(),
    ),
  );
}
