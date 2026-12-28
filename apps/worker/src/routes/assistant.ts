// The assistant's mailbox, for the configured owner account. Questions to AI
// services never come here: the devices send them (apps/web/src/ai-services.ts).
import { mailRequestSchema } from '../../../../packages/domain/src/mail';
import { handleMail } from '../mail';
import { ApiError } from '../env';
import {
  jsonBody,
  webOnly,
  type Handler,
  type RouteContext,
  type Routes,
} from '../http';

type Assistant = Handler<RouteContext>;

/** Owner check, then the method check, then the handler. */
function owned(get: Assistant | null, post: Assistant | null): Assistant {
  return webOnly(({ env, userId, request, ...rest }) => {
    const owner = env.ASSISTANT_USER_ID?.trim();
    if (!owner)
      throw new ApiError(503, 'Assistant access has not been configured.');
    if (userId !== owner)
      throw new ApiError(
        403,
        'This account does not have access to the assistant.',
      );
    const c = { env, userId, request, ...rest };
    if (get && request.method === 'GET') return get(c);
    if (!post || request.method !== 'POST')
      throw new ApiError(405, 'Method not allowed.');
    return post(c);
  });
}

export const assistantRoutes: Routes<RouteContext> = {
  // Only what the user allowed in the app; the reply says what went wrong.
  '/api/assistant/mail': {
    '*': owned(null, async ({ request }) =>
      Response.json(
        await handleMail(
          mailRequestSchema.parse(await jsonBody(request, 1_000_000)),
        ),
        { headers: { 'Cache-Control': 'no-store' } },
      ),
    ),
  },
};
