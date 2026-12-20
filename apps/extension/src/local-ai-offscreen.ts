import {
  CreateWebWorkerMLCEngine,
  prebuiltAppConfig,
  ModelType,
  hasModelInCache,
  type WebWorkerMLCEngine,
} from '@mlc-ai/web-llm';
import {
  LOCAL_CLASSIFICATION_PROMPT,
  localModelPrompt,
  parseLocalModelOutput,
  localMaterialKinds,
} from '../../../packages/domain/src/local-classification';
import {
  SOURCE_DISCOVERY_PROMPT,
  discoveryModelInput,
  parseSourcePlan,
  sourceResponseFormat,
  type SourcePlan,
} from '../../../packages/domain/src/material-discovery';
import {
  inferenceRequestSchema,
  probeRequestSchema,
  runtimeRequestSchema,
  type LocalAIRuntime,
  sourceDiscoveryRequestSchema,
} from './local-ai-protocol';

let engine: WebWorkerMLCEngine | null = null;
let loadedModel: string | null = null;
let busy = false;
let worker: Worker | null = null;
let runtime: LocalAIRuntime = { modelId: null, phase: 'idle', progress: null };

async function probe() {
  if (!navigator.gpu)
    throw new Error(
      'WebGPU ist in diesem Browser nicht verfügbar. Synchronisation funktioniert weiterhin.',
    );
  const adapter = await navigator.gpu.requestAdapter();
  if (
    !adapter ||
    adapter.info?.isFallbackAdapter ||
    (adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter
  )
    throw new Error(
      'Kein WebGPU-Grafikadapter verfügbar. In Brave brave://gpu prüfen.',
    );
  const device = await adapter.requestDevice();
  device.destroy();
  return adapter;
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.tab ||
    (sender.url && sender.url !== chrome.runtime.getURL('background.js'))
  )
    return false;
  const snapshot = runtimeRequestSchema.safeParse(raw);
  if (snapshot.success) {
    respond({ nonce: snapshot.data.nonce, ...runtime });
    return false;
  }
  const test = probeRequestSchema.safeParse(raw);
  if (test.success) {
    void probe()
      .then(() => respond({ nonce: test.data.nonce, ok: true }))
      .catch(() =>
        respond({
          nonce: test.data.nonce,
          ok: false,
          error:
            'WebGPU ist nicht verfügbar. In Brave brave://gpu und die Grafikbeschleunigung prüfen.',
        }),
      );
    return true;
  }
  const request = inferenceRequestSchema.safeParse(raw);
  const discovery = sourceDiscoveryRequestSchema.safeParse(raw);
  if (!request.success && !discovery.success) return false;
  const { nonce, modelId } = discovery.success ? discovery.data : request.data!;
  const items = request.success ? request.data.items : [];
  if (busy) {
    respond({ nonce, ok: false, error: 'Lokale Zuordnung läuft bereits.' });
    return false;
  }
  busy = true;
  let lastProgress = 0;
  runtime = { modelId, phase: 'loading', progress: null };
  const report = (
    phase: Exclude<LocalAIRuntime['phase'], 'idle'>,
    progress: number,
  ) => {
    const changedPhase = runtime.phase !== phase;
    runtime = { modelId, phase, progress };
    if (!changedPhase && Date.now() - lastProgress < 500 && progress < 1)
      return;
    lastProgress = Date.now();
    void chrome.runtime
      .sendMessage({
        kind: 'back-on-track/local-ai-progress',
        nonce,
        phase,
        progress,
      })
      .catch(() => {});
  };
  const heartbeat = setInterval(
    () =>
      report(
        runtime.phase as Exclude<LocalAIRuntime['phase'], 'idle'>,
        runtime.progress ?? 0,
      ),
    15000,
  );
  void (async () => {
    const adapter = await probe();
    const record = prebuiltAppConfig.model_list.find(
      (model) =>
        model.model_id === modelId &&
        (model.model_type ?? ModelType.LLM) === ModelType.LLM,
    );
    if (!record)
      throw new Error('Bitte ein Textmodell aus der Modellliste wählen.');
    if (
      record.required_features?.some(
        (feature) => !adapter.features.has(feature as GPUFeatureName),
      )
    )
      throw new Error(
        'Das ausgewählte Modell benötigt Grafikfunktionen, die dieses Gerät nicht anbietet.',
      );
    if (!engine || loadedModel !== modelId) {
      const cached = await hasModelInCache(modelId);
      report(cached ? 'loading' : 'downloading', 0);
      worker?.terminate();
      worker = new Worker(chrome.runtime.getURL('local-ai-worker.js'));
      engine = await CreateWebWorkerMLCEngine(worker, modelId, {
        appConfig: {
          ...prebuiltAppConfig,
          model_list: [
            {
              ...record,
              overrides: {
                ...record.overrides,
                context_window_size: Math.min(
                  record.overrides?.context_window_size ?? 4096,
                  4096,
                ),
              },
            },
          ],
        },
        logLevel: 'ERROR',
        initProgressCallback: (status) => {
          // WebLLM reports download, cache load and GPU compilation separately.
          // Do not display its raw diagnostic text (which may contain URLs).
          const downloading =
            !cached &&
            /^(Fetching param cache|Start to fetch params)/.test(status.text);
          report(
            downloading ? 'downloading' : 'loading',
            Math.min(1, Math.max(0, status.progress)),
          );
        },
      });
      loadedModel = modelId;
    }
    report(discovery.success ? 'discovering' : 'classifying', 1);
    await engine.resetChat();
    const result = await engine.chat.completions.create({
      messages: [
        {
          role: 'system',
          content: discovery.success
            ? SOURCE_DISCOVERY_PROMPT
            : LOCAL_CLASSIFICATION_PROMPT,
        },
        {
          role: 'user',
          content: discovery.success
            ? JSON.stringify(discoveryModelInput(discovery.data.page))
            : localModelPrompt(items),
        },
      ],
      temperature: 0,
      max_tokens: discovery.success ? 900 : 512,
      extra_body: { enable_thinking: false },
      response_format: {
        type: 'json_object',
        schema: JSON.stringify(
          discovery.success
            ? sourceResponseFormat
            : {
                type: 'object',
                properties: {
                  items: {
                    type: 'array',
                    minItems: items.length,
                    maxItems: items.length,
                    items: {
                      type: 'object',
                      properties: {
                        key: {
                          type: 'string',
                          enum: items.map((_, index) => 'item-' + index),
                        },
                        kind: { type: 'string', enum: localMaterialKinds },
                      },
                      required: ['key', 'kind'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['items'],
                additionalProperties: false,
              },
        ),
      },
    });
    if (discovery.success)
      return {
        plan: parseSourcePlan(
          result.choices[0]?.message.content ?? '',
          discovery.data.page,
        ),
      };
    const parsed = parseLocalModelOutput(
      result.choices[0]?.message.content ?? '',
      items.map((_, index) => 'item-' + index),
    );
    return {
      kinds: items.map(
        (_, index) => parsed.find((item) => item.key === 'item-' + index)!.kind,
      ),
    };
  })()
    .then(
      (result: {
        plan?: SourcePlan;
        kinds?: (typeof localMaterialKinds)[number][];
      }) => {
        report('ready', 1);
        respond({ nonce, ok: true, ...result });
      },
    )
    .catch(() => {
      // Errors can contain model prompts or downloaded file URLs. Keep diagnostics generic.
      worker?.terminate();
      worker = null;
      engine = null;
      loadedModel = null;
      runtime = { modelId: null, phase: 'idle', progress: null };
      respond({
        nonce,
        ok: false,
        error:
          'Lokale Zuordnung nicht verfügbar: Modell, Download oder WebGPU prüfen. Die Synchronisation bleibt gespeichert; ein neuer Versuch folgt automatisch.',
      });
    })
    .finally(() => {
      clearInterval(heartbeat);
      busy = false;
    });
  return true;
});
