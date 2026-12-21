// Plaintext personal content. Only reachable for accounts without
// client-side encryption; the gate in index.ts refuses the rest.
import { z } from 'zod';
import { ensure, result } from '../env';
import { changeFitness, readFitness } from '../fitness';
import { changeHabits, habitsSnapshot } from '../habits';
import {
  jsonBody,
  uuid,
  webOnly,
  type VaultContext,
  type Routes,
} from '../http';
import { integrationStatus } from '../integration-status';
import { pomodoroSnapshot, saveIntervals, savePomodoro } from '../pomodoro';
import { statisticsPage } from '../statistics';
import { reclassifyDocuments, settingsFor } from '../sync';
import { changeWorkspace, workspaceSnapshot } from '../workspace';

const noStore = { headers: { 'Cache-Control': 'no-store' } };

export const contentRoutes: Routes<VaultContext> = {
  '/api/fitness': {
    GET: webOnly(async ({ db, userId, url }) =>
      Response.json(
        await readFitness(
          db,
          userId,
          url.searchParams.get('timeZone') ?? 'Europe/Berlin',
        ),
      ),
    ),
    POST: webOnly(async ({ db, userId, request }) =>
      Response.json(await changeFitness(db, userId, await jsonBody(request))),
    ),
  },
  '/api/habits': {
    GET: webOnly(async ({ db, userId }) =>
      Response.json(await habitsSnapshot(db, userId)),
    ),
    POST: webOnly(async ({ db, userId, request }) =>
      Response.json(await changeHabits(db, userId, await jsonBody(request))),
    ),
  },
  '/api/pomodoro': {
    GET: webOnly(async ({ db, userId }) =>
      Response.json(await pomodoroSnapshot(db, userId)),
    ),
    POST: webOnly(async ({ db, userId, request }) =>
      Response.json(await savePomodoro(db, userId, await jsonBody(request))),
    ),
  },
  '/api/pomodoro/intervals': {
    POST: webOnly(async ({ db, userId, request }) =>
      Response.json(await saveIntervals(db, userId, await jsonBody(request))),
    ),
  },
  '/api/pomodoro/alert': {
    // One device claims each phase alert so it rings only once.
    POST: webOnly(async ({ db, userId, request }) => {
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
    }),
  },
  '/api/statistics': {
    GET: webOnly(async ({ db, userId, url }) =>
      Response.json(
        await statisticsPage(db, userId, url.searchParams.get('before')),
      ),
    ),
  },
  '/api/workspace': {
    GET: webOnly(async ({ db, userId, env }) => {
      const { row } = await settingsFor(db, userId);
      // One-time upgrade of documents classified by older rules.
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
          integration: await integrationStatus(db, userId, env),
        },
        noStore,
      );
    }),
  },
  '/api/workspace/changes': {
    POST: webOnly(async ({ db, userId, env, request }) =>
      Response.json(
        {
          ...(await changeWorkspace(db, userId, await jsonBody(request))),
          integration: await integrationStatus(db, userId, env),
        },
        noStore,
      ),
    ),
  },
};
