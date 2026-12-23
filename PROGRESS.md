# Progress: agent teams

Branch `agent-teams`, not deployed. Design: [docs/agent-architecture.md](docs/agent-architecture.md). Choices: [docs/decisions.md](docs/decisions.md).

## Done

- Architecture document of the single agents, then of the teams.
- **Internal team** (assistant): leader and workers on local models, with local memory.
- **External team** (external agent): paid or local leader, local workers, web, no memory.
- **Fallback** to local models for a missing key or credit, limits, outages and time limits; budget per task; server switch.
- **Roles:** a leader can invent a role for each worker.
- **Tests** for access, fallback, hung workers, stopping, and random failures.
- **Benchmark** `scripts/benchmark-teams.ts`.

## Improvement rounds

1. Found: a paid model that answers empty was asked and paid again; the team was split a second time after a web search. Faster: a silent local model gets a second one beside it.
2. Found (stress test): a leader call that hangs could not be stopped; a paid model that hangs was never given up.
3. Faster: the last worker wraps up instead of holding up the others; a model is no longer given up after 45 seconds while others are tried.

## In progress

- Live benchmark: waits for the AI service to answer again.

## Known issues

- The free AI service is mostly down on 2026-12-23 (404, 503 or silence for all seven free chat models). The app's old agents are affected as well.
- Four extension tests fail (`extension.spec.ts:9`, `extension-runtime.spec.ts:159`, `local-ai.spec.ts:19` and `:254`); they failed before this branch too.
- Saving the external agent's settings from this branch adds the number of workers. A tab with the version that is live now cannot read those settings until it is updated.

## Benchmark

Simulated models (6 s a step, 2 s a search), research with four parts:

| Agents       | Time  | Calls |
| ------------ | ----- | ----- |
| Leader alone | 103 s | 13    |
| 3 workers    | 56 s  | 14    |
