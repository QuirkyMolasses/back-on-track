import { z } from 'zod';

/** Error text the Worker returns for accounts that are not approved yet. */
export const APPROVAL_REQUIRED =
  'Your account is waiting for approval by the administrator.';

export const accountAccessSchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected']),
  admin: z.boolean(),
  approvalsEnabled: z.boolean(),
});
export type AccountAccess = z.infer<typeof accountAccessSchema>;

export const accountApprovalSchema = z.object({
  user_id: z.string().uuid(),
  email: z.string(),
  status: z.enum(['pending', 'approved', 'rejected']),
  requested_at: z.string(),
  decided_at: z.string().nullable(),
});
export type AccountApproval = z.infer<typeof accountApprovalSchema>;
