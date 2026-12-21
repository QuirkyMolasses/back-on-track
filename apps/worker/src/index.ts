import { z } from 'zod';
import {
  AGENT_REQUEST_LIMIT,
  agentRequestSchema,
} from '../../../packages/domain/src/agent';
import {
  ASSISTANT_BODY_LIMIT,
  ASSISTANT_JSON_LIMIT,
  assistantRequestSchema,
  assistantSpeechRequestSchema,
  assistantTranscriptionRequestSchema,
} from '../../../packages/domain/src/assistant';
import {
  COURSE_REQUEST_LIMIT,
  courseLearningRequestSchema,
} from '../../../packages/domain/src/course-learning';
import {
  integrationSettingsSchema,
  integrationStatusSchema,
  integrationCourseSchema,
  pushSubscriptionSchema,
  storedDocumentSchema,
  syncBatchSchema,
  materialSourcesSchema,
  materialSourceId,
  localClassificationRequestSchema,
  fileCheckRequestSchema,
} from '../../../packages/domain/src/index';
import { base64url, digest, seal } from '../../../packages/push/src/index';
import { validFeedUrl } from '../../../packages/ilias/src/feed';
import {
  adminClient,
  ApiError,
  ensure,
  result,
  type Admin,
  type Env,
  type Context,
} from './env';
import { settingsFor, applyBatch, reclassifyDocuments } from './sync';
import { workspaceSnapshot, changeWorkspace } from './workspace';
import { statisticsPage } from './statistics';
import { pomodoroSnapshot, savePomodoro, saveIntervals } from './pomodoro';
import { habitsSnapshot, changeHabits } from './habits';
import { readFitness, changeFitness } from './fitness';
import {
  readPrivateVault,
  readPrivateVaultChunks,
  writePrivateVault,
  exportPrivateLegacy,
  activatePrivateVault,
  vaultRecord,
} from './private-vault';
import { dispatchPush } from './delivery';
import {
  accountAccess,
  approvalsEnabled,
  APPROVAL_REQUIRED,
  decideAccount,
  listAccounts,
} from './approvals';
import { pollFeeds } from './feeds';
import { privateInboxSchema } from '../../../packages/domain/src/private-vault';
import { privatePushTest } from './private-push';
import {
  answerAssistant,
  assistantProvider,
  agentModelChoices,
  assistantAgentProvider,
  runAssistantAgent,
  speakAssistant,
  transcribeAssistant,
} from './assistant';
import {
  applyFileCheck,
  fileCheckStatuses,
  fileCheckDetails,
} from './file-checks';
const uuid = z.string().uuid();
const publicCourse = integrationCourseSchema;
function pushConfigured(env: Env) {
  return Boolean(
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT,
  );
}
async function jsonBody(request: Request, maxBytes = 5_000_000) {
  if (!request.headers.get('content-type')?.includes('application/json'))
    throw new ApiError(415, 'JSON erwartet.');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes)
    throw new ApiError(413, 'Anfrage zu groß.');
  return JSON.parse(text) as unknown;
}
async function identity(request: Request, env: Env, db: Admin) {
  const token = request.headers
    .get('authorization')
    ?.match(/^Bearer (.+)$/)?.[1];
  if (!token)
    throw new ApiError(401, 'Bitte anmelden oder Erweiterung verbinden.');
  if (token.startsWith('bot_sync_')) {
    const found = await db
      .from('extension_connections')
      .select('id,user_id,extension_id,expires_at,revoked')
      .eq('token_hash', await digest(token))
      .maybeSingle();
    ensure(found);
    const connection = found.data;
    if (
      !connection ||
      connection.revoked ||
      Date.parse(connection.expires_at) < Date.now()
    )
      throw new ApiError(
        401,
        'Erweiterungsverbindung abgelaufen oder widerrufen.',
      );
    const origin = request.headers.get('origin');
    if (origin && origin !== `chrome-extension://${connection.extension_id}`)
      throw new ApiError(403, 'Erweiterungs-Origin stimmt nicht überein.');
    ensure(
      await db
        .from('extension_connections')
        .update({ last_used_at: new Date().toISOString() })
        .eq('id', connection.id),
    );
    return {
      userId: String(connection.user_id),
      extension: true,
      email: null,
    };
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== env.APP_ORIGIN)
    throw new ApiError(403, 'Website-Origin nicht zugelassen.');
  const verified = await db.auth.getUser(token);
  if (verified.error || !verified.data.user)
    throw new ApiError(401, 'Anmeldung abgelaufen.');
  return {
    userId: verified.data.user.id,
    extension: false,
    email: verified.data.user.email ?? null,
  };
}
async function status(db: Admin, userId: string, env: Env, extension = false) {
  const { row, settings } = await settingsFor(db, userId);
  const courses = z
    .array(publicCourse)
    .parse(
      result(
        await db
          .from('ilias_courses')
          .select(
            'source_id,title,url,course_id,selected,notify,available,last_seen_at,folders,material_sources',
          )
          .eq('user_id', userId)
          .order('title'),
      ),
    );
  if (extension)
    return {
      accountId: userId,
      settings,
      courses,
      last_checked_at: row.last_checked_at,
      last_success_at: row.last_success_at,
      last_error: row.last_error,
      discovery_coverage: row.discovery_coverage,
    };
  const [devices, events, feeds, connections, deliveries] = await Promise.all([
    db
      .from('push_subscriptions')
      .select('id,label,active,created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    db
      .from('notification_events')
      .select('id,title,category,url,course_id,created_at,read_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('ilias_feed_sources')
      .select(
        'id,course_source_id,enabled,last_success_at,last_checked_at,last_error',
      )
      .eq('user_id', userId),
    db
      .from('extension_connections')
      .select('id,label,extension_id,expires_at,last_used_at,revoked')
      .eq('user_id', userId),
    db
      .from('notification_deliveries')
      .select(
        'id,event_id,device_id,status,attempts,last_status,last_error,updated_at',
      )
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(100),
  ]);
  return integrationStatusSchema.parse({
    fileChecks: await fileCheckStatuses(db, userId),
    settings,
    courses,
    last_checked_at: row.last_checked_at,
    last_success_at: row.last_success_at,
    last_error: row.last_error,
    discovery_coverage: row.discovery_coverage,
    devices: result(devices),
    events: result(events),
    feeds: result(feeds),
    connections: result(connections),
    deliveries: result(deliveries),
    pushConfigured: pushConfigured(env),
    feedConfigured: Boolean(env.SOURCE_ENCRYPTION_KEY),
  });
}
async function api(
  request: Request,
  env: Env,
  ctx: Context,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === '/api/config' && request.method === 'GET')
    return Response.json({
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
      pushConfigured: pushConfigured(env),
      feedConfigured: Boolean(env.SOURCE_ENCRYPTION_KEY),
    });
  const db = adminClient(env);
  const { userId, extension, email } = await identity(request, env, db);
  // Admin approval gates every account API; /api/access reports the status.
  const access = await accountAccess(db, env, userId, email);
  if (path === '/api/access' && request.method === 'GET')
    return Response.json({
      ...access,
      approvalsEnabled: approvalsEnabled(env),
    });
  if (access.status !== 'approved') throw new ApiError(403, APPROVAL_REQUIRED);
  if (path === '/api/admin/accounts') {
    if (extension || !access.admin)
      throw new ApiError(403, 'Administrator access required.');
    if (request.method === 'GET') return Response.json(await listAccounts(db));
    if (request.method === 'POST')
      return Response.json(
        await decideAccount(db, userId, await jsonBody(request)),
      );
    throw new ApiError(405, 'Method not allowed.');
  }
  const requiresEncryption = env.ASSISTANT_USER_ID?.trim() === userId;
  const userOnly = () => {
    if (extension)
      throw new ApiError(403, 'Diese Aktion benötigt eine Website-Anmeldung.');
  };
  if (
    path === '/api/assistant' ||
    path === '/api/assistant/transcription' ||
    path === '/api/assistant/speech' ||
    path === '/api/assistant/course' ||
    path === '/api/assistant/agent'
  ) {
    userOnly();
    const owner = env.ASSISTANT_USER_ID?.trim();
    if (!owner)
      throw new ApiError(503, 'Assistant access has not been configured.');
    if (userId !== owner)
      throw new ApiError(
        403,
        'This account does not have access to the assistant.',
      );
    if (path === '/api/assistant' && request.method === 'GET') {
      // Only model names are shared; never the provider key or URL.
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
    }
    if (request.method !== 'POST')
      throw new ApiError(405, 'Method not allowed.');
    if (path === '/api/assistant/agent')
      return runAssistantAgent(
        assistantAgentProvider(env),
        agentRequestSchema.parse(await jsonBody(request, AGENT_REQUEST_LIMIT)),
        request.signal,
        agentModelChoices(env),
      );
    const provider = assistantProvider(env);
    if (path === '/api/assistant/transcription')
      return transcribeAssistant(
        provider,
        assistantTranscriptionRequestSchema.parse(
          await jsonBody(request, ASSISTANT_BODY_LIMIT),
        ),
        request.signal,
      );
    if (path === '/api/assistant/course')
      return answerAssistant(
        provider,
        courseLearningRequestSchema.parse(
          await jsonBody(request, COURSE_REQUEST_LIMIT),
        ),
        request.signal,
      );
    const body = await jsonBody(request, ASSISTANT_JSON_LIMIT);
    if (path === '/api/assistant/speech')
      return speakAssistant(
        provider,
        assistantSpeechRequestSchema.parse(body),
        request.signal,
      );
    return answerAssistant(
      provider,
      assistantRequestSchema.parse(body),
      request.signal,
    );
  }
  if (path === '/api/private-vault' && request.method === 'GET') {
    userOnly();
    const known = new URL(request.url).searchParams.get('known');
    return Response.json({
      ...(await readPrivateVault(
        db,
        userId,
        known === null
          ? undefined
          : z.coerce.number().int().min(0).parse(known),
      )),
      requiresEncryption,
    });
  }
  if (path === '/api/private-vault' && request.method === 'PUT') {
    userOnly();
    return Response.json(
      await writePrivateVault(db, userId, await jsonBody(request, 30_000_000)),
    );
  }
  if (path === '/api/private-vault/chunks' && request.method === 'POST') {
    userOnly();
    return Response.json(
      await readPrivateVaultChunks(
        db,
        userId,
        await jsonBody(request, 2_000_000),
      ),
    );
  }
  if (path === '/api/private-vault/legacy' && request.method === 'GET') {
    userOnly();
    return Response.json(await exportPrivateLegacy(db, userId));
  }
  if (path === '/api/private-vault/activate' && request.method === 'POST') {
    userOnly();
    const body = z
      .object({
        revision: z.number().int().positive(),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .parse(await jsonBody(request));
    return Response.json(
      await activatePrivateVault(db, userId, body.revision, body.fingerprint),
    );
  }
  const vault = await vaultRecord(db, userId, false);
  const encryptedAccount = vault?.active === true;
  if (path === '/api/private-mode' && request.method === 'GET')
    return Response.json({
      accountId: userId,
      active: encryptedAccount,
      requiresEncryption,
      publicKey: encryptedAccount
        ? ((vault.header as { inboxPublicKey?: unknown }).inboxPublicKey ??
          null)
        : null,
    });
  if (path === '/api/private-vault/metadata' && request.method === 'GET') {
    userOnly();
    const [connections, devices] = await Promise.all([
      db
        .from('extension_connections')
        .select('id,label,extension_id,expires_at,last_used_at,revoked')
        .eq('user_id', userId),
      db
        .from('push_subscriptions')
        .select('id,label,active,created_at')
        .eq('user_id', userId),
    ]);
    return Response.json({
      connections: result(connections),
      devices: result(devices),
      pushConfigured: pushConfigured(env),
    });
  }
  if (path === '/api/private-inbox' && request.method === 'POST') {
    if (!encryptedAccount)
      throw new ApiError(409, 'Encrypted upload storage is not active.');
    const message = privateInboxSchema.parse(
      await jsonBody(request, 30_000_000),
    );
    const saved = await db.rpc('post_private_inbox', {
      owner_id: userId,
      message_id: message.id,
      message,
    });
    if (saved.error?.message.includes('private_inbox_full'))
      throw new ApiError(
        429,
        'Encrypted uploads are waiting for the app to unlock. Existing uploads are retained.',
      );
    if (saved.error?.message.includes('private_inbox_id_reused'))
      throw new ApiError(409, 'Encrypted upload ID was already used.');
    return Response.json(result(saved));
  }
  if (path === '/api/private-inbox' && request.method === 'GET') {
    userOnly();
    return Response.json({
      messages: result(
        await db
          .from('private_vault_inbox')
          .select('id,sequence,payload')
          .eq('user_id', userId)
          .order('sequence')
          .limit(100),
      ),
    });
  }
  if (path === '/api/private-inbox' && request.method === 'DELETE') {
    userOnly();
    const body = z
      .object({ ids: z.array(uuid).max(100) })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('private_vault_inbox')
        .delete()
        .eq('user_id', userId)
        .in('id', body.ids),
    );
    return Response.json({ ok: true });
  }
  const infrastructure =
    path === '/api/devices' || path === '/api/integration/connections';
  if (
    encryptedAccount &&
    path === '/api/private-vault/push-test' &&
    request.method === 'POST'
  ) {
    userOnly();
    z.object({})
      .strict()
      .parse(await jsonBody(request));
    return Response.json(await privatePushTest(db, userId, env));
  }
  if ((encryptedAccount || requiresEncryption) && !infrastructure)
    throw new ApiError(
      423,
      'This account uses client-side encryption. Unlock it in the updated Back on Track app. Plaintext content writes are refused.',
    );
  if (path === '/api/fitness' && request.method === 'GET') {
    userOnly();
    return Response.json(
      await readFitness(
        db,
        userId,
        new URL(request.url).searchParams.get('timeZone') ?? 'Europe/Berlin',
      ),
    );
  }
  if (path === '/api/fitness' && request.method === 'POST') {
    userOnly();
    return Response.json(
      await changeFitness(db, userId, await jsonBody(request)),
    );
  }
  if (path === '/api/habits' && request.method === 'GET') {
    userOnly();
    return Response.json(await habitsSnapshot(db, userId));
  }
  if (path === '/api/habits' && request.method === 'POST') {
    userOnly();
    return Response.json(
      await changeHabits(db, userId, await jsonBody(request)),
    );
  }
  if (path === '/api/pomodoro' && request.method === 'GET') {
    userOnly();
    return Response.json(await pomodoroSnapshot(db, userId));
  }
  if (path === '/api/pomodoro' && request.method === 'POST') {
    userOnly();
    return Response.json(
      await savePomodoro(db, userId, await jsonBody(request)),
    );
  }
  if (path === '/api/pomodoro/intervals' && request.method === 'POST') {
    userOnly();
    return Response.json(
      await saveIntervals(db, userId, await jsonBody(request)),
    );
  }
  if (path === '/api/pomodoro/alert' && request.method === 'POST') {
    userOnly();
    const body = z
      .object({ deviceId: uuid, phaseId: uuid })
      .strict()
      .parse(await jsonBody(request));
    return Response.json({
      claimed: result(
        await db.rpc('claim_pomodoro_alert', {
          owner_id: userId,
          device_id: body.deviceId,
          phase_id: body.phaseId,
        }),
      ),
    });
  }
  if (path === '/api/statistics' && request.method === 'GET') {
    userOnly();
    return Response.json(
      await statisticsPage(
        db,
        userId,
        new URL(request.url).searchParams.get('before'),
      ),
    );
  }
  if (
    path === '/api/integration/file-checks/details' &&
    request.method === 'GET'
  ) {
    userOnly();
    const courseId = z
      .string()
      .regex(/^kit:crs:\d+$/)
      .parse(new URL(request.url).searchParams.get('courseSourceId'));
    return Response.json(await fileCheckDetails(db, userId, courseId));
  }
  if (path === '/api/integration/file-checks' && request.method === 'GET')
    return Response.json({ courses: await fileCheckStatuses(db, userId) });
  if (path === '/api/integration/file-checks' && request.method === 'POST') {
    const applied = await applyFileCheck(
      db,
      userId,
      fileCheckRequestSchema.parse(await jsonBody(request, 10_000_000)),
    );
    ctx.waitUntil(dispatchPush(env));
    return Response.json(applied);
  }
  if (path === '/api/workspace' && request.method === 'GET') {
    userOnly();
    const { row } = await settingsFor(db, userId);
    if (row.workspace_sync_version < 2) {
      await reclassifyDocuments(db, userId);
      ensure(
        await db
          .from('ilias_integrations')
          .update({ workspace_sync_version: 2 })
          .eq('user_id', userId),
      );
    }
    return Response.json(
      {
        ...(await workspaceSnapshot(db, userId)),
        integration: await status(db, userId, env),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (path === '/api/workspace/changes' && request.method === 'POST') {
    userOnly();
    return Response.json(
      {
        ...(await changeWorkspace(db, userId, await jsonBody(request))),
        integration: await status(db, userId, env),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (path === '/api/integration' && request.method === 'GET')
    return Response.json(await status(db, userId, env, extension));
  if (path === '/api/integration/settings' && request.method === 'PUT') {
    userOnly();
    const settings = integrationSettingsSchema.parse(await jsonBody(request));
    await settingsFor(db, userId);
    ensure(
      await db
        .from('ilias_integrations')
        .update({ ...settings, updated_at: new Date().toISOString() })
        .eq('user_id', userId),
    );
    await reclassifyDocuments(db, userId);
    return Response.json({ ok: true });
  }
  if (
    path === '/api/integration/material-sources' &&
    request.method === 'PUT'
  ) {
    userOnly();
    const data = z
      .object({
        sourceId: z.string().regex(/^kit:crs:\d+$/),
        materialSources: materialSourcesSchema,
      })
      .strict()
      .parse(await jsonBody(request));
    for (const role of [
      'lectures',
      'exercises',
      'worksheets',
      'tutorials',
      'tutorialSheets',
    ] as const) {
      const choice = data.materialSources[role];
      if (!choice) continue;
      const id = choice.url && materialSourceId(choice.url);
      if (id?.startsWith('kit:crs:') && id !== data.sourceId)
        throw new ApiError(
          400,
          'Bitte einen Materialordner dieses Kurses wählen.',
        );
    }
    const { lectures, exercises } = data.materialSources;
    if (lectures.url && lectures.url === exercises.url)
      throw new ApiError(
        400,
        'Bitte unterschiedliche Ordner für Vorlesungen und Übungen wählen.',
      );
    await reclassifyDocuments(db, userId, data);
    return Response.json({ ok: true });
  }
  if (path === '/api/integration/discovery' && request.method === 'POST') {
    const data = z
      .object({
        coverage: z.enum(['memberships', 'visible-only']),
        scope: z.literal('favorites').optional(),
        complete: z.boolean(),
        sourceFound: z.boolean().optional(),
        accountId: uuid.optional(),
        emptyConfirmed: z.boolean().optional(),
        courses: z
          .array(
            z
              .object({
                id: z.string().regex(/^kit:crs:\d+$/),
                title: z.string().trim().min(1).max(300),
                url: z
                  .string()
                  .url()
                  .refine((v) =>
                    /^https:\/\/ilias\.studium\.kit\.edu\/goto\.php\/crs\/\d+$/.test(
                      v,
                    ),
                  ),
              })
              .strict(),
          )
          .max(500),
      })
      .strict()
      .parse(await jsonBody(request));
    if (data.accountId && data.accountId !== userId)
      throw new ApiError(403, 'Verbindung gehört zu einem anderen Konto.');
    await settingsFor(db, userId);
    if (data.scope !== 'favorites')
      throw new ApiError(400, 'Bitte die aktuelle Erweiterung verwenden.');
    const confirmed =
      (data.sourceFound ?? data.courses.length > 0) &&
      (data.courses.length > 0 || data.emptyConfirmed === true);
    if (!confirmed)
      throw new ApiError(
        400,
        'Favoriten konnten nicht sicher gelesen werden. Vorhandene Kurse bleiben erhalten.',
      );
    const revision = result(
      await db.rpc('reconcile_favourites', {
        owner_id: userId,
        inventory: data.courses,
        complete: data.complete,
        confirmed,
      }),
    );
    return Response.json({ ok: true, revision });
  }
  if (path === '/api/integration/courses' && request.method === 'PUT') {
    const data = z
      .object({
        sourceId: z.string().regex(/^kit:crs:\d+$/),
        selected: z.boolean(),
        notify: z.boolean(),
        courseId: uuid.nullable(),
      })
      .strict()
      .parse(await jsonBody(request));
    if (data.courseId) {
      const owned = await db
        .from('courses')
        .select('id')
        .eq('id', data.courseId)
        .eq('user_id', userId)
        .is('archived_at', null)
        .maybeSingle();
      ensure(owned);
      if (!owned.data) throw new ApiError(403, 'Unbekannter Zielkurs.');
    }
    ensure(
      await db
        .from('ilias_courses')
        .update({
          selected: data.selected,
          notify: data.notify,
          course_id: data.courseId,
        })
        .eq('user_id', userId)
        .eq('source_id', data.sourceId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/integration/report' && request.method === 'POST') {
    const data = z
      .object({ error: z.string().max(2000) })
      .strict()
      .parse(await jsonBody(request));
    await settingsFor(db, userId);
    ensure(
      await db
        .from('ilias_integrations')
        .update({
          last_checked_at: new Date().toISOString(),
          last_error: data.error,
        })
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (
    path === '/api/integration/local-classification' &&
    request.method === 'POST'
  ) {
    const data = localClassificationRequestSchema.parse(
      await jsonBody(request),
    );
    if (data.accountId !== userId)
      throw new ApiError(403, 'Verbindung gehört zu einem anderen Konto.');
    const applied = await applyBatch(
      db,
      userId,
      {
        version: 2,
        sourceKey: 'local-ai',
        checkedAt: new Date().toISOString(),
        courses: [],
      },
      undefined,
      data.requestId,
      undefined,
      data.items,
    );
    return Response.json({
      revision: applied.revision,
      applied: applied.localAiApplied ?? [],
    });
  }
  if (path === '/api/integration/sync' && request.method === 'POST') {
    const raw = z
      .object({ requestId: uuid.optional(), accountId: uuid.optional() })
      .passthrough()
      .parse(await jsonBody(request));
    const { requestId, accountId, ...payload } = raw;
    if (accountId && accountId !== userId)
      throw new ApiError(
        403,
        'Die Erweiterung ist mit einem anderen Konto verbunden. Bitte neu verbinden.',
      );
    const batch = syncBatchSchema.parse(payload);
    if (batch.sourceKey !== 'browser')
      throw new ApiError(400, 'Nur Browser-Synchronisation ist hier erlaubt.');
    batch.checkedAt = new Date().toISOString();
    for (const course of batch.courses)
      for (const doc of course.documents) doc.detectedAt = batch.checkedAt;
    const applied = await applyBatch(db, userId, batch, undefined, requestId);
    ctx.waitUntil(dispatchPush(env));
    return Response.json(applied);
  }
  if (path === '/api/integration/connections' && request.method === 'POST') {
    userOnly();
    const data = z
      .object({
        extensionId: z.string().regex(/^[a-p]{32}$/),
        label: z.string().trim().min(1).max(100),
      })
      .strict()
      .parse(await jsonBody(request));
    const count = await db
      .from('extension_connections')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('revoked', false);
    ensure(count);
    if ((count.count ?? 0) >= 10)
      throw new ApiError(
        409,
        'Maximal zehn Verbindungen. Alte Verbindung zuerst widerrufen.',
      );
    const token = `bot_sync_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
    const createdConnection = z.object({ id: uuid }).parse(
      result(
        await db
          .from('extension_connections')
          .insert({
            user_id: userId,
            extension_id: data.extensionId,
            label: encryptedAccount ? 'Encrypted connection' : data.label,
            token_hash: await digest(token),
          })
          .select('id')
          .single(),
      ),
    );
    return Response.json(
      { token, id: createdConnection.id },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (path === '/api/integration/connections' && request.method === 'DELETE') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('extension_connections')
        .update({ revoked: true })
        .eq('user_id', userId)
        .eq('id', data.id),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/documents' && request.method === 'GET') {
    userOnly();
    return Response.json(
      z
        .array(z.object({ data: storedDocumentSchema }))
        .parse(
          result(
            await db
              .from('ilias_documents')
              .select('data')
              .eq('user_id', userId),
          ),
        )
        .map((v) => v.data),
    );
  }
  if (path === '/api/documents' && request.method === 'PATCH') {
    userOnly();
    const data = z
      .object({
        courseSourceId: z.string(),
        sourceId: z.string(),
        overrides: storedDocumentSchema.shape.overrides,
      })
      .strict()
      .parse(await jsonBody(request));
    const course = z
      .object({ title: z.string(), url: z.string(), selected: z.boolean() })
      .parse(
        result(
          await db
            .from('ilias_courses')
            .select('title,url,selected')
            .eq('user_id', userId)
            .eq('source_id', data.courseSourceId)
            .single(),
        ),
      );
    const now = new Date().toISOString();
    const batch = syncBatchSchema.parse({
      version: 2,
      sourceKey: 'browser',
      checkedAt: now,
      courses: [
        {
          id: data.courseSourceId,
          title: course.title,
          url: course.url,
          complete: false,
          documents: [],
          warnings: [],
        },
      ],
    });
    await applyBatch(db, userId, batch, data);
    return Response.json({ ok: true });
  }
  if (path === '/api/devices' && request.method === 'POST') {
    userOnly();
    if (!pushConfigured(env))
      throw new ApiError(503, 'VAPID-Schlüssel noch nicht konfiguriert.');
    const data = z
      .object({
        label: z.string().trim().min(1).max(100),
        subscription: pushSubscriptionSchema,
      })
      .strict()
      .parse(await jsonBody(request));
    const hash = await digest(data.subscription.endpoint);
    const old = await db
      .from('push_subscriptions')
      .select('id,user_id,active')
      .eq('endpoint_hash', hash)
      .maybeSingle();
    ensure(old);
    if (old.data && old.data.user_id !== userId)
      throw new ApiError(
        409,
        'Dieses Browser-Gerät ist noch mit einem anderen Konto verbunden. Dort zuerst entfernen.',
      );
    if (old.data && !old.data.active)
      throw new ApiError(410, 'Push-Abonnement abgelaufen. Neu verbinden.');
    const count = await db
      .from('push_subscriptions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    ensure(count);
    if (!old.data && (count.count ?? 0) >= 10)
      throw new ApiError(409, 'Maximal zehn Push-Geräte.');
    const device = z.object({ id: uuid }).parse(
      result(
        await db
          .from('push_subscriptions')
          .upsert(
            {
              ...old.data,
              user_id: userId,
              endpoint_hash: hash,
              subscription: data.subscription,
              label: encryptedAccount ? 'Encrypted device' : data.label,
              active: true,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'endpoint_hash' },
          )
          .select('id')
          .single(),
      ),
    );
    return Response.json({ id: device.id });
  }
  if (path === '/api/devices' && request.method === 'DELETE') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('push_subscriptions')
        .delete()
        .eq('id', data.id)
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/notifications/read' && request.method === 'POST') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('notification_events')
        .update({ read_at: new Date().toISOString() })
        .eq('id', data.id)
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/notifications/test' && request.method === 'POST') {
    userOnly();
    if (!pushConfigured(env))
      throw new ApiError(503, 'Push-Backend nicht konfiguriert.');
    const { settings } = await settingsFor(db, userId);
    if (!settings.notifications.enabled || !settings.notifications.push)
      throw new ApiError(409, 'Push-Benachrichtigungen zuerst aktivieren.');
    const recent = await db
      .from('notification_events')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('category', 'Test')
      .gte('created_at', new Date(Date.now() - 60000).toISOString());
    ensure(recent);
    if (recent.count)
      throw new ApiError(429, 'Test erst nach einer Minute wiederholen.');
    ensure(
      await db.from('notification_events').insert({
        user_id: userId,
        event_key: `test:${crypto.randomUUID()}`,
        title: 'Testbenachrichtigung',
        category: 'Test',
        url: 'https://ilias.studium.kit.edu/',
        deliver_push: true,
        previews: false,
      }),
    );
    ctx.waitUntil(dispatchPush(env));
    return Response.json({ ok: true });
  }
  if (path === '/api/feeds' && request.method === 'POST') {
    userOnly();
    if (!env.SOURCE_ENCRYPTION_KEY)
      throw new ApiError(503, 'Feed-Verschlüsselung noch nicht konfiguriert.');
    const data = z
      .object({
        courseSourceId: z.string(),
        url: z.string().max(3000).refine(validFeedUrl),
        consent: z.literal(true),
      })
      .strict()
      .parse(await jsonBody(request));
    const course = await db
      .from('ilias_courses')
      .select('source_id')
      .eq('user_id', userId)
      .eq('source_id', data.courseSourceId)
      .eq('selected', true)
      .maybeSingle();
    ensure(course);
    if (!course.data) throw new ApiError(400, 'Kurs zuerst auswählen.');
    ensure(
      await db.from('ilias_feed_sources').upsert(
        {
          user_id: userId,
          course_source_id: data.courseSourceId,
          url_ciphertext: await seal(data.url, env.SOURCE_ENCRYPTION_KEY),
          enabled: true,
          next_check_at: new Date().toISOString(),
          lease_until: null,
        },
        { onConflict: 'user_id,course_source_id' },
      ),
    );
    ctx.waitUntil(pollFeeds(env).then(() => dispatchPush(env)));
    return Response.json({ ok: true });
  }
  if (path === '/api/feeds' && request.method === 'DELETE') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('ilias_feed_sources')
        .delete()
        .eq('id', data.id)
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  throw new ApiError(404, 'API-Endpunkt nicht gefunden.');
}
export default {
  async fetch(request: Request, env: Env, ctx: Context) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = request.headers.get('origin');
    const allowed =
      !origin ||
      origin === env.APP_ORIGIN ||
      /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (url.protocol === 'https:')
      headers.set('Strict-Transport-Security', 'max-age=31536000');
    else if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return Response.json(
        { error: 'Account access requires an encrypted HTTPS connection.' },
        { status: 426, headers },
      );
    if (allowed && origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      headers.set(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      );
      return new Response(null, { status: allowed ? 204 : 403, headers });
    }
    let response: Response;
    try {
      if (!allowed) throw new ApiError(403, 'Origin nicht zugelassen.');
      response = await api(request, env, ctx);
    } catch (e) {
      const status =
        e instanceof ApiError
          ? e.status
          : e instanceof z.ZodError || e instanceof SyntaxError
            ? 400
            : 500;
      // Operator diagnostics: method, path and error text only (no bodies).
      if (status >= 500)
        console.error(
          `${request.method} ${new URL(request.url).pathname} -> ${status}:`,
          e instanceof Error ? `${e.name}: ${e.message}` : e,
        );
      response = Response.json(
        {
          error:
            e instanceof ApiError
              ? e.message
              : status === 400
                ? 'Ungültige Anfrage.'
                : 'Backend-Fehler. Migrationen und Server-Konfiguration prüfen.',
        },
        { status },
      );
    }
    for (const [key, value] of headers) response.headers.set(key, value);
    return response;
  },
  async scheduled(_event: unknown, env: Env, ctx: Context) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
    ctx.waitUntil(
      (async () => {
        await pollFeeds(env);
        await dispatchPush(env);
      })(),
    );
  },
};
