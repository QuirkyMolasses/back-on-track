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
