import { PGlite } from '@electric-sql/pglite';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fixtureCourse } from './helpers';
import { emptyWorkspace, workspaceSchema } from '../packages/domain/src/index';
const db = new PGlite();
const alice = crypto.randomUUID(),
  bob = crypto.randomUUID();
const course = fixtureCourse();
const initial = { ...emptyWorkspace(), courses: [course] };
let revision = 1;
async function asUser(id: string) {
  await db.exec(
    `reset role;set role authenticated;select set_config('request.jwt.claim.sub','${id}',false);`,
  );
}
beforeAll(async () => {
  await db.exec(
    `create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;create schema auth;create table auth.users(id uuid primary key);grant usage on schema public,auth to authenticated,anon,service_role;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;insert into auth.users values('${alice}'),('${bob}');`,
  );
  await db.exec(
    await readFile('supabase/migrations/202610270001_workspace.sql', 'utf8'),
  );
  await asUser(alice);
  await db.query('select public.save_workspace($1::jsonb,0)', [
    JSON.stringify(initial),
  ]);
  await db.exec('reset role;');
  for (const file of [
    '202610280001_integration_notifications.sql',
    '202610280002_notifications.sql',
    '202610290001_automatic_workspace.sql',
    '202610290002_material_sources.sql',
    '202610310001_file_monitoring.sql',
    '202610310002_file_monitoring_details.sql',
  ])
    await db.exec(await readFile('supabase/migrations/' + file, 'utf8'));
}, 30000);
afterAll(() => db.close());
describe('additive production migrations', () => {
  it('allows server functions to read only the explicitly scoped user workspace', async () => {
    await db.exec('reset role;set role service_role;');
    const read = await db.query<{ data: { workspace: unknown } }>(
      'select public.read_sync_workspace($1) data',
      [alice],
    );
    expect(workspaceSchema.parse(read.rows[0]!.data.workspace)).toEqual(
      initial,
    );
  });
  it('preserves existing course IDs, weights and progress across upgrade', async () => {
    await asUser(alice);
    const r = await db.query<{ data: { workspace: unknown } }>(
      'select public.load_workspace() data',
    );
    expect(workspaceSchema.parse(r.rows[0]!.data.workspace)).toEqual(initial);
  });
  it('uses reversible archives instead of destroying omitted records', async () => {
    await asUser(alice);
    await db.query('select public.save_workspace($1::jsonb,$2)', [
      JSON.stringify({ ...initial, courses: [] }),
      revision++,
    ]);
    const rows = await db.query<{ archived_at: string }>(
      'select archived_at from public.courses where id=$1',
      [course.id],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.archived_at).not.toBeNull();
    const loaded = await db.query<{
      data: { workspace: { courses: unknown[] } };
    }>('select public.load_workspace() data');
    expect(loaded.rows[0]!.data.workspace.courses).toHaveLength(0);
    await db.query('select public.save_workspace($1::jsonb,$2)', [
      JSON.stringify(initial),
      revision++,
    ]);
  });
  it('allows restoring archived records without changing task IDs', async () => {
    await asUser(alice);
    const item = await db.query<{ id: string; archived_at: unknown }>(
      'select id,archived_at from public.learning_items where course_id=$1',
      [course.id],
    );
    expect(item.rows[0]).toMatchObject({
      id: course.items[0]!.id,
      archived_at: null,
    });
  });
  it('keeps new server-only mutations inaccessible to authenticated and anonymous clients', async () => {
    await asUser(alice);
    await expect(
      db.query('select public.read_sync_workspace($1)', [bob]),
    ).rejects.toThrow('permission denied');
    await expect(
      db.query('insert into public.ilias_integrations(user_id) values($1)', [
        alice,
      ]),
    ).rejects.toThrow('permission denied');
    await expect(
      db.query('select * from public.extension_connections'),
    ).rejects.toThrow('permission denied');
    await expect(
      db.query('select * from public.ilias_feed_sources'),
    ).rejects.toThrow('permission denied');
  });
  it('isolates subscriptions, documents and history between accounts', async () => {
    await db.exec('reset role;');
    await db.query(
      'insert into public.push_subscriptions(user_id,endpoint_hash,subscription,label) values($1,$2,$3,$4)',
      [alice, 'endpoint-a', '{}', 'Phone'],
    );
    await asUser(bob);
    for (const table of [
      'push_subscriptions',
      'notification_events',
      'notification_deliveries',
      'ilias_documents',
      'ilias_courses',
      'ilias_integrations',
    ])
      expect(
        (await db.query(`select * from public.${table}`)).rows,
      ).toHaveLength(0);
    await asUser(alice);
    expect(
      (await db.query('select * from public.push_subscriptions')).rows,
    ).toHaveLength(1);
  });
  it('enqueues one delivery per active device and event, without sending old events to new devices', async () => {
    await db.exec('reset role;');
    await db.query(
      'insert into public.push_subscriptions(user_id,endpoint_hash,subscription,label) values($1,$2,$3,$4)',
      [alice, 'endpoint-b', '{}', 'Other phone'],
    );
    const event = crypto.randomUUID();
    await db.query(
      `insert into public.notification_events(id,user_id,event_key,title,category,url,deliver_push) values($1,$2,'new-doc','Übung','Übung','https://ilias.studium.kit.edu/goto.php/file/1',true)`,
      [event, alice],
    );
    expect(
      (
        await db.query(
          'select * from public.notification_deliveries where event_id=$1',
          [event],
        )
      ).rows,
    ).toHaveLength(2);
    await db.query(
      `insert into public.notification_events(user_id,event_key,title,category,url,deliver_push) values($1,'new-doc','Duplikat','Übung','https://ilias.studium.kit.edu/goto.php/file/1',true) on conflict(user_id,event_key) do nothing`,
      [alice],
    );
    expect(
      (await db.query('select * from public.notification_deliveries')).rows,
    ).toHaveLength(2);
    await db.query(
      'insert into public.push_subscriptions(user_id,endpoint_hash,subscription,label) values($1,$2,$3,$4)',
      [alice, 'endpoint-c', '{}', 'New phone'],
    );
    expect(
      (await db.query('select * from public.notification_deliveries')).rows,
    ).toHaveLength(2);
  });
  it('claims outbox jobs with leases, increments attempts and does not double-claim', async () => {
    await db.exec('reset role;set role service_role;');
    const first = await db.query('select * from public.claim_push_jobs(20)');
    expect(first.rows).toHaveLength(2);
    const second = await db.query('select * from public.claim_push_jobs(20)');
    expect(second.rows).toHaveLength(0);
  });
  it('preserves integration metadata during ordinary workspace saves', async () => {
    await db.exec('reset role;');
    await db.query(
      `insert into public.ilias_courses(user_id,source_id,title,url,course_id,selected) values($1,'kit:crs:100','Analysis','https://ilias.studium.kit.edu/goto.php/crs/100',$2,true)`,
      [alice, course.id],
    );
    await db.query(
      `insert into public.ilias_documents(user_id,course_source_id,source_id,course_id,data) values($1,'kit:crs:100','kit:file:1',$2,'{}')`,
      [alice, course.id],
    );
    await asUser(alice);
    await db.query('select public.save_workspace($1::jsonb,$2)', [
      JSON.stringify(initial),
      revision++,
    ]);
    expect(
      (await db.query('select course_id from public.ilias_documents')).rows[0],
    ).toEqual({ course_id: course.id });
  });
  it('rejects cross-account delivery foreign keys', async () => {
    await db.exec('reset role;');
    const event = (
      await db.query<{ id: string }>(
        'select id from public.notification_events limit 1',
      )
    ).rows[0]!.id;
    const device = (
      await db.query<{ id: string }>(
        "select id from public.push_subscriptions where endpoint_hash='endpoint-c'",
      )
    ).rows[0]!.id;
    await expect(
      db.query(
        'insert into public.notification_deliveries(user_id,event_id,device_id) values($1,$2,$3)',
        [bob, event, device],
      ),
    ).rejects.toThrow(/foreign key/);
  });
  it('commits documents, baselines and deduplicated notification deliveries atomically', async () => {
    await db.exec('reset role;set role service_role;');
    const now = new Date().toISOString(),
      eventId = crypto.randomUUID();
    const doc = {
      id: 'kit:file:2',
      title: 'Übung 2',
      url: 'https://ilias.studium.kit.edu/goto.php/file/2',
      objectType: 'file',
      objectId: null,
      documentId: null,
      folderPath: [],
      format: 'pdf',
      description: '',
      uploadedOn: null,
      modifiedOn: null,
      detectedAt: now,
      courseSourceId: 'kit:crs:100',
      courseId: course.id,
      taskId: course.items[0]!.id,
      category: 'Übung',
      relevant: true,
      confidence: 1,
      needsReview: false,
      firstSeenAt: now,
      lastSeenAt: now,
      missing: false,
      overrides: {},
    };
    const events = [
      {
        id: eventId,
        key: 'kit:crs:100/kit:file:2',
        courseId: course.id,
        courseSourceId: 'kit:crs:100',
        documentSourceId: doc.id,
        title: doc.title,
        category: doc.category,
        url: doc.url,
        createdAt: now,
        deliverPush: true,
        desktop: true,
        previews: false,
      },
    ];
    const baseline = [
      { courseSourceId: 'kit:crs:100', sourceKey: 'browser', at: now },
    ];
    const save = () =>
      db.query(
        'select public.commit_ilias_sync($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb)',
        [
          alice,
          revision++,
          JSON.stringify(initial),
          JSON.stringify([doc]),
          JSON.stringify(events),
          JSON.stringify(baseline),
        ],
      );
    await save();
    await save();
    await db.exec('reset role;');
    expect(
      (
        await db.query('select * from public.notification_events where id=$1', [
          eventId,
        ])
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await db.query(
          'select * from public.notification_deliveries where event_id=$1',
          [eventId],
        )
      ).rows,
    ).toHaveLength(3);
    expect(
      (
        await db.query(
          "select * from public.ilias_baselines where user_id=$1 and source_key='browser'",
          [alice],
        )
      ).rows,
    ).toHaveLength(1);
  });
});
