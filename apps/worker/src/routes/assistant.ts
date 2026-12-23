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
  agentMessages,
  agentReply,
  answerAssistant,
  assistantProvider,
  agentModelChoices,
  assistantAgentProvider,
  runAssistantAgent,
  speakAssistant,
  transcribeAssistant,
} from '../assistant';
import {
  EXTERNAL_REQUEST_LIMIT,
  externalRequestSchema,
  teamStepSchema,
} from '../../../../packages/domain/src/external-agent';
import { isLocalModel } from '../../../../packages/domain/src/model-access';
import { runTeamStep, teamStatus } from '../teams/external';
import { declaredLocal, internalAccess } from '../teams/local';
import { externalStatus, runExternalStep } from '../external';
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

/** Names the model that answered, for the log of a run. */
function withModel(reply: Response, model: string) {
  reply.headers.set('X-Agent-Model', model);
  return reply;
}

/**
 * The model names the settings need (the agent's choices). Never the key,
 * the service address, or the speech models.
 */
const describe: Assistant = ({ env }) => {
  const agentProvider = assistantAgentProvider(env);
  const agent = agentProvider.model;
  const provider = assistantProvider(env);
  return Response.json({
    available: true,
    model: agent,
    models: {
      agent,
      // The internal team accepts only these.
      agentChoices: agentModelChoices(env).filter((id) =>
        isLocalModel(id, declaredLocal(env)),
      ),
      chat: provider.model,
      course: provider.courseModel,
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
  '/api/teams/internal': {
    '*': owned(null, async ({ env, request }) => {
      const { local } = internalAccess(env);
      const body = agentRequestSchema.parse(
        await jsonBody(request, AGENT_REQUEST_LIMIT),
      );
      const { upstream, model } = await local.open(
        agentMessages(body),
        request.signal,
        body.model,
      );
      return withModel(await agentReply(upstream, body), model);
    }),
  },
  '/api/teams/external': {
    '*': owned(
      async ({ env }) =>
        Response.json(await teamStatus(env), {
          headers: { 'Cache-Control': 'no-store' },
        }),
      async ({ env, request }) =>
        runTeamStep(
          env,
          teamStepSchema.parse(await jsonBody(request, EXTERNAL_REQUEST_LIMIT)),
          request.signal,
        ),
    ),
  },
  '/api/assistant/external': {
    '*': owned(
      async ({ env }) =>
        Response.json(await externalStatus(env), {
          headers: { 'Cache-Control': 'no-store' },
        }),
      async ({ env, request }) =>
        runExternalStep(
          env,
          externalRequestSchema.parse(
            await jsonBody(request, EXTERNAL_REQUEST_LIMIT),
          ),
          request.signal,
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
