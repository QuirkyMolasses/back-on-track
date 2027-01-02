# Workers deployment, ILIAS sync and phone notifications

Keep **https://back-on-track-web.yavuzcagan.workers.dev** and the existing Worker `back-on-track-web`. Wrangler retains Static Assets at `./apps/web/dist`, uses its existing SPA handling, and routes `/api/*` to the backend. There is no Pages migration or `_redirects` file.

## Install and check

Requires Node 24. From the repository root:

```sh
npm ci
npm run check
npx playwright install chromium
npm run test:e2e
npm run build:worker:check
```

The last command is a local dry run, not a production deployment. Tests use fixture accounts/transports, not KIT credentials or real email delivery.

## Upgrade the existing Supabase database

```sh
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase migration list
```

If the original `202610270001_workspace.sql` was applied manually and all of its tables/functions exist, but CLI history does not list it, register that original migration as applied:

```sh
npx supabase migration repair 202610270001 --status applied
```

Only do that after confirming the original SQL was actually applied. Do not rerun the original CREATE TABLE script against existing tables. Then inspect and apply pending migrations:

```sh
npx supabase db push --linked --dry-run
npx supabase db push --linked --yes
```

The ordered SQL files in `supabase/migrations` are authoritative. Existing installations must apply only pending versions. The original migration is unchanged. RLS covers private tables, service-only helpers remain restricted, and ordinary cloud saves retain existing course rows and integration metadata.

### If the temporary login-role connection is refused

`ECONNREFUSED ... pooler.supabase.com:5432` means the connection was refused before PostgreSQL authenticated the user. The CLI's `SUPABASE_DB_PASSWORD` suggestion is a fallback hint; supplying a password alone does not repair an unreachable endpoint. The local `[db].port` setting does not configure the remote pooler.

For the existing production database, use the prepared [SQL Editor upgrade](../supabase/manual/202611010001_material_planning.sql):

1. Open the project's [Supabase SQL Editor](https://supabase.com/dashboard/project/raacdtscmewzqsalkiwb/sql/new).
2. Copy the **entire** prepared file into a new query, using the default `postgres` role, and run it.
3. Verify that the result shows `migration = 202611010001` and `migration_ready = true` before deploying the app.

The script embeds the exact tested migration, verifies the predecessor version, and applies the schema/functions and migration-history record atomically. Future CLI pushes skip this recorded version; **no separate `migration repair` command is needed**. A successful rerun verifies the schema without changing saved data. If the original migration was already fully applied manually, the script verifies its columns/functions and records it. Partial or inconsistent upgrades stop with an error instead of recording false success. Keep the original migration file for normal CLI deployments; the manual bundle is outside the automatically applied migration directory.

This dashboard route avoids a direct PostgreSQL connection from the user's computer. It does not repair the refused endpoint itself. If it reports an error, retain the full error text for diagnosis; the operation does not leave a half-applied upgrade. The CLI's migration-history behavior and timestamp comparison are documented in the [Supabase CLI reference](https://supabase.com/docs/reference/cli/supabase-db-push).

## Frontend build variables and authentication

Set these in local `.env` and Cloudflare **Settings → Build → Build variables and secrets**:

```text
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_PUBLISHABLE_KEY
BOT_APP_ORIGIN=https://back-on-track-web.yavuzcagan.workers.dev
```

Cloudflare does not receive the gitignored local `.env`. Vite embeds public variables during the build. The `ANON_KEY` variable accepts a publishable key. Server secrets must never have a `VITE_` prefix.

In Supabase Authentication → URL Configuration, use the exact production HTTPS origin as Site URL and an allowed redirect; retain `http://localhost:5173` for development. Configure email sign-in/SMTP as needed for your allowed recipients. Existing magic-link authentication remains unchanged. See [Supabase redirects](https://supabase.com/docs/guides/auth/redirect-urls) and [SMTP restrictions](https://supabase.com/docs/guides/auth/auth-smtp).

## Server keys

```sh
npm run generate:push-keys
```

A private, gitignored `.dev.vars` was already generated in this local checkout during implementation, with public Supabase settings prefilled. Keep it and fill the server-only service-role key before deployment; do not regenerate existing keys. On a fresh checkout, the command above writes `.dev.vars` with private filesystem permissions and refuses to overwrite an existing file. It does not print the generated secrets. Fill the Supabase fields and a real contact email in `VAPID_SUBJECT`.

| Runtime secret              | Value                                                 |
| --------------------------- | ----------------------------------------------------- |
| `SUPABASE_URL`              | Existing project URL                                  |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase service-role key                 |
| `VAPID_PUBLIC_KEY`          | Generated public P-256 key                            |
| `VAPID_PRIVATE_KEY`         | Generated private P-256 key                           |
| `VAPID_SUBJECT`             | A real `mailto:you@example.com` or HTTPS contact URI  |
| `SOURCE_ENCRYPTION_KEY`     | Generated 32-byte base64url key for private feed URLs |

The template also has an optional public `SUPABASE_ANON_KEY` operator field; the server uses its service client to validate user sessions and perform owner-scoped writes. `APP_ORIGIN` is already the exact production origin in Wrangler.

Upload secrets through your Cloudflare account:

```sh
npx wrangler login
npx wrangler secret bulk .dev.vars
```

Never commit `.dev.vars`. Keep the same encryption/VAPID keys between deployments. Losing the feed encryption key requires reconnecting feeds; VAPID rotation requires resubscribing devices.

## Build and redeploy the existing Worker

Encrypted vault saves rewrite the whole account ciphertext. [202612200001_private_vault_write_timeout.sql](../supabase/migrations/202612200001_private_vault_write_timeout.sql) raises the server-only `service_role` statement timeout from the inherited 8 s to 60 s and stores the incompressible vault payload without compression attempts, so multi-megabyte saves no longer fail with a statement timeout. Browser-facing roles keep their limits. The Worker also enables the `fetch_redirect_error` compatibility flag, which its `redirect: 'error'` outbound requests (for example to the assistant provider) require.

Course notes require [202612030001_course_notes.sql](../supabase/migrations/202612030001_course_notes.sql) after the content-encryption migration. Apply it before deploying the updated website and Worker. Notes save with each course, remain available in archives and encrypted accounts, and are preserved when older clients omit the field.

The Fitness dashboard requires `202611260001_fitness.sql` after the replay-history migration. Apply it before deploying the web/Worker build, or use its matching [SQL Editor upgrade](../supabase/manual/202611260001_fitness.sql). It adds a separate owner-scoped Fitness ledger and retry receipts; no new secret, cron or extension update is needed. See [Fitness](fitness.md) for the accounting rules and release verification.

Password-unlocked content encryption requires `202611270001_private_vault.sql` next. Apply its additive schema before the updated web/Worker and extension 1.11.0. Users activate/migrate their own accounts in Settings with a locally entered encryption password. Deployment alone does not encrypt existing records. Preserve vault tables and legacy-write guards on rollback. Server RSS/content push processing is unavailable after account activation; authentication and delivery routing remain server metadata. See [content encryption](private-encryption.md) for the migration transaction, local-cache and backup boundaries, and verification.

Historical productivity reconstruction requires `202611250001_replay_history.sql` after the ECTS productivity migration, or its [SQL Editor upgrade](../supabase/manual/202611250001_replay_history.sql). It adds the read-only, account-scoped page/predecessor interface. Apply it before deploying the website and Worker. The update recalculates daily output from original snapshots and includes elapsed overdue days in all pace views, including 100%-complete courses. Saved history, ledgers and study intervals are retained.

The ECTS-normalized productivity fix requires `202611230001_productivity_ects.sql` after the habit-freeze migration. Apply it before deploying, or use the tested [SQL Editor upgrade](../supabase/manual/202611230001_productivity_ects.sql). It keeps all study intervals and original raw weights, starts a distinct ECTS-equivalent series and preserves the previous timer interfaces. The website and Worker must be updated together. See [productivity recording](pomodoro.md#productivity-statistics).

The optional **Hide when behind** habit rule requires `202611220003_habit_exam_freeze.sql` after the Habits migration, or its prepared [SQL Editor upgrade](../supabase/manual/202611220003_habit_exam_freeze.sql). Apply it before deploying. It preserves automatic freeze dates and the overview's selected program in existing habit tables; versioned RPCs retain compatibility during the upgrade.

The Habits menu requires `202611220002_habits.sql` after the Pomodoro migration. Apply the pending migration or run the prepared [SQL Editor upgrade](../supabase/manual/202611220002_habits.sql) before deploying the Worker/web app. It stores habits, checkmarks and shared vacation dates without changing course or study-time records. See [Habits](habits.md) for streak and vacation rules.

The Pomodoro and productivity update requires `202611220001_pomodoro.sql` after the Statistics migration. Apply the pending migration before deploying the Worker/web app, or use its prepared [SQL Editor bundle](../supabase/manual/202611220001_pomodoro.sql). No new secret or extension upgrade is needed. See [Pomodoro](pomodoro.md) for timer ownership, offline accounting and productivity rules.

The Statistics page requires `202611160001_pace_history.sql` before deploying the Worker/web app. It records daily learning states from this upgrade onward; older import logs do not contain historical completion values. Use the linked pending migration push or the prepared [SQL Editor upgrade](../supabase/manual/202611160001_pace_history.sql). No extension upgrade is needed. See [Statistics](statistics.md) for end-of-day and comparison rules.

```sh
BOT_APP_ORIGIN=https://back-on-track-web.yavuzcagan.workers.dev npm run build
npm run build:worker:check
npx wrangler deploy
```

For Cloudflare Git builds, use build command `npm run build` and deploy command `npx wrangler deploy`. Configure the public build variables above and the separate runtime secrets. No production deployment is performed by CI tests.

Cron runs every five minutes. Each invocation claims a small push batch and at most one due feed to fit free-tier subrequest budgets. Each feed is checked at most hourly, using conditional requests and failure backoff up to 24 hours. This is a bounded personal-scale queue; large user/device/feed backlogs need monitoring and capacity tuning. The ordinary UI shows last successful checks and actionable errors.

## Pair and synchronize ILIAS

1. Load/reload `apps/extension/dist` at `chrome://extensions` in Developer mode. Use the production-origin build above; the default development build accepts only localhost.
2. Sign into the website. Open **Settings → ILIAS synchronization**, enter the extension ID shown in the extension's settings, and create a connection code. In the popup, expand **Einstellungen**, paste the code into **Verbindungscode** and click **Verbinden**. Pairing verifies the connection and account before storing it.
3. Log into KIT ILIAS and add courses to **Favoriten**. Click **Dashboard lesen & synchronisieren**. Every detected favourite is created in the overview immediately; no course selection or mapping is required. Its course root, folders, sessions, and document lists are then read through an inactive helper tab.
4. The web app saves changes automatically after one second. Incoming imports and other-device edits refresh through realtime, focus, reconnect, and a 30-second fallback. Offline edits and in-flight requests survive reloads in account-scoped IndexedDB and a synchronous journal. Same-field conflicts ask which value to keep; independent changes keep saving.
5. A complete confirmed favourites inventory archives removed courses with their progress and tasks intact. Re-adding a favourite restores its existing identities. Missing blocks, expired logins, unreadable pages, and ambiguous empty inventories never archive courses. The archive is readable in the overview.
6. The extension journals material batches before upload, retries them independently of ILIAS pauses, and validates acknowledged document counts/course IDs. Request IDs prevent duplicate commits. Closing the popup does not cancel a sync. Manual scans retain a one-minute minimum gap; HTTP 429/503 pauses preserve their server deadline.
7. For daily file checks, enable **Einstellungen → Tägliche Dateiprüfung aktivieren** once, or use **Settings → Notifications** on the website. The browser must be open and the ILIAS login valid. Successful checks suppress another daily check for 24 hours; incomplete checks remain due. **Jetzt auf neue Dateien prüfen** starts a manual inventory check. Daily checks never run AI or change learning counts; AI-assisted synchronization starts only manually.
8. Enable notifications in the website and grant the popup's optional desktop permission or register your phone. Per-course switches and category filters remain available under **Einstellungen → Benachrichtigungen**. Optional keyword rules live only in **Einstellungen**. Backup recovery is collapsed there. Legacy current-page import, JSON rule editing, feeds and queue diagnostics are absent from the normal workflow.

Version 1.4 requires `202610290001_automatic_workspace.sql` before deploying the web app/Worker and rebuilding the extension. Apply the additive migration after a private data backup; verify with `npx supabase db push --linked --dry-run`, then `npx supabase db push --linked --yes`. The migration adds snapshot/field-change RPCs, idempotency receipts, conflicts, preserved child archives, and realtime publication entries. Existing unknown study documents are reclassified on first workspace load without changing explicit exclusions, weights or progress.

Version 1.5 requires `202610290002_material_sources.sql` before deploying the Worker/web app and reloading extension 1.5.0. It adds observed folder metadata and saved lecture/exercise choices to the course catalogue. The service-only `commit_material_sync_request` RPC commits folder choices, document classification and the workspace revision atomically; acknowledged request retries cannot overwrite later choices. No cookie, session parameter or page HTML is stored. Existing manual source URLs remain supported by the reader even when the course root does not link them. Version 1.5.1 excludes solution files from material counts, planning and new notifications; the authenticated workspace load upgrades classification while preserving progress and weights. Current course pages use aggregate counts and per-element weights; the old source, folder and individual-material cards were retired on 2026-11-02. Stay on track deadlines can be entered directly in the learning plan. These current UI changes use the already migrated planning JSON column and require no additional migration or extension upgrade.

Page visits are serialized with two-second gaps and finite page/depth/runtime/size limits. Files/PDFs are not opened to discover metadata. The extension's `webRequest` permission observes response status and Retry-After only for its own helper tab on KIT ILIAS, preserving HTTP 429/503 pauses; it does not modify requests or copy cookies. Metadata extraction uses the final page address after redirects. Pagination uses observed read links; instance-specific controls still require live verification.

The popup distinguishes local scan-error delays from pauses following ILIAS HTTP 429/503. Automatic local failure delays are bounded to five minutes. Clicking sync clears local or legacy error pauses and their failure count, retaining normal request spacing. Identified ILIAS server-response pauses remain enforced and show a retry time; repeated clicks never extend it. Older builds could inflate an unlabelled deadline to 1,024 minutes. Pairing, imported data and caches are retained during recovery. **Einstellungen → Importwerkzeuge → Alte/lokale Fehlerpause zurücksetzen** remains available for explicit recovery, and cannot clear an identified ILIAS HTTP 429/503 pause.

Document metadata and weighted tasks are separate. Related numbered sheets/solutions/recordings can share one task; per-document corrections preserve category, relevance, verified dates and manual task associations. Existing progress, weights, dates and planning modes are not overwritten. Partial inventories never delete missing data. Old current-page/JSON imports remain supported; grouped sources retain document IDs to prevent duplicate tasks during reimport.

Version **1.7.0** changes enabled local AI to source discovery **before** material traversal/counting. The model selects observed links for lectures, exercises, exercise sheets, tutorials and tutorial sheets, with explicit absence versus unresolved states. It may inspect generic intermediate folders. The parser counts selected sources and excludes solutions; session attachments and alternate formats cannot inflate units. Source plans are cached by account/model/input and saved atomically in existing `material_sources.discovery` JSON. No database migration, provider key or new browser permission is needed. Deploy the web/Worker update, reload the production-origin extension and refresh the app. The existing model selection and local-AI opt-in remain saved. Manual fields support all five types. Unsupported relevant external links, including GitHub, remain unresolved; this release does not add external-site readers.

Extension **1.8.0** adds destination verification at every hop. A selected link is a candidate until the model confirms the opened page contains learning entries or an explicit empty material list. Landing pages trigger further observed-link navigation; cycles, dead ends and existing traversal limits remain bounded and do not prove absence. Source-plan cache keys include discovery/destination stage and requested material kinds; older plans are invalidated and rejected/cyclic decisions are evicted. Reload the extension and synchronize; the selected model and opt-in remain saved. The existing API payload and database schema are unchanged.

Extension **1.9.0** requires the additive `202610310001_file_monitoring.sql` migration before deployment. Run `npx supabase db push --linked --dry-run`, verify that only this pending migration is listed, then apply it with `npx supabase db push --linked --yes`. It records complete file/folder inventories, retained seen identities, scan status and idempotent receipts independently of learning data. The first complete course inventory is silent; subsequent new file IDs create events, including solutions and administrative files. Renames, moves, restored files and same-ID replacements do not alert again. Saved learning progress, weights, model selection and source choices are retained. Daily opt-ins now control parser-only monitoring, and no startup or upload alarm starts inference. Reload the extension and refresh the website. See [file monitoring](file-monitoring.md) for limits, APIs and recovery behavior.

Extension **1.9.1** adds an expandable scan inspector under the notifications page. Apply `202610310002_file_monitoring_details.sql` before deployment. It adds the latest scan report and service-only read/atomic-write wrappers while retaining existing baselines, events and progress. Reload the extension and run a check to record page timestamps and pending/error details. Older saved inventories remain readable without invented page logs. See [file monitoring details](file-monitoring.md#inspect-what-was-read).

Extension **1.9.2** adds internal navigation to scan Details: course root, nested folder contents, page links, breadcrumbs and a separate ILIAS action. Existing inventories use their saved hierarchy; new reads retain direct per-page links. No new migration follows 1.9.1. Deploy the web/Worker update and reload the extension to record exact link relationships on the next file check.

Extension **1.10.0** requires `202610310003_external_inventory_notifications.sql` for external document notification destinations and event keys. Verify it is the only pending migration with a linked dry run before applying it. Monitoring now allows 500 pages, 25 levels and 20 minutes per course, records inline/external document links, follows permitted GitHub repository pages and retains per-branch failures while reading sibling branches. Reload the extension, allow the concrete GitHub hosts shown under **Verlinkte Kursseiten**, then start a file check. Native learning synchronization and model choices remain unchanged. Other external hosts remain pending in this build; no wildcard host declaration is included. File contents are not downloaded or converted to text.

The **2026-11-01 material planning update** requires `202611010001_material_planning.sql` before deploying the website and Worker. It adds optional ECTS and manual material totals/completed counts, preserving newer settings when older clients omit these fields. Check pending migrations with `npx supabase db push --linked --dry-run`, then apply with `npx supabase db push --linked --yes` before building/deploying. If the pooler connection is refused, use the prepared SQL Editor upgrade above. No extension upgrade is needed. See [material planning](material-planning.md) for calculation and sync rules. Do not publish the new bundle before the migration succeeds.

## Phone notifications

On Android, open/install the PWA. On iPhone/iPad, use Safari → Share → Add to Home Screen, then open that installed app (supported iOS versions, including iOS 16.4+). Permission is requested only from the explicit enable button. See [WebKit's requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

In **Benachrichtigungen**, enable global/Push delivery, name the device, click **Telefon-Benachrichtigungen aktivieren**, and allow the system prompt. Use **Testbenachrichtigung senden**; tests are limited to one per minute. **Push-Zustellstatus** shows retries, failures, acceptance, expiry and skipped jobs. A successful provider response is not proof that a physical phone displayed the notification: test with the PWA closed.

Multiple devices are supported. Remove devices explicitly; current-browser removal also unsubscribes it. Expired subscriptions are deactivated on HTTP 404/410 and can be replaced by enabling again. An endpoint bound to another account must be removed from that account first. Title previews are off by default. Signing out does not revoke registered phones, because delivery with the website closed is intentional.

The service worker does not cache HTML or intercept navigation/auth/API requests. It deduplicates stable event IDs in IndexedDB and validates click targets. Push delivery is server-side after discovery; it never depends on the website tab remaining open.

## Discovery with the computer off

KIT's public Info/News page showed a Feed-URL pointing to `feed.php`; that exact public endpoint returned RSS XML during development. This verifies the mechanism, **not** private-course authorization or complete new-file coverage.

If your selected course provides a suitable authorized feed URL, connect it explicitly in Import & Backup and consent to server polling. The capability URL is stored encrypted. Requests omit cookies/credentials and reject redirects. The initial feed read establishes its own baseline. Only supported same-origin material links are correlated with document IDs; news publication dates are never treated as original uploads.

A feed requiring an interactive login, returning only course/news links, or omitting file changes cannot provide reliable new-file monitoring. The UI shows errors and warns when no supported material links are found. Verify a real new upload appears in your course's feed before relying on unattended monitoring.

**Without a suitable successfully checked feed, there is no 24/7 discovery with the computer off.** Browser synchronization is labeled separately. No KIT cookies/passwords are copied to the server. Email ingestion was not selected because a real KIT RSS interface was observed and no authorized email ingestion interface/provider account was established.

## Local backend

After configuring `.dev.vars` and building:

```sh
npm run dev:worker
```

Run `npm run dev` in another terminal. Vite proxies `/api` to port 8787; the dev Worker allows the exact localhost origin. Live database operations still require correct secrets/migrations and should be tested with dedicated accounts. Course/task JSON backups exclude device endpoints, connection tokens and feed capabilities; those remain protected server-side account configuration.

## Account approval

Set the `ADMIN_EMAIL` Worker secret (`npx wrangler secret put ADMIN_EMAIL`) to
the administrator's sign-in email. With it set:

- **Visitors without an approved account only look around.** Signed-out
  visitors, accounts waiting for approval and rejected accounts see the app as
  a read-only tour with a banner explaining the next step. Nothing can be
  created or changed. If the access check cannot reach the server, the app
  opens only for an account this browser has already seen approved.
- **Signing in creates the request.** The sign-in dialog sends an email link;
  a new address becomes a pending request, and the administrator sees a notice
  and approves it under Settings → Account approvals. Revoking an approval
  blocks the account within 30 seconds.
- **The server enforces it twice.** The Worker refuses every API request from
  an unapproved account, and migration `202612210001` adds a restrictive
  row-level policy so a signed-in token cannot read or write rows directly
  through Supabase either. The guard becomes active once any account is
  approved (the administrator is approved automatically on first access).
- **Every approved account encrypts its content.** The Worker requires
  client-side encryption for all accounts, so a newly approved user chooses an
  encryption password before the app opens. That password never leaves the
  browser and cannot be reset.

The approval list is stored in `public.account_approvals` (migration
`202612200003`), which only the Worker's service role can read or write.
Without the secret the check is off. Builds with a Supabase configuration show
the read-only tour to signed-out visitors; only builds with
`VITE_LOCAL_MODE=allow` (the browser tests) allow signed-out local use.

## Canva

Documents from Canva need the secret of the app at Canva whose public id is `CANVA.client` in `packages/domain/src/canva.ts`; its allowed redirect address is `<APP_ORIGIN>/api/canva/callback`. Without the secret, `/api/canva` answers with 503 and the rest of the app works as before.

```sh
npx wrangler secret put CANVA_CLIENT_SECRET
```

Setting a secret makes a new live version. Do it only when no release waits for `npm run release:settle`, which otherwise refuses to roll back.
