// Applications found by daily checks or named in a chat. The browser extension
// opens the page, the assistant finds the way to the form, adapts the CV and answers the form's questions
// from the project's documents and memory, and the extension writes it all into
// the form. It is sent only after the user's yes (sendApplication).
import {
  documentFileName,
  type AgentDocument,
} from '../../../packages/domain/src/agent-document';
import { vaultEncode } from '../../../packages/domain/src/vault-crypto';
import type { PageLink } from '../../../packages/domain/src/web-links';
import { documentPdf } from './document-pdf';
import {
  applicationDocumentTask,
  applicationDraftSchema,
  applicationResponseSchema,
  APPLICATIONS,
  applicationSchema,
  newApplications,
  type Application,
  type ApplicationDraft,
  type ApplicationRequest,
  type OfferedApplication,
} from '../../../packages/domain/src/applications';
import { agentScopeSchema } from '../../../packages/domain/src/agent';
import { readNoteBox } from './memory';
import { runAgent } from './assistant-api';
import { findForm, type Look } from './application-path';
import { projectModels } from './chat-models';
import {
  applicationDesignTask,
  type ApplicationDesign,
} from '../../../packages/domain/src/canva';
import { canvaOf, templateList } from './canva';
import { documentFromDesign } from './canva-documents';
import { questionsForAgent, readQuestions } from './assistant-questions';
import {
  listCourseDocuments,
  readAgentSettings,
  readCourseDocumentForSend,
  readCourseFile,
} from './assistant-store';
import {
  documentContext,
  contextForQuestion,
  documentExcerpts,
} from './course-context';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';
import { pairedExtensionIds, WebSearchProblem } from './web-search';

export const applicationList = vaultList(
  '/api/applications',
  'applications',
  applicationSchema,
  ({ status, decidedAt }) => (decidedAt ? { status, decidedAt } : null),
);

/** `Omit` that keeps the two kinds of request apart. */
type Without<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

async function askExtension(
  extensionIds: string[],
  message: Without<ApplicationRequest, 'version' | 'nonce'>,
  nonce: string = crypto.randomUUID(),
) {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)
    throw new WebSearchProblem('extension');
  let problem = new WebSearchProblem('extension');
  for (const id of extensionIds) {
    const answer = await Promise.race([
      chrome.runtime
        .sendMessage(id, { ...message, version: 1, nonce })
        .catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 90_000)),
    ]);
    const response = applicationResponseSchema.safeParse(answer);
    if (!response.success || response.data.nonce !== nonce) continue;
    if (response.data.ok) return response.data;
    problem = new WebSearchProblem(
      response.data.error ?? 'failed',
      response.data.detail,
    );
  }
  throw problem;
}

/** The project's documents, memory and answers, as the chat would send them. */
export async function projectContext(
  vault: PrivateVaultController,
  account: string,
  key: CryptoKey,
  projectId: string,
  about: string,
) {
  const scope = agentScopeSchema.parse(`project:${projectId}`);
  const [documents, notes, settings, questions] = await Promise.all([
    listCourseDocuments(account, scope, key),
    readNoteBox(vault, scope),
    readAgentSettings(account, key),
    readQuestions(vault).catch(() => []),
  ]);
  const texts = await Promise.all(
    documents.map(({ id }) =>
      readCourseDocumentForSend(account, scope, key, id),
    ),
  );
  const memory = notes?.look(about).context;
  const excerpts = texts.flatMap((text, index) =>
    documentExcerpts(text, index + 1, 'project'),
  );
  return {
    /** For sessions that can open more than what is preselected. */
    reach: {
      excerpts,
      limit: settings.contextLimit,
      names: new Map(documents.map(({ name }, index) => [index + 1, name])),
      ids: new Map(documents.map(({ id }, index) => [index + 1, id])),
    },
    known: documents.length > 0 || Boolean(memory?.notes.length),
    context: {
      ...documentContext(
        contextForQuestion(
          excerpts,
          about,
          new Map(documents.map(({ name }, index) => [index + 1, name])),
          settings.contextLimit,
        ),
      ),
      ...(memory && { memory }),
      // Only what belongs to this project; other chats stay out of the form.
      questions: questionsForAgent(
        questions.filter((question) => question.scope === scope),
      ),
    },
  };
}

/** What was prepared for each; shown before the user's yes. */
export const draftList = vaultList(
  '/api/applications/drafts',
  'drafts',
  applicationDraftSchema,
  () => null,
);

export type PreparePhase = 'opening' | 'finding' | 'documents' | 'writing';

/** The project's documents that are kept as files. */
async function projectFiles(account: string, key: CryptoKey, project: string) {
  const files = await Promise.all(
    [`project:${project}`, 'global'].map(async (scope) =>
      (await listCourseDocuments(account, scope, key)).map(({ id, name }) => ({
        id,
        name,
        scope,
      })),
    ),
  );
  return files.flat().slice(0, 90);
}

/**
 * Opens the application in this browser, adapts the CV to it, fills in what
 * is known and attaches the documents. Nothing is sent.
 */
export async function prepareApplication(options: {
  vault: PrivateVaultController;
  key: CryptoKey;
  application: Application;
  /** The tab opened before, to continue there. */
  tabId?: number;
  today: string;
  names: { cv: string; letter: string };
  notices: { filled: string; noForm: string; unfit: string };
  /** What to tell the user if a design could not be used. */
  designProblem: (name: string, failure: unknown) => string;
  onPhase: (phase: PreparePhase) => void;
}): Promise<{ draft: ApplicationDraft; designs: ApplicationDesign[] }> {
  const { vault, key, application, tabId, today, notices, onPhase } = options;
  const { account } = vault;
  onPhase('opening');
  const extensions = await pairedExtensionIds(vault);
  const about = [
    `This is about the application for "${application.title}"${application.organization && ` at ${application.organization}`}.`,
    `It belongs to the project "${application.project}".`,
    application.reason && `Why it was suggested: ${application.reason}`,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4_000);
  const signal = new AbortController().signal;
  /** Each request has its own: they run at the same time. */
  const models = () =>
    projectModels({ account, key, vault }, application.projectId);
  const look = async (
    message: Parameters<typeof askExtension>[1],
  ): Promise<Look> => {
    const nonce = crypto.randomUUID();
    const { look } = await askExtension(extensions, message, nonce);
    if (!look) throw new WebSearchProblem('failed');
    return { ...look, nonce };
  };
  const pathModels = await models();
  const way = await findForm({
    open: async () => {
      const first = await look({
        kind: 'back-on-track/application-look',
        url: application.url,
        ...(tabId !== undefined && { tabId }),
      });
      onPhase('finding');
      return first;
    },
    press: (from, { frameId, id }) =>
      look({
        kind: 'back-on-track/application-press',
        ...{ tabId: from.tabId, page: from.nonce, frameId, id },
      }),
    // Only the page and the posting: the way needs nothing about the user.
    decide: (path) =>
      runAgent(
        account,
        key,
        `Find the way to the application form on the page in reference.path.\n${about}\nThe posting: ${application.url}\nLanguage of "answer": ${document.documentElement.lang || 'en'}`,
        { ...documentContext([]), path, today },
        signal,
        { models: pathModels },
      ),
  });
  const form = crypto.randomUUID();
  const { read } = way.field
    ? await askExtension(
        extensions,
        {
          kind: 'back-on-track/application-read',
          ...{ tabId: way.look.tabId, page: way.look.nonce },
          ...{ frameId: way.field.frameId, id: way.field.id },
        },
        form,
      )
    : { read: undefined };
  if (way.field && !read) throw new WebSearchProblem('failed');
  const place = {
    tabId: way.look.tabId,
    frameId: read?.frameId ?? 0,
    form,
  };
  const show = (
    values: { id: number; value: string }[],
    notice: string,
    files: Attachment[] = [],
  ) =>
    askExtension(extensions, {
      kind: 'back-on-track/application-fill',
      ...place,
      values,
      notice,
      ...(files.length && { files }),
      // The tab stays in the background; the app asks when it is ready.
      quiet: true,
    });
  const draft: ApplicationDraft = {
    id: application.id,
    preparedAt: new Date().toISOString(),
    ...place,
    found: Boolean(read),
    ...{ filled: [], attached: [], consents: [], open: [], documents: [] },
    ...{ remark: '', known: true, submitted: false },
  };
  if (!read) {
    await show([], notices.noForm);
    return {
      draft: { ...draft, remark: way.remark.slice(0, 4_000) },
      designs: [],
    };
  }
  const { fields } = read.form;
  const posting = [way.posting, read.form.text]
    .filter((text, index, all) => text && all.indexOf(text) === index)
    .join('\n\n');
  const { known, context } = await projectContext(
    vault,
    account,
    key,
    application.projectId,
    `${about}\nCV Lebenslauf\n${posting}`,
  );
  const documents: { id: 'cv' | 'letter'; document: AgentDocument }[] = [];
  const files = read.files;
  const links = [
    {
      title: application.title,
      url: application.url,
      text: posting.slice(0, APPLICATIONS.posting),
    },
  ];
  const made: { use: string; design: ApplicationDesign; data: string }[] = [];
  const remarks: string[] = [];
  const templates = files.length ? await templateList.read(vault) : [];
  if (known && files.length) {
    onPhase('documents');
    const canva = canvaOf(vault);
    // One after the other: they share one account at Canva.
    for (const template of templates)
      try {
        const { made: design, remark } = await documentFromDesign({
          ...{ canva, template, application: application.id },
          name: `${template.name} ${application.organization || application.title}`.slice(
            0,
            200,
          ),
          files: files.map(({ label }) => label),
          unfit: notices.unfit,
          ask: async (design) =>
            runAgent(
              account,
              key,
              applicationDesignTask(template, about),
              { ...context, today, links, design },
              signal,
              { models: await models() },
            ),
        });
        if (remark) remarks.push(`${template.name}: ${remark}`);
        if (!design) continue;
        const { data } = await canva({ do: 'pdf', design: design.design });
        made.push({ use: template.use, design, data });
      } catch (failure) {
        remarks.push(options.designProblem(template.name, failure));
      }
    const letter = files.some(({ label }) =>
      /cover|letter|anschreiben|motivation/i.test(label),
    );
    // A design takes the place of the document the app would write itself.
    const wanted = (['cv', 'letter'] as const).filter(
      (kind) =>
        (kind === 'cv' || letter) && !made.some(({ use }) => use === kind),
    );
    const written = await Promise.all(
      wanted.map(async (kind) => {
        const { document } = await runAgent(
          account,
          key,
          applicationDocumentTask(kind, about),
          {
            ...context,
            today,
            links,
          },
          signal,
          { models: await models() },
        );
        return document ? [{ id: kind, document }] : [];
      }),
    );
    documents.push(...written.flat());
  }
  onPhase('writing');
  const stored = await projectFiles(account, key, application.projectId);
  const available = [
    ...made.map(({ design }) => ({ id: design.id, name: design.name })),
    ...documents.map(({ id }) => ({
      id: id as string,
      name: options.names[id],
    })),
    ...stored.map(({ id, name }) => ({ id, name: name.slice(0, 300) })),
  ];
  // Without anything known about the user there is nothing to write.
  const result =
    known && (fields.length || files.length)
      ? await runAgent(
          account,
          key,
          `Fill in the application form in reference.form.\n${about}`,
          { ...context, form: { ...read.form, files, available }, today },
          signal,
          { models: await models() },
        )
      : null;
  const byId = new Map(fields.map((field) => [field.id, field]));
  const values = [
    ...new Map(
      (result?.fields ?? [])
        .filter(({ id }) => byId.has(id))
        .map((value) => [value.id, value]),
    ).values(),
  ];
  const chosen = new Map(
    (result?.files ?? []).map(({ id, document }) => [id, document]),
  );
  // The adapted CV goes where a CV is asked for, whatever the model forgot.
  for (const { id, label } of files)
    if (!chosen.has(id)) {
      const kind = /cover|letter|anschreiben|motivation/i.test(label)
        ? 'letter'
        : /\bcv\b|resume|résumé|lebenslauf|curriculum/i.test(label)
          ? 'cv'
          : null;
      const design = made.find(({ use }) => use === kind)?.design;
      if (design) chosen.set(id, design.id);
      else if (documents.some((item) => item.id === kind))
        chosen.set(id, kind!);
    }
  const attachments: Attachment[] = [];
  for (const { id } of files) {
    const wanted = chosen.get(id);
    const own = documents.find((item) => item.id === wanted);
    const designed = made.find(({ design }) => design.id === wanted);
    const kept = stored.find((item) => item.id === wanted);
    if (designed)
      attachments.push({
        id,
        name: documentFileName(designed.design.name, 'pdf'),
        type: 'application/pdf',
        data: designed.data,
      });
    else if (own)
      attachments.push({
        id,
        name: documentFileName(options.names[own.id], 'pdf'),
        type: 'application/pdf',
        data: vaultEncode(await documentPdf(own.document)),
      });
    else if (kept) {
      const file = await readCourseFile(account, kept.scope, key, kept.id);
      if (file)
        attachments.push({ id, name: kept.name.slice(0, 300), ...file });
    }
  }
  const done = await show(values, notices.filled, attachments);
  const filled = new Set(done.filled ?? []);
  const attached = new Set(done.attached ?? []);
  const star = (label: string, required: boolean) =>
    required ? `${label} *` : label;
  const prepared = {
    ...draft,
    filled: values
      .filter(({ id }) => filled.has(id))
      .map(({ id, value }) => ({ label: byId.get(id)!.label, value })),
    attached: attachments
      .filter(({ id }) => attached.has(id))
      .map(({ name }) => name),
    consents: read.consents,
    open: [
      ...fields
        .filter(({ id }) => !filled.has(id))
        .map(({ label, required }) => star(label, required)),
      ...files
        .filter(({ id }) => !attached.has(id))
        .map(({ label, required }) => star(label, required)),
    ],
    remark: [result?.answer, ...remarks]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 4_000),
    known,
    documents: documents.map(({ document }) => document),
  };
  return { draft: prepared, designs: made.map(({ design }) => design) };
}
type Attachment = NonNullable<
  Extract<
    ApplicationRequest,
    { kind: 'back-on-track/application-fill' }
  >['files']
>[number];

/** Sends a prepared application; only ever called by the user's click. */
export async function sendApplication(
  vault: PrivateVaultController,
  draft: ApplicationDraft,
  consents: number[],
) {
  const { submitted, missing } = await askExtension(
    await pairedExtensionIds(vault),
    {
      kind: 'back-on-track/application-submit',
      ...{ tabId: draft.tabId, frameId: draft.frameId, form: draft.form },
      consents,
    },
  );
  if (!submitted) throw new WebSearchProblem('failed');
  return { submitted, missing: missing ?? [] };
}

/** Brings the prepared form to the front. */
export const showApplication = async (
  vault: PrivateVaultController,
  { tabId, frameId, form }: ApplicationDraft,
  notice: string,
) =>
  askExtension(await pairedExtensionIds(vault), {
    kind: 'back-on-track/application-fill',
    ...{ tabId, frameId, form, notice, values: [] },
  });

/** Hands applications named in a chat over; returns how many were new. */
export async function recordApplications(
  vault: PrivateVaultController,
  offered: OfferedApplication[],
  links: PageLink[],
  projects: { id: string; name: string }[],
) {
  const placed = offered.flatMap((offer) => {
    const place =
      projects.length === 1
        ? projects[0]
        : projects.find(
            ({ name }) =>
              name.toLowerCase() === offer.project?.trim().toLowerCase(),
          );
    return place ? [{ offer, place }] : [];
  });
  const fresh = newApplications(
    placed.map(({ offer }) => offer),
    links,
    await applicationList.read(vault),
  );
  await applicationList.save(
    vault,
    fresh.map((offer): Application => {
      const { place } = placed.find((item) => item.offer.url === offer.url)!;
      return {
        id: crypto.randomUUID(),
        projectId: place.id,
        project: place.name.slice(0, 300),
        ...offer,
        status: 'found',
        foundAt: new Date().toISOString(),
        decidedAt: null,
      };
    }),
  );
  return fresh.length;
}
