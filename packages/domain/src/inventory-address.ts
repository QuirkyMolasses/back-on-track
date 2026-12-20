const kit = 'https://ilias.studium.kit.edu';

/** Public document addresses only; never persist signed/session URLs or local services. */
export function externalInventoryUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.origin === kit ||
      url.username ||
      url.password ||
      url.port ||
      !host.includes('.') ||
      !/^[a-z0-9.-]+$/.test(host) ||
      /^\d+(?:\.\d+){3}$/.test(host) ||
      host.includes(':') ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|invalid)$/.test(host) ||
      /\/(?:login|logout|signout|sign-in|signup|delete|remove|unsubscribe|settings)(?:\/|$)/i.test(
        url.pathname,
      ) ||
      [...url.searchParams].some(
        ([key, value]) =>
          /session|token|auth|password|secret|signature|credential|(?:^|[_-])(?:key|sig)(?:$|[_-])/i.test(
            key,
          ) ||
          (/^(?:cmd|action|do)$/i.test(key) &&
            /delete|remove|logout|unsubscribe|save|edit|create/i.test(value)),
      )
    )
      return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()])
      if (
        /^utm_|^(?:fbclid|gclid)$/i.test(key) ||
        (host === 'github.com' && key === 'raw')
      )
        url.searchParams.delete(key);
    url.searchParams.sort();
    return url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

export function externalInventoryId(url: string) {
  const normalized = externalInventoryUrl(url);
  return normalized ? `web:${normalized}` : null;
}

export function isInventoryDocument(url: string) {
  const path = new URL(url).pathname;
  return (
    /\.(?:pdf|ipynb|docx?|pptx?|xlsx?|odt|ods|odp|zip|7z|tar|gz|tex|csv|txt|py|java|c|cpp|hs|r|mp4|mp3|webm)$/i.test(
      path,
    ) ||
    (new URL(url).hostname === 'github.com' &&
      /\/blob\//.test(path) &&
      !/\.(?:html?|md|mdx)$/i.test(path))
  );
}
