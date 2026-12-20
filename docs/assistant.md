# Assistant and project memory

Sign in with your email link and unlock your account with its encryption password. On first sign-in to the assistant-enabled account, the app asks you to choose a password and encrypt your existing account content. The same unlock opens Assistant, Projects and course Learn for the session. If the browser already has assistant data protected by a different password, expand **Link existing assistant data** and enter that password once. This preserves existing documents, outbound records and preprompt. Reloading, signing out or locking the account clears the session keys.

In **Assistant**, choose the active project or course, or use the **Personal** workspace. Type a question or record up to 30 seconds. **Send recording** transcribes the audio and sends the transcript as the task. If answering fails after transcription, edit or resend the transcript. **Read aloud** sends the answer for speech generation. **Preprompt** sets the instructions included at the start of every agent user message. The saved preprompt is shared across workspaces on this browser.

## Documents and memory

Open **Project assistant** on a project card or **Learn** on a course page. Add PDF files with selectable text, DOCX, TXT, Markdown or CSV files up to 20 MB each. The browser extracts text locally. Project documents belong to that project or course, and global documents can be selected in any workspace. Checked sources are approved for the next run. Project uploads start checked, while global documents start unchecked. **Summarize selected** sends large collections in batches. The client joins the replies and displays the cited sources.

The agent receives only the current task, the shared system prompt, the saved preprompt and selected excerpts and memories. The app resolves the active workspace before reading context. The chat displayed on screen is session-only. Each request is self-contained and sends no earlier chat turns.

The agent may propose durable decisions, preferences or confirmed facts. Review each proposal and choose whether to save it to the active project. Corrections append revisions and preserve earlier versions. A saved project memory starts checked for use in that project. **Promote to global** asks for confirmation before copying a specific project revision. Later project edits leave the global copy intact until you promote again. Global memories start unchecked in each workspace. The agent has no tool or storage access, and application code validates all proposals before saving.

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

## Where information is stored

IndexedDB stores documents, memory revisions, preprompt and outgoing payloads encrypted on this device. The browser commits each outbound payload before decrypting it in memory for the HTTPS request. Storage failures block sending. The Worker forwards selected content over HTTPS. The configured AI service processes that content in readable form and applies its own retention policy. The agent requests that the service disable answer storage.

Documents, prompts and memories stay in this browser profile. Clearing site data removes them. The account password unlocks any local assistant data already linked to that account on the device. See the [account encryption guide](private-encryption.md) for cloud migration and existing browser caches.
