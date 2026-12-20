# Local material source discovery

WebLLM is integrated into the Chromium/Brave extension. No model is selected or enabled by default. The normal ILIAS parser, synchronization, counts and progress work without it.

## Enable after choosing a model

1. Reload the unpacked extension from `apps/extension/dist` in `brave://extensions`.
2. Open the extension's **Einstellungen → Lokale KI** section.
3. Use **Gerät prüfen** to check WebGPU without downloading a model.
4. Select a supported text model, enable **Bei der Synchronisation lokal zuordnen**, and save.
5. Start synchronization manually. **Tägliche Dateiprüfung** is a separate parser-only inventory check; it never starts a model or changes learning counts.

The first course-source check downloads that model's artifacts. Source discovery now runs before counting, even when folder names look obvious to the parser. The catalog displays the SDK's estimated graphics-memory requirement; the actual model load still needs to succeed on the user's browser and GPU. Model artifacts are cached by WebLLM. There is no inference-provider API key or hosted model request. The browser and computer must remain running for browser-based synchronization and local processing.

## See downloads and the active model

The extension popup shows **Lokale Modelle** above the settings. **Ausgewählt** is the saved model choice; **Gerade aktiv** identifies the actual offscreen engine and distinguishes downloading, loading into graphics memory, searching for material sources, loaded and classifying. Download and preparation have separate progress bars because the runtime reports each stage independently. Status is refreshed while the popup is open and is recovered when it is reopened during a run.

**Auf diesem Gerät heruntergeladen** lists the models whose weight manifest and every weight shard are present in this extension's browser cache. A separate worker uses the installed WebLLM SDK's `hasModelInCache()`; checking downloads does not request weights or initialize WebGPU. Incomplete or evicted weights do not appear as complete downloads. The list refreshes automatically and via **Downloads aktualisieren**. Browser profiles and other websites have separate caches.

The engine is released when synchronization ends, so **Kein Modell aktiv** is normal between synchronizations even when a model is downloaded. Live status comes from the offscreen engine rather than a persistent “running” marker, preventing stale activity after an interruption. Cached weights remain available for a later run; cache presence does not guarantee that a particular GPU can load the model.

## Processing

1. Read dashboard favourites and the course page through the signed-in browser helper.
2. Give the local model the observed links' labels and bounded page context. It selects source links for **Vorlesungen, Übungen, Übungsblätter, Tutorien and Tutoriumsblätter**, or explicitly reports `not_present` or `unknown` for each type.
3. Follow a selected link and ask the model to assess the opened page again. `destination` distinguishes actual material lists from landing pages that need another link, with a separate uncertain state. The loop follows the model's next observed links until it confirms a material destination. Every opened page, including leaf folders, sessions and pagination, is assessed. Unrelated folders are not traversed merely because they are linked by the course.
4. Use the parser to count material inside selected sources. Exclude solution files and solution subtrees. Group alternate file formats; count a session once rather than multiplying it by its attachments. Explicit worksheets remain separate from exercise sessions.
5. Journal and upload the normalized inventory and source decisions together. Retries reuse the original request ID and cannot replay over later progress edits or manual source choices.

An offscreen extension document runs the bundled WebLLM runtime in a dedicated worker. Prompts contain bounded titles, short descriptions, cleaned page context, the discovery/destination stage and requested material kinds. Emails, URLs and long hexadecimal tokens are removed. Raw HTML, cookies, credentials, account IDs and actual source URLs are absent from the model prompt. The model returns `destination`, `sources` and `inspect`, selecting opaque `link-N` keys. Only keys referring to observed read-only links are accepted. It cannot generate a URL, perform an action or supply counts. Input batches of at most 16 links keep prompts bounded for the runtime's 4k context.

A promising link is only a navigation candidate. It becomes a countable source after the opened page is confirmed to contain material entries (or explicitly states the material list is empty). Merely naming a folder “Vorlesungen” cannot confirm arrival. Attachments on unconfirmed intermediate pages stay out of counts. Cycles are detected in the observed navigation graph; self/back links, dead ends, uncertain destinations and depth/page limits stop further navigation without claiming absence. Rejected or cyclic assessments are removed from the cache so a later check can reconsider them.

Source plans are cached by account, model and exact observed inputs, including stage and requested kinds. Initial discovery cannot substitute for destination verification. The destination-assessment format invalidates pre-1.8.0 source plans. Unchanged valid assessments can be reused without loading the model. Selecting **Materialquellen erneut prüfen** clears the source-plan cache and starts normal synchronization, subject to the existing one-minute spacing and server pause rules. Model time is excluded from the crawler's network traversal budget. Traversal retains its 60-page, seven-level and 150-second network limits. Each inference call has its own ten-minute ceiling; actual speed still requires a hardware benchmark.

The course view displays the discovered source links and distinguishes **Nicht vorhanden** from **Noch ungeklärt**. A truncated page, unsupported relevant link, inaccessible folder or failed model call cannot prove absence. Incomplete counts show a dash. Previously known sources and progress survive an unsuccessful check, while incomplete checks never mark old files as deleted. All five source types have manual link fields, and explicit choices and exclusions take precedence. Source updates do not reset an in-progress manual form.

Source decisions are saved in the existing `material_sources.discovery` JSON through the existing atomic commit; no database migration is needed for source discovery. Normal source-aware uploads no longer enqueue post-upload file classification. The older bounded classification queue and `/api/integration/local-classification` endpoint remain compatible with previously journaled work. Inference runs only during explicit manual sync/retry actions; upload alarms and browser startup never drain pending model work. They do not replace the new source-first flow. The separate file-monitoring feature requires its additive inventory migration.

The reader currently follows KIT-ILIAS course, folder, session and exercise pages. Relevant external links, including GitHub, remain unresolved rather than being reported absent. External repository readers are not implemented by this change.

## Verification boundary

Unit tests cover observed-link extraction, strict source plans and prompt redaction, multi-hop destination verification, cycle/dead-end/depth-limit handling, rejection of unverified wrapper attachments, explicit empty destinations, stage-aware cache invalidation, session/attachment grouping, five separate counts and the actual offscreen source-request branch. API tests run the real Worker and PostgreSQL migrations and verify atomic discovery persistence, idempotency, manual choices and preservation of recorded progress through unsuccessful checks.

Browser tests load the actual extension and follow a multi-hop course → landing page → index → material-list route. Each opened page receives an assessment; an intermediate attachment is excluded, the final sources count without answers or alternate-format inflation, and unrelated folders stay unvisited. An acknowledged-but-lost upload survives browser restart and unchanged assessments are cached. Model output uses an isolated deterministic test transport; the production build contains the real WebLLM runtime. Separate tests inspect actual Chrome CacheStorage and probe WebGPU without weights.

No real model weights or private KIT pages were used in these tests. The chosen model's actual load, speed and source-selection accuracy still need checking on the target Brave installation.
