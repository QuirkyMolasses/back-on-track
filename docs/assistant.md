# Assistant and project memory

Sign in with your email link and unlock your account with its encryption password. On first sign-in to the assistant-enabled account, the app asks you to choose a password and encrypt your existing account content. The same unlock opens Assistant, Projects and course Learn for the session. If the browser already has assistant data protected by a different password, expand **Link existing assistant data** and enter that password once. This preserves existing documents, outbound records and preprompt. Reloading, signing out or locking the account clears the session keys.

In **Assistant**, choose the active project or course, or use the **Personal** workspace. Type a question or record up to 30 seconds. **Send recording** transcribes the audio and sends the transcript as the task. If answering fails after transcription, edit or resend the transcript. **Read aloud** sends the answer for speech generation. **Preprompt** sets the instructions included at the start of every agent user message. The saved preprompt is shared across workspaces on this browser.

## Documents and memory

Open **Project assistant** on a project card or **Learn** on a course page. Add PDF files with selectable text, DOCX, TXT, Markdown or CSV files up to 20 MB each. The browser extracts text locally. Project documents belong to that project or course, and global documents can be selected in any workspace. Checked sources are approved for the next run. Project uploads start checked, while global documents start unchecked. **Summarize selected** sends large collections in batches. The client joins the replies and displays the cited sources.

The agent receives only the current task, the shared system prompt, the saved preprompt and selected excerpts and memories. The app resolves the active workspace before reading context. Each request is self-contained and sends no earlier chat turns.

## Chat history and background answers

Every finished question and answer is recorded in the account's encrypted vault, like all other account content: it is encrypted in the browser with the account key, which only your encryption password unlocks, and synchronizes to your other devices. The **Earlier chats** panel on the left of the assistant lists the saved chats of all workspaces, newest first, each with its workspace and date. Click one to continue it (the assistant switches to its workspace), start a new chat, or delete one. The panel closes and opens with the panel button; this browser remembers the choice. Spoken audio is not kept. The newest 200 chats are kept, up to about 3 MB in total; the least recently used chats are dropped first. Signed-out local use keeps chats only on screen.

A question keeps running when you open another page or workspace. When the answer is ready and you are not on the Assistant page, the app shows a notice with an **Open** button, and, if you allowed notifications when sending, the system shows a notification. The notification says only that an answer is ready, never its content. Locking the account stops running questions.

The agent may propose durable decisions, preferences or confirmed facts. Review each proposal and choose whether to save it to the active project. Corrections append revisions and preserve earlier versions. A saved project memory starts checked for use in that project. **Promote to global** asks for confirmation before copying a specific project revision. Later project edits leave the global copy intact until you promote again. Global memories start unchecked in each workspace. The agent has no tool or storage access, and application code validates all proposals before saving.

## Links, attached files and written documents

**Links.** A public HTTPS link in a question (up to three) is opened by the browser extension, without cookies or logins, and read for that question: web pages as text, PDF and Word files as files that the browser extracts locally like an upload. Each page or file gives the agent at most 20,000 characters as `reference.links`, marked as untrusted data to cite by URL; the pages appear under the answer's sources. Links need the extension's web permission (**Websuche erlauben**). A link that cannot be read is named in a note under the answer; the question is still answered.

**Attached files.** The paperclip in the message field adds PDF, DOCX, TXT, Markdown or CSV files to the active workspace's documents, encrypted in this browser like any other document, and selects them. The chips above the message field show which documents the next question reads; the × stops using one (it stays in the workspace's documents, see Assistant settings).

**Written documents.** Asking for a document (notes, a summary sheet, a plan, a letter…) makes the agent return it in Markdown next to a short answer. The app sends this instruction with every request, whatever system prompt is set. The document appears as a card under the answer, formatted, with buttons to download it as `.md`, copy the Markdown, print it or save it as PDF (the browser's print dialog), or add it to the workspace's documents so later questions can use it. Documents are saved with the chat. Answers themselves are shown as formatted Markdown too; the app builds the formatting itself and never inserts HTML from the model, and links open only `https`, `http` and `mailto` addresses.

Markdown is the format because it is plain readable text, the format models write most reliably, opens in any notes app (Obsidian, Notion, GitHub, VS Code), and prints to a clean PDF. The default reply length is 6,000 tokens (settings still on the old 2,000 move to it), so documents fit; raise it in Assistant settings for longer ones (up to 16,000).

## Web search

The assistant decides by itself when a question needs the web; there is no switch. When the browser extension (version 1.13 or newer, paired with the account) is available, each request tells the agent that it may ask for a search. If a good answer needs current or outside information that it does not have (news, prices, schedules, recent events, facts it is unsure of), the agent replies with a search query instead of an answer. The app then searches and asks again with the pages; one search per question at most, and questions that need no web cost no extra request:

1. Only words the user typed in this chat reach the search engine: the app keeps the words of the agent's query that appear in the user's questions of this chat (at most 300 characters) and drops the rest, falling back to the question itself. Memory, documents and earlier answers can never be part of a search.
2. The extension asks DuckDuckGo's HTML results page and reads the first three public HTTPS results, without cookies or logins. If DuckDuckGo answers that quick request with a check page, the extension opens the same results page in an inactive tab, reads it and closes the tab again. Addresses with IP numbers, local names, other ports or credentials are skipped.
3. Each page's readable text (at most 6,000 characters) joins the agent request as `reference.web`, with a note that it is untrusted data to be cited by URL. The pages appear as links under the answer's sources.

Before the first search, allow it once in the extension's menu (**Websuche erlauben**); Chrome then asks to confirm access to HTTPS websites. If the extension is missing, not allowed, or the search still finds nothing, the question is answered without the web and a note under the answer says why (including the extension's short technical reason). Such answers are saved to the chat history like any other.

The info button in the assistant's header explains these steps in plain language.

## Configure or switch the provider

Use the existing Worker configuration or set these server-side values in the gitignored `.dev.vars` for local development.

```dotenv
ASSISTANT_API_BASE_URL=https://your-assistant-service.example/api/v1
ASSISTANT_API_KEY=your-assistant-api-key
ASSISTANT_CHAT_MODEL=your-answer-model-id
ASSISTANT_USER_ID=your-supabase-user-uuid
```

Run `npm run dev:worker` and `npm run dev` in separate terminals. The default agent uses `ASSISTANT_COURSE_MODEL` when configured and falls back to `ASSISTANT_CHAT_MODEL`. To configure the agent independently of transcription and speech, set all three of the following together.

```dotenv
ASSISTANT_AGENT_BASE_URL=https://your-answer-service.example/api/v1
ASSISTANT_AGENT_API_KEY=your-answer-api-key
ASSISTANT_AGENT_MODEL=your-answer-model-id
```

The answer service must support the HTTPS `chat/completions` interface with system and user messages and ordinary text replies. Switching those three settings changes the answer provider. The next request carries the same prompt and selected memory from the browser, so switching requires no model-side data migration. The existing audio configuration can use `ASSISTANT_TRANSCRIPTION_MODEL`, `ASSISTANT_SPEECH_MODEL` and `ASSISTANT_SPEECH_VOICE` when the service requires them.

Store production settings in the Worker environment. Keep service URLs, credentials and model selection out of the web client. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

## Projects, follow-up questions and the daily check-in

**Project offers.** When a question is about a new undertaking (an application, a thesis, a move…), the agent may return a project next to its answer: a name, start and deadline, and deliverables with due dates. It appears as a card under the answer, where every field can be changed and deliverables added or removed; **Create project** adds it to Projects, **Dismiss** drops it. Nothing is created without that click. The agent receives today's date and the ongoing projects (names, dates, deliverables and whether they are done; no ids), so it can plan around them and does not offer a project that exists.

**Follow-up questions.** When it lacks something that matters for a good answer, the agent may ask questions: a few in a chat, and in a daily task as many as it really needs. Each appears as a card with an answer field; the answer is saved and sent on as the next message. Questions and answers are stored in the encrypted vault (`assistant_questions`) and the latest 30 are sent with later questions, so the agent does not ask the same thing twice.

**Due dates.** Deliverables have an optional due date (Projects → edit a deliverable); overdue open ones are shown in red.

**Daily check-in.** The overview shows **Today's check-in**: open deliverables that are overdue or due within a week and project deadlines within two weeks, plus the number of unanswered questions. It is computed in the browser from the decrypted projects. When notifications are allowed, opening the app shows the summary once a day as a notification on that device. Under **Notifications → Daily check-in** a daily push can be set for a time of day: the server stores only on/off, the time and the time zone, and the push only says that the check-in is ready, because the server cannot read the encrypted projects.

**Daily tasks.** A project can have up to ten daily tasks (Projects → **Daily tasks**), and the assistant can include them in a project offer. A task without websites is a daily reminder: its text appears on the overview each day until marked **Done**. A task with up to three public `https://` pages is a daily check: the first time the app is open on a day, the paired browser extension reads those pages (without cookies), the browser compares each page with the text it had at the last check, and the lines that are new are kept. When the assistant is unlocked and something is new, it summarizes the new lines according to the task's note ("what to look for"); the pages go to it marked as untrusted, as with links. The result appears on the overview under **Daily tasks** to read and mark as read, and a notification says how many tasks found something new. A check that found nothing (no new lines, or none the assistant considers relevant) is stored but neither shown nor notified; a page that could not be read is shown. **Check now** in Projects runs a check immediately. When the assistant is missing something for a daily check, its questions appear on the overview under **Today's check-in**, with the task's name; there is no limit per day, but nothing is asked twice. Once the last open question of a task is answered or skipped, the task goes on at once with the answers and its new result replaces the earlier one (only while the app is open). All of it runs in the browser: the server never sees the tasks, pages or results, which are stored in the encrypted vault (`routine_runs`, the latest 300; `routine_pages`, the last text of each page). Checks run only while the app is open; the daily check-in push is the reminder to open it. Paused tasks and projects that have not started or are past their deadline do not run.

**Applications.** When a daily check finds something to apply to, the assistant returns it with its link, and the overview asks about each one under **Applications found**. Only links that were on the pages read are accepted, and nothing is offered twice. **Yes, fill it in** makes the browser extension (1.18 or newer) open the page in a tab of your browser, with your own logins, and follow its "Apply" link once if needed. The form's text and the labels of its empty, visible fields go to the assistant together with the project's documents, memory and answered questions; it returns values only for what it knows, and the extension writes them into the form and brings the tab to the front. Fields you filled are never overwritten. Files, required checkboxes and unknown fields are listed as still open. **The app never submits a form**: you check and send it, then mark it with **I have sent it**. If the site needs a login or a button press first, do that in the tab and click **Fill in again**. The extension fills only tabs it opened for an application. Offers and decisions are stored in the encrypted vault (`applications`, the latest 500). A website can read what is typed into its form, so say yes only to sites you would apply on.

**Your saved data.** Settings → **Your saved data** shows every table of the encrypted vault as JSON, decrypted in the browser, plus the encrypted record the server keeps (with the ciphertext shortened), and downloads the tables as JSON. The inbox private key is shown as `(hidden)`. It also lists what the server can read: account and approval, push devices, extension connections, notification settings and the check-in time.

## External agent

The button in the assistant's header switches to the **external agent**, a researcher for long tasks such as a thesis. It is separate from the assistant: it never receives courses, projects, documents, the assistant's memory, chats or preprompt, and nothing else reads its data. Its chats, memory and settings are three tables of the encrypted vault (`external_chats`, `external_memory`, `external_settings`) behind the one local route `/api/external`.

A task runs in up to 60 steps in the browser (`external-store.ts`), also while another page of the app is open; closing the tab stops it, and **Continue** resumes from the saved state. Each step is one model reply with tags for its actions (`packages/domain/src/external-agent.ts`): search, read a page, keep a note, write a section, remember, change the model, finish. Every step's prompt is rebuilt from the notes, the document outline, the memory and the results of the last two steps, so it has a fixed upper size. Pages are read only if their address came from the user, a result or a page already read. Web access uses the browser extension as in **Web search**; its searches are sent without asking.

The preprompt is shown and editable in the agent's settings; the fixed part that describes the tags is shown there too. Files cannot be attached yet.

The Worker passes the model's stream on untouched and the browser reads it, because decoding it would exceed the Worker's computing time per request. A reply whose connection breaks off keeps what arrived, and the next step continues there.

It starts with the same local model as the assistant. The Worker offers the provider's priced `alias.*` models, or those listed in the optional `ASSISTANT_EXTERNAL_MODELS` (comma-separated), and the agent may switch to one. The remaining credit (LiteLLM `/key/info`) is always shown above the chat; the service books costs about a minute late, so the page subtracts them at once. A step on a paid model is only started if its highest possible cost fits the limit per task (default $0.50) and the credit. Without credit, or when the provider refuses, the local model continues. Requests to paid models send the task, notes, memory and document text to that provider; they can be switched off in the settings. The credit belongs to the provider key: a budget of $0 there means only the local model can be used.

## Where information is stored

IndexedDB stores documents, memory revisions, preprompt and outgoing payloads encrypted on this device; recorded chats are in the encrypted account vault. The browser commits each outbound payload before decrypting it in memory for the HTTPS request. Storage failures block sending. The Worker forwards selected content over HTTPS. The configured AI service processes that content in readable form and applies its own retention policy. The agent requests that the service disable answer storage.

Documents, prompts and memories stay in this browser profile. Clearing site data removes them. The account password unlocks any local assistant data already linked to that account on the device. See the [account encryption guide](private-encryption.md) for cloud migration and existing browser caches.

## When a request fails

Errors name the cause and, for provider refusals, its HTTP status and error code:

- **The service gave up before the model started answering (HTTP 504/524).** A gateway in front of the model stopped waiting while the model was still reading a long message. Try again; shorten the message or reduce _Document text per request_ if it repeats.
- **Temporarily unavailable (HTTP 500/502/503/529).** The service was overloaded or restarting. The Worker already retried once.
- **Too long for the model (413).** The message plus selected documents and memories exceed the model's context window.
- **Too many requests / usage limit (429).** Rate limit or exhausted quota at the provider.
- **Could not process the request (HTTP …, code).** Any other refusal; the code says what the provider objected to.

The Worker logs each failure's status and error code (never message content) in Cloudflare Workers Logs.
