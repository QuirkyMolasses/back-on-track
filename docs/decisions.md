# Decisions for the agent teams

Made without asking, as requested. Each entry: what, and why.

1. **Budget for external calls in this session: none.** The task says `[X requests / $Y]`, a placeholder that was not filled in. Without a number the only safe reading is zero, and the service reports a credit of $0.00 anyway. External behaviour is tested with a simulated service.
2. **"Local model" means a model hosted by KIT** (`alias.*-local`, `kit.*`), as in the whole app so far. No model runs on the computer itself except the small file classifier.
3. **"External API" means the paid model APIs** (GPT, Claude, Gemini). Web search and reading pages through the browser extension stay as they are: the internal team itself has no web tool, but the app may still hand its leader pages for a question, as before, using only words the user typed.
4. **Baseline commit.** The branch starts from uncommitted work on `main`, so that work is the first commit. `supabase/.temp` is left out: it was modified before and is a tool's cache.
