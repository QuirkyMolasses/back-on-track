# Daily ILIAS file monitoring

Extension 1.9.0 separates file monitoring from manual learning synchronization. Enable **Tägliche Dateiprüfung** in the extension or the website's notifications page. Existing daily opt-ins carry over; opt-outs remain off. **Jetzt auf neue Dateien prüfen** is also available in both places. The browser must be open, the extension paired with ILIAS host access, and the ILIAS session valid.

The extension checks hourly whether 24 hours have elapsed since a successful inventory, and checks on browser startup. Per-course server timestamps avoid redundant scans on another paired machine. Missed checks run when the browser becomes available. Failed or unfinished courses remain due. No alarm, startup handler, or upload retry loads a local model; AI runs only when the user starts synchronization or explicitly retries source discovery.

## Inventory and comparison

The parser follows all supported KIT course folders, sessions, groups, exercise containers and pagination, including newly added folders. Stable file/folder IDs and canonical URLs identify entries. The inventory stores titles, parent relationships, path labels and available upload/modification dates. It does not store page HTML, authentication tokens, file contents or downloads.

Each course's first complete scan creates a quiet baseline. Later complete scans record new file IDs in notification history, including solutions and administrative files. Delivery respects existing global, per-course, category, desktop, push and preview preferences. Learning counts still exclude solutions and update only through learning sync. Favorite-course discovery retains its existing catalog reconciliation and reversible archive behavior.

Renames, moves and new versions under an existing ID update metadata without upload alerts. Missing entries remain as tombstones: restoring a previously seen file does not notify twice. Duplicate links and multiple paths produce one file identity. Manual sync, feeds and inventory monitoring share event keys; committed request receipts contain only actual persisted notification IDs.

Crawls serialize reads with two-second spacing. Extension **1.10.0** raises monitoring to 500 page attempts and 20 minutes per course per invocation, 25 folder levels, 60 seconds to load an individual page and 5 MB per HTML page. Learning/AI synchronization retains its separate bounds. A course inventory remains bounded to 10,000 entries and 4 MB of normalized entry metadata. Checkpoints persist after each page and resume unfinished queues across worker/browser restarts. Checkpoints older than 24 hours restart from the root; older reader checkpoints also restart once on upgrade so newly supported links are discovered. Unrecognized rows, unexpected redirects, login errors, inaccessible folders, depth/size limits and HTTP 429/503 cannot establish or replace a complete baseline. No incomplete scan marks known files missing. Rate limits retain their server deadline.

An inaccessible branch no longer hides reachable sibling branches. Its address and individual error remain queued and visible in Details, and survive checkpoint writes while other branches succeed. Login/session termination and server backoff still stop browsing. Live status reports pages read, files found and links left; successful reads renew the active operation lease. Tab-load keepalive calls prevent the idle service worker timeout while a slower page is loading.

## API and database

Apply `supabase/migrations/202610310001_file_monitoring.sql` after the existing migrations. It adds account-isolated inventory heads, entry metadata/tombstones and idempotent file-check receipts. The service-only `commit_file_inventory` transaction locks the workspace and course inventory, checks the expected inventory revision, writes the new inventory and notification outbox together, and updates the workspace revision without changing learning items. Stale comparisons return HTTP 409 and restart against the newer baseline. Previously acknowledged requests return their original receipt.

- `GET /api/integration/file-checks`: per-course baseline, revision, timestamps, errors and file counts.
- `POST /api/integration/file-checks`: validated account/request/course IDs, base revision, completeness, entries and warnings; returns the committed receipt and desktop-deliverable events.
- Integration status includes optional `fileChecks` metadata for older-client compatibility.
- Paired website extension commands add `check-files`, `file-check-status`, `enable-file-checks` and `disable-file-checks` under the existing version-2 envelope.

The extension journals inventory uploads before sending and retries the same UUID on `ilias-upload` alarms, independently of ILIAS reads and model inference. Monitoring and learning sync share one active browser-operation lock. Disconnecting clears this account's local monitor state with the connection.

## Inspect what was read

Open **Benachrichtigungen → Neue ILIAS-Dateien → Details: Gelesene Seiten und Dateien**. Choose a course and inspect successfully read pages, found files, folders/sessions and links still open. Entries show names, addresses, paths, read timestamps and errors. Search filters by name/path/address, and lists paginate in groups of 100. Files are labelled as found in page listings; their contents are not downloaded. The section starts collapsed and only loads its inventories when opened.

On the scanning browser, unfinished checkpoint details refresh every five seconds through an account-checked extension message. Saved complete and partial reports remain available without that browser or extension. Partial observations never replace the notification baseline. Account changes clear the open inspector. Older inventories show their saved entries and explicitly say that no page log exists.

Extension **1.9.1** adds normalized page-read timestamps and pending/error metadata to resumable checkpoints. Apply additive migration `202610310002_file_monitoring_details.sql` after the 1.9.0 migration. `commit_file_inventory_details` saves reports in the same transaction as the original inventory operation, and old request replays cannot overwrite newer reports. `read_file_inventory_details` returns the owner-scoped saved inventory/report in one snapshot, without the REST row limit. The website-only authenticated endpoint is `GET /api/integration/file-checks/details?courseSourceId=kit:crs:…`; paired live reads use `back-on-track/file-check-details`. The monitor upload accepts an optional `scan` report and a 10 MB transport limit for metadata plus logs. Existing extension requests remain compatible. Reload 1.9.1 and run a file check to record page logs; no model setting changes are required.

Extension **1.9.2** makes the inspector navigable. **Ordnerinhalt** starts at the course root; click a folder, session or read page to see its immediate recorded links, and keep clicking into nested folders. Breadcrumbs and **Zum übergeordneten Ordner** return to earlier levels. **In ILIAS öffnen** remains a separate action. The other tabs retain the course-wide lists. Recorded next-page links can be opened inside the inspector as well.

New scans record direct links and pagination with each page read, preserving shared links in every observed location. Existing scans can be browsed from stored direct ancestry and show that their hierarchy is reconstructed; another file check records exact page links. An unread folder is labelled unknown rather than empty. This uses optional fields in the existing report JSON, needs no additional migration and does not start ILIAS reads or model inference when navigating the inspector.

## External course documents in 1.10.0

Monitoring now extracts document links from the main content of course pages, external HTML lists, embedded PDF links and GitHub repository trees. PDF, notebook, source-code and common office/archive/media links are stored as files; HTML and rendered Markdown pages can contain further links. Relative URLs are resolved, tracking fragments are normalized and repeated URLs retain one identity. The monitor records document addresses and metadata, without downloading binary contents or extracting PDF/office text. Repository traversal stays in the linked repository and ignores GitHub issues/actions/settings; generic external traversal stays near the linked course path. Native ILIAS learning modules, HTML modules and web resources are also recognized.

This build declares optional access to **github.com** and **raw.githubusercontent.com**, in addition to the existing ILIAS/app hosts. Nothing grants external access automatically. The extension lists concrete encountered sites under **Verlinkte Kursseiten**; click **Externe Kursseiten erlauben**, approve the named sites in Brave, then rerun the check. Every page read checks its origin permission, and network response observation is limited to the helper tab and its current origin. Other external sites remain visible but pending when this build cannot request access. Arbitrary HTTP/HTTPS optional host declarations were rejected by automatic approval review and are not included in this release.

Apply additive migration `202610310003_external_inventory_notifications.sql` before deploying the updated Worker. External file IDs bind to their normalized URLs. The notification table accepts these bound external destinations and longer event keys; old native restrictions remain. API history, desktop clicks and phone push support external documents. Push messages and click data require a matching external document identity. Quiet first baselines, new-URL deduplication, account isolation, daily scheduling and learning-data preservation remain intact.

## Verification

Unit tests cover complete versus partial scans, fresh folders, solution/admin files, duplicate paths, cycles, unexpected redirects, depth limits, checkpoint recovery, daily scheduling and the absence of model calls. Real Worker/PostgreSQL tests cover quiet baselines, atomic events, rename/restore deduplication, retries, revision conflicts, account isolation, shared event identities and preserved progress/weights. Installed-extension tests exercise actual alarms, restarts, manual check controls and new-file additions through real HTML pages; model-enabled tests assert that subsequent monitoring adds no model calls. Desktop/mobile tests retain notification settings and history coverage.

Binary content checks, PDF/office text extraction and same-ID version alerts are outside this feature. A successful local test does not verify a private KIT course's layout or physical phone notification delivery.
