import type { FileScanDetails, InventoryEntry } from './file-inventory';

export interface InventoryLocation {
  url: string;
  title: string;
}
export interface InventoryRoot extends InventoryLocation {
  id: string;
}
export interface InventoryChild extends InventoryLocation {
  type: InventoryEntry['type'] | 'page';
  id?: string;
}

export function inventoryLocationId(
  root: InventoryRoot,
  entries: InventoryEntry[],
  url: string,
) {
  if (url === root.url) return root.id;
  const entry = entries.find((item) => item.url === url);
  if (entry) return entry.id;
  try {
    const address = new URL(url);
    const canonical = address.pathname.match(
      /goto\.php\/(crs|fold|sess|grp|exc|lm|htlm|webr)\/(\d+)/,
    );
    if (canonical) return `kit:${canonical[1]}:${canonical[2]}`;
    const ref = address.searchParams.get('ref_id');
    if (root.id.split(':')[2] === ref) return root.id;
    return entries.find((item) => item.id.split(':')[2] === ref)?.id ?? null;
  } catch {
    return null;
  }
}

/** Exact observed children for new scans; direct ancestry only for older inventories. */
export function inventoryChildren(
  root: InventoryRoot,
  entries: InventoryEntry[],
  report: FileScanDetails | null,
  url: string,
) {
  const page = report?.pages.find((item) => item.url === url);
  const exact = page?.links !== undefined;
  const older =
    !report ||
    Boolean(page) ||
    (report.pages.length > 0 &&
      report.pages.every((item) => item.links === undefined));
  const parentId = inventoryLocationId(root, entries, url);
  const links: InventoryChild[] = exact
    ? [...(page?.links ?? [])]
    : older && parentId
      ? entries
          .filter(
            (entry) => entry.parentIds.at(-1) === parentId && entry.url !== url,
          )
          .map(({ id, type, title, url }) => ({ id, type, title, url }))
      : [];
  for (const next of page?.nextPages ?? [])
    if (!links.some((item) => item.url === next.url))
      links.push({ ...next, type: 'page' });
  return { links, exact, page: page ?? null };
}

/** Find breadcrumbs in the observed graph, bounded and safe around shared folders/cycles. */
export function inventoryBreadcrumbs(
  root: InventoryRoot,
  entries: InventoryEntry[],
  report: FileScanDetails | null,
  target: InventoryLocation,
) {
  if (target.url === root.url) return [{ url: root.url, title: root.title }];
  const locations = new Map<string, InventoryLocation>([
    [root.url, root],
    [target.url, target],
  ]);
  entries
    .filter((entry) => entry.type !== 'file')
    .forEach((entry) => locations.set(entry.url, entry));
  report?.pages.forEach((page) => locations.set(page.url, page));
  const children = new Map<string, InventoryLocation[]>();
  for (const page of report?.pages ?? []) {
    if (page.links !== undefined)
      children.set(
        page.url,
        page.links.filter((link) => link.type !== 'file'),
      );
    const list = children.get(page.url) ?? [];
    list.push(...(page.nextPages ?? []));
    if (page.links !== undefined || page.nextPages?.length)
      children.set(page.url, list);
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry.url]));
  byId.set(root.id, root.url);
  for (const entry of entries.filter((item) => item.type !== 'file')) {
    const parent = byId.get(entry.parentIds.at(-1) ?? '');
    if (
      !parent ||
      report?.pages.some(
        (page) => page.url === parent && page.links !== undefined,
      )
    )
      continue;
    const list = children.get(parent) ?? [];
    list.push(entry);
    children.set(parent, list);
  }
  const parents = new Map<string, string | null>([[root.url, null]]);
  const queue = [root.url];
  for (let index = 0; index < queue.length && parents.size <= 30000; index++) {
    const parent = queue[index]!;
    for (const child of children.get(parent) ?? []) {
      if (parents.has(child.url)) continue;
      parents.set(child.url, parent);
      locations.set(child.url, child);
      queue.push(child.url);
    }
    if (parents.has(target.url)) break;
  }
  if (!parents.has(target.url))
    return [{ url: root.url, title: root.title }, target];
  const path: InventoryLocation[] = [];
  let current: string | null = target.url;
  while (current !== null) {
    path.unshift(
      locations.get(current) ?? { url: current, title: 'ILIAS-Seite' },
    );
    current = parents.get(current) ?? null;
  }
  return path;
}
