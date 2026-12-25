// Applications found by daily checks. After the user's yes, the browser
// extension opens the page, the assistant answers the form's questions from
// the project's documents and memory, and the extension writes the answers
// into the form. The user checks and sends it; the app cannot.
import {
  applicationResponseSchema,
  applicationSchema,
  type Application,
  type ApplicationRequest,
} from '../../../packages/domain/src/applications';
import { agentScopeSchema } from '../../../packages/domain/src/agent';
import {
  approvedAgentMemory,
  latestAgentMemory,
  listAgentMemory,
} from './agent-memory';
import { runAgent } from './assistant-api';
import { questionsForAgent, readQuestions } from './assistant-questions';
import {
  listCourseDocuments,
  readAgentSettings,
  readCourseDocumentForSend,
} from './assistant-store';
import {
  approvedAgentContext,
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
  const [documents, revisions, everywhere, settings, questions] =
    await Promise.all([
      listCourseDocuments(account, scope, key),
      listAgentMemory(account, scope, key),
      listAgentMemory(account, 'global', key),
      readAgentSettings(account, key),
      readQuestions(vault).catch(() => []),
    ]);
  const texts = await Promise.all(
    documents.map(({ id }) =>
      readCourseDocumentForSend(account, scope, key, id),
    ),
  );
  const memory = await approvedAgentMemory(account, scope, key, {
    global: latestAgentMemory(everywhere).slice(0, 24),
    project: latestAgentMemory(revisions).slice(0, 24),
  });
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
      memories: [
        ...latestAgentMemory(revisions)
          .slice(24)
          .map((entry) => ({ ...entry, place: scope })),
        ...latestAgentMemory(everywhere)
          .slice(24)
          .map((entry) => ({ ...entry, place: 'global' as const })),
      ],
      memory,
    },
    known:
      documents.length > 0 ||
      memory.project.length > 0 ||
      memory.global.length > 0,
    context: {
      ...approvedAgentContext(
        contextForQuestion(
          excerpts,
          about,
          new Map(documents.map(({ name }, index) => [index + 1, name])),
          settings.contextLimit,
        ),
        memory,
      ),
      // Only what belongs to this project; other chats stay out of the form.
      questions: questionsForAgent(
        questions.filter((question) => question.scope === scope),
      ),
    },
  };
}

export type PreparedApplication = {
  tabId: number;
  /** false: the tab shows no form yet (a login, or a button to press). */
  found: boolean;
  filled: number;
  /** What is left for the user: open fields, files, consents. */
  open: string[];
  /** The assistant's remark on what to check. */
  remark: string;
  /** Whether the project has documents or memory to answer from. */
  known: boolean;
};

/** Opens the application in this browser and fills what is known. */
export async function prepareApplication(options: {
  vault: PrivateVaultController;
  key: CryptoKey;
  application: Application;
  /** The tab opened before, to continue there. */
  tabId?: number;
  today: string;
  notices: { filled: string; noForm: string };
  onPhase: (phase: 'opening' | 'writing') => void;
}): Promise<PreparedApplication> {
  const { vault, key, application, tabId, today, notices, onPhase } = options;
  onPhase('opening');
  const extensions = await pairedExtensionIds(vault);
  const form = crypto.randomUUID();
  const { read } = await askExtension(
    extensions,
    {
      kind: 'back-on-track/application-read',
      url: application.url,
      ...(tabId !== undefined && { tabId }),
    },
    form,
  );
  if (!read) throw new WebSearchProblem('failed');
  const show = (values: { id: number; value: string }[], notice: string) =>
    askExtension(extensions, {
      kind: 'back-on-track/application-fill',
      tabId: read.tabId,
      frameId: read.frameId,
      form,
      values,
      notice,
    });
  if (!read.found) {
    await show([], notices.noForm);
    return {
      tabId: read.tabId,
      found: false,
      filled: 0,
      open: [],
      remark: '',
      known: true,
    };
  }
  onPhase('writing');
  const { fields } = read.form;
  const about = [
    `Fill in the application form in reference.form for "${application.title}"${application.organization && ` at ${application.organization}`}.`,
    `It belongs to the project "${application.project}".`,
    application.reason && `Why it was suggested: ${application.reason}`,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4_000);
  const { known, context } = await projectContext(
    vault,
    vault.account,
    key,
    application.projectId,
    `${about}\n${read.form.text}`,
  );
  // Without anything known about the user there is nothing to write.
  const result =
    known && fields.length
      ? await runAgent(
          vault.account,
          key,
          about,
          { ...context, form: read.form, today },
          new AbortController().signal,
        )
      : null;
  const ids = new Set(fields.map(({ id }) => id));
  const values = [
    ...new Map(
      (result?.fields ?? [])
        .filter(({ id }) => ids.has(id))
        .map((value) => [value.id, value]),
    ).values(),
  ];
  const filled = new Set((await show(values, notices.filled)).filled ?? []);
  return {
    tabId: read.tabId,
    found: true,
    filled: filled.size,
    open: [
      ...fields
        .filter(({ id }) => !filled.has(id))
        .map(({ label, required }) => (required ? `${label} *` : label)),
      ...read.manual,
    ],
    remark: result?.answer ?? '',
    known,
  };
}
