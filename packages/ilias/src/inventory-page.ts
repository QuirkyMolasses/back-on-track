import {
  externalInventoryUrl,
  externalInventoryId,
  isInventoryDocument,
} from '../../domain/src/index';
import {
  extractPage,
  identifyLink,
  KIT_ORIGIN,
  type IliasLink,
  type PageSnapshot,
} from './index';

function inExternalScope(from: URL, to: URL, title: string) {
  if (to.hostname === 'github.com') {
    const parts = to.pathname.split('/').filter(Boolean);
    if (
      parts.length < 2 ||
      (parts[2] && !['tree', 'blob', 'raw'].includes(parts[2]))
    )
      return false;
    if (from.hostname === 'github.com')
      return (
        parts.slice(0, 2).join('/') ===
        from.pathname.split('/').filter(Boolean).slice(0, 2).join('/')
      );
  }
  if (from.origin === KIT_ORIGIN || isInventoryDocument(to.href)) return true;
  if (from.origin !== to.origin)
    return /vorlesung|lecture|folien|skript|[uü]bung|uebung|tutor|sheet|material|github|repository|download/i.test(
      title + ' ' + to.pathname,
    );
  const directory = from.pathname.endsWith('/')
    ? from.pathname
    : from.pathname.slice(0, from.pathname.lastIndexOf('/') + 1);
  return (
    to.pathname.startsWith(directory) ||
    /vorlesung|lecture|[uü]bung|uebung|tutor|sheet|material/i.test(title)
  );
}

/** Inventory-only extraction: full observed lists, independent of AI learning-source choices. */
export function extractInventoryPage(
  doc: Document,
  pageUrl: string,
): PageSnapshot {
  const from = new URL(pageUrl);
  const native = from.origin === KIT_ORIGIN;
  const page: PageSnapshot = native
    ? extractPage(doc, pageUrl)
    : {
        url: externalInventoryUrl(pageUrl) ?? pageUrl,
        title: (
          doc.querySelector('h1')?.textContent ||
          doc.title ||
          from.hostname
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300),
        course: null,
        category: null,
        links: [],
        warnings: [],
      };
  if (!native && doc.querySelector('input[type="password"]'))
    throw new Error(
      'Anmeldung auf der externen Kursseite erforderlich. Seite im Browser öffnen.',
    );
  const scope =
    doc.querySelector(
      native
        ? '#il_center_col, #ilContentContainer, main'
        : 'main, article, [role="main"]',
    ) ?? doc.body;
  const links = new Map(page.links.map((link) => [link.id, link]));
  for (const element of scope.querySelectorAll<
    HTMLAnchorElement | HTMLIFrameElement | HTMLEmbedElement | HTMLObjectElement
  >('a[href], iframe[src], embed[src], object[data]')) {
    if (
      element.closest(
        'header, footer, nav, .breadcrumbs, .breadcrumb, .il-maincontrols, dialog, .modal, .dropdown-menu, #ilTab, .il_ItemProperties, [hidden], [aria-hidden="true"]',
      )
    )
      continue;
    const raw =
      element.getAttribute('href') ??
      element.getAttribute('src') ??
      element.getAttribute('data') ??
      '';
    if (!raw.trim() || raw.startsWith('#')) continue;
    let absolute: URL;
    try {
      absolute = new URL(raw, pageUrl);
    } catch {
      continue;
    }
    const title = (
      element.textContent?.trim() ||
      element.getAttribute('title') ||
      element.getAttribute('aria-label') ||
      absolute.pathname.split('/').filter(Boolean).at(-1) ||
      absolute.hostname
    )
      .replace(/\s+/g, ' ')
      .slice(0, 300);
    const known = identifyLink(absolute.href, pageUrl);
    let link: IliasLink | null = null;
    if (known) {
      if (
        ['file', 'fold', 'sess', 'grp', 'exc', 'lm', 'htlm', 'webr'].includes(
          known.type,
        )
      )
        link = { ...known, title, uploadedOn: null };
    } else {
      const url = externalInventoryUrl(absolute.href);
      if (url && inExternalScope(from, new URL(url), title))
        link = {
          id: externalInventoryId(url)!,
          url,
          title,
          type:
            element.hasAttribute('download') ||
            isInventoryDocument(url) ||
            /application\/pdf/i.test(element.getAttribute('type') ?? '')
              ? 'file'
              : 'page',
          uploadedOn: null,
        };
    }
    if (link && !links.has(link.id)) links.set(link.id, link);
  }
  page.links = [...links.values()];
  return page;
}
