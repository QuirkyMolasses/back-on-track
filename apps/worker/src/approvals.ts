// Admin approval for account access. The admin (ADMIN_EMAIL, a Worker secret)
// is always allowed; every other account needs an approved row before any
// other API works. Without ADMIN_EMAIL the gate is off (local/test setups).
import { z } from 'zod';
import { ApiError, ensure, type Admin, type Env } from './env';

export type AccessStatus = 'pending' | 'approved' | 'rejected';
export type Access = { status: AccessStatus; admin: boolean };

export { APPROVAL_REQUIRED } from '../../../packages/domain/src/account-access';

const adminEmail = (env: Env) => env.ADMIN_EMAIL?.trim().toLowerCase() || null;
export const approvalsEnabled = (env: Env) => adminEmail(env) !== null;

// Approved accounts are rechecked at most every 30 seconds per Worker isolate,
// so a rejection takes effect within that time.
const approvedUntil = new Map<string, number>();

/** The account is gone; nothing remembered may let it in. */
export const forgetAccess = (userId: string) => {
  approvedUntil.delete(userId);
};

export async function accountAccess(
  db: Admin,
  env: Env,
  userId: string,
  email: string | null,
): Promise<Access> {
  const admin = adminEmail(env);
  if (!admin) return { status: 'approved', admin: false };
  const isAdmin = email?.toLowerCase() === admin;
  // Recently confirmed approvals skip the database; the administrator is
  // re-identified by the verified email on every request regardless.
  if ((approvedUntil.get(userId) ?? 0) > Date.now())
    return { status: 'approved', admin: isAdmin };
  const found = await db
    .from('account_approvals')
    .select('status')
    .eq('user_id', userId)
    .maybeSingle();
  ensure(found);
  let status = (found.data?.status as AccessStatus | undefined) ?? null;
  if (isAdmin && status !== 'approved') {
    ensure(
      await db.from('account_approvals').upsert(
        {
          user_id: userId,
          email: email ?? '',
          status: 'approved',
          decided_at: new Date().toISOString(),
          decided_by: userId,
        },
        { onConflict: 'user_id' },
      ),
    );
    status = 'approved';
  } else if (!status) {
    // First sign-in: record the request for the admin to review. An
    // extension token cannot reach this point without a website sign-in.
    if (email)
      ensure(
        await db
          .from('account_approvals')
          .upsert(
            { user_id: userId, email, status: 'pending' },
            { onConflict: 'user_id', ignoreDuplicates: true },
          ),
      );
    status = 'pending';
  }
  if (status === 'approved') approvedUntil.set(userId, Date.now() + 30_000);
  else approvedUntil.delete(userId);
  return { status, admin: isAdmin };
}

export async function listAccounts(db: Admin) {
  const rows = await db
    .from('account_approvals')
    .select('user_id,email,status,requested_at,decided_at')
    .order('requested_at', { ascending: false });
  ensure(rows);
  return { accounts: rows.data ?? [] };
}

export async function decideAccount(db: Admin, adminId: string, body: unknown) {
  const { userId, status } = z
    .object({
      userId: z.string().uuid(),
      status: z.enum(['approved', 'rejected']),
    })
    .strict()
    .parse(body);
  if (userId === adminId)
    throw new ApiError(400, 'The administrator account cannot be changed.');
  const updated = await db
    .from('account_approvals')
    .update({
      status,
      decided_at: new Date().toISOString(),
      decided_by: adminId,
    })
    .eq('user_id', userId)
    .select('user_id,email,status,requested_at,decided_at')
    .maybeSingle();
  ensure(updated);
  if (!updated.data) throw new ApiError(404, 'Account request not found.');
  approvedUntil.delete(userId);
  return updated.data;
}
