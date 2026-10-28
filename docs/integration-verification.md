# Integration verification and release checklist

This report distinguishes implemented code, fixture/runtime tests, public KIT evidence, and account-dependent live verification. No production deployment, migration push, login email, private KIT request, or real phone push was performed during this implementation.

## Existing behavior preserved

The repository already had React/Vite, Supabase magic-link authentication, private workspace storage, a pure weighted progress engine, course/category/task editing, partial completion, reviewed version-1 imports, JSON backups and a current-page MV3 parser. Workers Static Assets was already configured for `back-on-track-web` at `https://back-on-track-web.yavuzcagan.workers.dev`.

Those components remain. The two planning modes and calendar-day arithmetic are reused. Snapshot persistence was repaired to upsert stable IDs and archive omissions reversibly, because deleting/recreating every course would detach new document metadata and baselines. Existing course dates, buffers, modes, weights and task completion are preserved. Generated Supabase link metadata was restored and excluded from formatting; no secrets were committed.

## Implemented functionality and verification level

| Capability                | Implemented                                                                                                                                                                      | Verification                                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Course discovery          | Typed course objects, membership navigation and read pagination, visible-only vs memberships coverage, selection/mapping, source renames and unavailable flags                   | Parser fixtures and bundled version-2 browser tests; private KIT layout still pending                                                                                      |
| Material sync             | Course roots, folders, sessions and supported objects; independent documents/tasks; stable IDs, original/modified/first-seen times, grouping, configurable rules and corrections | Domain tests, varied HTML fixtures, real browser DOM/fetch tests; private KIT metadata still pending                                                                       |
| Automatic synchronization | Scoped revocable pairing tokens, optional permissions, alarms, finite budgets, caching, throttling, rotating batches and backoff                                                 | Protocol/API tests and loaded extension tests; long-running signed-in KIT session still pending                                                                            |
| Supabase persistence      | New RLS tables, cross-owner foreign keys, atomic revision-checked sync, preserved metadata, independent baselines and idempotent event/device outbox                             | Actual PostgreSQL/PGlite upgrade and role tests; hosted new migrations not applied                                                                                         |
| Desktop notifications     | Chrome permission handling, privacy defaults, stable IDs, deduplication and safe click targets                                                                                   | Mocked Chrome delivery tests plus loaded MV3 runtime; physical OS notification display still pending                                                                       |
| Phone push                | Manifest/icons, service worker, explicit permission UX, subscriptions, multiple devices, encrypted VAPID delivery, retries/expiry/revocation and history                         | Independent crypto verification, browser API tests, server transport simulations, IndexedDB/service-worker tests and mobile UI; real provider/device display still pending |
| Computer-off discovery    | Encrypted opt-in KIT RSS/Atom polling through Worker Cron, independent first baseline, bounded retries and visible health                                                        | Public KIT RSS endpoint verified; private course authorization and new-upload coverage not established                                                                     |

The extension never exports KIT passwords/cookie values. The website retains Supabase sessions. Background pairing uses a separate metadata-scoped token. Backend secrets stay on the Worker. Diagnostics strip URLs and token-like strings before exchange.

## Tests actually executed

The final automated gate executes:

```sh
npm run check
npm run test:e2e
npm run build:worker:check
npm audit --audit-level=high
```

The completed runs passed strict TypeScript, ESLint, Prettier, **126 Vitest tests in 15 files**, **11 Playwright tests**, website/extension/service-worker/backend production builds, Wrangler dry-run bundling, and dependency audit with **zero reported vulnerabilities**.

Coverage includes genuine course-vs-group/folder detection; sessions and nested metadata; known/unknown uploads; rules and manual overrides; shared weighted tasks; cross-adapter metadata preservation; duplicate/repeated imports; baseline suppression; new relevant events; first-import/no-history floods; preserved manual progress; grouped legacy reimports; both planning modes and DST; conditional cache/304; network/login/401/403/429/503 failures; partial inventories; mobile permission denial/rollback; backend ownership/CORS/scoped-token rejection; multi-device outbox fanout; leased claims; source and event deduplication; expiry and retry handling; current preference revocation; and service-worker notification deduplication/click validation.

Web Push records were decrypted using independent Node crypto HKDF/AES-GCM operations, and VAPID signatures were verified with Node crypto. This validates wire construction, not delivery to an unregistered physical device. Worker push HTTP responses were simulated. UI fixtures used explicit test accounts/transports and did not contact the real Supabase project for authentication.

The actual local Wrangler/workerd runtime was also started and checked: `/`, manifest, PNG icon, `/sw.js`, and `/api/config` returned 200; `/sw.js` and manifest had no-cache headers; the private API returned JSON 503 because server credentials were deliberately not supplied. This confirms routing and safe unconfigured behavior, not live cloud access. The task-owned server was stopped afterward.

Builds have non-failing dependency-comment annotations and a frontend chunk-size warning. Wrangler's backend bundle is approximately 318 KiB compressed, below the standard free-tier compressed Worker bundle allowance. Runtime quotas and provider email/push policies still require monitoring.

## Public KIT evidence

The public course information/News page at `ref_id=280206` exposed this Feed-URL control:

```text
https://ilias.studium.kit.edu/feed.php?client_id=produktiv&ref_id=280206
```

A read-only request to that observed URL returned **HTTP 200**, `text/xml; charset=UTF-8`, RSS XML and no HTML/login page. A minimal public control fixture is retained. Public root pages also established typed `goto.php/crs/...`, `goto.php/file/...` and folder/link conventions. KIT's [warning about automatic download tools](https://ilias.studium.kit.edu/ilias.php?baseClass=ilwikihandlergui&cmd=preview&cmdClass=ilWikiPageGUI&page=Einsatz_von_automatischen_Download-Tools&ref_id=678113&wpg_id=34653) informed the serialized requests and conservative intervals.

This proves KIT has an RSS mechanism, not that every private course feed works remotely or includes every material upload. No ordinary student-facing authorized REST API was established. Email ingestion was not selected because the observed RSS mechanism provides a narrower possible opt-in source; no email account credentials/provider were supplied.

**24/7 discovery is not enabled for this account merely by installing the extension or deploying Cron.** It becomes operational only for a suitable authorized feed after successful configuration and a real new-material test. Without one, the explicit browser-only status is correct. Feed publication timestamps never become original upload dates.

## Required live checks after configuration

1. Apply only the two new migrations, configure Worker secrets, deploy to the existing origin and confirm old account courses/progress remain intact.
2. Pair the production-origin extension. Compare dashboard favorites with the actual membership page; verify discovery/pagination on KIT's current authenticated layout.
3. Select/map courses and inspect roots, nested folders, sessions and representative learning objects. Compare IDs, titles, dates, paths and format metadata. Leave unavailable upload dates unknown.
4. Establish a baseline. Re-sync with no changes, rename/move a file, correct a classification/date, and repeat sync. Verify no duplicate task/event and no lost progress/weights. Check failure behavior after logging out of ILIAS.
5. Allow desktop notifications and verify an actual new relevant document produces one OS notification and opens the correct KIT material. Initial imports and irrelevant documents must stay quiet.
6. Register two real devices. Send a test, close the PWA and verify phone display/click. Verify iPhone Home Screen setup, private-title defaults, category/course filters, device removal and expired-subscription recovery.
7. If connecting a feed, verify it works without cookies/interactive login, contains supported material links and reports an actual new upload after its baseline. Then shut the computer down and confirm server discovery and phone push independently. Remove or disable unsuitable feeds rather than claiming full monitoring.

Exact migration/history-repair, key generation, secret upload, production-origin build, extension installation and redeployment commands are in [Workers deployment](worker-deployment.md). Required manual access is Supabase migration/Auth configuration, a server-only service key, Cloudflare deployment/secret permissions, browser notification/domain consent, phone installation/consent, and any authorized private course feed capability.

## Subsequent production deployment — 2026-10-27

After explicit user authorization, both new migrations were applied to the linked Supabase project and migration history was confirmed. The server key was retrieved through the existing authorized CLI session and stored only in private, gitignored configuration. Cloudflare OAuth completed, runtime secrets were uploaded, and the existing Worker was deployed with its five-minute Cron trigger.

Deployed version: `ed3a5b18-e0f1-41c3-8327-1e74041e71e1`.

Live curl checks returned HTTP 200 for the homepage, manifest, service worker and public API configuration. The public API reports push and feed backend configuration present. The private status endpoint returned HTTP 401 without authentication. Python's default HTTP client received 403; curl succeeded. These checks establish deployment/readiness, not physical push delivery or authorized private KIT feed coverage. Browser extension installation/pairing, phone permission, and live KIT verification remain user-device actions.

## Discovery follow-up — 2026-10-28

The public KIT membership overview at `https://ilias.studium.kit.edu/ilias.php?baseClass=ilmembershipoverviewgui` was read without credentials. It displays the membership heading even for a guest, along with a bulky login control and a misleading empty-membership message. Its minimal public fixture now tests guest detection. Public repository markup also confirmed that icons sit in `.ilContainerListItemOuter`, outside the inner `.il_ContainerListItem` title container. A separate synthetic course fixture reproduces that observed container arrangement without claiming authenticated course verification.

Discovery now falls back to the observed membership URL when no navigation link is present, follows pagination on the starting membership page, accepts read-only `data-action` navigation controls, looks for sibling icons/custom-icon type labels, refreshes explicit scans using conditional requests, and reports unknown types, unavailable membership coverage and zero-course inventories as incomplete. It distinguishes genuine course types from groups/categories and preserves existing mappings after incomplete scans. A membership request returning an HTTP-200 error page is not treated as a verified membership inventory.

Executed after these changes: `npm run check` passed, including **144 Vitest tests in 16 files** and all production builds; `npm run test:e2e` passed **13 Playwright tests**. The extension was rebuilt for the production website origin. Private KIT session behavior remains unverified; no production redeployment was needed for this extension-only workflow fix. Discovered courses appear in the website's integration selection list after refresh/polling; they create workload only after selection and material synchronization.

## User-selected favorites scope — 2026-10-28

At the user's explicit request, **Dashboard favorites now replace membership discovery as the course source**. This supersedes the membership-discovery procedure above. The adapter reads only `#block_dash_fav_0` or an explicitly labelled semantic favorites section, follows its own pagination, and excludes adjacent memberships, groups, folders and files from course discovery. If discovery starts elsewhere, it reads the Dashboard; membership navigation is never queued. The block/item structure is supported by the upstream PFERD KIT adapter and synthetic authenticated fixtures, not a captured private KIT session.

New API imports carry `scope: favorites` while retaining the compatible `visible-only` coverage value. A complete, nonempty favorites inventory marks absent source-catalog entries unavailable for extension sync; course data, task progress, weights and prior selection settings remain intact. Missing/empty blocks, unknown types and guest responses remain incomplete and do not change previous availability. Old unscoped cache entries cannot leak membership courses into favorites discovery.

Executed: `npm run check` passed **149 Vitest tests in 16 files**, TypeScript, lint, formatting and production builds. `npm run test:e2e` passed **14 browser tests**, including no membership requests, neighboring nonfavorite exclusion, pagination, expired sessions, missing blocks and nested selected-course materials. Production-origin builds and Wrangler dry run passed.

The updated existing Worker was deployed as `3ca87aad-d525-4264-b939-c5926437f768`, retaining its Cron trigger and secrets. Live website/config checks returned 200 and the private integration endpoint returned 401 without authentication. The extension must be reloaded locally. Authenticated KIT/Brave behavior still requires real-session verification.

## Simplified extension popup — version 1.1.0

The configured popup now shows one top-level action, **Dashboard lesen & synchronisieren**, a live status/count summary and the website link. Pairing and permissions live under **Einstellungen**, which opens automatically for an unpaired extension. Legacy current-page import, JSON export, separate discovery/sync and pause reset remain under the nested Importwerkzeuge section. Light/dark themes, keyboard focus and reduced-motion styling are supported.

The primary action refreshes Dashboard favorites, publishes the course catalogue, reloads the user's saved selections, intersects them with the current favorites, then imports their material pages within one background operation/lease/cooldown check. Closing the popup does not cancel the operation. Empty selections and unreadable course pages now produce actionable errors. Partial warnings remain visible, and larger batches report remaining courses. Existing selections and pairing are retained.

Actual loaded-Chromium-extension testing used a test-only manifest grant to simulate preapproved host permissions, fixture ILIAS pages and a fixture backend. It verified exactly one visible button after configuration, one-click discovery plus document submission, disabled/busy state, completion after popup closure and automatic setup display when pairing is absent. The production manifest retains its original minimal/optional permissions. Sender/nonce validation and rejection of content-script, foreign-extension and externally routed popup commands are covered separately.

Executed: `npm run check` passed **157 Vitest tests in 17 files**, TypeScript, lint, formatting and all builds. The complete browser suite passed **15 tests** after adapting the legacy JSON test to expand Importwerkzeuge. The extension was rebuilt with the exact production origin; Wrangler deployment dry run passed. Light and dark popup screenshots were visually inspected. This popup-only release needs a local extension reload, not a new database migration or website deployment. Authenticated KIT extraction and real notification delivery remain subject to the live checks above.
