import { courseSchema, type Course, type LearningItem } from './model';
import type { StoredDocument } from './integration';
import { isExcludedSolutionItem, isSolutionDocument } from './document-filters';
import { validLocalClassification } from './local-classification';
import {
  MATERIAL_KINDS,
  MATERIAL_PROGRESS_KINDS,
  MATERIAL_LABELS,
  type MaterialKind,
  type MaterialProgressKind,
} from './material-kinds';
export {
  MATERIAL_KINDS,
  type MaterialKind,
  type MaterialProgressKind,
} from './material-kinds';

export function materialKind(label: string): MaterialKind | null {
  const value = label.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  if (/tutorium|tutorial|tutorien|(?:^|[\s_.-])tut(?:[\s_.-]|$)/.test(value))
    return /bl(?:a|ae)tt|sheet|(?:^|[\s_.-])tut(?:[\s_.-]|$)/.test(value)
      ? 'tutorialSheets'
      : 'tutorials';
  if (
    /(?:u|ue)bungs?bl(?:a|ae)tt|aufgabenbl(?:a|ae)tt|arbeitsbl(?:a|ae)tt|worksheet|exercise[\s_-]*sheet|problem[\s_-]*set/.test(
      value,
    )
  )
    return 'worksheets';
  if (
    /vorlesung|lecture|folien|slides|skript|(?:^|[\s_.-])vl(?:[\s_.-]|$)/.test(
      value,
    )
  )
    return 'lectures';
  if (/(?:u|ue)bung|exercise/.test(value)) return 'exercises';
  return null;
}

interface MaterialUnit {
  id: string;
  item: LearningItem | null;
  documents: StoredDocument[];
}

/** Shared grouping for totals and completion: alternate formats remain one unit. */
function materialUnits(course: Course, documents?: StoredDocument[]) {
  const units: Record<MaterialKind, Map<string, MaterialUnit>> = {
    lectures: new Map(),
    exercises: new Map(),
    worksheets: new Map(),
    tutorials: new Map(),
    tutorialSheets: new Map(),
  };
  const other = new Map<string, MaterialUnit>();
  const related = (documents ?? []).filter((d) => d.courseId === course.id);
  const items = new Map(course.items.map((item) => [item.id, item]));
  const bySource = new Map(
    course.items.flatMap((item) =>
      item.source
        ? [item.source.id, ...(item.source.documentIds ?? [])].map(
            (id) => [id, item] as const,
          )
        : [],
    ),
  );
  // Include missing and excluded documents here so their old tasks cannot
  // reappear via the fallback for manual or legacy imports.
  const referenced = new Set(
    related.flatMap((d) => (d.taskId ? [d.taskId] : [])),
  );
  const documentIds = new Set(related.map((d) => d.id));
  const category = (item: LearningItem) =>
    course.categories.find((c) => c.id === item.categoryId)?.name ?? '';
  const add = (
    kind: MaterialKind | null,
    id: string,
    item?: LearningItem,
    document?: StoredDocument,
  ) => {
    const group = kind ? units[kind] : other;
    const unit = group.get(id) ?? { id, item: null, documents: [] };
    if (item) unit.item = item;
    if (document) unit.documents.push(document);
    group.set(id, unit);
  };

  for (const document of related) {
    const item =
      (document.taskId ? items.get(document.taskId) : undefined) ??
      bySource.get(document.id);
    if (
      document.missing ||
      !document.relevant ||
      isSolutionDocument(document) ||
      (item &&
        (!item.relevant ||
          isExcludedSolutionItem(item) ||
          isSolutionDocument(item)))
    )
      continue;
    // A user's explicit classification takes precedence. Otherwise use the
    // title, then the closest folder, before a broad importer category.
    const kind =
      (item?.overrides.includes('categoryId')
        ? materialKind(category(item))
        : null) ??
      (document.overrides.category
        ? materialKind(document.overrides.category)
        : null) ??
      document.materialKind ??
      materialKind(document.title) ??
      (() => {
        const kind = validLocalClassification(document)?.kind;
        return kind && MATERIAL_KINDS.includes(kind as MaterialKind)
          ? (kind as MaterialKind)
          : null;
      })() ??
      [...document.folderPath]
        .reverse()
        .map(materialKind)
        .find((value) => value !== null) ??
      materialKind(document.category);
    add(kind, document.taskId ?? item?.id ?? document.id, item, document);
  }
  for (const item of course.items) {
    if (
      !item.relevant ||
      isExcludedSolutionItem(item) ||
      isSolutionDocument({ title: item.title }) ||
      referenced.has(item.id) ||
      (item.source && documentIds.has(item.source.id)) ||
      item.source?.documentIds?.some((id) => documentIds.has(id)) ||
      (documents !== undefined && item.source?.id.startsWith('kit:task:'))
    )
      continue;
    add(
      (item.overrides.includes('categoryId')
        ? materialKind(category(item))
        : null) ??
        materialKind(item.title) ??
        materialKind(category(item)) ??
        materialKind(item.source?.category ?? ''),
      item.id,
      item,
    );
  }
  // A generic attachment of an already classified unit is not an extra unit.
  for (const ids of Object.values(units))
    for (const id of ids.keys()) other.delete(id);
  return { units, other };
}

/** Count learning units, using their files as evidence without counting both. */
export function observedMaterialSummary(
  course: Course,
  documents?: StoredDocument[],
) {
  const { units, other } = materialUnits(course, documents);
  const counts = Object.fromEntries(
    MATERIAL_KINDS.map((kind) => [kind, units[kind].size]),
  ) as Record<MaterialKind, number>;
  return {
    counts,
    other: other.size,
    total: Object.values(counts).reduce(
      (sum, count) => sum + count,
      other.size,
    ),
  };
}

function observedMaterialCompletion(
  course: Course,
  documents?: StoredDocument[],
) {
  const { units, other } = materialUnits(course, documents);
  const completed = {} as Record<MaterialProgressKind, number>;
  const partial = {} as Record<MaterialProgressKind, number>;
  const kindsByItem = new Map<string, Set<MaterialProgressKind>>();
  for (const kind of MATERIAL_PROGRESS_KINDS) {
    completed[kind] = 0;
    partial[kind] = 0;
    for (const unit of (kind === 'other' ? other : units[kind]).values()) {
      const completion = unit.item?.completion ?? 0;
      completed[kind] += completion;
      if (completion > 0 && completion < 1) partial[kind]++;
      if (unit.item) {
        const kinds = kindsByItem.get(unit.item.id) ?? new Set();
        kinds.add(kind);
        kindsByItem.set(unit.item.id, kinds);
      }
    }
  }
  return {
    completed,
    partial,
    shared: [...kindsByItem.values()].some((kinds) => kinds.size > 1),
  };
}

/** Set completed unit equivalents, retaining item identities and other fields. */
function setObservedMaterialCompleted(
  course: Course,
  kind: MaterialProgressKind,
  count: number,
  documents?: StoredDocument[],
) {
  const { units, other } = materialUnits(course, documents);
  const selected = [...(kind === 'other' ? other : units[kind]).values()];
  if (!Number.isFinite(count) || count < 0 || count > selected.length)
    throw new Error(
      'Bitte eine Anzahl zwischen 0 und der Materialanzahl eingeben.',
    );
  if (
    selected.reduce((sum, unit) => sum + (unit.item?.completion ?? 0), 0) ===
    count
  )
    return course;
  selected.sort((a, b) => {
    const complete = (unit: MaterialUnit) =>
      Number(unit.item?.completion === 1);
    const date = (unit: MaterialUnit) =>
      unit.item?.uploadedOn ?? unit.documents[0]?.uploadedOn ?? '9999-12-31';
    const title = (unit: MaterialUnit) =>
      unit.item?.title ?? unit.documents[0]?.title ?? unit.id;
    return (
      complete(b) - complete(a) ||
      (b.item?.completion ?? 0) - (a.item?.completion ?? 0) ||
      date(a).localeCompare(date(b)) ||
      title(a).localeCompare(title(b), 'de', { numeric: true }) ||
      a.id.localeCompare(b.id)
    );
  });
  const next = structuredClone(course);
  const completions = new Map<string, number>();
  for (const [index, unit] of selected.entries()) {
    const completion = Math.min(1, Math.max(0, count - index));
    if (unit.item) completions.set(unit.item.id, completion);
    else if (completion > 0) {
      const document = unit.documents[0]!;
      let category = next.categories.find((category) =>
        kind === 'other'
          ? category.name.toLocaleLowerCase('de') ===
            (document.category || 'Sonstiges').toLocaleLowerCase('de')
          : materialKind(category.name) === kind,
      );
      if (!category) {
        category = {
          id: crypto.randomUUID(),
          name:
            kind === 'other'
              ? document.category || 'Sonstiges'
              : MATERIAL_LABELS[kind],
          weight: 1,
          order:
            Math.max(-1, ...next.categories.map((category) => category.order)) +
            1,
        };
        next.categories.push(category);
      }
      next.items.push({
        id: crypto.randomUUID(),
        title: document.title,
        categoryId: category.id,
        completion,
        weightOverride: null,
        relevant: true,
        uploadedOn: document.uploadedOn,
        source: {
          id: document.id,
          title: document.title,
          url: document.url,
          category: document.category,
          uploadedOn: document.uploadedOn,
          documentIds: unit.documents.map((document) => document.id),
        },
        overrides: [],
      });
    }
  }
  next.items = next.items.map((item) =>
    completions.has(item.id)
      ? { ...item, completion: completions.get(item.id)! }
      : item,
  );
  return courseSchema.parse(next);
}

export function materialSummary(course: Course, documents?: StoredDocument[]) {
  const observed = observedMaterialSummary(course, documents);
  const counts = { ...observed.counts };
  for (const kind of MATERIAL_KINDS)
    counts[kind] = course.materialPlan?.[kind]?.total ?? counts[kind];
  const other = course.materialPlan?.other?.total ?? observed.other;
  return {
    counts,
    other,
    total: Object.values(counts).reduce((sum, count) => sum + count, other),
  };
}

export function materialCompletion(
  course: Course,
  documents?: StoredDocument[],
) {
  const progress = observedMaterialCompletion(course, documents);
  const totals = materialSummary(course, documents);
  for (const kind of MATERIAL_PROGRESS_KINDS) {
    const total = kind === 'other' ? totals.other : totals.counts[kind];
    progress.completed[kind] = Math.min(
      total,
      course.materialPlan?.[kind]?.completed ?? progress.completed[kind],
    );
  }
  return progress;
}

export function setMaterialTotal(
  course: Course,
  kind: MaterialProgressKind,
  total: number,
  documents?: StoredDocument[],
) {
  if (
    !Number.isInteger(total) ||
    total < 0 ||
    total > 10000 ||
    total < materialCompletion(course, documents).completed[kind]
  )
    throw new Error(
      'Gesamtanzahl muss eine ganze Zahl zwischen erledigter Anzahl und 10000 sein.',
    );
  return courseSchema.parse({
    ...course,
    materialPlan: {
      ...course.materialPlan,
      [kind]: { ...course.materialPlan?.[kind], total },
    },
  });
}

export function resetMaterialPlan(course: Course, kind: MaterialProgressKind) {
  const materialPlan = { ...course.materialPlan };
  const weight = materialPlan[kind]?.weight;
  if (weight === undefined) delete materialPlan[kind];
  else materialPlan[kind] = { weight };
  return { ...course, materialPlan };
}

/** A per-unit default, shared by manual counts and imported learning units. */
export function setMaterialWeight(
  course: Course,
  kind: MaterialProgressKind,
  weight: number,
) {
  return courseSchema.parse({
    ...course,
    materialPlan: {
      ...course.materialPlan,
      [kind]: { ...course.materialPlan?.[kind], weight },
    },
  });
}

export function resetMaterialWeight(
  course: Course,
  kind: MaterialProgressKind,
) {
  const materialPlan = structuredClone(course.materialPlan ?? {});
  if (materialPlan[kind]) {
    delete materialPlan[kind]!.weight;
    if (!Object.keys(materialPlan[kind]!).length) delete materialPlan[kind];
  }
  return { ...course, materialPlan };
}

export function materialUnitWeight(
  course: Course,
  kind: MaterialProgressKind,
  documents?: StoredDocument[],
) {
  return materialPlanningStats(course, documents)[kind].unitWeight;
}

export function setMaterialCompleted(
  course: Course,
  kind: MaterialProgressKind,
  count: number,
  documents?: StoredDocument[],
) {
  const total = materialSummary(course, documents);
  const maximum = kind === 'other' ? total.other : total.counts[kind];
  if (!Number.isFinite(count) || count < 0 || count > maximum)
    throw new Error('Erledigte Anzahl liegt außerhalb der Gesamtanzahl.');
  const observed = observedMaterialSummary(course, documents);
  const known = kind === 'other' ? observed.other : observed.counts[kind];
  const next = setObservedMaterialCompleted(
    course,
    kind,
    Math.min(count, known),
    documents,
  );
  if (!course.materialPlan?.[kind] && count <= known) return next;
  return courseSchema.parse({
    ...next,
    materialPlan: {
      ...next.materialPlan,
      [kind]: { ...next.materialPlan?.[kind], completed: count },
    },
  });
}

/** Direct editor changes adjust aggregate overrides; sync keeps them authoritative. */
export function reconcileMaterialEditorChange(
  before: Course,
  after: Course,
  documents?: StoredDocument[],
) {
  const remaining = new Set(after.items.map((item) => item.id));
  const deleted = before.items.filter((item) => !remaining.has(item.id));
  const deletedIds = new Set(deleted.map((item) => item.id));
  const deletedSources = new Set(
    deleted.flatMap((item) =>
      item.source ? [item.source.id, ...(item.source.documentIds ?? [])] : [],
    ),
  );
  // Removing an imported learning item must not immediately rediscover it as
  // an unassigned document in the overview. The source inventory is retained.
  const editedDocuments = documents?.filter(
    (document) =>
      document.courseId !== before.id ||
      (!deletedIds.has(document.taskId ?? '') &&
        !deletedSources.has(document.id)),
  );
  const oldTotals = materialSummary(before, documents);
  const oldCompleted = materialCompletion(before, documents);
  const oldObserved = observedMaterialSummary(before, documents);
  const newObserved = observedMaterialSummary(after, editedDocuments);
  const actualObserved = observedMaterialSummary(after, documents);
  const oldDone = observedMaterialCompletion(before, documents).completed;
  const newDone = observedMaterialCompletion(after, editedDocuments).completed;
  const actualDone = observedMaterialCompletion(after, documents).completed;
  const materialPlan = structuredClone(after.materialPlan ?? {});
  const count = (
    summary: ReturnType<typeof materialSummary>,
    kind: MaterialProgressKind,
  ) => (kind === 'other' ? summary.other : summary.counts[kind]);
  for (const kind of MATERIAL_PROGRESS_KINDS) {
    const total = Math.max(
      0,
      count(oldTotals, kind) +
        count(newObserved, kind) -
        count(oldObserved, kind),
    );
    const completed = Math.min(
      total,
      Math.max(0, oldCompleted.completed[kind] + newDone[kind] - oldDone[kind]),
    );
    if (
      before.materialPlan?.[kind]?.total !== undefined ||
      count(newObserved, kind) !== count(actualObserved, kind)
    )
      materialPlan[kind] = { ...materialPlan[kind], total };
    if (
      before.materialPlan?.[kind]?.completed !== undefined ||
      completed !== Math.min(total, actualDone[kind])
    )
      materialPlan[kind] = { ...materialPlan[kind], completed };
  }
  return courseSchema.parse({
    ...after,
    ...(Object.keys(materialPlan).length ? { materialPlan } : {}),
  });
}

export function materialPlanningStats(
  course: Course,
  documents?: StoredDocument[],
) {
  const { units, other } = materialUnits(course, documents);
  const summary = materialSummary(course, documents);
  const completed = materialCompletion(course, documents);
  const stats = {} as Record<
    MaterialProgressKind,
    {
      total: number;
      equivalent: number;
      totalWeight: number;
      completedWeight: number;
      unitWeight: number;
    }
  >;
  for (const kind of MATERIAL_PROGRESS_KINDS) {
    const group = [...(kind === 'other' ? other : units[kind]).values()];
    const total = kind === 'other' ? summary.other : summary.counts[kind];
    const selectedWeight = course.materialPlan?.[kind]?.weight;
    const weight = (unit: MaterialUnit) =>
      unit.item
        ? (unit.item.weightOverride ??
          selectedWeight ??
          course.categories.find(
            (category) => category.id === unit.item!.categoryId,
          )?.weight ??
          1)
        : (selectedWeight ?? 1);
    const knownWeight = group.reduce((sum, unit) => sum + weight(unit), 0);
    const average = group.length
      ? knownWeight / group.length
      : (course.categories.find(
          (category) => materialKind(category.name) === kind,
        )?.weight ?? 1);
    const unitWeight = selectedWeight ?? average;
    const observedDone = group.reduce(
      (sum, unit) => sum + (unit.item?.completion ?? 0),
      0,
    );
    const equivalent = completed.completed[kind];
    const totalWeight =
      course.materialPlan?.[kind]?.total === undefined
        ? knownWeight
        : selectedWeight !== undefined && total >= group.length
          ? knownWeight + (total - group.length) * unitWeight
          : total * average;
    const knownDone = group.reduce(
      (sum, unit) => sum + weight(unit) * (unit.item?.completion ?? 0),
      0,
    );
    const completedWeight = Math.min(
      totalWeight,
      Math.max(0, knownDone + (equivalent - observedDone) * unitWeight),
    );
    stats[kind] = {
      total,
      equivalent,
      totalWeight,
      completedWeight,
      unitWeight,
    };
  }
  return stats;
}
