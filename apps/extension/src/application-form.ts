import {
  APPLICATIONS,
  type ApplicationRequest,
  type ApplicationResponse,
  type FormField,
  type FormValue,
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
 * Opens an application page in the user's browser and fills its form. The
 * form is never submitted: there is no code here that does so, and the user
 * checks and sends it.
 */
export async function answerApplication(
  request: ApplicationRequest,
): Promise<ApplicationResponse> {
  const reply = { version: 1 as const, nonce: request.nonce };
  if (!(await chrome.permissions.contains({ origins: WEB_SEARCH_ORIGINS })))
    return { ...reply, ok: false, error: 'permission' };
  try {
    return request.kind === 'back-on-track/application-read'
      ? {
          ...reply,
          ok: true,
          read: await readApplication(
            request.url,
            request.nonce,
            request.tabId,
          ),
        }
      : { ...reply, ok: true, filled: await fillApplication(request) };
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

async function readApplication(url: string, form: string, known?: number) {
  let tab = known === undefined ? null : await openedTab(known);
  if (!tab) {
    tab = await chrome.tabs.create({ url, active: false });
    if (tab.id === undefined) throw new Error('No tab could be opened.');
    await remember(tab.id);
    // Some pages never finish loading; their form may still be there.
    await loaded(tab.id, 20_000).catch(() => {});
  }
  const id = tab.id!;
  let found = await collect(id, form, known === undefined ? 5 : 1);
  if (!found.isForm && found.applyUrl && readableWebAddress(found.applyUrl)) {
    // A job description: its "Apply" link leads to the form.
    await chrome.tabs.update(id, { url: found.applyUrl });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await loaded(id, 20_000).catch(() => {});
    found = await collect(id, form, 5);
  }
  return {
    tabId: id,
    frameId: found.frameId,
    found: found.isForm,
    form: {
      url: found.url,
      title: found.title,
      text: found.text,
      fields: found.isForm ? found.fields : [],
    },
    manual: found.isForm ? found.manual : [],
  };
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

/** Looks for the form in every frame; pages often build it after loading. */
async function collect(id: number, form: string, attempts: number) {
  for (let attempt = 1; ; attempt++) {
    const inject = (allFrames: boolean) =>
      chrome.scripting.executeScript({
        target: { tabId: id, allFrames },
        func: readForm,
        args: [form, APPLICATIONS.fields, APPLICATIONS.options],
      });
    const frames = (await inject(true).catch(() => inject(false))).flatMap(
      ({ frameId, result }) =>
        result && readableWebAddress(result.url)
          ? [{ ...result, frameId }]
          : [],
    );
    const top = frames.find(({ frameId }) => frameId === 0);
    if (!top) throw new Error('This page cannot be read.');
    const best = frames
      .filter(({ isForm }) => isForm)
      .sort((a, b) => b.fields.length - a.fields.length)[0];
    // The description is on the page around an embedded form.
    if (best) return { ...best, title: top.title, text: top.text };
    if (attempt >= attempts || top.applyUrl) return top;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function fillApplication(
  request: Extract<
    ApplicationRequest,
    { kind: 'back-on-track/application-fill' }
  >,
) {
  if (!(await ownTabs()).includes(request.tabId))
    throw new Error('This tab was not opened for an application.');
  let filled: number[] = [];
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
  await chrome.scripting
    .executeScript({
      target: { tabId: request.tabId },
      func: showNotice,
      args: [request.notice],
    })
    .catch(() => {});
  const tab = await chrome.tabs.update(request.tabId, { active: true });
  if (tab?.windowId !== undefined)
    await chrome.windows
      ?.update(tab.windowId, { focused: true })
      .catch(() => {});
  return filled;
}

// The functions below run inside the page and must not use anything outside
// their own body. The elements stay in the extension's isolated world, so a
// form can only be filled in the very document it was read from.

/** Lists the empty, visible fields of this document. */
export function readForm(form: string, maxFields: number, maxOptions: number) {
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
  const manual: string[] = [];
  const groups = new Set<string>();
  let signs = 0;
  let password = false;
  const add = (
    target: Input | HTMLInputElement[],
    field: Omit<FormField, 'id'>,
  ) => {
    if (fields.length >= maxFields || !field.label) return;
    fields.push({ id: targets.length, ...field });
    targets.push(target);
  };
  let seen = 0;
  for (const input of document.querySelectorAll<Input>(
    'input,textarea,select',
  )) {
    if (input.disabled || input.closest('[role="search"]')) continue;
    const required =
      input.required || input.getAttribute('aria-required') === 'true';
    if (input instanceof HTMLSelectElement) {
      if (!visible(input) || input.multiple) continue;
      seen++;
      const chosen = input.selectedOptions[0];
      if (chosen?.value && input.selectedIndex > 0) continue;
      const options = [...input.options]
        .filter((option) => option.value && !option.disabled)
        .map((option) => clean(option.text, 200))
        .filter(Boolean);
      if (options.length > maxOptions) manual.push(labelOf(input));
      else if (options.length)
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
      seen++;
      signs++;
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
      signs++;
      seen++;
      if (!input.files?.length) manual.push(labelOf(input));
    } else if (type === 'password') {
      if (visible(input)) password = true;
    } else if (type === 'checkbox') {
      if (required && !input.checked) manual.push(labelOf(input));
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
      seen++;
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
      seen++;
      if (type === 'email' || type === 'tel') signs++;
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
  };
  const apply = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
    .filter(
      (link) =>
        /^(jetzt |hier |online |direkt )*(bewerben|apply|zur bewerbung|zum bewerbungsformular|i'm interested)\b/i.test(
          clean(link.textContent, 100),
        ) &&
        visible(link) &&
        link.href.split('#')[0] !== location.href.split('#')[0],
    )
    .map((link) => link.href)[0];
  return {
    url: location.href.slice(0, 2_000),
    title: clean(document.title, 300),
    text: (document.body?.innerText ?? '').slice(0, 6_000),
    fields,
    manual: manual.filter(Boolean).slice(0, 40),
    // Search boxes, newsletters and logins are not application forms.
    isForm: seen >= 3 && signs >= 1 && !(password && seen < 4),
    applyUrl: apply?.startsWith('https://') ? apply : null,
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
