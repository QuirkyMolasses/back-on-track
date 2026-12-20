import {
  DISCOVERY_KINDS,
  materialDiscoverySchema,
  discoveredDocumentKind,
  type DiscoveryPage,
  type MaterialDiscovery,
  type SourcePlan,
  type SyncBatch,
  materialKind,
} from '../../../packages/domain/src/index';
import { isSolutionDocument } from '../../../packages/domain/src/document-filters';
import {
  type IliasLink,
  type PageSnapshot,
} from '../../../packages/ilias/src/index';

type CoursePlan = {
  plans: SourcePlan[];
  roots: MaterialDiscovery['sources'];
  inspect: Set<string>;
  verified: Set<string>;
  documents: Set<string>;
  targets: Map<string, Set<(typeof DISCOVERY_KINDS)[number]>>;
  edges: Map<string, Set<string>>;
  unresolved: boolean;
  warnings: Set<string>;
  truncated: boolean;
};
export type SourceDiscoverer = {
  modelId: string;
  discover(page: DiscoveryPage): Promise<SourcePlan>;
  invalidate?(page: DiscoveryPage): Promise<void>;
};

/** AI selects observed links; traversal and all counting remain deterministic. */
export function createSourceDiscovery(discoverer: SourceDiscoverer) {
  const courses = new Map<string, CoursePlan>();
  function forCourse(id: string) {
    let value = courses.get(id);
    if (!value) {
      value = {
        plans: [],
        inspect: new Set(),
        verified: new Set(),
        documents: new Set(),
        targets: new Map(),
        edges: new Map(),
        unresolved: false,
        warnings: new Set(),
        truncated: false,
        roots: Object.fromEntries(
          DISCOVERY_KINDS.map((kind) => [
            kind,
            { status: 'unknown', links: [] },
          ]),
        ) as unknown as MaterialDiscovery['sources'],
      };
      courses.set(id, value);
    }
    return value;
  }
  async function chooseLinks(page: PageSnapshot): Promise<IliasLink[]> {
    if (!page.course) return [];
    const state = forCourse(page.course.id);
    const currentId = page.folderIds?.at(-1) ?? page.course.id;
    const isCourse = currentId === page.course.id;
    const requested = new Set(state.targets.get(currentId) ?? []);
    for (const kind of DISCOVERY_KINDS) {
      if (
        state.roots[kind].links.some(
          (root) => root.id === currentId || page.folderIds?.includes(root.id),
        )
      )
        requested.add(kind);
    }
    for (const root of page.course.materialRoots ?? []) {
      const parts = root.url.match(/goto\.php\/([a-z]+)\/(\d+)/);
      const id = parts ? `kit:${parts[1]}:${parts[2]}` : '';
      const kind = materialKind(root.title);
      if (kind && (id === currentId || page.folderIds?.includes(id)))
        requested.add(kind);
    }
    const base = page.materialDiscovery ?? {
      title: page.title,
      context: '',
      truncated: Boolean(page.unrecognizedItems),
      links: page.links
        .filter((link) => link.type !== 'crs')
        .slice(0, 60)
        .map((link) => ({
          id: link.id,
          title: link.title,
          url: link.url,
          type: (['fold', 'sess', 'grp', 'exc'].includes(link.type)
            ? 'container'
            : 'document') as 'container' | 'document',
          description: link.description ?? '',
        })),
    };
    const input: DiscoveryPage = {
      ...base,
      stage: isCourse ? 'course' : 'destination',
      requestedKinds: DISCOVERY_KINDS.filter((kind) => requested.has(kind)),
    };
    state.truncated ||= input.truncated;
    // Every opened page is assessed, including source leaves, sessions and
    // pagination. The model cache may reuse an identical assessment.
    const plan = await discoverer.discover(input);
    state.plans.push(plan);
    const selected = new Map<string, IliasLink>();
    let invalid = false;
    const addRoot = (
      kind: (typeof DISCOVERY_KINDS)[number],
      link: DiscoveryPage['links'][number],
    ) => {
      if (state.roots[kind].links.some((root) => root.id === link.id)) return;
      if (state.roots[kind].links.length >= 100) {
        state.unresolved = true;
        invalid = true;
        state.warnings.add(
          'Quellenlimit erreicht. Weitere Ziele bleiben ungeklärt.',
        );
        return;
      }
      state.roots[kind].links.push({ ...link, description: '' });
    };
    let arrived = plan.destination.status === 'materials';
    const hasItems = input.links.some(
      (link) =>
        !isSolutionDocument(link) &&
        (link.type === 'document' || /^kit:(sess|exc):/.test(link.id)),
    );
    const explicitlyEmpty =
      /keine (?:dateien|materialien|inhalte|objekte|eintr[aä]ge)|no (?:files|materials|items|content)|(?:ordner|folder).*(?:leer|empty)/i.test(
        input.context,
      );
    if (arrived && !hasItems && !explicitlyEmpty) {
      arrived = false;
      invalid = true;
      state.warnings.add(
        'Materialziel nicht bestätigt: Auf der geöffneten Seite fehlen erkennbare Materialeinträge.',
      );
    }
    if (arrived) {
      state.verified.add(currentId);
      for (const link of page.links) state.documents.add(link.id);
      {
        const [, type, id] = currentId.split(':');
        for (const kind of plan.destination.kinds) {
          if (isCourse && plan.sources[kind].keys.length) continue;
          addRoot(kind, {
            id: currentId,
            title: page.title,
            url: `https://ilias.studium.kit.edu/goto.php/${type}/${id}`,
            type: 'container',
            description: '',
          });
        }
      }
    }
    const reachable = (
      from: string,
      target: string,
      seen = new Set<string>(),
    ): boolean => {
      if (from === target) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return [...(state.edges.get(from) ?? [])].some((next) =>
        reachable(next, target, seen),
      );
    };
    const follow = (
      link: DiscoveryPage['links'][number],
      kind?: (typeof DISCOVERY_KINDS)[number],
    ) => {
      if (isSolutionDocument(link)) return;
      if (link.type === 'document') {
        if (kind && arrived && plan.destination.kinds.includes(kind))
          addRoot(kind, link);
        else {
          state.unresolved = true;
          invalid = true;
          state.warnings.add('Dateiquelle ohne bestätigte Materialseite.');
        }
        return;
      }
      if (reachable(link.id, currentId)) {
        state.unresolved = true;
        invalid = true;
        state.warnings.add(
          'Navigationsschleife erkannt. Wiederholte Links werden nicht weiter verfolgt.',
        );
        return;
      }
      const edges = state.edges.get(currentId) ?? new Set<string>();
      edges.add(link.id);
      state.edges.set(currentId, edges);
      const kinds =
        state.targets.get(link.id) ??
        new Set<(typeof DISCOVERY_KINDS)[number]>();
      if (kind) kinds.add(kind);
      else for (const requestedKind of requested) kinds.add(requestedKind);
      state.targets.set(link.id, kinds);
      state.inspect.add(link.url);
      if (!state.verified.has(link.id))
        selected.set(link.id, {
          ...link,
          type: link.id.split(':')[1]!,
          uploadedOn: null,
        });
    };
    for (const kind of DISCOVERY_KINDS) {
      for (const key of plan.sources[kind].keys)
        follow(input.links[Number(key.slice(5))]!, kind);
    }
    for (const key of plan.inspect) follow(input.links[Number(key.slice(5))]!);
    if (!isCourse && !arrived && selected.size === 0) {
      state.unresolved = true;
      invalid = true;
      state.warnings.add(
        'Materialziel noch ungeklärt: Kein bestätigter Inhalt und kein weiterer geeigneter Link.',
      );
    }
    if (
      isCourse &&
      plan.destination.status === 'unknown' &&
      selected.size === 0
    ) {
      state.unresolved = true;
      invalid = true;
    }
    if (invalid) await discoverer.invalidate?.(input);
    return [...selected.values()];
  }
  function apply(
    batch: SyncBatch,
    complete: boolean,
    pages: PageSnapshot[] = [],
  ) {
    for (const course of batch.courses) {
      const state = forCourse(course.id);
      const sources = state.roots;
      // A selected exercise/tutorial source can expose explicit sheet evidence
      // while counting. Such observed files take precedence over an absence guess.
      for (const document of course.documents.filter(
        (doc) => state.documents.has(doc.id) && !isSolutionDocument(doc),
      )) {
        const kind = materialKind(document.title);
        const parent =
          kind === 'worksheets'
            ? 'exercises'
            : kind === 'tutorialSheets'
              ? 'tutorials'
              : null;
        if (!kind || !parent) continue;
        for (const root of sources[parent].links) {
          if (
            (document.id === root.id ||
              document.folderIds?.includes(root.id)) &&
            !sources[kind].links.some((link) => link.id === root.id)
          )
            sources[kind].links.push(root);
        }
      }
      for (const kind of DISCOVERY_KINDS) {
        sources[kind].counted = complete && !state.unresolved;
        sources[kind].status = sources[kind].links.length
          ? 'found'
          : complete &&
              !state.unresolved &&
              !state.truncated &&
              state.plans.length > 0 &&
              state.plans.every(
                (plan) =>
                  plan.sources[kind].status === 'not_present' ||
                  plan.inspect.length > 0 ||
                  (plan.destination.status !== 'materials' &&
                    Object.values(plan.sources).some(
                      (source) => source.keys.length > 0,
                    )),
              )
            ? 'not_present'
            : 'unknown';
      }
      const discovery = materialDiscoverySchema.parse({
        version: 1,
        modelId: discoverer.modelId,
        checkedAt: batch.checkedAt,
        sources,
      });
      course.sourceDiscovery = discovery;
      // Course-root documents count only when explicitly selected. An inspection
      // folder is navigation evidence, never an implicit material source.
      course.documents = course.documents.filter(
        (document) =>
          state.documents.has(document.id) &&
          (discoveredDocumentKind(document, discovery).length > 0 ||
            pageInManualRoot(document.folderIds ?? [], course.id)),
      );
      const sessions = new Map<string, IliasLink>();
      for (const page of pages.filter(
        (page) =>
          page.course?.id === course.id &&
          state.verified.has(page.folderIds?.at(-1) ?? ''),
      )) {
        for (const link of page.links.filter(
          (link) => link.type === 'sess' && !isSolutionDocument(link),
        )) {
          const kinds = discoveredDocumentKind(
            { id: link.id, folderIds: page.folderIds },
            discovery,
          );
          if (
            kinds.some((kind) =>
              ['lectures', 'exercises', 'tutorials'].includes(kind),
            )
          )
            sessions.set(link.id, link);
        }
        const id = page.folderIds?.at(-1);
        if (
          id?.startsWith('kit:sess:') &&
          discoveredDocumentKind(
            { id, folderIds: page.folderIds },
            discovery,
          ).some((kind) =>
            ['lectures', 'exercises', 'tutorials'].includes(kind),
          )
        )
          sessions.set(id, {
            id,
            type: 'sess',
            title: page.title,
            url: page.url,
            uploadedOn: null,
          });
      }
      // A session is one learning unit; its attachments must not multiply it.
      // Explicit exercise/tutorial sheets remain separate material types.
      course.documents = course.documents.filter(
        (doc) =>
          !doc.folderIds?.some((id) => sessions.has(id)) ||
          ['worksheets', 'tutorialSheets'].includes(
            materialKind(doc.title) ?? '',
          ) ||
          discoveredDocumentKind(doc, discovery).every((kind) =>
            ['worksheets', 'tutorialSheets'].includes(kind),
          ),
      );
      for (const session of sessions.values()) {
        if (course.documents.some((doc) => doc.id === session.id)) continue;
        const observed = pages.find(
          (page) => page.folderIds?.at(-1) === session.id,
        );
        const parent = pages.find((page) =>
          page.links.some((link) => link.id === session.id),
        );
        course.documents.push({
          id: session.id,
          title: session.title,
          url: session.url,
          objectType: 'sess',
          objectId: null,
          documentId: null,
          format: null,
          description: session.description ?? '',
          folderIds: observed?.folderIds ?? parent?.folderIds ?? [],
          folderPath: observed?.category?.split(' / ') ?? [],
          uploadedOn: session.uploadedOn,
          modifiedOn: session.modifiedOn ?? null,
          detectedAt: batch.checkedAt,
        });
      }
      if (
        state.unresolved ||
        DISCOVERY_KINDS.some((kind) => sources[kind].status === 'unknown')
      ) {
        course.complete = false;
        course.inventoryComplete = false;
        course.warnings.push(
          'Materialquellen teilweise ungeklärt. Nicht vorhanden wird nur nach vollständiger Prüfung angezeigt.',
        );
      }
      course.warnings.push(...state.warnings);
      // Only the selected source subtrees are inventoried. Do not mark earlier
      // unrelated or temporarily unvisited records as deleted.
      course.inventoryComplete = false;
    }
    return batch;
  }
  const manual = new Map<string, Set<string>>();
  function pageInManualRoot(ids: string[], courseId: string) {
    return ids.some((id) => manual.get(courseId)?.has(id));
  }
  function addManual(course: IliasLink) {
    manual.set(
      course.id,
      new Set(
        (course.materialRoots ?? [])
          .map((root) => root.url.match(/goto\.php\/([a-z]+)\/(\d+)/))
          .filter((v) => v !== null)
          .map((match) => `kit:${match[1]}:${match[2]}`),
      ),
    );
  }
  return { chooseLinks, apply, addManual };
}
