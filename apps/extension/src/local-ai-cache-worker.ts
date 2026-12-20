import { hasModelInCache, ModelType, prebuiltAppConfig } from '@mlc-ai/web-llm';

// The SDK verifies the manifest AND every weight shard. This only reads the
// extension's own cache: no model download, WebGPU adapter or engine is started.
let checking = false;
self.onmessage = () => {
  if (checking) return;
  checking = true;
  void Promise.all(
    prebuiltAppConfig.model_list
      .filter((model) => (model.model_type ?? ModelType.LLM) === ModelType.LLM)
      .map(async (model) =>
        (await hasModelInCache(model.model_id)) ? model.model_id : null,
      ),
  )
    .then((ids) =>
      self.postMessage({ cachedModelIds: ids.filter((id) => id !== null) }),
    )
    .catch(() =>
      self.postMessage({
        cachedModelIds: [],
        error: 'Modelldownloads konnten nicht geprüft werden.',
      }),
    )
    .finally(() => {
      checking = false;
    });
};
