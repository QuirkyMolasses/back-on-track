// "Work until I stop you": then only the user ends the work, neither the
// agent, which likes to think it is done, nor a rule of the app. The app only
// guesses the wish from the words; the agent may say that it guessed wrong, or
// that the user has had enough (`stop` in its reply).
const WISHES = [
  /\b(?:until|till|unless) i (?:\w+ ){0,3}?(?:stop|tell|say|prompt|interrupt|ask|end|cancel)/,
  /\b(?:do not|don.?t|never) (?:ever )?stop (?:until|till|unless|working|researching|searching|on your own|by yourself|yourself)/,
  /\b(?:work|research|search|continue|keep going|go on|run)\b[^.!?\n]{0,40}\b(?:non-?stop|endlessly|indefinitely|without (?:ever )?stopping|forever)/,
  /\bbis ich (?:\S+ ){0,4}?(?:stopp|anhalt|unterbrech|aufhör|(?:dir|es|was|etwas) (?:\S+ )?(?:sag|schreib)|abbrech)/,
  /\bhör (?:\S+ ){0,2}?nicht (?:von (?:selbst|allein|alleine) )?auf\b/,
  /\b(?:such|recherchier|arbeit|mach)\S*\b[^.!?\n]{0,40}\b(?:ohne (?:anzuhalten|aufzuhören|unterbrechung)|nonstop|endlos)/,
  /\bben (?:\S+ ){0,3}?(?:durdur|dur de|diyene|söyleyene|yazana|kesene)/,
  /\bdurmadan (?:\S+ ){0,3}?(?:araştır|çalış|devam|ara)/,
];

/** Whether the user asked for work that ends only when they stop it. */
export const untilStopped = (text: string) => {
  const plain = text.toLowerCase().replace(/\s+/g, ' ');
  return WISHES.some((wish) => wish.test(plain));
};

export const UNTIL_STOPPED_NOTE =
  'The app guessed from the words of the user that they want you to work until they stop you. Check that first, and again with every message in reference.added. If they did not ask for it (the words meant something else or stand in a text they pasted), or have written since that it is enough, end now: return the complete final answer, no "search", "read" or "open", and "stop" with the reason in a few words. Never use "stop" because you feel finished or find nothing new. Otherwise only they end it; you are never finished. Every reply has to go on: return "search", "read" or "open", and "notes" with what you found. When a topic is exhausted, take the next one: go deeper into a note, follow a link between two notes, check a deadline or a fact on the official page, or begin a neighbouring topic the user would care about. Keep the plan in "brief". About every fifteen replies, and whenever a larger topic is done, return a complete report of the best findings so far as "answer" without "search", "read" and "open"; it replaces reference.report, is what the user gets when they press Stop, and the app then asks you to go on.';
