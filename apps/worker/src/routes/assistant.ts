// The assistant's connections to mail and Canva, for the configured owner account. Questions to AI
// services never come here: the devices send them (apps/web/src/ai-services.ts).
import { canva } from '../canva';
import { relayMail } from '../mail-relay';
import { ApiError } from '../env';
import { jsonBody, webOnly, type RouteContext, type Routes } from '../http';

export const assistantRoutes: Routes<RouteContext> = {
  '/api/assistant/mail': {
    GET: webOnly(({ env, userId, request, url, ctx }) => {
      if (env.ASSISTANT_USER_ID?.trim() !== userId)
        throw new ApiError(403, 'This account has no mailbox access.');
      return relayMail(request, url, (work) => ctx.waitUntil(work));
    }),
  },
  '/api/canva': {
    POST: webOnly(async ({ env, userId, request }) => {
      if (env.ASSISTANT_USER_ID?.trim() !== userId)
        throw new ApiError(403, 'This account has no access to Canva.');
      return Response.json(
        await canva(
          env.CANVA_CLIENT_SECRET?.trim(),
          env.APP_ORIGIN,
          await jsonBody(request, 1_000_000),
        ),
      );
    }),
  },
};
