import {
  APPLICATIONS,
  type ApplicationRequest,
  type ApplicationResponse,
  type FormField,
  type FormFile,
  type FormValue,
  type PageView,
} from '../../../packages/domain/src/applications';
import {
  WEB_SEARCH_ORIGINS,
  readableWebAddress,
} from '../../../packages/domain/src/web-search';
import { loaded } from './web-search';

/** Tabs opened for applications; the app can reach no other tab. */
const TABS = 'applicationTabs';
async function ownTabs(): Promise<number[]> {
  const stored = (await chrome.storage.session.get(TABS))[TABS];
  return Array.isArray(stored) ? (stored as number[]) : [];
}
async function remember(id: number) {
  const tabs = await ownTabs();
  if (!tabs.includes(id))
    await chrome.storage.session.set({ [TABS]: [...tabs, id].slice(-50) });
}

/**
 * Opens an application page in the user's browser, fills its form and attaches
 * documents. It is submitted only by a request of its own, which the app
 * makes after the user's yes.
 */
export async function answerApplication(
  request: ApplicationRequest,
): Promise<ApplicationResponse> {
  const reply = { version: 1 as const, nonce: request.nonce };
  if (!(await chrome.permissions.contains({ origins: WEB_SEARCH_ORIGINS })))
    return { ...reply, ok: false, error: 'permission' };
  try {
    switch (request.kind) {
      case 'back-on-track/application-look':
        return { ...reply, ok: true, look: await openPage(request) };
      case 'back-on-track/application-press':
        return { ...reply, ok: true, look: await pressControl(request) };
      case 'back-on-track/application-read':
        return { ...reply, ok: true, read: await readApplication(request) };
      case 'back-on-track/application-fill':
        return { ...reply, ok: true, ...(await fillApplication(request)) };
      case 'back-on-track/application-submit':
        return { ...reply, ok: true, ...(await submitApplication(request)) };
    }
  } catch (error) {
    return {
      ...reply,
      ok: false,
      error: 'failed',
      detail: (error instanceof Error ? error.message : 'Unknown error').slice(
        0,
        200,
      ),
    };
  }
}

type Request<Kind extends string> = Extract<
  ApplicationRequest,
  { kind: `back-on-track/application-${Kind}` }
>;

async function openPage({ url, tabId, nonce }: Request<'look'>) {
  const known = tabId === undefined ? null : await openedTab(tabId);
  if (known?.id !== undefined) return look(known.id, nonce);
  const tab = await chrome.tabs.create({ url, active: false });
  if (tab.id === undefined) throw new Error('No tab could be opened.');
  await remember(tab.id);
  return look(tab.id, nonce);
}

/** The tab opened before, or the one its page opened for the form. */
async function openedTab(id: number) {
  if (!(await ownTabs()).includes(id)) return null;
  const child = (await chrome.tabs.query({}))
    .filter((tab) => tab.openerTabId === id)
    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
  if (child?.id !== undefined) {
    await remember(child.id);
    return child;
  }
  return chrome.tabs.get(id).catch(() => null);
}

const pause = (time: number) =>
  new Promise((resolve) => setTimeout(resolve, time));

/** What each tab showed last, to see whether a press changed it. */
const shown = new Map<number, string>();

/** Lists the page once it has come to rest; many are built after loading. */
async function look(tabId: number, nonce: string, old?: string) {
  // Some pages never finish loading; what they show may still be enough.
  await loaded(tabId, 20_000).catch(() => {});
  let before = '';
  for (let attempt = 1; ; attempt++) {
    const page = await pageView(tabId, nonce).catch(() => null);
    const now = page ? JSON.stringify(page) : '';
    const rests = now === before && now !== old && page?.controls.length;
    if (page && (rests || attempt >= 10)) {
      shown.set(tabId, now);
      return { tabId, page };
    }
    if (!page && attempt >= 10) throw new Error('This page cannot be read.');
    before = now;
    await pause(700);
  }
}

async function pageView(tabId: number, nonce: string): Promise<PageView> {
  const inject = (allFrames: boolean) =>
    chrome.scripting.executeScript({
      target: { tabId, allFrames },
      func: readPage,
      args: [nonce, APPLICATIONS.controls, APPLICATIONS.posting],
    });
  const frames = (await inject(true).catch(() => inject(false))).flatMap(
    ({ frameId, result }) =>
      result && readableWebAddress(result.url) ? [{ ...result, frameId }] : [],
  );
  const top = frames.find(({ frameId }) => frameId === 0);
  if (!top) throw new Error('This page cannot be read.');
  return {
    ...{ url: top.url, title: top.title, text: top.text },
    controls: frames
      .flatMap(({ frameId, controls }) =>
        controls.map((control) => ({ ...control, frameId })),
      )
      .slice(0, APPLICATIONS.controls),
  };
}

async function pressControl(request: Request<'press'>) {
  const { tabId, frameId, page, id, nonce } = request;
  if (!(await ownTabs()).includes(tabId))
    throw new Error('This tab was not opened for an application.');
  const target = { tabId, frameIds: [frameId] };
  // A press without the user's hand may open no window: the page that was
  // to be in a new one comes into this tab.
  await chrome.scripting
    .executeScript({ target, func: stayInTab, world: 'MAIN' })
    .catch(() => {});
  const [frame] = await chrome.scripting.executeScript({
    target,
    func: pressOn,
    args: [page, id],
  });
  if (!frame?.result) throw new Error('The page changed before the press.');
  await pause(1_000);
  return look((await openedTab(tabId))?.id ?? tabId, nonce, shown.get(tabId));
}

async function readApplication(request: Request<'read'>) {
  const { tabId, frameId, page, id, nonce } = request;
  if (!(await ownTabs()).includes(tabId))
    throw new Error('This tab was not opened for an application.');
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: readForm,
    args: [
      nonce,
      { page, id },
      APPLICATIONS.fields,
      APPLICATIONS.options,
      APPLICATIONS.files,
    ],
  });
  if (!frame?.result) throw new Error('The page changed since it was read.');
  const { files, consents, ...form } = frame.result;
  return { tabId, frameId, form, files, consents };
}

async function fillApplication(request: Request<'fill'>) {
  if (!(await ownTabs()).includes(request.tabId))
    throw new Error('This tab was not opened for an application.');
  let filled: number[] = [];
  let attached: number[] = [];
  if (request.values.length) {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: request.tabId, frameIds: [request.frameId] },
      func: fillForm,
      args: [request.form, request.values],
    });
    if (!frame?.result)
      throw new Error('The page changed while the answers were written.');
    filled = frame.result;
  }
  if (request.files?.length) {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: request.tabId, frameIds: [request.frameId] },
      func: attachFiles,
      args: [request.form, request.files],
    });
    if (!frame?.result)
      throw new Error('The page changed while the documents were attached.');
    attached = frame.result;
  }
  await chrome.scripting
    .executeScript({
      target: { tabId: request.tabId },
      func: showNotice,
      args: [request.notice],
    })
    .catch(() => {});
  if (!request.quiet) await bringToFront(request.tabId);
  return { filled, attached };
}

async function bringToFront(id: number) {
  const tab = await chrome.tabs.update(id, { active: true });
  if (tab?.windowId !== undefined)
    await chrome.windows
      ?.update(tab.windowId, { focused: true })
      .catch(() => {});
}

/** Presses the send button once and looks whether the page confirms it. */
async function submitApplication(
  request: Request<'submit'>,
): Promise<Pick<ApplicationResponse, 'submitted' | 'missing'>> {
  const { tabId, frameId, form, consents } = request;
  if (!(await ownTabs()).includes(tabId))
    throw new Error('This tab was not opened for an application.');
  const target = { tabId, frameIds: [frameId] };
  const [frame] = await chrome.scripting.executeScript({
    target,
    func: submitForm,
    args: [form, consents],
  });
  const pressed = frame?.result;
  if (!pressed) throw new Error('The page changed since it was filled in.');
  if (pressed.state !== 'pressed') {
    await bringToFront(tabId);
    return { submitted: pressed.state, missing: pressed.missing };
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const frames = await chrome.scripting
      .executeScript({
        target: { tabId, allFrames: true },
        func: confirmed,
        args: [form],
      })
      .catch(() => []);
    if (frames.some(({ result }) => result)) return { submitted: 'sent' };
  }
  await bringToFront(tabId);
  return { submitted: 'unsure' };
}

// The functions below run inside the page and must not use anything outside
// their own body. The elements stay in the extension's isolated world, so a
// form can only be filled in the very document it was read from.

/** Lists what can be seen and pressed in this document. */
export function readPage(page: string, maxControls: number, maxText: number) {
  const clean = (text: string | null | undefined, limit: number) =>
    (text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      getComputedStyle(element).visibility !== 'hidden'
    );
  };
  const wanted =
    'a[href],button,input,textarea,select,summary,[onclick],[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"]';
  // Cookie notices and some portals keep their buttons in a shadow tree.
  const all = (root: ParentNode): HTMLElement[] =>
    [...root.querySelectorAll<HTMLElement>('*')].flatMap((element) => [
      ...(element.matches(wanted) ? [element] : []),
      ...(element.shadowRoot ? all(element.shadowRoot) : []),
    ]);
  const isButton = (element: Element) =>
    element instanceof HTMLInputElement &&
    ['submit', 'button', 'image', 'reset'].includes(element.type);
  const isField = (element: Element) =>
    (element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement) &&
    !isButton(element);
  /** A form that asks for something: its send button is never pressed here. */
  const asks = (form: HTMLFormElement) =>
    [...form.elements].some(
      (element) =>
        isField(element) &&
        !['hidden', 'checkbox', 'radio'].includes(
          (element as HTMLInputElement).type,
        ) &&
        (visible(element) || (element as HTMLInputElement).type === 'file'),
    );
  const nameOf = (element: HTMLElement) => {
    const input = element as HTMLInputElement;
    const root = element.getRootNode() as Document | ShadowRoot;
    return clean(
      (element.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .map((id) => (id && root.getElementById(id)?.textContent) || '')
        .join(' ')
        .trim() ||
        (isField(element)
          ? [...(input.labels ?? [])]
              .map((label) => label.textContent)
              .join(' ')
              .trim()
          : isButton(element)
            ? input.value
            : element.innerText?.trim()) ||
        element.getAttribute('aria-label') ||
        element.title ||
        input.placeholder ||
        element.querySelector('img')?.alt ||
        input.name ||
        element.id,
      200,
    );
  };
  type Control = {
    id: number;
    kind: 'link' | 'button' | 'field';
    label: string;
    to?: string;
    type?: string;
  };
  const controls: Control[] = [];
  const targets: HTMLElement[] = [];
  const seen = new Set<string>();
  for (const element of all(document)) {
    if (controls.length >= maxControls) break;
    if (
      (element as HTMLButtonElement).disabled ||
      element.getAttribute('aria-disabled') === 'true'
    )
      continue;
    const type = (element as HTMLInputElement).type;
    const field = isField(element);
    // Places for files are often hidden behind a button of the page.
    if (type === 'hidden' || (!visible(element) && type !== 'file')) continue;
    // What is inside a button or link belongs to it.
    if (!field && element.parentElement?.closest('a[href],button')) continue;
    const label = nameOf(element);
    if (!label) continue;
    let control: Omit<Control, 'id'>;
    if (field) control = { kind: 'field', label, type: clean(type, 40) };
    else if (element instanceof HTMLAnchorElement) {
      const script = element.protocol === 'javascript:';
      if (!script && !/^https?:$/.test(element.protocol)) continue;
      control = {
        kind: 'link',
        label,
        ...(!script && {
          to: (element.origin + element.pathname).slice(0, 300),
        }),
      };
      const same = `${label} ${element.href}`;
      if (!script && seen.has(same)) continue;
      seen.add(same);
    } else {
      const { form } = element as HTMLButtonElement;
      if ((type === 'submit' || type === 'image') && form && asks(form))
        continue;
      control = { kind: 'button', label };
    }
    controls.push({ id: targets.length, ...control });
    targets.push(element);
  }
  (globalThis as { backOnTrackPage?: unknown }).backOnTrackPage = {
    page,
    targets,
  };
  return {
    url: location.href.slice(0, 2_000),
    title: clean(document.title, 300),
    text: (document.body?.innerText ?? '').slice(0, maxText),
    controls,
  };
}

/** In the page's own world: a new window opens in this tab instead. */
export function stayInTab() {
  window.open = (url) => {
    if (url && /^https?:/.test(new URL(url, location.href).protocol))
      location.href = String(url);
    return window;
  };
}

/** Presses a link or button listed before; false if the page changed. */
export function pressOn(page: string, id: number) {
  const read = (
    globalThis as {
      backOnTrackPage?: { page: string; targets: HTMLElement[] };
    }
  ).backOnTrackPage;
  const element = read?.page === page ? read.targets[id] : undefined;
  if (!element?.isConnected) return false;
  if (element instanceof HTMLAnchorElement) element.target = '_self';
  const { form } = element as HTMLButtonElement;
  if (form) form.target = '_self';
  // Some menus listen to the press itself, not to the click.
  const how = { bubbles: true, cancelable: true, composed: true };
  element.dispatchEvent(new PointerEvent('pointerdown', how));
  element.dispatchEvent(new MouseEvent('mousedown', how));
  element.dispatchEvent(new PointerEvent('pointerup', how));
  element.dispatchEvent(new MouseEvent('mouseup', how));
  element.click();
  return true;
}

/**
 * Lists the empty, visible fields of the form a field of the page belongs to;
 * null if the page changed.
 */
export function readForm(
  form: string,
  at: { page: string; id: number },
  maxFields: number,
  maxOptions: number,
  maxFiles: number,
) {
  const page = (
    globalThis as {
      backOnTrackPage?: { page: string; targets: HTMLElement[] };
    }
  ).backOnTrackPage;
  const chosen = page?.page === at.page ? page.targets[at.id] : undefined;
  if (!chosen?.isConnected) return null;
  // Another form on the same page, like a newsletter, is left alone.
  const scope: ParentNode = (chosen as HTMLInputElement).form ?? document;
  type Input = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const clean = (text: string | null | undefined, limit: number) =>
    (text ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  // Fields people cannot see are traps for robots and are left alone.
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      box.width > 1 &&
      box.height > 1 &&
      box.right > 0 &&
      box.bottom + scrollY > 0 &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0'
    );
  };
  const labelOf = (input: Input) =>
    clean(
      (input.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .map((id) => (id && document.getElementById(id)?.textContent) || '')
        .join(' ')
        .trim() ||
        [...(input.labels ?? [])]
          .map((label) => {
            // A label around a select also contains its options.
            const copy = label.cloneNode(true) as HTMLElement;
            for (const part of copy.querySelectorAll('select,textarea'))
              part.remove();
            return copy.textContent;
          })
          .join(' ')
          .trim() ||
        input.getAttribute('aria-label') ||
        input.getAttribute('placeholder') ||
        input.name ||
        input.id,
      300,
    );
  const fields: FormField[] = [];
  const targets: (Input | HTMLInputElement[])[] = [];
  const files: { input: HTMLInputElement; field: FormFile }[] = [];
  const consents: { input: HTMLInputElement; label: string }[] = [];
  const groups = new Set<string>();
  const add = (
    target: Input | HTMLInputElement[],
    field: Omit<FormField, 'id'>,
  ) => {
    if (fields.length >= maxFields || !field.label) return;
    fields.push({ id: targets.length, ...field });
    targets.push(target);
  };
  for (const input of scope.querySelectorAll<Input>('input,textarea,select')) {
    if (input.disabled || input.closest('[role="search"]')) continue;
    const required =
      input.required || input.getAttribute('aria-required') === 'true';
    if (input instanceof HTMLSelectElement) {
      if (!visible(input) || input.multiple) continue;
      const chosen = input.selectedOptions[0];
      if (chosen?.value && input.selectedIndex > 0) continue;
      const options = [...input.options]
        .filter((option) => option.value && !option.disabled)
        .map((option) => clean(option.text, 200))
        .filter(Boolean);
      if (options.length && options.length <= maxOptions)
        add(input, {
          label: labelOf(input),
          type: 'select',
          required,
          options,
        });
      continue;
    }
    if (input instanceof HTMLTextAreaElement) {
      if (!visible(input) || input.readOnly) continue;
      if (!input.value.trim())
        add(input, {
          label: labelOf(input),
          type: 'textarea',
          required,
          ...(input.maxLength > 0 && { maxLength: input.maxLength }),
        });
      continue;
    }
    const type = input.type;
    if (type === 'file') {
      if (!input.files?.length) {
        if (files.length < maxFiles)
          files.push({
            input,
            field: {
              id: files.length,
              label: labelOf(input),
              accept: clean(input.accept, 300),
              required,
            },
          });
      }
    } else if (type === 'checkbox') {
      if (required && !input.checked) {
        if (consents.length < 40)
          consents.push({ input, label: labelOf(input) });
      }
    } else if (type === 'radio') {
      if (!input.name || groups.has(input.name)) continue;
      groups.add(input.name);
      const group = [
        ...document.querySelectorAll<HTMLInputElement>('input[type=radio]'),
      ].filter(
        (radio) =>
          radio.name === input.name &&
          radio.form === input.form &&
          !radio.disabled &&
          (visible(radio) || [...(radio.labels ?? [])].some(visible)),
      );
      if (!group.length) continue;
      if (group.some((radio) => radio.checked)) continue;
      const set = input.closest('fieldset,[role="radiogroup"]');
      const label = clean(
        set?.querySelector('legend')?.textContent ||
          set?.getAttribute('aria-label') ||
          input.name,
        300,
      );
      if (group.length <= maxOptions)
        add(group, {
          label,
          type: 'radio',
          required: group.some((radio) => radio.required),
          options: group.map((radio) => labelOf(radio).slice(0, 200)),
        });
    } else if (
      type === 'text' ||
      type === 'email' ||
      type === 'tel' ||
      type === 'url' ||
      type === 'number' ||
      type === 'date'
    ) {
      if (!visible(input) || input.readOnly) continue;
      if (!input.value.trim())
        add(input, {
          label: labelOf(input),
          type,
          required,
          ...(input.maxLength > 0 && { maxLength: input.maxLength }),
        });
    }
  }
  (globalThis as { backOnTrackForm?: unknown }).backOnTrackForm = {
    form,
    targets,
    files: files.map(({ input }) => input),
    consents: consents.map(({ input }) => input),
    before: document.body?.innerText ?? '',
  };
  return {
    url: location.href.slice(0, 2_000),
    title: clean(document.title, 300),
    text: (document.body?.innerText ?? '').slice(0, 6_000),
    fields,
    files: files.map(({ field }) => field),
    consents: consents.map(({ label }, id) => ({ id, label })),
  };
}

/** Writes values into the fields read before; null if the page changed. */
export function fillForm(form: string, values: FormValue[]): number[] | null {
  const read = (
    globalThis as {
      backOnTrackForm?: {
        form: string;
        targets: (
          | HTMLInputElement
          | HTMLTextAreaElement
          | HTMLSelectElement
          | HTMLInputElement[]
        )[];
      };
    }
  ).backOnTrackForm;
  if (read?.form !== form) return null;
  const clean = (text: string | null | undefined) =>
    (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200).toLowerCase();
  const tell = (element: HTMLElement) => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const mark = (element: HTMLElement) => {
    element.style.outline = '2px solid #4f8a5b';
    element.style.outlineOffset = '1px';
  };
  const filled: number[] = [];
  for (const { id, value } of values) {
    const target = read.targets[id];
    if (!target) continue;
    if (Array.isArray(target)) {
      const radio = target.find((item) =>
        [
          ...[...(item.labels ?? [])].map((label) => label.textContent),
          item.getAttribute('aria-label'),
          item.name,
        ].some((text) => text && clean(text) === clean(value)),
      );
      if (!radio?.isConnected || target.some((item) => item.checked)) continue;
      radio.click();
      if (radio.checked) {
        mark(radio.labels?.[0] ?? radio);
        filled.push(id);
      }
      continue;
    }
    if (!target.isConnected) continue;
    if (target instanceof HTMLSelectElement) {
      const option = [...target.options].find(
        (item) => item.value && clean(item.text) === clean(value),
      );
      if (!option) continue;
      target.value = option.value;
    } else {
      // Never overwrite what the user typed in the meantime.
      if (target.value.trim()) continue;
      if (target.maxLength > 0 && value.length > target.maxLength) continue;
      target.value = value;
      if (!target.value) continue;
    }
    tell(target);
    mark(target);
    filled.push(id);
  }
  return filled;
}

/** Puts documents into the file fields read before. */
export function attachFiles(
  form: string,
  files: { id: number; name: string; type: string; data: string }[],
): number[] | null {
  const read = (
    globalThis as {
      backOnTrackForm?: { form: string; files: HTMLInputElement[] };
    }
  ).backOnTrackForm;
  if (read?.form !== form) return null;
  const attached: number[] = [];
  for (const { id, name, type, data } of files) {
    const input = read.files[id];
    // Never replaces what the user chose in the meantime.
    if (!input?.isConnected || input.disabled || input.files?.length) continue;
    const text = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([Uint8Array.from(text, (char) => char.charCodeAt(0))], name, {
        type,
      }),
    );
    input.files = transfer.files;
    if (!input.files?.length) continue;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const shown = input.labels?.[0] ?? input;
    shown.style.outline = '2px solid #4f8a5b';
    attached.push(id);
  }
  return attached;
}

/** Ticks the agreed boxes and presses the form's send button. */
export function submitForm(form: string, agreed: number[]) {
  type Read = {
    form: string;
    targets: (HTMLElement | HTMLInputElement[])[];
    files: HTMLInputElement[];
    consents: HTMLInputElement[];
    pressed?: boolean;
  };
  const read = (globalThis as { backOnTrackForm?: Read }).backOnTrackForm;
  if (read?.form !== form) return null;
  // One yes sends one application.
  if (read.pressed) return null;
  const clean = (text: string | null | undefined) =>
    (text ?? '').replace(/\s+/g, ' ').trim();
  for (const id of agreed) {
    const box = read.consents[id];
    if (box?.isConnected && !box.checked) box.click();
  }
  const inputs = [...read.targets.flat(), ...read.files, ...read.consents];
  const owner = inputs
    .map((input) => (input as HTMLInputElement).form)
    .find((item) => item?.isConnected);
  const scope: ParentNode = owner ?? document;
  const missing = [
    ...scope.querySelectorAll<HTMLInputElement>(
      'input:invalid,select:invalid,textarea:invalid',
    ),
  ].map((input) =>
    clean(
      input.labels?.[0]?.textContent ||
        input.getAttribute('aria-label') ||
        input.placeholder ||
        input.name,
    ).slice(0, 300),
  );
  if (missing.length)
    return {
      state: 'missing' as const,
      missing: [...new Set(missing)].slice(0, 40),
    };
  const buttons = [
    ...scope.querySelectorAll<HTMLElement>(
      'button,input[type=submit],[role="button"]',
    ),
  ].flatMap((element) => {
    const box = element.getBoundingClientRect();
    const label = clean(
      element.textContent ||
        (element as HTMLInputElement).value ||
        element.getAttribute('aria-label'),
    );
    if (
      box.width < 2 ||
      box.height < 2 ||
      getComputedStyle(element).visibility === 'hidden' ||
      (element as HTMLButtonElement).disabled ||
      element.getAttribute('aria-disabled') === 'true' ||
      // Signing in elsewhere, drafts and uploads are something else.
      /linkedin|xing|indeed|google|facebook|draft|entwurf|save|speicher|cancel|abbrechen|back\b|zurück|upload|hochladen|log ?in|sign ?in|anmelden|register|registrier|search|suche|newsletter|subscribe|abonnier/i.test(
        label,
      ) ||
      !/submit|send|apply|absenden|abschicken|senden|bewerb|einreichen/i.test(
        label,
      )
    )
      return [];
    return [
      { element, sends: (element as HTMLButtonElement).type === 'submit' },
    ];
  });
  const button = buttons.find(({ sends }) => sends) ?? buttons[0];
  // "Next" leads to another page of the form: nothing to send yet.
  if (!button) return { state: 'steps' as const, missing: [] };
  read.pressed = true;
  button.element.click();
  return { state: 'pressed' as const, missing: [] };
}

/** Whether the page says that the application arrived. */
export function confirmed(form: string) {
  const read = (
    globalThis as { backOnTrackForm?: { form: string; before: string } }
  ).backOnTrackForm;
  const thanks =
    /thank you for (applying|your (application|interest|submission))|application (has been |was |is )?(successfully )?(sent|submitted|received)|(successfully|erfolgreich) (applied|submitted|beworben|übermittelt|gesendet|abgeschickt|versendet|eingereicht)|(danke|vielen dank|dank) für (deine|ihre|die|dein|ihr) (bewerbung|interesse)|bewerbung (ist |wurde |haben wir )?(erfolgreich )?(eingegangen|übermittelt|gesendet|abgeschickt|versendet|erhalten|eingereicht)/i;
  const text = document.body?.innerText ?? '';
  // What the page already said before the button does not count.
  return (
    thanks.test(text) && !(read?.form === form && thanks.test(read.before))
  );
}

/** A note at the top of the page, closed with a click. */
export function showNotice(text: string) {
  const id = 'back-on-track-notice';
  document.getElementById(id)?.remove();
  const note = document.createElement('button');
  note.id = id;
  note.type = 'button';
  note.textContent = `${text}  ✕`;
  note.style.cssText =
    'all:initial;position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:min(640px,90vw);padding:12px 16px;border-radius:10px;background:#1f2a24;color:#fff;font:14px/1.45 system-ui,sans-serif;box-shadow:0 6px 24px #0005;cursor:pointer';
  note.addEventListener('click', () => note.remove());
  document.body.append(note);
}
