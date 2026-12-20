import { z } from 'zod';
import { dateSchema } from './model';
import { externalInventoryUrl } from './inventory-address';

export const inventoryAddressSchema = z
  .object({
    id: z
      .string()
      .max(2010)
      .regex(
        /^(?:kit:(?:crs|fold|sess|grp|exc|file|lm|htlm|webr):\d+|web:https?:\/\/.+)$/,
      ),
    type: z.enum([
      'crs',
      'fold',
      'sess',
      'grp',
      'exc',
      'file',
      'lm',
      'htlm',
      'webr',
      'page',
    ]),
    title: z.string().trim().min(1).max(300),
    url: z.string().max(2000),
  })
  .strict()
  .refine(
    (v) =>
      (v.id.startsWith('web:') &&
        ['file', 'page'].includes(v.type) &&
        externalInventoryUrl(v.url) === v.url &&
        v.id === `web:${v.url}`) ||
      (v.id.split(':')[1] === v.type &&
        v.url ===
          `https://ilias.studium.kit.edu/goto.php/${v.type}/${v.id.split(':')[2]}`),
    'Ungültige ILIAS-Adresse',
  );
export const inventoryEntrySchema = inventoryAddressSchema.safeExtend({
  parentIds: z
    .array(
      z
        .string()
        .max(2010)
        .refine(
          (id) =>
            /^kit:(?:crs|fold|sess|grp|exc|lm|htlm|webr):\d+$/.test(id) ||
            (id.startsWith('web:') &&
              externalInventoryUrl(id.slice(4)) === id.slice(4)),
        ),
    )
    .max(40),
  folderPath: z.array(z.string().max(300)).max(40),
  uploadedOn: dateSchema.nullable(),
  modifiedOn: dateSchema.nullable(),
});
export type InventoryEntry = z.infer<typeof inventoryEntrySchema>;
export const inventoryPageUrlSchema = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      if (externalInventoryUrl(value) === value) return true;
      return (
        url.origin === 'https://ilias.studium.kit.edu' &&
        !url.username &&
        !url.password &&
        !url.hash &&
        (/^\/goto\.php\/(?:crs|fold|sess|grp|exc|lm|htlm|webr)\/\d+\/?$/.test(
          url.pathname,
        ) ||
          url.pathname === '/ilias.php') &&
        ![...url.searchParams.keys()].some((key) =>
          /session|token|auth|password|phpsessid/i.test(key),
        ) &&
        !['cmd', 'cmdClass', 'baseClass'].some((key) =>
          /logout|login|download|delete|remove|leave|enrol|create|subscribe|join|save|edit|sendfile/i.test(
            url.searchParams.get(key) ?? '',
          ),
        )
      );
    } catch {
      return false;
    }
  }, 'Keine unterstützte ILIAS-Leseadresse');
export const inventoryPageReadSchema = z
  .object({
    url: inventoryPageUrlSchema,
    title: z.string().max(300),
    readAt: z.string().datetime().nullable(),
    links: z.array(inventoryAddressSchema).max(10000).optional(),
    nextPages: z
      .array(
        z
          .object({ url: inventoryPageUrlSchema, title: z.string().max(300) })
          .strict(),
      )
      .max(10000)
      .optional(),
  })
  .strict();
export const fileScanProgressSchema = z
  .object({
    startedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    pages: z.array(inventoryPageReadSchema).max(10000),
    pending: z
      .array(
        z
          .object({
            url: inventoryPageUrlSchema,
            title: z.string().max(300),
            error: z.string().max(1000).optional(),
          })
          .strict(),
      )
      .max(10000),
    failure: z
      .object({ url: inventoryPageUrlSchema, message: z.string().max(1000) })
      .strict()
      .nullable(),
  })
  .strict();
export const fileScanDetailsSchema = fileScanProgressSchema.extend({
  courseSourceId: z.string().regex(/^kit:crs:\d+$/),
  complete: z.boolean(),
  entries: z.array(inventoryEntrySchema).max(10000),
  warnings: z.array(z.string().max(1000)).max(100),
});
export const savedFileDetailsSchema = z.object({
  courseSourceId: z.string().regex(/^kit:crs:\d+$/),
  baselineAt: z.string().nullable(),
  latest: fileScanDetailsSchema.nullable(),
  entries: z.array(inventoryEntrySchema).max(10000),
});
export type FileScanDetails = z.infer<typeof fileScanDetailsSchema>;
export const fileCheckStatusSchema = z.object({
  course_source_id: z.string().regex(/^kit:crs:\d+$/),
  revision: z.number().int().nonnegative(),
  baseline_at: z.string().nullable(),
  last_checked_at: z.string().nullable(),
  last_success_at: z.string().nullable(),
  last_error: z.string().nullable(),
  file_count: z.number().int().nonnegative(),
});
export const fileCheckRequestSchema = z
  .object({
    version: z.literal(1),
    accountId: z.string().uuid(),
    requestId: z.string().uuid(),
    courseSourceId: z.string().regex(/^kit:crs:\d+$/),
    baseRevision: z.number().int().nonnegative(),
    complete: z.boolean(),
    entries: z.array(inventoryEntrySchema).max(10000),
    warnings: z.array(z.string().max(1000)).max(100),
    scan: fileScanProgressSchema.optional(),
  })
  .strict()
  .refine(
    (v) => new Set(v.entries.map((e) => e.id)).size === v.entries.length,
    'Doppelte Inventar-IDs',
  );
export const fileCheckEventSchema = z.object({
  id: z.string().uuid(),
  key: z.string(),
  courseId: z.string().uuid().nullable(),
  courseSourceId: z.string(),
  documentSourceId: z.string(),
  title: z.string(),
  category: z.string(),
  url: z.string(),
  createdAt: z.string(),
  previews: z.boolean(),
});
export const fileCheckReceiptSchema = z.object({
  requestId: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  baseline: z.boolean(),
  files: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  complete: z.boolean(),
  events: z.array(fileCheckEventSchema),
});
export type FileCheckRequest = z.infer<typeof fileCheckRequestSchema>;
export type FileCheckEvent = z.infer<typeof fileCheckEventSchema>;
