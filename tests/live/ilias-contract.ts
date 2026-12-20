import { z } from 'zod';
const readPageUrl = z
  .string()
  .url()
  .refine((raw) => {
    const url = new URL(raw);
    if (
      url.origin !== 'https://ilias.studium.kit.edu' ||
      url.username ||
      url.password ||
      url.hash
    )
      return false;
    if (/^\/goto\.php\/(crs|fold|sess)\/\d+$/.test(url.pathname))
      return !url.search;
    return (
      url.pathname === '/ilias.php' &&
      [...url.searchParams.keys()].every((key) =>
        ['baseClass', 'ref_id'].includes(key),
      ) &&
      url.searchParams.get('baseClass') === 'ilRepositoryGUI' &&
      /^\d+$/.test(url.searchParams.get('ref_id') ?? '')
    );
  }, 'Use only a read-only KIT course, folder or session page. Downloads and action URLs are not allowed.');
export const liveContractSchema = z
  .object({
    favourites: z
      .array(
        z
          .object({
            id: z.string().regex(/^kit:crs:\d+$/),
            title: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5),
    pages: z
      .array(
        z
          .object({
            url: readPageUrl,
            documents: z
              .array(
                z
                  .object({
                    id: z.string().regex(/^kit:[a-z]+:\d+$/),
                    title: z.string().min(1).optional(),
                    uploadedOn: z
                      .string()
                      .regex(/^\d{4}-\d{2}-\d{2}$/)
                      .nullable()
                      .optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(30),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict();
