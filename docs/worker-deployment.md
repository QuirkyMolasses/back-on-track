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
npx supabase db push --dry-run
npx supabase db push
```

Alternatively run only these new SQL files once, in this order, in Supabase SQL Editor:

1. `202610280001_integration_notifications.sql`: stable-ID upserts, reversible archives and grouped upload uncertainty. Existing rows are retained.
2. `202610280002_notifications.sql`: selected courses, documents, baselines, scoped extension tokens, notification events, device subscriptions, leased delivery jobs and encrypted feeds.

The original migration is unchanged. RLS covers every new private table. Cross-user server helper functions are executable only by the service role. Normal cloud saves retain integration metadata and never physically replace all course rows.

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

```sh
BOT_APP_ORIGIN=https://back-on-track-web.yavuzcagan.workers.dev npm run build
npm run build:worker:check
npx wrangler deploy
```

For Cloudflare Git builds, use build command `npm run build` and deploy command `npx wrangler deploy`. Configure the public build variables above and the separate runtime secrets. No production deployment is performed by CI tests.

Cron runs every five minutes. Each invocation claims a small push batch and at most one due feed to fit free-tier subrequest budgets. Each feed is checked at most hourly, using conditional requests and failure backoff up to 24 hours. This is a bounded personal-scale queue; large user/device/feed backlogs need monitoring and capacity tuning. The UI exposes actual delivery states and last successful checks.

## Pair and synchronize ILIAS

1. Load/reload `apps/extension/dist` at `chrome://extensions` in Developer mode. Use the production-origin build above; the default development build accepts only localhost.
2. Sign into the website. In Import & Backup, enter the extension ID and create a connection code. In the popup, expand **Einstellungen**, paste it into **Verbindungscode** and click **Verbinden**; grant optional access to the website hostname. The code is a revocable, 90-day scoped token, not a Supabase session.
3. Log into KIT ILIAS normally and open its Dashboard with **Favoriten** visible. Click the top **Dashboard lesen & synchronisieren** button. It discovers favorites first; if no courses have been selected yet, it tells you to complete that one-time selection on the website. Course discovery uses only the favorites block and its pagination, excluding adjacent membership blocks, groups, folders and files from course selection.
4. Select courses under Import & Backup and map existing courses where needed. Your selection is retained. A complete, nonempty favorites scan marks absent source-catalog entries unavailable for extension sync without deleting course data or progress; incomplete inventories retain previous availability.
5. After configuration, open the Dashboard and click **Dashboard lesen & synchronisieren** once. It refreshes favorites, then reads material pages for your selected favorite courses, and saves the import. Progress and course/material counts appear in the popup. The operation runs in the service worker and continues if the popup closes. Manual scans retain a one-minute minimum gap; both stages share one lease and one cooldown check. Larger selections rotate in bounded batches, with remaining courses reported. Empty selections and unreadable course pages produce an error rather than an empty success. Manual discovery, selected-course-only sync, JSON export and pause recovery remain under **Einstellungen → Importwerkzeuge**.
6. For automatic checks, explicitly grant KIT domain access in the popup and enable Automatik on the website. Default interval: six hours; minimum: one hour. Chrome and a reachable authenticated ILIAS tab must be running.
7. For desktop notifications, grant the popup's optional notifications permission and enable global/desktop notifications in the website. Per-course switches and category filters apply.

Requests are serialized with two-second gaps, finite page/depth/runtime/size limits, parsed-metadata caching and rate-limit pauses. Files/PDFs are not downloaded to discover metadata. Nested folders, sessions, groups within selected courses and supported linked learning objects are inspected. Pagination uses observed read links; instance-specific controls still require live verification.

The popup distinguishes local scan-error delays from pauses following ILIAS HTTP 429/503. New local failure delays are bounded to five minutes. Repeated clicks never extend a deadline. Older builds stored a single unlabelled deadline and could inflate it to 1,024 minutes; that legacy cause cannot be recovered reliably. After reloading the extension, **Einstellungen → Importwerkzeuge → Alte/lokale Fehlerpause zurücksetzen** clears an old or local delay while retaining pairing, imported data, caches, and normal minimum request spacing. It cannot clear a newly identified ILIAS server-response pause. Error causes and remaining minutes/hours are displayed in the popup.

Document metadata and weighted tasks are separate. Related numbered sheets/solutions/recordings can share one task; per-document corrections preserve category, relevance, verified dates and manual task associations. Existing progress, weights, dates and planning modes are not overwritten. Partial inventories never delete missing data. Old current-page/JSON imports remain supported; grouped sources retain document IDs to prevent duplicate tasks during reimport.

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
