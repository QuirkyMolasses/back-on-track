import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import worker from '../../apps/worker/src/index';
import type { Env } from '../../apps/worker/src/env';
export const fixtureAccount = '00000000-0000-4000-8000-000000000001';
export const secondFixtureAccount = '00000000-0000-4000-8000-000000000002';
export function fixtureIdentity(authorization: string | undefined) {
  const token = authorization?.replace(/^Bearer /, '');
  if (token === 'fixture-user') return fixtureAccount;
  if (token === 'fixture-user-b') return secondFixtureAccount;
  if (!token?.endsWith('.fixture')) return null;
  try {
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1]!, 'base64url').toString(),
    ) as { sub: string; exp: number };
    return [fixtureAccount, secondFixtureAccount].includes(claims.sub) &&
      claims.exp > Date.now() / 1000
      ? claims.sub
      : null;
  } catch {
    return null;
  }
}
const identifier = (value: string) => {
  if (!/^[a-z_][a-z_0-9]*$/i.test(value))
    throw new Error('Invalid SQL identifier');
  return `"${value}"`;
};

// A real Postgres database behind the production Worker and Supabase client.
// Only the external authentication provider and PostgREST transport are fixtures.
export async function startWorkspaceBackend(options?: {
  requireEncryption?: boolean;
  /** Enables account approval with this administrator email. */
  adminEmail?: string;
}) {
  const db = new PGlite();
  await db.exec(
    `create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key);grant usage on schema public,auth to authenticated,anon,service_role;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;insert into auth.users values('${fixtureAccount}'),('${secondFixtureAccount}');`,
  );
  for (const name of [
    '202610270001_workspace.sql',
    '202610280001_integration_notifications.sql',
    '202610280002_notifications.sql',
    '202610290001_automatic_workspace.sql',
    '202610290002_material_sources.sql',
    '202610310001_file_monitoring.sql',
    '202610310002_file_monitoring_details.sql',
    '202610310003_external_inventory_notifications.sql',
    '202611010001_material_planning.sql',
    '202611160001_pace_history.sql',
    '202611220001_pomodoro.sql',
    '202611220002_habits.sql',
    '202611220003_habit_exam_freeze.sql',
    '202611230001_productivity_ects.sql',
    '202611250001_replay_history.sql',
    '202611260001_fitness.sql',
    '202611270001_private_vault.sql',
    '202612030001_course_notes.sql',
    '202612100001_study_effort.sql',
    '202612120001_projects.sql',
    '202612120002_processes.sql',
    '202612200001_private_vault_write_timeout.sql',
    '202612200002_private_vault_chunks.sql',
    '202612200003_account_approvals.sql',
    '202612210001_approved_accounts_only.sql',
    '202612220001_pomodoro_lengths.sql',
    '202612220002_daily_reminders.sql',
    '202612250001_study_signals.sql',
  ])
    await db.exec(await readFile(`supabase/migrations/${name}`, 'utf8'));
  const pending = new Set<Promise<unknown>>();
  const errors: string[] = [];
  const context = {
    waitUntil: (p: Promise<unknown>) => {
      pending.add(p);
      void p.finally(() => pending.delete(p));
    },
  };
  let origin = '';
  const env: Env = {
    ...(options?.requireEncryption && { ASSISTANT_USER_ID: fixtureAccount }),
    ...(options?.adminEmail && { ADMIN_EMAIL: options.adminEmail }),
    ASSETS: { fetch: async () => new Response('fixture') },
    APP_ORIGIN: 'http://localhost:5173',
    SUPABASE_URL: '',
    SUPABASE_ANON_KEY: 'fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service',
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const text = Buffer.concat(chunks).toString();
      const url = new URL(req.url!, origin);
      let response: Response;
      if (url.pathname === '/__supabase/auth/v1/user') {
        const account = fixtureIdentity(req.headers.authorization);
        response = account
          ? Response.json({
              id: account,
              email:
                account === fixtureAccount
                  ? 'fixture@example.com'
                  : 'second@example.com',
              app_metadata: { provider: 'email' },
              user_metadata: {},
            })
          : Response.json(
              { message: 'Unknown test identity' },
              { status: 401 },
            );
      } else if (
        req.method === 'DELETE' &&
        url.pathname.startsWith('/__supabase/auth/v1/admin/users/')
      ) {
        await db.query('delete from auth.users where id=$1', [
          url.pathname.split('/').at(-1),
        ]);
        response = Response.json({});
      } else if (url.pathname.startsWith('/__supabase/rest/v1/')) {
        const target = url.pathname.slice('/__supabase/rest/v1/'.length);
        const body: Record<string, unknown> = text ? JSON.parse(text) : {};
        let rows: Record<string, unknown>[];
        if (target.startsWith('rpc/')) {
          const args = Object.entries(body);
          const result = await db.query<{ data: unknown }>(
            `select public.${identifier(target.slice(4))}(${args.map(([k], i) => `${identifier(k)} => $${i + 1}`).join(',')}) as data`,
            args.map(([, v]) =>
              typeof v === 'object' && v !== null ? JSON.stringify(v) : v,
            ),
          );
          response = Response.json(result.rows[0]!.data);
        } else {
          const params: unknown[] = [];
          const filters: string[] = [];
          for (const [key, value] of url.searchParams) {
            if (['select', 'order', 'limit', 'on_conflict'].includes(key))
              continue;
            const dot = value.indexOf('.');
            const op = value.slice(0, dot);
            const val = value.slice(dot + 1);
            if (op === 'eq') {
              params.push(
                val === 'true' ? true : val === 'false' ? false : val,
              );
              filters.push(`${identifier(key)}=$${params.length}`);
            } else if (op === 'is' && val === 'null')
              filters.push(`${identifier(key)} is null`);
            else if (op === 'in' && val.startsWith('(') && val.endsWith(')')) {
              const slots = val
                .slice(1, -1)
                .split(',')
                .filter(Boolean)
                .map((value) => {
                  params.push(value);
                  return '$' + params.length;
                });
              filters.push(
                slots.length
                  ? `${identifier(key)} in (${slots.join(',')})`
                  : 'false',
              );
            } else throw new Error(`Unsupported fixture filter ${value}`);
          }
          const where = filters.length ? ` where ${filters.join(' and ')}` : '';
          if (req.method === 'GET' || req.method === 'HEAD') {
            const columns = url.searchParams.get('select') ?? '*';
            const select =
              columns === '*'
                ? '*'
                : columns.split(',').map(identifier).join(',');
            let order = '';
            const sort = url.searchParams.get('order');
            if (sort)
              order =
                ' order by ' +
                sort
                  .split(',')
                  .map((v) => {
                    const [col, direction] = v.split('.');
                    return `${identifier(col!)} ${direction === 'desc' ? 'desc' : 'asc'}`;
                  })
                  .join(',');
            const limit = Number(url.searchParams.get('limit') ?? 10000);
            rows = (
              await db.query<Record<string, unknown>>(
                `select ${select} from public.${identifier(target)}${where}${order} limit ${limit}`,
                params,
              )
            ).rows;
          } else if (req.method === 'PATCH') {
            const entries = Object.entries(body);
            const sets = entries.map(([key, val]) => {
              params.push(
                typeof val === 'object' && val !== null
                  ? JSON.stringify(val)
                  : val,
              );
              return `${identifier(key)}=$${params.length}`;
            });
            rows = (
              await db.query<Record<string, unknown>>(
                `update public.${identifier(target)} set ${sets.join(',')}${where} returning *`,
                params,
              )
            ).rows;
          } else if (req.method === 'POST') {
            const entries = Object.entries(body);
            const conflict = url.searchParams.get('on_conflict');
            const prefer = req.headers.prefer ?? '';
            const ignore = prefer.includes('resolution=ignore-duplicates');
            const upsert = conflict || prefer.includes('resolution=');
            const clause = upsert
              ? ` on conflict ${conflict ? `(${conflict.split(',').map(identifier).join(',')})` : ''} ${ignore ? 'do nothing' : `do update set ${entries.map(([k]) => `${identifier(k)}=excluded.${identifier(k)}`).join(',')}`}`
              : '';
            rows = (
              await db.query<Record<string, unknown>>(
                `insert into public.${identifier(target)} (${entries.map(([k]) => identifier(k)).join(',')}) values (${entries.map((_, i) => `$${i + 1}`).join(',')})${clause} returning *`,
                entries.map(([, v]) =>
                  typeof v === 'object' && v !== null ? JSON.stringify(v) : v,
                ),
              )
            ).rows;
          } else if (req.method === 'DELETE')
            rows = (
              await db.query<Record<string, unknown>>(
                `delete from public.${identifier(target)}${where} returning *`,
                params,
              )
            ).rows;
          else throw new Error('Unsupported fixture method');
          response =
            req.method === 'HEAD'
              ? new Response(null, {
                  headers: {
                    'Content-Range': `0-${Math.max(0, rows.length - 1)}/${rows.length}`,
                  },
                })
              : Response.json(
                  req.headers.accept?.includes(
                    'application/vnd.pgrst.object+json',
                  )
                    ? (rows[0] ?? null)
                    : rows,
                );
        }
      } else
        response = await worker.fetch(
          new Request(`${env.APP_ORIGIN}${url.pathname}${url.search}`, {
            method: req.method,
            headers: req.headers as HeadersInit,
            body: ['GET', 'HEAD'].includes(req.method!) ? undefined : text,
          }),
          env,
          context,
        );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      errors.push(String(error));
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: String(error), error: String(error) }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('fixture address missing');
  origin = `http://127.0.0.1:${address.port}`;
  env.SUPABASE_URL = `${origin}/__supabase`;
  return {
    db,
    origin,
    account: fixtureAccount,
    errors,
    async close() {
      await Promise.allSettled(pending);
      const closed = new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      // Keep-alive connections from the still-open page would delay close().
      server.closeAllConnections();
      await closed;
      await db.close();
    },
  };
}
