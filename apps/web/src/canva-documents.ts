// Makes one document from one of the user's designs: copies it, lets the
// assistant change words, and keeps only what still fits the layout.
import {
  CANVA,
  checkEdits,
  misfits,
  textBoxes,
  type ApplicationDesign,
  type DesignContext,
  type DesignEdit,
  type DocumentTemplate,
} from '../../../packages/domain/src/canva';
import type { CanvaCall } from './canva';

type Reply = {
  answer: string;
  edits?: DesignEdit[] | undefined;
  leaveOut?: string | undefined;
};

/** The edits that can be made, tried out in Canva without saving them. */
async function attempt(
  canva: CanvaCall,
  design: string,
  edits: DesignEdit[],
  title: string,
) {
  const { transaction, pages } = await canva({ do: 'open', design });
  const boxes = textBoxes(pages);
  const { valid, problems, texts } = checkEdits(boxes, edits);
  const tooLong = new Map<number, number>();
  for (const before of pages) {
    const mine = valid.filter(({ box }) => boxes[box]!.page === before.page);
    const named = before === pages[0];
    if (!mine.length && !named) continue;
    const { page } = await canva({
      ...{ do: 'edit', transaction, page: before.page },
      ...(named && { title }),
      edits: mine.map(({ box, find, replace }) => ({
        ...{ element: boxes[box]!.element, find, replace },
      })),
    });
    const now = new Map(page.elements.map(({ id, text }) => [id, text]));
    for (const { box } of mine)
      if (now.get(boxes[box]!.element)?.trim() !== texts.get(box)?.trim())
        throw new Error('Canva did not make the changes as they were asked.');
    for (const { element, over } of misfits(before, page))
      tooLong.set(boxes.find((box) => box.element === element)!.id, over);
  }
  return { transaction, boxes, valid, problems, tooLong };
}

/**
 * null with the reason if the document is not to be used. Every round starts
 * from the untouched copy, so nothing that failed stays behind.
 */
export async function documentFromDesign(options: {
  canva: CanvaCall;
  template: DocumentTemplate;
  application: string;
  name: string;
  files: string[];
  /** Said when the texts did not fit the design. */
  unfit: string;
  ask: (design: DesignContext) => Promise<Reply>;
}): Promise<{ made: ApplicationDesign | null; remark: string }> {
  const { canva, template, application, name, files, ask } = options;
  const { design } = await canva({ do: 'copy', design: template.design });
  const close = (transaction: string) => canva({ do: 'discard', transaction });
  const first = await canva({ do: 'open', design });
  await close(first.transaction);
  const boxes = textBoxes(first.pages);
  if (!boxes.length)
    throw new Error(`"${template.name}" has no text that can be changed.`);
  let problems: string[] = [];
  let wanted: DesignEdit[] = [];
  let asked = 0;
  let remark = '';
  for (let round = 1; ; round++) {
    const last = round > CANVA.rounds;
    if (!last) {
      const reply = await ask({
        ...{ name: template.name, about: template.about },
        boxes: boxes.map(({ id, page, text }) => ({ id, page, text })),
        files: files.slice(0, 20).map((label) => label.slice(0, 300)),
        ...(problems.length && { problems }),
      });
      if (reply.leaveOut) return { made: null, remark: reply.leaveOut };
      wanted = reply.edits ?? [];
      asked = wanted.length;
      remark = reply.answer;
    }
    const tried = await attempt(canva, design, wanted, name);
    problems = [
      ...tried.problems,
      ...[...tried.tooLong].map(
        ([box, over]) =>
          `Box ${box}: the new text is too long; it runs ${Math.ceil(over)} px into what stands below. Shorten it by at least a line.`,
      ),
    ].slice(0, CANVA.edits);
    const dropped = asked - tried.valid.length;
    if (!problems.length || (last && !tried.tooLong.size)) {
      // A CV is still right without a change. Anything else could go out
      // with words meant for another company.
      if (last && dropped && template.use !== 'cv') {
        await close(tried.transaction);
        return { made: null, remark: options.unfit };
      }
      await canva({ do: 'save', transaction: tried.transaction });
      return {
        remark,
        made: {
          ...{ id: crypto.randomUUID(), application, name, design },
          changes: tried.valid.map(({ find, replace }) => ({
            ...{ before: find, after: replace },
          })),
          dropped: last ? dropped : 0,
          preparedAt: new Date().toISOString(),
        },
      };
    }
    await close(tried.transaction);
    // After the last round, boxes that still do not fit stay as they were.
    if (round >= CANVA.rounds)
      wanted = tried.valid.filter(({ box }) => !tried.tooLong.has(box));
  }
}
