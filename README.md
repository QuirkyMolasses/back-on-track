# Back on Track

A study-progress tracker for KIT ILIAS, built with React, TypeScript, a Chromium extension, Supabase and Cloudflare Workers. German and English and light and dark themes are supported. Visitors without an approved account can look around read-only; see [account approval](docs/worker-deployment.md#account-approval).

## User workflows

- **Connect and synchronize:** pair the extension once, then manually synchronize dashboard favourites. Local WebLLM can identify and verify material folders across multiple links; the parser counts the selected materials. Model selection, downloads and activity are visible in the extension.
- **Track study progress:** enter total and completed counts for lectures, exercises, exercise sheets, tutorials and tutorial sheets. Set a weight per element directly beside the counts. Solutions are excluded and alternate formats stay grouped. Manual counts and weights survive learning sync; optional material groups provide defaults for imported units. Source, folder and individual-material cards are omitted from course pages.
- **Keep personal notes:** each course page has a small notes box for reminders, questions and next steps. Notes save automatically with the workspace, including encrypted accounts.
- **See your pace:** each material type and course shows days ahead or behind. Enter course ECTS to calculate the weighted overall result. In Stay on track mode, enter a learning deadline directly in the plan, independently of the actual exam date. Missing planning data or ECTS is explicit. See [calculation and manual-count rules](docs/material-planning.md).
- **Plan exams:** the exam timeline shows dates horizontally and the calendar-day gaps between them.
- **Track fitness:** the separate **Fitness** dashboard tracks aerobic minutes and muscle training with cumulative ahead/behind progress, preserved daily history and configurable targets. See [Fitness accounting and synchronization](docs/fitness.md).
- **Monitor new files:** create a course inventory, then check daily or with the manual button. The first complete inventory establishes a silent baseline; later new files create notifications. Details lets you browse the recorded page/link hierarchy, including permitted GitHub links. Daily monitoring uses the parser; AI synchronization starts only manually. See [file monitoring](docs/file-monitoring.md).
- **Keep work across devices:** cloud changes save automatically. Offline edits, interrupted saves, conflicts and closed tabs retain recoverable work. Backup and recovery are available in Settings. Removed favourites are archived with their progress.
- **Encrypt account content:** set a separate encryption password in **Settings → Content encryption** to encrypt courses, history, habits, Pomodoro, Fitness and importer content before upload. The same password unlocks it on other devices; the server receives no password or content key. See [activation, migration and limitations](docs/private-encryption.md).
- **Use it on an Android phone.** Settings → Android app offers an installable app that needs no Google services, so it also runs on LineageOS. It can brighten the flashlight with every morning alarm. See [Android app](docs/android.md).
- **Ask the Assistant.** Type a question or record it, as long as you like. The assistant returns text and playable speech. Every outbound request is encrypted and saved in this browser before it is sent. See [assistant setup and storage](docs/assistant.md).

Learning pages show counts and progress. The monitoring Details view exposes links for checking what the reader found. Notifications can use browser desktop delivery or a registered Web Push device. Automatic ILIAS file discovery requires the browser to be running and the ILIAS login to remain valid; an explicitly configured suitable feed is the separate server-side option.

## Run and verify

Requires Node.js 24 and npm.

```sh
npm ci
npm run dev
```

Open **http://localhost:5173**. Create a course for local use. For cloud use, configure the public Supabase values in `.env` using `.env.example`, apply pending migrations and configure the Worker as described in [deployment](docs/worker-deployment.md). Server secrets belong in the Worker environment.

```sh
npm run check
npx playwright install chromium
npm run test:e2e
npm run build:worker:check
```

`check` runs strict TypeScript, lint, formatting, all unit/database tests and production builds. Browser tests cover desktop, mobile and the installed extension with isolated fixtures. [Advanced verification](docs/advanced-testing.md) documents recovery, concurrency and opt-in live ILIAS tests. Model decisions in automated tests are fixtures, not a physical-GPU accuracy or performance benchmark.

## Working with git

- `main` is what runs live and is fully checked. Nothing is committed to it directly. While a release is being checked, the live site is one pull request ahead.
- Every change gets its own short branch from the newest `main`, named after what it does (`assistant-email`, `fix-empty-reply`).
- A pull request to `main` starts the check (**Verify**: types, lint, formatting, all tests, builds). It is merged when it is green (`release:settle` does that), then delete the branch and start the next one from `main`. A merged branch is never used again.
- **Live first, full check afterwards.** With a pull request open, `npm run release` runs the quick checks (types, lint, formatting, unit tests, builds), deploys the branch, and compares the live site with the build. `npm run release:settle` then waits for GitHub: green is merged; red brings back the version that was live before, while branch and pull request stay to go on with. One release at a time. Database changes (`supabase/`) are the exception: a rollback cannot undo them, so they go live by hand after a green check.
- **A rollback loses no data.** The assistant's tables keep entries this version cannot read (`tableOf` in `apps/web/src/assistant-content-api.ts`); they show again once the change is back. Stored formats are strict so that such entries are recognized. Tabs from before this rule still drop them, so new formats keep going into tables of their own.
- Files that tools write (`supabase/.temp`, `.wrangler`, builds, test results) are ignored and never committed.

## Build and install

```sh
BOT_APP_ORIGIN=https://back-on-track-web.yavuzcagan.workers.dev npm run build
```

- `apps/web/dist`: website assets served by the existing Cloudflare Worker.
- `apps/worker/dist`: bundled backend.
- `apps/extension/dist`: load unpacked from `chrome://extensions` in Brave/Chrome Developer mode.

For local extension use, build with `BOT_APP_ORIGIN=http://localhost:5173`. The extension menu walks through setup in three steps:

1. **Verbinden** opens the website, where **Connect this browser** in Settings pairs the extension with one click (a connection code can still be pasted by hand).
2. **Websuche erlauben** grants access to HTTPS websites, so the assistant can search the web through the extension (see [web search](docs/assistant.md#web-search)).
3. In the assistant, the globe button turns web search on for a question.

ILIAS features (synchronisation, file checks, local models) are off by default and hidden behind the **ILIAS-Funktionen** switch in the extension menu; while off, the extension refuses ILIAS commands from the website too. Once switched on, use **Dashboard lesen & synchronisieren**. Learning sync is manually triggered; enable daily file checks separately. The **Pomodoro** menu tracks actual study time and adds productivity statistics; see [Pomodoro](docs/pomodoro.md). **Habits** provides daily calendars, streaks and vacation freezes; see [Habits](docs/habits.md). Apply pending database migrations before publishing a website/Worker update. See [deployment](docs/worker-deployment.md), [local AI](docs/local-ai.md), [data security](docs/security.md), [security boundaries](docs/integration-security.md), [where things are](docs/architecture.md) and the [verification log](docs/integration-verification.md).

## Design rules

Two rules come before every feature:

- **Privacy.** Content is encrypted in the browser before it is stored, and what the assistant reads leaves the device only for the request that needs it. What stands only in memory or documents never reaches a search engine. See [data security](docs/security.md).
- **Architectural simplicity.** There is one agent. Every chat and every session works the same way, in the same code, with the same abilities; the only difference is the memory it can reach (`inReach`). A new ability goes into the shared loop, never into one kind of chat, what a reply of the model may contain is defined once (`agentResultSchema` and `FIELDS` in `agent-reply.ts`), and how the assistant works with its memory is a note it improves itself, not code, and a special mode, limit or second implementation needs a reason that this rule does not cover. See [the assistant](docs/assistant.md#projects-follow-up-questions-and-the-daily-check-in). The two rules meet at models of other companies: they are allowed exactly where nothing private is in reach.

## Code boundaries

| Area                                                      | Responsibility                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `packages/domain`                                         | Shared material kinds, schemas, calendar dates, counts, weighted pace and workspace merging |
| `packages/ilias`                                          | HTML adapters, URL identities, learning traversal and independent file inventories          |
| `packages/push`                                           | Web Push protocol and encryption                                                            |
| `apps/web/src/App.tsx`                                    | Authentication, navigation, workspace coordination and confirmations                        |
| `Overview`, `SettingsPage`, `NewCourseDialog`             | Overview, preferences/account access and course creation                                    |
| `CourseDetail`, `CourseProgressEditor`, `MaterialSummary` | Planning dates, material groups and aggregate counters                                      |
| `apps/web/src/useWorkspace.tsx`                           | Automatic saves, realtime updates and recovery coordination                                 |
| `apps/web/src/workspace-store.ts`                         | Durable pending edits, coalescing, acknowledgements and in-flight request identity          |
| `apps/extension`                                          | Browser-session reading, local AI, manual sync and scheduled file monitoring                |
| `apps/worker`                                             | Authenticated APIs, atomic database operations and notification delivery                    |
| `supabase/migrations`                                     | Ordered additive schema history and ownership policies                                      |

Stored schemas, migration history, import compatibility and recovery paths are retained for existing workspaces. The old manual cloud save/load client and disconnected document/rules screens have been removed. Current cloud editing uses the field-change API; data-recovery controls stay separate from normal synchronization.
