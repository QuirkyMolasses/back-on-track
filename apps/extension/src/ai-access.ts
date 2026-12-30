// The AI services this browser sends the app's requests to. KIT is known; any
// other address is allowed by the user in this extension's own menu, which no
// web page can reach.
import { z } from 'zod';
import { aiAddress } from '../../../packages/domain/src/ai-connection';

const ALLOWED = 'aiServices';
const ASKED = 'aiServiceAsked';
const stored = async () => {
  const values = await chrome.storage.local.get([ALLOWED, ASKED]);
  return {
    allowed: z.array(z.string()).catch([]).parse(values[ALLOWED]),
    asked: z.string().nullable().catch(null).parse(values[ASKED]),
  };
};

/** Whether requests may go there; if not, the menu asks the user. */
export async function mayAsk(url: string) {
  if (aiAddress(url)) return true;
  const { origin } = new URL(url);
  if ((await stored()).allowed.includes(origin)) return true;
  await chrome.storage.local.set({ [ASKED]: origin });
  return false;
}
/** What the menu shows: the allowed ones, and one that waits for an answer. */
export async function aiServices() {
  const { allowed, asked } = await stored();
  return { allowed, asked: asked && !allowed.includes(asked) ? asked : null };
}
export async function allowAiService(origin: string) {
  const { allowed } = await stored();
  await chrome.storage.local.set({
    [ALLOWED]: [...new Set([...allowed, origin])],
  });
  await chrome.storage.local.remove(ASKED);
}
export const forgetAiServices = () =>
  chrome.storage.local.remove([ALLOWED, ASKED]);
