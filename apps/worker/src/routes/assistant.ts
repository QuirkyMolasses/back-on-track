// The assistant's mail connection, for the configured owner account. Questions to AI
// services never come here: the devices send them (apps/web/src/ai-services.ts).
import { relayMail } from '../mail-relay';
import { ApiError } from '../env';
import { webOnly, type RouteContext, type Routes } from '../http';

export const assistantRoutes: Routes<RouteContext> = {
  '/api/assistant/mail': {
    GET: webOnly(({ env, userId, request, url, ctx }) => {
      if (env.ASSISTANT_USER_ID?.trim() !== userId)
        throw new ApiError(403, 'This account has no mailbox access.');
      return relayMail(request, url, (work) => ctx.waitUntil(work));
    }),
  },
};
