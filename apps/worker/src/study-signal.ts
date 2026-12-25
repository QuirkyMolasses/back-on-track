// The encrypted end of the running study time, for the account's phones.
import { z } from 'zod';
import { digest } from '../../../packages/push/src/index';
import { STUDY_READER } from '../../../packages/domain/src/study-signal';
import { ensure, type Admin } from './env';

const readerSchema = z
  .string()
  .regex(new RegExp(`^${STUDY_READER}[A-Za-z0-9_-]{43}$`));
const signalSchema = z
  .object({
    reader: readerSchema,
    content: z
      .string()
      .min(40)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict();

export async function saveStudySignal(
  db: Admin,
  userId: string,
  body: unknown,
) {
  const { reader, content } = signalSchema.parse(body);
  ensure(
    await db.from('study_signals').upsert(
      {
        user_id: userId,
        reader_hash: await digest(reader),
        content,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    ),
  );
}
/** The reader token of a phone, or null for any other caller. */
export function studyReader(request: Request) {
  const token = request.headers
    .get('authorization')
    ?.match(/^Bearer (.+)$/)?.[1];
  const reader = readerSchema.safeParse(token);
  return reader.success ? reader.data : null;
}
export async function readStudySignal(db: Admin, reader: string) {
  const found = await db
    .from('study_signals')
    .select('content')
    .eq('reader_hash', await digest(reader))
    .maybeSingle();
  ensure(found);
  return { content: (found.data?.content as string | undefined) ?? null };
}
