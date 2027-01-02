# Data security

What the app promises under **Settings → Data security**, and where the code keeps each promise. The texts are in `apps/web/src/data-security-texts.ts`; change them together with the code and this page. Details: [content encryption](private-encryption.md), [integration](integration-security.md), [assistant](assistant.md), [Android](android.md).

| Promise                                                     | Kept by                                                                                            | Checked by                                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Content is encrypted in the browser, the password stays     | `packages/domain/src/vault-crypto.ts`, `apps/web/src/private-vault-controller.ts`                  | `tests/vault-crypto.test.ts`, `tests/private-vault-database.test.ts`                               |
| With approvals on, every account must encrypt               | `requiresEncryption` in `apps/worker/src/index.ts`, triggers in `202611270001_private_vault.sql`   | `tests/account-approvals.test.ts`                                                                  |
| Accounts are separate; every table has row-level security   | `identity()` in `apps/worker/src/index.ts`, the migrations                                         | `tests/account-deletion.test.ts`                                                                   |
| New accounts need an approval                               | `apps/worker/src/approvals.ts`                                                                     | `tests/account-approvals.test.ts`                                                                  |
| Deleting an account deletes everything                      | `apps/worker/src/account.ts`, `apps/web/src/forget-device.ts`                                      | `tests/account-deletion.test.ts`, `tests/forget-device.test.ts`, `tests/e2e/data-security.spec.ts` |
| Logs hold no content and no list of requests                | `loggable()` in `apps/worker/src/env.ts`, `invocation_logs` in `wrangler.jsonc`                    | `tests/account-deletion.test.ts`                                                                   |
| The page talks only to its server, database and Privatemode | `apps/web/public/_headers`, completed by `apps/web/vite.config.ts`                                 | the build: `apps/web/dist/_headers` names one database                                             |
| The AI service is asked not to store text requests          | `store: z.literal(false)` in the request schemas                                                   | the schema tests                                                                                   |
| The assistant searches the web only with the user's words   | `packages/domain/src/web-search.ts`                                                                | `tests/web-search.test.ts`                                                                         |
| Emails leave only after the user's click                    | `sendMail` in `apps/web/src/mails.ts`, `Mails.tsx`; fixed servers in `packages/domain/src/mail.ts` | `tests/mail.test.ts`, `tests/e2e/assistant-mail.spec.ts`                                           |
| The server cannot read emails or the mailbox password       | `apps/web/src/mail-tls/tls.ts`, `apps/worker/src/mail-relay.ts`                                    | `tests/mail-tls.test.ts`                                                                           |
| Canva's texts and access pass the server but are not kept   | `apps/worker/src/canva.ts`, the access lies in the vault (`apps/web/src/canva.ts`)                 | `tests/canva.test.ts`, `tests/e2e/canva.spec.ts`                                                   |
| In Canva only words of a copy change                        | `canvaRequestSchema` in `packages/domain/src/canva.ts`, `apps/web/src/canva-documents.ts`          | `tests/canva.test.ts`                                                                              |
| The extension gets no password or main key                  | `publishExtensionConfiguration()` in the vault controller                                          | `tests/extension-private-sync.test.ts`                                                             |
| The server cannot read when study time ends                 | `packages/domain/src/study-signal.ts`, the secret lies in the vault                                | `tests/study-signal.test.ts`                                                                       |
| Signal names and times stay on the phone                    | `apps/android/src/app/backontrack/Contacts.java`, `apps/web/src/useContacts.ts`                    | –                                                                                                  |

## Rules for new code

- Content goes through the vault (`vaultList`, `followVault`, `vault.api`), never into a readable table or readable browser storage.
- A new table needs row-level security and a foreign key to the account with `on delete cascade`; `tests/account-deletion.test.ts` fails otherwise.
- A new browser database starts with `back-on-track-` and carries the account in its keys, so that deletion finds it.
- Never log request bodies or raw error objects on the server; use `loggable()`.
- A new outside address needs a reason, a change in `_headers` and a sentence in the settings.

## Limits

- Email address, approval, times, sizes, connected devices and the reminder time are readable on the server.
- What the assistant is asked goes from the device straight to the AI service, which reads it; the app cannot check what it stores. Privatemode's models get it encrypted for attested enclaves only. The app's host still delivers the code that does this.
- Backups of the database provider keep deleted accounts until they expire; content in them is encrypted. A copy made before an account activated encryption would be readable.
- Emails to offices, their answers and the mailbox's app password are encrypted between the device and the mail provider. The server carries the connection and sees only which provider, when and how much. The mail provider keeps the emails.
- Canva's interface refuses requests from web pages, so the Worker relays them and, unlike with emails, can read them: the texts and PDFs of the designs and the access to the Canva account, for the length of a request. It neither stores nor logs them. The access allows reading and changing every design of that account; that only copies are changed is kept by this app, not by Canva.
- An unlocked device, malware or a manipulated browser extension can read unlocked content.
- There has been no independent security audit.
- Settings → **Companies and what they can see** (`apps/web/src/privacy-partners.ts`) lists every outside party. Change it together with the code.
