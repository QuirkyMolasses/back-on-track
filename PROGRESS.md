# Progress: agent teams

Branch `agent-teams`. Design: [docs/agent-architecture.md](docs/agent-architecture.md). Choices: [docs/decisions.md](docs/decisions.md).

## Done

- Baseline commit of the work that was live but uncommitted.
- Architecture document of the single agents.
- Internal team: leader, parallel workers with roles, local-only model client with fallback between local models, access tests.

## In progress

- External team.

## Known issues

- The free AI service is unstable at the moment: the default model answers `404 Model not found` or `503`, and parallel requests get `429`.
