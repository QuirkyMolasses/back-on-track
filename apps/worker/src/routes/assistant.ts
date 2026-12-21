// The assistant: chat, course learning, the memory agent, speech and
// transcription. Only the configured owner account may use it.
import {
  AGENT_REQUEST_LIMIT,
  agentRequestSchema,
} from '../../../../packages/domain/src/agent';
import {
  ASSISTANT_BODY_LIMIT,
  ASSISTANT_JSON_LIMIT,
  assistantRequestSchema,
  assistantSpeechRequestSchema,
  assistantTranscriptionRequestSchema,
} from '../../../../packages/domain/src/assistant';
import {
  COURSE_REQUEST_LIMIT,
  courseLearningRequestSchema,
} from '../../../../packages/domain/src/course-learning';
import {
  answerAssistant,
  assistantProvider,
  agentModelChoices,
  assistantAgentProvider,
  runAssistantAgent,
  speakAssistant,
  transcribeAssistant,
} from '../assistant';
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
function owned(get: Assistant | null, post: Assistant): Assistant {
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
    if (request.method !== 'POST')
      throw new ApiError(405, 'Method not allowed.');
    return post(c);
  });
}

/** Model names and the provider host only; never the key or full URL. */
const describe: Assistant = ({ env }) => {
  const agentProvider = assistantAgentProvider(env);
  const agent = agentProvider.model;
  const provider = assistantProvider(env);
  return Response.json({
    available: true,
    model: agent,
    // The provider's host name only, so the user can see where data goes.
    host: new URL(agentProvider.url).host,
    models: {
      agent,
      agentChoices: agentModelChoices(env),
      chat: provider.model,
      course: provider.courseModel,
      transcription: provider.transcriptionModel || null,
      speech: provider.speechModel || null,
      voice: provider.speechVoice || null,
    },
  });
};

export const assistantRoutes: Routes<RouteContext> = {
  '/api/assistant': {
    '*': owned(describe, async ({ env, request }) =>
      answerAssistant(
        assistantProvider(env),
        assistantRequestSchema.parse(
          await jsonBody(request, ASSISTANT_JSON_LIMIT),
        ),
        request.signal,
      ),
    ),
  },
  '/api/assistant/agent': {
    '*': owned(null, async ({ env, request }) =>
      runAssistantAgent(
        assistantAgentProvider(env),
        agentRequestSchema.parse(await jsonBody(request, AGENT_REQUEST_LIMIT)),
        request.signal,
        agentModelChoices(env),
      ),
    ),
  },
  '/api/assistant/transcription': {
    '*': owned(null, async ({ env, request }) =>
      transcribeAssistant(
        assistantProvider(env),
        assistantTranscriptionRequestSchema.parse(
          await jsonBody(request, ASSISTANT_BODY_LIMIT),
        ),
        request.signal,
      ),
    ),
  },
  '/api/assistant/course': {
    '*': owned(null, async ({ env, request }) =>
      answerAssistant(
        assistantProvider(env),
        courseLearningRequestSchema.parse(
          await jsonBody(request, COURSE_REQUEST_LIMIT),
        ),
        request.signal,
      ),
    ),
  },
  '/api/assistant/speech': {
    '*': owned(null, async ({ env, request }) =>
      speakAssistant(
        assistantProvider(env),
        assistantSpeechRequestSchema.parse(
          await jsonBody(request, ASSISTANT_JSON_LIMIT),
        ),
        request.signal,
      ),
    ),
  },
};
