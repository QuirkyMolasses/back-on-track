# Where things are

- `packages/domain`: rules and data shapes without any browser or server code. Start here for new behaviour; it is the easiest to test.
- `apps/web`: the app. `apps/worker`: the server. `apps/extension`: the Chrome extension. `apps/android`: the phone app around the website.

## Building blocks in `apps/web/src`

| Need                                               | Use                                                      |
| -------------------------------------------------- | -------------------------------------------------------- |
| A list in the vault whose changes show at once     | `vaultList` (`vault-list.ts`)                            |
| Show anything from the vault and keep it current   | `followVault` (`vault-changes.ts`)                       |
| One writer at a time across tabs                   | `locked` (`page-sync.ts`)                                |
| Check again on return, online and every 30 seconds | `checkRegularly` (`page-sync.ts`)                        |
| Something only the Android app can do              | `native-app.ts`                                          |
| A text                                             | `i18n/de.ts` and `i18n/en.ts`; a missing one fails `tsc` |

Reading vault content once is a bug: it goes stale when another device saves. Use `followVault`.

The whole vault is one decrypted database in memory, so its size decides how fast everything is. Commands work on `PrivateContentDatabase.from()`, which copies a table only when it is used: go through `rows()` and `replace()`, never write to `state.tables`. Do not store an answer that contains a list with every save; receipts (`_private_commands`) keep short answers only.

## Styles

`styles.css` lists the files in `styles/` in the order they apply; `mobile.css` comes after them. Colours, font and shadows are variables at the top of `styles/base.css`, for the light and the dark theme.

## Server

`apps/worker/src/index.ts` checks who is calling and what the account may do, then hands over to `routes/`. See [data security](security.md) for the rules new code has to follow.
