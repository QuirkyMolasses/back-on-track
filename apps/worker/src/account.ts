// Deleting one's own account. Every table refers to the sign-in account with
// "on delete cascade" (checked by tests/account-deletion.test.ts), so removing
// it removes everything the account stored, connections and devices included.
import { z } from 'zod';
import { forgetAccess } from './approvals';
import { ApiError, type Admin } from './env';

export async function deleteAccount(
  db: Admin,
  account: { userId: string; email: string | null },
  body: unknown,
) {
  // Typed by the user, so neither a stray click nor a replayed request that
  // only carries the sign-in can do this.
  const { email } = z.object({ email: z.string() }).strict().parse(body);
  if (
    !account.email ||
    email.trim().toLowerCase() !== account.email.toLowerCase()
  )
    throw new ApiError(400, 'The email address does not match this account.');
  const { error } = await db.auth.admin.deleteUser(account.userId);
  if (error) throw new Error(error.message);
  forgetAccess(account.userId);
}
