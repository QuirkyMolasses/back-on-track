// The way from a posting to its application form. The extension lists what is
// on the page, the assistant picks the next step, the extension takes it.
// Nothing about the user is entered on the way, and forms are never sent.
import {
  APPLICATIONS,
  type PageView,
  type PathContext,
  type PathMove,
} from '../../../packages/domain/src/applications';

export type Look = {
  tabId: number;
  /** The nonce its ids belong to. */
  nonce: string;
  page: PageView;
};
type Control = PageView['controls'][number];
type Step = { move?: PathMove | undefined; answer: string };

/** A page's text for the agent: how to apply is often said at its end. */
const shortText = (text: string) =>
  text.length <= APPLICATIONS.pageChars
    ? text
    : `${text.slice(0, 4_000)}\n…\n${text.slice(-1_900)}`;

/** Follows the assistant's steps until the form is there or the user is needed. */
export async function findForm(options: {
  open: () => Promise<Look>;
  press: (from: Look, control: Control) => Promise<Look>;
  decide: (path: PathContext) => Promise<Step>;
}) {
  const { open, press, decide } = options;
  let look = await open();
  /** What the pages on the way say, each in its latest state. */
  const texts = new Map<string, string>();
  const taken: PathContext['taken'] = [];
  const end = (remark: string, field: Control | null = null) => ({
    ...{ look, field, remark },
    posting: [...new Set(texts.values())]
      .join('\n\n')
      .slice(0, APPLICATIONS.posting),
  });
  for (let left = APPLICATIONS.steps; ; left--) {
    const { page } = look;
    texts.set(page.url, page.text);
    const { move, answer } = await decide({
      ...page,
      text: shortText(page.text),
      controls: page.controls.map(({ kind, label, to, type }, id) => ({
        ...{ id, kind, label },
        ...(to && { to }),
        ...(type && { type }),
      })),
      taken,
      stepsLeft: left,
    });
    const control =
      move && move.do !== 'user' ? page.controls[move.id] : undefined;
    if (move?.do === 'form' && control?.kind === 'field')
      return end(answer, control);
    if (move?.do === 'user' || !left) return end(answer);
    const note = (pressed: string, result: string) =>
      taken.push({ on: page.url, pressed, result });
    if (move?.do !== 'press' || !control || control.kind === 'field') {
      note('nothing', 'Your move named nothing on the page that fits it.');
      continue;
    }
    try {
      look = await press(look, control);
    } catch (error) {
      // Left for the user where it is, with the reason.
      return end(error instanceof Error ? error.message : answer);
    }
    note(
      control.label,
      JSON.stringify(look.page) === JSON.stringify(page)
        ? 'Nothing changed.'
        : look.page.url === page.url
          ? 'The page changed.'
          : 'It led to another page.',
    );
  }
}
