# Agent architecture

The first part describes the single agents as they were before the branch `agent-teams` (commit `802e5e5`). The teams that replace them are described in [Teams](#teams) at the end.

## Where agents run

An agent is a loop in the **browser**. It builds a prompt, sends it to our **Worker** (`apps/worker`), and acts on the reply. The Worker holds the provider key, checks that the caller is the owner account, and relays the request to the AI service. It keeps no agent state.

The service is one OpenAI-compatible gateway (KIT's LiteLLM, `ASSISTANT_API_BASE_URL`) with one key. Whether a call is "local" or "external" is decided by the **model name**, not by the address:

| Class    | Models                                                 | Price          |
| -------- | ------------------------------------------------------ | -------------- |
| Local    | `alias.*-local`, `kit.*`; run by KIT                   | free           |
| External | `alias.*-gpt`, `alias.*-claude`, `azure.*`, `google.*` | paid by credit |

"Local" therefore means "hosted by the university", not "on this computer". The extension's in-browser model ([local AI](local-ai.md)) only classifies files and is not an agent.

## The single agents

| Agent             | Code                                                          | Models                                    | Local memory                  | Web                     |
| ----------------- | ------------------------------------------------------------- | ----------------------------------------- | ----------------------------- | ----------------------- |
| Assistant (chat)  | `AssistantPage.tsx`, `assistant-api.ts` `runAgent`            | local; the names configured on the server | yes                           | one search per question |
| Daily checks      | `daily-routines.ts` → `runAgent`                              | same                                      | none passed                   | reads the task's pages  |
| Application forms | `applications.ts` → `runAgent`                                | same                                      | yes                           | one form                |
| Course learning   | `CourseLearn.tsx`, route `/api/assistant/course`              | local (`ASSISTANT_COURSE_MODEL`)          | course documents only         | no                      |
| External agent    | `ExternalAgent.tsx`, `external-store.ts`, `external-agent.ts` | local, and switches itself to external    | none of the app; own notebook | search and read         |

There is no agent that can _only_ call external models. The description of the task names one; the closest is the external agent while it has switched. Speech and transcription are single service calls, not agents.

## Model clients

- `apps/worker/src/assistant.ts`: `assistantProvider(env)` and `assistantAgentProvider(env)` read address, key and model names from the environment. `requestProvider()` sends the request with three time limits (first response 5 min, idle 2 min, total 9 min), repeats once on 500/502/503/529 and turns refusals into readable errors.
- `apps/worker/src/external.ts`: `externalStatus()` lists priced models and the credit; `runExternalStep()` accepts a priced model by name, or uses the local one.
- **Weakness:** the same object serves local and external calls. Nothing but the model name separates them, and nothing checks that the configured "local" model is local.
- **Weakness:** one local model is used for everything. When the service cannot serve it (observed: `404 Model not found`, `503`), every agent fails.

## Tools

- **Web search and page reading** run in the paired browser extension (`web-search.ts`, `read-links.ts`). The assistant may search once per question, with the user's own words only (`searchQueryFrom`). The external agent may search and read three times per step, only addresses it has seen.
- **Actions** come back inside the reply: JSON fields for the assistant (`proposals`, `document`, `project`, `questions`, `search`, `applications`, `fields`), tags for the external agent (`<search>`, `<section>`, `<model>`, …).

## Memory

- **Local memory** (`agent-memory.ts`): encrypted entries in IndexedDB, per workspace and global. `approvedAgentMemory()` reads the entries for a request. Writing happens only when the user confirms a proposal (`saveProjectMemory`).
- **Documents** (`course-context.ts`, `AgentDocuments.tsx`), **projects** and **questions** are passed along as context in the same request.
- **The external agent's notebook**: vault table `external_memory`, written by the agent itself through `<remember>`. Separate from local memory.
- **Chats** are records for the user, stored in the vault; an agent only sees the turns that are put into its prompt.

## Speed

Every agent works strictly one step after another. A step is one model reply of 5–40 s. The external agent needs one step for each round of searches or each one or two sections, so a thesis of ten sections takes the sum of all steps. Subtasks that do not depend on each other still wait for each other. This is what the teams change.

## Teams

Each team is a leader and up to eight workers. The number is a setting per team (default 3; 0 lets the leader work alone, like the old single agent).

|                 | Internal team                               | External team                                                                              |
| --------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Used by         | the assistant                               | the external agent                                                                         |
| Leader's models | local                                       | external to plan, split and judge; local for the rest                                      |
| Workers' models | local                                       | local                                                                                      |
| Local memory    | read; writing only after the user confirms  | none                                                                                       |
| Web             | none of its own; the app passes pages to it | search and read, for the leader and the workers                                            |
| Code            | `teams/internal-team.ts`, `teams/local.ts`  | `teams/external-team.ts`, `external-client.ts`, `web-tool.ts`, Worker: `teams/external.ts` |

### How a task runs

1. The leader gets the task. It answers small ones itself, in one call.
2. Otherwise it splits the task and may give every part a role. The internal leader returns `subtasks`, the external one writes `<delegate>` tags. A role is only text: it never changes models, tools or access.
3. `runPool` runs the workers at the same time. A worker that fails or hangs is given up without holding up the others; what an external worker did until then is kept.
4. The leader gets all results as untrusted data, checks them against each other and merges them. It can give out more work: the internal leader once more, the external leader as often as its steps allow.

### Where access is enforced

| Rule                                          | Enforced by                                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Internal team never reaches an external model | `LocalModelClient` refuses every model that is not known to be local, when created and before each request. `/api/teams/internal` has no other client. |
| External workers never reach one              | `workerAccess` has only the local client; a worker's request that names a model is refused.                                                            |
| External team never gets memory               | `ExternalTeam` throws when it is given anything but its models, web tool and settings; it has no vault or key.                                         |
| No accidental import                          | ESLint, and a test that follows every import of both teams.                                                                                            |

Local and external models share one address and key, so the server decides by model name. An unknown name counts as external.

### When something fails

- **External models:** refused for lack of a key or credit, or switched off: closed for the rest of the task. Rate limits, outages, time limits: closed after two in a row. The same step runs again locally.
- **Local models:** the server tries up to three local models. A failed one rests for one to ten minutes. The browser then repeats a busy step with growing pauses that all workers share.
- **Budget:** a dollar limit per task and at most 20 external calls. The highest possible price is reserved before each call.
- **Switch:** `ASSISTANT_EXTERNAL=off` on the server removes external models everywhere.

### Settings on the server

| Variable                 | Meaning                                                   |
| ------------------------ | --------------------------------------------------------- |
| `ASSISTANT_LOCAL_MODELS` | more local models, in the order they are tried (optional) |
| `ASSISTANT_EXTERNAL`     | `off` keeps both teams on local models (optional)         |

The old routes `/api/assistant/agent` and `/api/assistant/external` still work for tabs that were open during an update.
