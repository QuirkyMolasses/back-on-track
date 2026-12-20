export const MATERIAL_KINDS = [
  'lectures',
  'exercises',
  'worksheets',
  'tutorials',
  'tutorialSheets',
] as const;
export type MaterialKind = (typeof MATERIAL_KINDS)[number];
export const MATERIAL_PROGRESS_KINDS = [...MATERIAL_KINDS, 'other'] as const;
export type MaterialProgressKind = (typeof MATERIAL_PROGRESS_KINDS)[number];

export const MATERIAL_LABELS: Record<MaterialKind, string> = {
  lectures: 'Vorlesungen',
  exercises: 'Übungen',
  worksheets: 'Übungsblätter',
  tutorials: 'Tutorien',
  tutorialSheets: 'Tutoriumsblätter',
};
