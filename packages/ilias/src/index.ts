import {
  dateSchema,
  importSchema,
  type ImportPayload,
} from '../../domain/src/index';
export const KIT_ORIGIN = 'https://ilias.studium.kit.edu';
// Observed publicly on KIT on 2026-10-28; this is a read-only membership view.
export const KIT_MEMBERSHIPS_URL = `${KIT_ORIGIN}/ilias.php?baseClass=ilmembershipoverviewgui`;
export const KIT_DASHBOARD_URL = `${KIT_ORIGIN}/ilias.php?baseClass=ilDashboardGUI`;
export interface IliasLink {
  id: string;
  type: string;
  title: string;
  url: string;
  uploadedOn: string | null;
  modifiedOn?: string | null;
  description?: string;
  format?: string | null;
  objectId?: string | null;
  documentId?: string | null;
}
export interface PageSnapshot {
  url: string;
  title: string;
  course: IliasLink | null;
  category: string | null;
  links: IliasLink[];
  warnings: string[];
  navigation?: {
    url: string;
    title: string;
    kind: 'memberships' | 'dashboard' | 'next';
  }[];
  discoveryKind?: 'memberships' | 'dashboard' | 'page';
  unrecognizedItems?: number;
  favoritesFound?: boolean;
}
/** All selectors live in one adapter. Modern/legacy ILIAS layouts are tested separately. */
export const ADAPTER = {
  links: 'a[href]',
  row: '.ilContainerListItem, .il_ContainerListItem, .il-item, tr, article',
  // KIT places the type icon beside, rather than inside, il_ContainerListItem.
  typeContainer:
    '.ilContainerListItemOuter, .ilObjListRow, .il-item, tr, article',
  navigation: 'a[href], button[data-action]',
  // ILIAS dashboard favorites block, also documented by PFERD's KIT adapter.
  favorites: '#block_dash_fav_0',
  breadcrumbs: '.breadcrumb a[href], nav[aria-label="Breadcrumb"] a[href]',
  heading: 'h1, .il_HeaderTitle',
  types: [
    'crs',
    'fold',
    'sess',
    'grp',
    'file',
    'exc',
    'lm',
    'sahs',
    'htlm',
    'tst',
  ],
};
export function identifyLink(
  raw: string,
  base: string,
  typeHint?: string,
): { id: string; type: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return null;
  }
  if (u.origin !== KIT_ORIGIN || u.username || u.password) return null;
  const path =
    u.pathname.match(/(?:goto\.php\/|\/goto\/)([a-z]+)\/(\d+)\/?$/i) ??
    u.pathname.match(/goto(?:_[a-z]+)?_([a-z]+)_(\d+)\.html$/i);
  const target = u.searchParams.get('target')?.match(/^([a-z]+)_(\d+)$/i);
  const commandTypes: Record<string, string> = {
    ilobjcoursegui: 'crs',
    ilobjgroupgui: 'grp',
    ilobjfoldergui: 'fold',
    ilobjsessiongui: 'sess',
  };
  const type = (
    path?.[1] ??
    target?.[1] ??
    commandTypes[u.searchParams.get('cmdClass')?.toLowerCase() ?? ''] ??
    typeHint
  )?.toLowerCase();
  const ref = path?.[2] ?? target?.[2] ?? u.searchParams.get('ref_id');
  if (!type || !ref || !/^\d+$/.test(ref) || !ADAPTER.types.includes(type))
    return null;
  return {
    id: `kit:${type}:${ref}`,
    type,
    url: `${KIT_ORIGIN}/goto.php/${type}/${ref}`,
  };
}
function iconType(container: Element | null) {
  if (!container) return undefined;
  const aliases: Record<string, string> = { crsr: 'crs' };
  const labels: Record<string, string> = {
    kurs: 'crs',
    course: 'crs',
    gruppe: 'grp',
    group: 'grp',
    ordner: 'fold',
    folder: 'fold',
    sitzung: 'sess',
    session: 'sess',
    datei: 'file',
    file: 'file',
    kategorie: 'cat',
    category: 'cat',
  };
  for (const icon of container.querySelectorAll('img')) {
    const type = icon
      .getAttribute('src')
      ?.match(/icon_([a-z]+)[_.]/i)?.[1]
      ?.toLowerCase();
    if (type && type !== 'custom') return aliases[type] ?? type;
    const label = icon.getAttribute('alt')?.trim().toLowerCase();
    if (label && labels[label]) return labels[label];
  }
  return undefined;
}
export function labeledDate(
  row: Element | null,
  kind: 'upload' | 'modified' = 'upload',
): string | null {
  if (!row) return null;
  // A generic "modified" or unlabeled date is deliberately never an upload date.
  const text = row.textContent ?? '';
  const match = text.match(
    kind === 'upload'
      ? /(?:Hochgeladen(?:\s+am)?|Upload(?:ed)?(?:\s+on)?)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})/i
      : /(?:Geändert(?:\s+am)?|Letzte Änderung|Modified(?:\s+on)?|Last modified)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})/i,
  );
  if (!match?.[1]) return null;
  const parts = match[1].split('.');
  const date =
    parts.length === 3
      ? `${parts[2]}-${parts[1]!.padStart(2, '0')}-${parts[0]!.padStart(2, '0')}`
      : match[1];
  const parsed = dateSchema.safeParse(date);
  return parsed.success ? parsed.data : null;
}
export function extractPage(doc: Document, pageUrl: string): PageSnapshot {
  if (new URL(pageUrl).origin !== KIT_ORIGIN)
    throw new Error('Nicht unterstützte Domain');
  if (
    doc.querySelector('input[type="password"]') ||
    doc.querySelector('a[href*="login.php"] .glyphicon-login') ||
    /\/login|shib_login/i.test(new URL(pageUrl).pathname)
  )
    throw new Error('ILIAS-Anmeldung erforderlich');
  const links = new Map<string, IliasLink>();
  let unrecognizedItems = 0;
  for (const anchor of doc.querySelectorAll<HTMLAnchorElement>(ADAPTER.links)) {
    if (anchor.closest('header, footer, .il-maincontrols')) continue;
    const row = anchor.closest(ADAPTER.row);
    const icon = iconType(anchor.closest(ADAPTER.typeContainer) ?? row);
    const identity = identifyLink(
      anchor.getAttribute('href') ?? '',
      pageUrl,
      icon,
    );
    const title = anchor.textContent?.trim().replace(/\s+/g, ' ').slice(0, 300);
    if (
      !identity &&
      !icon &&
      anchor.matches('.il_ContainerItemTitle, .il-item-title a') &&
      /ref_id=|goto/i.test(anchor.getAttribute('href') ?? '')
    )
      unrecognizedItems++;
    if (!identity || !title || links.has(identity.id)) continue;
    const description = (
      row?.querySelector('.il_Description,.il-item-description,.description')
        ?.textContent ?? ''
    )
      .trim()
      .slice(0, 1000);
    links.set(identity.id, {
      ...identity,
      title,
      uploadedOn: labeledDate(row),
      modifiedOn: labeledDate(row, 'modified'),
      description,
      format: title.match(/\.([a-z0-9]{2,8})$/i)?.[1]?.toLowerCase() ?? null,
      objectId: row?.textContent?.match(/Objekt-ID\s*:?\s*(\d+)/i)?.[1] ?? null,
      documentId:
        row?.textContent?.match(
          /(?:Dokument-ID|Document ID)\s*:?\s*(\d+)/i,
        )?.[1] ?? null,
    });
  }
  const title =
    doc.querySelector(ADAPTER.heading)?.textContent?.trim().slice(0, 300) ||
    doc.title.slice(0, 300) ||
    'ILIAS-Seite';
  const breadcrumbs = [
    ...doc.querySelectorAll<HTMLAnchorElement>(ADAPTER.breadcrumbs),
  ]
    .map((a) => {
      const v = identifyLink(a.getAttribute('href') ?? '', pageUrl);
      return v?.type === 'crs'
        ? {
            ...v,
            title: a.textContent?.trim().slice(0, 300) || 'ILIAS-Kurs',
            uploadedOn: null,
          }
        : null;
    })
    .filter((v) => v !== null);
  const current = identifyLink(pageUrl, pageUrl);
  const course =
    current?.type === 'crs'
      ? { ...current, title, uploadedOn: null }
      : (breadcrumbs.at(-1) ?? null);
  const ref = new URL(pageUrl).searchParams.get('ref_id');
  const navigation: NonNullable<PageSnapshot['navigation']> = [];
  for (const a of doc.querySelectorAll(ADAPTER.navigation)) {
    const text = (
      a.textContent?.trim() ||
      a.getAttribute('aria-label') ||
      ''
    ).trim();
    try {
      const url = new URL(
        a.getAttribute('href') ?? a.getAttribute('data-action') ?? '',
        pageUrl,
      );
      const baseClass = url.searchParams.get('baseClass')?.toLowerCase();
      const kind =
        /^(weiter|next|nächste(?: seite)?|›|»)$/i.test(text) ||
        a.getAttribute('rel')?.split(/\s+/).includes('next')
          ? 'next'
          : baseClass === 'ilmembershipoverviewgui' ||
              /^(meine kurse(?: und gruppen)?|my courses(?: and groups)?|mitgliedschaften|memberships)$/i.test(
                text,
              )
            ? 'memberships'
            : baseClass === 'ildashboardgui' || /^dashboard$/i.test(text)
              ? 'dashboard'
              : null;
      if (!kind) continue;
      if (
        url.origin !== KIT_ORIGIN ||
        /logout|login|join|subscribe|enrol|sendfile/i.test(url.href)
      )
        continue;
      for (const key of [...url.searchParams.keys()])
        if (/session|token|auth|password|phpsessid/i.test(key))
          url.searchParams.delete(key);
      url.hash = '';
      navigation.push({ url: url.href, title: text.slice(0, 100), kind });
    } catch {
      /* Invalid navigation is not followed. */
    }
  }
  const fallbackUrl =
    ref && /^\d+$/.test(ref)
      ? `${KIT_ORIGIN}/ilias.php?baseClass=ilrepositorygui&ref_id=${ref}`
      : KIT_ORIGIN + '/';
  return {
    url: current?.url ?? fallbackUrl,
    title,
    course,
    category: ['fold', 'sess', 'grp', 'exc'].includes(current?.type ?? '')
      ? title
      : null,
    navigation,
    unrecognizedItems,
    discoveryKind: /meine kurse|my courses|mitgliedschaften|memberships/i.test(
      title,
    )
      ? 'memberships'
      : /dashboard/i.test(title)
        ? 'dashboard'
        : 'page',
    links: [...links.values()],
    warnings: [
      'Automatische Erkennung prüfen. Unbekannte Upload-Daten bleiben leer.',
    ],
  };
}
/** Discovery deliberately reads favorites only, never adjacent membership blocks. */
export function extractFavoritePage(
  doc: Document,
  pageUrl: string,
): PageSnapshot {
  const page = extractPage(doc, pageUrl);
  const heading = [...doc.querySelectorAll('h2,h3,h4')].find((h) =>
    /^(favoriten|favorites|favourites)$/i.test(h.textContent?.trim() ?? ''),
  );
  const container =
    doc.querySelector(ADAPTER.favorites) ??
    heading?.closest('section,[role="region"]');
  if (!container)
    return {
      ...page,
      course: null,
      links: [],
      unrecognizedItems: 0,
      favoritesFound: false,
      navigation: page.navigation?.filter((n) => n.kind === 'dashboard'),
    };
  const scoped = doc.implementation.createHTMLDocument(page.title);
  scoped.body.append(container.cloneNode(true));
  const favorites = extractPage(scoped, pageUrl);
  return {
    ...favorites,
    title: page.title,
    course: null,
    category: null,
    discoveryKind: 'dashboard',
    favoritesFound: true,
    navigation: favorites.navigation?.filter((n) => n.kind === 'next'),
  };
}
export function snapshotsToImport(
  pages: PageSnapshot[],
  now: string,
): ImportPayload {
  const courses = new Map<string, ImportPayload['courses'][number]>();
  const diagnostics: string[] = [];
  for (const page of pages) {
    diagnostics.push(...page.warnings);
    for (const discovered of page.links.filter((l) => l.type === 'crs')) {
      if (!courses.has(discovered.id))
        courses.set(discovered.id, {
          id: discovered.id,
          title: discovered.title,
          url: discovered.url,
          items: [],
        });
    }
    const context = page.course ?? {
      id: `page:${page.url}`,
      title: page.title,
      url: page.url,
    };
    if (!courses.has(context.id))
      courses.set(context.id, { ...context, items: [] });
    const course = courses.get(context.id)!;
    for (const link of page.links.filter(
      (l) => !['fold', 'crs', 'sess', 'grp'].includes(l.type),
    )) {
      if (!course.items.some((i) => i.id === link.id))
        course.items.push({
          id: link.id,
          title: link.title,
          url: link.url,
          uploadedOn: link.uploadedOn,
          category: page.category,
        });
    }
  }
  return importSchema.parse({
    kind: 'back-on-track/ilias',
    version: 1,
    exportedAt: now,
    courses: [...courses.values()],
    diagnostics: [...new Set(diagnostics)].slice(0, 500),
  });
}
