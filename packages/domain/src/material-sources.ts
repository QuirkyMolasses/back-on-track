import { z } from 'zod';
import { isSolutionDocument } from './document-filters';
import { materialDiscoverySchema } from './material-discovery';
import { MATERIAL_KINDS, type MaterialKind } from './material-kinds';
import {
  localClassificationSchema,
  validLocalClassification,
} from './local-classification';
const origin = 'https://ilias.studium.kit.edu';
export const MATERIAL_ROLES = MATERIAL_KINDS;
export type MaterialRole = MaterialKind;
export function normalizeMaterialUrl(raw: string): string | null {
  try {
    const trimmed = raw.trim();
    const url = new URL(
      /^ilias\.studium\.kit\.edu\//i.test(trimmed)
        ? `https://${trimmed}`
        : trimmed,
      origin,
    );
    if (url.origin !== origin || url.username || url.password) return null;
    const path = url.pathname.match(
      /^\/goto\.php\/(crs|fold|sess|exc|grp)\/(\d+)\/?$/i,
    );
    const target = url.searchParams
      .get('target')
      ?.match(/^(crs|fold|sess|exc|grp)_(\d+)$/i);
    const command = url.searchParams.get('cmd')?.toLowerCase();
    if (command && !['view', 'show', 'showcontent'].includes(command))
      return null;
    const type =
      path?.[1] ??
      target?.[1] ??
      (url.pathname === '/ilias.php' &&
      url.searchParams.get('baseClass')?.toLowerCase() === 'ilrepositorygui'
        ? ((
            {
              ilobjcoursegui: 'crs',
              ilobjfoldergui: 'fold',
              ilobjsessiongui: 'sess',
              ilobjexercisegui: 'exc',
              ilobjgroupgui: 'grp',
            } as Record<string, string>
          )[url.searchParams.get('cmdClass')?.toLowerCase() ?? ''] ?? 'fold')
        : null);
    const id = path?.[2] ?? target?.[2] ?? url.searchParams.get('ref_id');
    return type && id && /^\d+$/.test(id)
      ? `${origin}/goto.php/${type.toLowerCase()}/${id}`
      : null;
  } catch {
    return null;
  }
}
export function materialSourceId(url: string) {
  const match = normalizeMaterialUrl(url)?.match(
    /\/goto\.php\/([a-z]+)\/(\d+)$/,
  );
  return match ? `kit:${match[1]}:${match[2]}` : null;
}
export const materialUrlSchema = z
  .string()
  .max(2000)
  .transform((raw, ctx) => {
    const value = normalizeMaterialUrl(raw);
    if (!value) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Bitte einen Link zu einer KIT-ILIAS-Kurs-, Ordner- oder Sitzungsseite einfügen.',
      });
      return z.NEVER;
    }
    return value;
  });
export const materialFolderSchema = z
  .object({
    id: z.string().regex(/^kit:(?:fold|sess|exc|grp):\d+$/),
    title: z.string().trim().min(1).max(300),
    url: materialUrlSchema,
    localClassification: localClassificationSchema.optional(),
  })
  .strict()
  .refine(
    (value) => materialSourceId(value.url) === value.id,
    'Ordner und Link stimmen nicht überein.',
  );
export type MaterialFolder = z.infer<typeof materialFolderSchema>;
const choiceSchema = z
  .object({
    status: z.enum(['pending', 'confirmed', 'none']),
    url: materialUrlSchema.nullable(),
  })
  .strict()
  .refine(
    (choice) =>
      choice.status === 'confirmed' ? choice.url !== null : choice.url === null,
    'Bitte den Materialordner bestätigen oder abwählen.',
  );
export const materialSourcesSchema = z
  .object({
    lectures: choiceSchema,
    exercises: choiceSchema,
    worksheets: choiceSchema.optional(),
    tutorials: choiceSchema.optional(),
    tutorialSheets: choiceSchema.optional(),
    discovery: materialDiscoverySchema.optional(),
  })
  .strict();
export type MaterialSources = z.infer<typeof materialSourcesSchema>;
export const emptyMaterialSources = (): MaterialSources => ({
  lectures: { status: 'pending', url: null },
  exercises: { status: 'pending', url: null },
});
export function materialChoice(sources: MaterialSources, role: MaterialRole) {
  return sources[role] ?? { status: 'pending' as const, url: null };
}
export function materialCountPending(
  sources: MaterialSources | undefined,
  role: MaterialRole,
  manualTotal?: number,
) {
  const result = sources?.discovery?.sources[role];
  return Boolean(
    manualTotal === undefined &&
    sources &&
    result &&
    materialChoice(sources, role).status === 'pending' &&
    (result.status === 'unknown' ||
      (result.status === 'found' && !result.counted)),
  );
}
export function suggestedMaterialFolder(
  folders: MaterialFolder[],
  role: MaterialRole,
) {
  const named = folders.find(
    (folder) =>
      !isSolutionDocument(folder) &&
      (role === 'lectures'
        ? /vorlesungsfolien|vorlesung|lecture|folien|skript/i.test(folder.title)
        : role === 'worksheets'
          ? /[uü]bungsbl|uebungsbl|worksheet|problem.?set|exercise.?sheet/i.test(
              folder.title,
            )
          : role === 'tutorials'
            ? /tutorium|tutorien|tutorial/i.test(folder.title) &&
              !/blatt|blätter|blaetter|sheet/i.test(folder.title)
            : role === 'tutorialSheets'
              ? /tutor.*(?:blatt|blätter|blaetter|sheet)/i.test(folder.title)
              : /[uü]bung|uebung|exercise|aufgaben/i.test(folder.title)),
  );
  return (
    named ??
    folders.find((folder) => {
      const kind = validLocalClassification(folder)?.kind;
      return (
        !isSolutionDocument(folder) &&
        (kind === role ||
          (role === 'exercises' &&
            (kind === 'worksheets' || kind === 'tutorialSheets')))
      );
    })
  );
}
export function documentInSource(
  document: { folderIds?: string[] },
  url: string | null,
) {
  const id = url && materialSourceId(url);
  return Boolean(id && document.folderIds?.includes(id));
}
export function documentMaterialRole(
  document: { folderIds?: string[] },
  sources: MaterialSources,
): MaterialRole | null {
  let selected: MaterialRole | null = null;
  let depth = -1;
  for (const role of MATERIAL_ROLES) {
    const choice = materialChoice(sources, role);
    const id = choice.url && materialSourceId(choice.url);
    const index = id ? (document.folderIds?.lastIndexOf(id) ?? -1) : -1;
    if (choice.status === 'confirmed' && index > depth) {
      selected = role;
      depth = index;
    }
  }
  return selected;
}
