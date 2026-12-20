# Automated regression testing

Most repeated manual regression checks are now automated. Automation can verify the app's behavior, data preservation and browser integration. It cannot prove that KIT has not changed its private pages without a current KIT login, or that a physical device visibly displays a notification under its current OS settings.

## Run the checks

```sh
npm run check
npm run test:e2e
```

The browser suite builds its own extension and service worker under `.test-artifacts/`; it does not overwrite the production extension in `apps/extension/dist`. It uses test accounts, a local PostgreSQL database and local ILIAS pages. It never logs into the production account or requests private KIT pages. Full Chromium is used for notifications because Chromium's reduced headless shell denies notification permission.

For just the advanced failure scenarios:

```sh
npm run test:advanced
```

CI runs the complete suite. Focused tests are forbidden and a test that only passes on retry fails CI. Failed browser runs retain traces and screenshots from synthetic test data.

## Automated coverage

| Former manual check                             | Automated replacement                                                                                                                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Edit on two devices and verify both see changes | Separate browser contexts with independent storage; actual Worker/database; realtime wire messages parsed by the real Supabase client                                                            |
| Verify saves after unreliable connections       | Abort the response **after** a successful database commit; reload and verify retry request IDs, one commit and saved progress                                                                    |
| Check conflicting edits and keep one            | Concurrent browser sessions, field-level conflict UI, independent edits, offline conflict choice and reload/reconnect                                                                            |
| Switch accounts while saving                    | Hold an in-flight save, switch accounts, finish it and verify each account's records independently                                                                                               |
| Recover after closing an offline tab            | Close a tab with queued edits; recover them in another tab; verify active tabs' queues are not reclaimed                                                                                         |
| Duplicate a tab                                 | Copy session storage through a real popup and verify it receives a distinct outbox owner                                                                                                         |
| Upgrade old local data                          | Migrate a legacy snapshot, save newer progress and open another tab; verify old progress is not reapplied                                                                                        |
| Verify fallback updates when realtime fails     | Disable the realtime connection and advance browser time through the 30-second fallback without a focus event                                                                                    |
| Handle full browser storage                     | Inject a genuine quota error; verify the UI does not claim the edit was saved or change the database                                                                                             |
| Test daily file monitoring                      | Fire actual Chrome alarms with the popup closed, restart the browser with its saved profile and verify daily deduplication                                                                       |
| Remove and restore a favourite                  | Render missing and explicitly empty favourites in the HTTPS ILIAS fixture; verify safe archive/restore and stable progress/IDs                                                                   |
| Confirm material folders once                   | Use reduced, sanitized supplied KIT layouts; save suggested folders in the real app, reload, enter an unlisted manual URL and verify the real extension visits it over HTTPS                     |
| Exclude solution files                          | Filename variants, nested solution folders, old task cleanup, preserved worksheet progress/weights, unchanged deadlines, and counts that exclude answers                                         |
| Discover sources with local AI                  | Manual offscreen source requests; observed link keys; nested verification; lost uploads, browser restart and cached plans; daily inventory alarms make no additional model calls                 |
| Inspect downloaded and active models            | Real SDK cache inspection, incomplete and evicted shards, download/load percentages, popup reopening, inference activity, engine teardown and heartbeat progress without downloading weights     |
| Count learning material                         | Five material kinds; alternate formats and session attachments; solution/missing/excluded records; unresolved counts, manual and imported units, optional editor and desktop/mobile themes       |
| Plan exam dates                                 | Verify date ordering, same-day/DST/leap-year intervals and saved date edits; desktop/mobile horizontal scrolling, browser Back, English empty state and dark theme                               |
| Notification worker behavior                    | Deliver push events through Chrome's DevTools protocol; verify real notifications, persistent deduplication after worker termination and rejection of unsafe destinations                        |
| Check service-worker caching                    | Activate the production worker in Chromium and verify that successive API responses still reach the network                                                                                      |
| Explore unusual action sequences                | Run 32 reproducible random seeds with 100 actions each: edits, imports, lost acknowledgements, stale snapshots and serialized reloads; verify convergence against an independent expected result |

Realtime delivery and authentication providers have explicit test transports. The Worker, Supabase client, SQL migrations, database transactions, app UI, extension and browser storage execute real code. Simulated push delivery starts at the browser's push-event boundary; existing independent encryption and server-delivery tests cover the preceding logic. These checks do not claim to exercise Apple/Google delivery infrastructure or a physical notification banner.

Local-AI destination tests also cover multi-hop landing/index/material-list routing, unverified attachment exclusion, explicit empty lists, cycle/dead-end/depth limits and invalid-route cache eviction. The installed-extension test verifies the final source identity and reuses all unchanged page assessments after restart.

## Optional current-KIT check

The live check uses a dedicated local Chromium profile and independent expected course/document IDs. Initial login and consent happen in KIT's normal browser page; passwords are never supplied to the test runner.

```sh
npm run test:ilias:login
```

Sign in and close that browser. Copy `tests/fixtures/ilias-live-contract.example.json` to `.test-auth/ilias-expectations.json` and replace the example IDs, names and optional upload dates with known values. Then run:

```sh
npm run test:ilias:live
```

Subsequent checks run automatically while that login remains valid. If KIT requests a new login, run the login command again. To watch a live check, set `BOT_LIVE_HEADED=1`.

The contract checks the Dashboard and at most five explicitly supplied read-only course/folder/session pages, with two-second spacing. It uses the built production extractor. It does not click enrollment/actions, download files or write to the cloud. Write-action URLs, file-download URLs and other hosts are rejected before navigation. Expected values are supplied independently rather than generated from the parser being tested. Missing profiles/expectations fail explicitly instead of silently skipping. Live screenshots, traces and video are disabled; the private profile and expectations are ignored by Git and excluded from CI artifacts.

Physical phone delivery/display, device-specific consent and occasional login renewal remain external checks. This reduces routine manual regression work substantially; it does not claim that all manual or real-environment verification has been eliminated.
