import {
  extractPage,
  extractFavoritePage,
  type PageSnapshot,
} from '../../../packages/ilias/src/index';
import { CRAWL_LIMITS } from '../../../packages/ilias/src/crawl';
import { extractInventoryPage } from '../../../packages/ilias/src/inventory-page';
import { INVENTORY_LIMITS } from '../../../packages/ilias/src/inventory';

declare global {
  interface Window {
    __backOnTrackReadPage?: (
      discovery: boolean,
      inventory?: boolean,
    ) => Promise<PageSnapshot>;
  }
}

window.__backOnTrackReadPage = async (discovery, inventory = false) => {
  if (!/^(text\/html|application\/xhtml\+xml)$/.test(document.contentType))
    throw new Error(
      'Diese ILIAS-Seite ist keine lesbare Kurs- oder Ordnerseite.',
    );
  // Wait for client-rendered material lists, with a bound for continuously
  // updating pages. Only normalized metadata leaves this tab.
  await new Promise<void>((resolve) => {
    const started = performance.now();
    let quiet: ReturnType<typeof setTimeout>;
    const finish = () => {
      observer.disconnect();
      clearTimeout(quiet);
      clearTimeout(limit);
      resolve();
    };
    const settle = () => {
      clearTimeout(quiet);
      quiet = setTimeout(
        finish,
        Math.max(400, 750 - (performance.now() - started)),
      );
    };
    const observer = new MutationObserver(settle);
    const limit = setTimeout(finish, 5000);
    observer.observe(document.body ?? document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    settle();
  });
  if (
    document.documentElement.outerHTML.length >
    (inventory ? INVENTORY_LIMITS.maxBytes : CRAWL_LIMITS.maxBytes)
  )
    throw new Error(
      'ILIAS-Seite überschreitet das Größenlimit. Bitte einen kleineren Bereich manuell lesen.',
    );
  return (
    inventory
      ? extractInventoryPage
      : discovery
        ? extractFavoritePage
        : extractPage
  )(document, location.href);
};
