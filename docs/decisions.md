# Decisions for the agent teams

Made without asking, as requested. Each entry: what, and why.

1. **Budget for external calls in this session: none.** The task says `[X requests / $Y]`, a placeholder that was not filled in. Without a number the only safe reading is zero, and the service reports a credit of $0.00 anyway. External behaviour is tested with a simulated service.
2. **"Local model" means a model hosted by KIT** (`alias.*-local`, `kit.*`), as in the whole app so far. No model runs on the computer itself except the small file classifier.
3. **"External API" means the paid model APIs** (GPT, Claude, Gemini). Web search and reading pages through the browser extension stay as they are: the internal team itself has no web tool, but the app may still hand its leader pages for a question, as before, using only words the user typed.
4. **Baseline commit.** The branch starts from uncommitted work on `main`, so that work is the first commit. `supabase/.temp` is left out: it was modified before and is a tool's cache.
5. **Other local models step in when one fails.** The service sometimes loses a model (`404`, `503`, `429`). The local client then tries up to two more local models, and rests a failed one for a minute. Order: the configured model, `ASSISTANT_LOCAL_MODELS` if set, then the service's free local chat models. `alias.router-local` is left out, because it picks its target itself.
6. **An unknown model name counts as external.** The internal team refuses to start on it. A local model with another kind of name can be declared in `ASSISTANT_LOCAL_MODELS`; known external names are refused even there.
7. **The internal leader decides whether to split.** Most chat questions are answered in one call, as fast as before. Forcing a split would make them slower.
8. **Daily checks and form filling use the leader alone.** They are one small structured request each; there is nothing to split.
9. **Leaders may invent roles** (asked for during the work). A role is text in a worker's instructions. It never changes models, tools or access.
10. **The single agents stay next to the teams:** the route `/api/assistant/agent` and the external agent's route remain for open tabs, and 0 workers makes a leader work alone like the old agent.
11. **The external team has no memory at all.** The old external agent kept a notebook about the user across chats. "No agent in this team may read or write local memory" is taken strictly, so the team gets no handle to it. What was saved stays stored, visible and deletable in the settings. Lasting wishes can go into the preprompt. Within one chat, earlier turns, notes and the document are still passed along; that is the task itself, written by the user's screen and not by an agent.
12. **When the leader uses an external model by itself:** for the first step (plan and split) and for the step after workers return (judge and merge). It takes the dearest model the budget still allows, as a stand-in for the most capable. Everything else is local unless the leader switches.
13. **Fallback:** a refusal (no key, no credit, switched off) closes external models for the rest of the task at once; rate limits, outages and time limits close them after two in a row. The same step is repeated locally, so nothing is lost.
14. **Budget per task:** the existing limit in dollars, plus at most 20 external calls. The highest possible price is reserved before a call.
15. **`ASSISTANT_EXTERNAL=off`** on the server switches external models off for everything. The default is unchanged.
16. **Workers of the external team may use the web.** Research is their purpose, and the web is neither a paid model nor local memory. They only open addresses the team has seen.
17. **Two workers with the same section title** both keep their text; the second gets the worker's name added.
18. **No deployment from this branch.** It is a large change that should be looked at first.
19. **A silent local model gets company.** If a streaming model has not begun after 15 seconds, a second one starts beside it, and later a third. The first to answer wins and the others are stopped. This costs an extra free request now and then and saves up to minutes.
20. **The last worker is asked to wrap up** once all others are done (it always gets at least four steps, and then two more). Its work is kept, and the leader can hand out what is missing.
21. **Workers' reports are cut** to 12,000 characters each, and 80,000 (internal) or 90,000 (external) together, so the leader's request stays within what local models can read.
22. **The benchmark uses invented pages and reports**, unique prompts (the service caches repeated ones) and never an external model. Without `--live` it simulates the models, which measures only how well the team runs things in parallel.
23. **Three workers stay the default** although the leader alone was faster in most runs, because the teams were asked for and the measurements come from one evening with an unstable service. The leaders are told to split only large tasks, and 0 workers is one setting away.
24. **An agent that searches in circles is stopped in code:** after two rounds of searches without a new page, and a worker after three rounds in any case.
