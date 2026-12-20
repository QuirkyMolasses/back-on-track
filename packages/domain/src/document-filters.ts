import {
  validLocalClassification,
  type LocalClassification,
} from './local-classification';

/** Match answer-file labels, without hiding topics such as Resolution. */
export function isSolutionDocument(document: {
  title: string;
  folderPath?: readonly string[];
  localClassification?: LocalClassification;
}) {
  if (validLocalClassification(document)?.kind === 'solutions') return true;
  const label =
    /(?:^|[^\p{L}])(?:(?:muster|beispiel|modell|aufgaben|uebungs)?l(?:o|oe)sung[\p{L}]*|solutions?|answers?(?:[\s_-]*key)?|lsg|loes|soln?|sols)(?=$|[^\p{L}])/u;
  const matches = (value: string) =>
    label.test(value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase());
  return matches(document.title) || (document.folderPath ?? []).some(matches);
}

export function isExcludedSolutionItem(item: {
  source?: { id: string; title: string; category?: string | null } | null;
}) {
  return Boolean(
    item.source?.id.startsWith('kit:') &&
    isSolutionDocument({
      title: item.source.title,
      folderPath: item.source.category ? [item.source.category] : [],
    }),
  );
}
