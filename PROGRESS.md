# Progress: agent teams

## Summary

Both teams work, on the branch `agent-teams`. Nothing is deployed or pushed.

- **They are not faster yet.** In 12 side-by-side runs of a large writing task, the leader alone took a median of about 264 s and the team with 4 workers about 362 s. The team won 6 of the 12, only when the leader alone was slow as well (over 330 s).
- **Access rules hold**, in code and in tests: the internal team cannot reach an external model, the external team gets no memory, and only its leader can use paid models.
- **The fallback works:** without key, credit or service the leader goes on locally in the same step. Tested with simulated failures only; no external model was called (the budget in the task was a placeholder).
- **To decide:** the number of workers. It is 3 for both teams; 0 in the settings makes a leader work alone, which was the faster choice for most tasks measured here.

Design: [docs/agent-architecture.md](docs/agent-architecture.md). Choices: [docs/decisions.md](docs/decisions.md).

## Done

- Architecture document of the single agents, then of the teams.
- **Internal team** (assistant): leader and workers on local models, with local memory.
- **External team** (external agent): paid or local leader, local workers, web, no memory.
- **Fallback**, budget per task, and a server switch for external models.
- **Roles:** a leader can invent a role for each worker.
- **Tests:** 790 unit tests pass, including access, fallback, hung workers and random failures. Browser tests: 100 pass, 4 fail (see known issues).

## Why the teams are not faster

- One reply of the local model can hold several chapters, so a leader alone needs only 6 to 14 calls for a whole paper. The team needs 7 to 51.
- The leader waits for the slowest worker and then spends one to five minutes checking and merging.
- The service was unstable all evening. The same call took 2 s or 200 s, so single runs say little.
- The benchmark's web has only three pages. Workers' extra research cannot pay off there; with real sources it may. That was not measured.

## Benchmark

`scripts/benchmark-teams.ts`, 2026-12-23, free local models, both variants started at the same time.

Large paper (eight chapters), seconds. The code changed between the rounds:

| Round | Alone | 4 workers |
| ----- | ----- | --------- |
| 5     | 386   | 299       |
| 6     | 433   | 381       |
| 6     | > 600 | 426       |
| 7     | 96    | 222       |
| 7     | 132   | 366       |
| 8     | 518   | 357       |
| 8     | 193   | 332       |
| 9     | 153   | 387       |
| 9     | 133   | 447       |
| 9     | 516   | 510       |
| 10    | 335   | 320       |
| 10    | 61    | 358       |

One more pair in round 8 is left out: the leader alone stopped after announcing its plan (fixed since).

Small comparison: 27 s alone against 320 s with 3 workers at first. After the changes the leader often does it alone (32 s and 44 s); when it splits, it takes 83 to 222 s against 45 to 190 s alone.

Internal team: normal questions are answered by the leader in one call, as before. Asked to split, three workers and the merge took 39 s in all.

Simulated models with fixed delays: 103 s alone, 56 s with 3 workers. This is what the scheduling could gain if all parts were equally long.

## Improvement rounds

1. Found: a paid model that answers empty was paid again; the team was split a second time after a web search. A silent local model gets a second one beside it.
2. Found by the stress test: a leader call that hangs could not be stopped; a paid model that hangs was never given up.
3. The last worker wraps up instead of holding up the others.
4. Nothing found (1,200 random runs, search for keys in the branch).
5. Workers searched in circles; they now stop. Only large tasks are split.
6. Circular searches end in code; all parts are given out at once.
7. Found: models that refuse at once used up the tries, so a working one was never asked.
8. Found: a mere announcement ended the task as if it were the answer. Workers write sooner; calls per paper fell from 34–49 to 7–20 in that round.
9. No new bug, no speedup. The leader no longer searches in circles either.
10. No new bug, no speedup (another 1,200 random runs).
11. No new bug; the internal split was checked with real models. Stopped here.

## Known issues

- Teams are slower than one agent for most tasks measured (above).
- Four extension tests fail (`extension.spec.ts:9`, `extension-runtime.spec.ts:159`, `local-ai.spec.ts:19` and `:254`); they failed before this branch too.
- Saving the external agent's settings from this branch adds the number of workers. A tab with the version that is live now cannot read those settings until it is updated.
- When a model is replaced by another local one, the screen still names the configured one.
