/**
 * Tier 2 on-device SLM Web Worker (ES Module).
 *
 * All `@huggingface/transformers` imports live exclusively in this worker so
 * Tier 1 next-word prediction on the main thread stays synchronous (< 5 ms).
 */
import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  env,
} from '@huggingface/transformers';
import { sanitizeSlmCandidates } from '../engine/zhHkGuard';
import {
  SCENARIOS,
  SLM_PRESETS,
  type ScenarioId,
  type SlmExecutionBackend,
  type SlmLifecycleStatus,
  type SlmPresetId,
  type SlmRuntimeBadge,
  type SlmWorkerRequest,
  type SlmWorkerResponse,
} from '../types/aac';

declare const __ORT_GZIPPED_WASM_FILES__: readonly string[] | undefined;

const GZIPPED_ORT_WASM_FILES: ReadonlySet<string> = new Set(
  typeof __ORT_GZIPPED_WASM_FILES__ !== 'undefined' ? __ORT_GZIPPED_WASM_FILES__ : [],
);

const ORT_WASM_BASE_PATH =
  typeof self !== 'undefined' &&
  self.location?.origin &&
  self.location.origin !== 'null'
    ? `${self.location.origin}/ort/`
    : '/ort/';

// Immediate offline-safe ORT WASM setup (single-threaded avoids COOP/COEP crashes).
env.allowLocalModels = false;
env.useBrowserCache = true;
if (env.backends.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths = ORT_WASM_BASE_PATH;
  env.backends.onnx.wasm.numThreads = 1;
}

let ortWasmFetchInstalled = false;

function resolveCanonicalOrtWasmName(pathname: string): string | null {
  const ortMatch = /^\/ort\/(ort-wasm[^/]+\.wasm)$/.exec(pathname);
  if (ortMatch?.[1]) {
    return ortMatch[1];
  }

  const assetMatch = /^\/assets\/(ort-wasm[^/]+)\.wasm$/.exec(pathname);
  if (assetMatch?.[1]) {
    const rawBase = assetMatch[1];
    if (GZIPPED_ORT_WASM_FILES.has(`${rawBase}.wasm`)) {
      return `${rawBase}.wasm`;
    }
    const strippedBase = rawBase.replace(/-[A-Za-z0-9_-]{8}$/, '');
    return `${strippedBase}.wasm`;
  }

  return null;
}

function installOrtWasmFetchInterceptor(): void {
  if (ortWasmFetchInstalled || typeof globalThis.fetch !== 'function') {
    return;
  }
  ortWasmFetchInstalled = true;

  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof input === 'object' && input !== null && 'url' in input && typeof input.url === 'string'
            ? input.url
            : null;

    if (!rawUrl || typeof self === 'undefined' || !self.location?.origin) {
      return nativeFetch(input, init);
    }

    let parsed: URL;
    try {
      parsed = self.location.href ? new URL(rawUrl, self.location.href) : new URL(rawUrl);
    } catch {
      return nativeFetch(input, init);
    }

    if (parsed.origin !== self.location.origin) {
      return nativeFetch(input, init);
    }

    const canonicalName = resolveCanonicalOrtWasmName(parsed.pathname);
    if (!canonicalName || !GZIPPED_ORT_WASM_FILES.has(canonicalName)) {
      return nativeFetch(input, init);
    }

    const signal =
      init?.signal ??
      (typeof input === 'object' && input !== null && 'signal' in input
        ? (input as { signal?: AbortSignal }).signal
        : undefined);

    const gzResponse = await nativeFetch(`${ORT_WASM_BASE_PATH}${canonicalName}.bin`, {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });

    if (!gzResponse.ok) {
      return gzResponse;
    }

    if (gzResponse.body && typeof DecompressionStream !== 'undefined') {
      const decompressedBody = (
        gzResponse.body as unknown as { pipeThrough(transform: unknown): BodyInit }
      ).pipeThrough(new DecompressionStream('gzip'));
      const wasmBuffer = await new Response(decompressedBody).arrayBuffer();
      return new Response(wasmBuffer, {
        status: 200,
        statusText: 'OK',
        headers: {
          'Content-Type': 'application/wasm',
          'Content-Length': String(wasmBuffer.byteLength),
        },
      });
    }

    return gzResponse;
  }) as typeof fetch;
}

if (GZIPPED_ORT_WASM_FILES.size > 0) {
  installOrtWasmFetchInterceptor();
}

// ---------------------------------------------------------------------------
// Narrow local types (avoids requiring WebWorker or @webgpu/types libs)
// ---------------------------------------------------------------------------

interface WorkerScopeLike {
  addEventListener(type: 'message', listener: (event: MessageEvent<SlmWorkerRequest>) => void): void;
  postMessage(message: SlmWorkerResponse): void;
}

interface GpuAdapterLike {
  features?: { has(name: string): boolean };
}

interface NavigatorWithGpu {
  gpu?: {
    requestAdapter(): Promise<GpuAdapterLike | null>;
  };
}

interface WebGpuCapabilities {
  hasWebGpu: boolean;
  hasShaderF16: boolean;
}

interface ProgressInfo {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface SliceableTensor {
  dims: number[];
  slice(...args: Array<number | null | [number | null, number | null]>): unknown;
}

interface TokenizerInputs {
  input_ids: SliceableTensor;
  [key: string]: unknown;
}

interface TokenizerLike {
  apply_chat_template(
    conversation: ChatMessage[],
    options: {
      add_generation_prompt: boolean;
      tokenize: false;
      enable_thinking: boolean;
    },
  ): string;
  (text: string): TokenizerInputs;
  batch_decode(sequences: unknown, options?: { skip_special_tokens?: boolean }): string[];
}

type GenerateOutput = SliceableTensor | { sequences: SliceableTensor };

interface CausalLmLike {
  generate(options: Record<string, unknown>): Promise<GenerateOutput>;
  dispose?: () => Promise<void> | void;
}

type QuantDtype = 'q4f16' | 'q4' | 'q8';
type RuntimeDevice = 'webgpu' | 'wasm';
type GenerateRequest = Extract<SlmWorkerRequest, { type: 'generate' }>;

interface LoadAttempt {
  preset: SlmPresetId;
  modelId: string;
  device: RuntimeDevice;
  dtype: QuantDtype;
  backend: SlmExecutionBackend;
  isFallback: boolean;
  fallbackReason?: string;
}

// ---------------------------------------------------------------------------
// Worker state & single-flight coordination
// ---------------------------------------------------------------------------

const workerScope = self as unknown as WorkerScopeLike;
const stoppingCriteria = new InterruptableStoppingCriteria();

let loadedTokenizer: TokenizerLike | null = null;
let loadedModel: CausalLmLike | null = null;
let loadedAttempt: LoadAttempt | null = null;
let currentRequestedPreset: SlmPresetId = 'balanced';
let hasVerifiedFirstInference = false;

let activeGenerationPromise: Promise<void> | null = null;
let activeGenerationRequestId: string | null = null;
let isInterrupted = false;
let latestQueuedGenerate: GenerateRequest | null = null;

let lifecycleQueue: Promise<void> = Promise.resolve();
let pendingLifecycleCount = 0;

function post(message: SlmWorkerResponse): void {
  workerScope.postMessage(message);
}

// ---------------------------------------------------------------------------
// Prompts (2-shot Hong Kong Cantonese)
// ---------------------------------------------------------------------------

const BASE_SYSTEM_PROMPT = [
  '你係香港醫院同日常生活嘅粵語輔助溝通（AAC）句子擴展助手。',
  '請將用戶揀嘅詞彙同場景，改寫成啱啱好 3 句簡短、自然、有禮貌嘅香港廣東話口語句子。',
  '規則：',
  '1. 每行一句，總共只輸出 3 行。',
  '2. 必須使用香港繁體中文同自然廣東話口語（例如：唔該、想、喺、啲、嘅、呀、嗎、晒）。',
  '3. 嚴禁使用任何簡體字。',
  '4. 唔好加編號、項目符號、引號、解釋或者多餘文字。',
].join('\n');

const FEW_SHOT_MESSAGES: readonly ChatMessage[] = [
  { role: 'user', content: '場景：醫院病房｜詞彙：唔該、姑娘、飲水' },
  {
    role: 'assistant',
    content: [
      '唔該姑娘，我口渴想飲杯暖水。',
      '唔該姑娘，可以幫我斟杯水嗎？',
      '姑娘唔該，我想飲少少水呀。',
    ].join('\n'),
  },
  { role: 'user', content: '場景：食飯飲茶｜詞彙：我、想、飲奶茶、走冰' },
  {
    role: 'assistant',
    content: [
      '我想要一杯凍奶茶走冰，唔該。',
      '唔該幫我叫杯奶茶走冰呀。',
      '我想飲杯奶茶，要走冰唔該晒。',
    ].join('\n'),
  },
];

function getScenarioLabel(scenario: ScenarioId): string {
  return SCENARIOS.find((s) => s.id === scenario)?.label ?? '日常溝通';
}

function buildMessages(
  scenario: ScenarioId,
  tokens: readonly string[],
  personalEntities?: readonly string[],
): ChatMessage[] {
  const entities = (personalEntities ?? []).map((e) => e.trim()).filter(Boolean);
  const systemContent =
    entities.length > 0
      ? `${BASE_SYSTEM_PROMPT}\n個人常用名稱（有需要時自然用）：${entities.join('、')}`
      : BASE_SYSTEM_PROMPT;

  return [
    { role: 'system', content: systemContent },
    ...FEW_SHOT_MESSAGES,
    {
      role: 'user',
      content: `場景：${getScenarioLabel(scenario)}｜詞彙：${tokens.join('、')}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// Hardware probing & 3-preset fallback cascade
// ---------------------------------------------------------------------------

async function probeWebGpu(): Promise<WebGpuCapabilities> {
  const nav = navigator as unknown as NavigatorWithGpu;
  if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return { hasWebGpu: false, hasShaderF16: false };
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return { hasWebGpu: false, hasShaderF16: false };
    }
    return {
      hasWebGpu: true,
      hasShaderF16: Boolean(adapter.features?.has('shader-f16')),
    };
  } catch {
    return { hasWebGpu: false, hasShaderF16: false };
  }
}

function makeAttempt(
  preset: SlmPresetId,
  device: RuntimeDevice,
  dtype: QuantDtype,
  backend: SlmExecutionBackend,
  isFallback: boolean,
  fallbackReason?: string,
): LoadAttempt {
  return {
    preset,
    modelId: SLM_PRESETS[preset].modelId,
    device,
    dtype,
    backend,
    isFallback,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

function buildLightweightWasmFallbackAttempts(reason: string): LoadAttempt[] {
  return [
    makeAttempt('lightweight', 'wasm', 'q4', 'wasm-q4', true, reason),
    makeAttempt('lightweight', 'wasm', 'q8', 'wasm-q8', true, reason),
  ];
}

function buildAttemptPlan(preset: SlmPresetId, caps: WebGpuCapabilities): LoadAttempt[] {
  const attempts: LoadAttempt[] = [];

  if (preset === 'balanced') {
    if (caps.hasWebGpu && caps.hasShaderF16) {
      attempts.push(makeAttempt('balanced', 'webgpu', 'q4f16', 'webgpu-q4f16', false));
    }
    if (caps.hasWebGpu) {
      attempts.push(makeAttempt('balanced', 'webgpu', 'q4', 'webgpu-q4', false));
    }
    attempts.push(
      makeAttempt(
        'balanced',
        'wasm',
        'q4',
        'wasm-q4',
        !caps.hasWebGpu,
        caps.hasWebGpu ? undefined : '裝置唔支援 WebGPU，已改用 CPU (WASM)。',
      ),
    );
    attempts.push(
      ...buildLightweightWasmFallbackAttempts(
        '平衡模型未能喺目前裝置載入，已自動降級至輕量模式 (WASM)。',
      ),
    );
    return attempts;
  }

  if (preset === 'lightweight') {
    if (caps.hasWebGpu && caps.hasShaderF16) {
      attempts.push(makeAttempt('lightweight', 'webgpu', 'q4f16', 'webgpu-q4f16', false));
    }
    if (caps.hasWebGpu) {
      attempts.push(makeAttempt('lightweight', 'webgpu', 'q4', 'webgpu-q4', false));
    }
    attempts.push(makeAttempt('lightweight', 'wasm', 'q4', 'wasm-q4', false));
    attempts.push(makeAttempt('lightweight', 'wasm', 'q8', 'wasm-q8', false));
    return attempts;
  }

  // `quality` (Qwen3-1.7B-ONNX): WebGPU q4f16 only. Never attempt 2.15 GB q4 on WASM.
  if (caps.hasWebGpu && caps.hasShaderF16) {
    attempts.push(makeAttempt('quality', 'webgpu', 'q4f16', 'webgpu-q4f16', false));
    attempts.push(
      ...buildLightweightWasmFallbackAttempts(
        '高質模型（1.7B）WebGPU 載入失敗，唔會喺 CPU (WASM) 載入；已自動降級至輕量模式。',
      ),
    );
    return attempts;
  }

  const qualityReason = caps.hasWebGpu
    ? '裝置 WebGPU 唔支援 shader-f16，高質模型（1.7B）唔會喺 CPU (WASM) 載入；已自動降級至輕量模式。'
    : '裝置唔支援 WebGPU，高質模型（1.7B）唔會喺 CPU (WASM) 載入 2.15 GB q4 版本；已自動降級至輕量模式。';
  return buildLightweightWasmFallbackAttempts(qualityReason);
}

// ---------------------------------------------------------------------------
// Badge & error helpers
// ---------------------------------------------------------------------------

const BACKEND_DISPLAY: Record<SlmExecutionBackend, string> = {
  'webgpu-q4f16': 'WebGPU q4f16',
  'webgpu-q4': 'WebGPU q4',
  'wasm-q4': 'WASM q4',
  'wasm-q8': 'WASM q8',
  stub: '未啟用',
  none: '未載入',
};

function buildBadge(
  status: SlmLifecycleStatus,
  requestedPreset: SlmPresetId,
  attempt: LoadAttempt | null,
  options?: { progress?: number; fallbackReason?: string },
): SlmRuntimeBadge {
  const activePreset = attempt?.preset ?? null;
  const backend: SlmExecutionBackend = attempt?.backend ?? 'none';
  const presetLabel = SLM_PRESETS[activePreset ?? requestedPreset].label;
  const backendLabel = BACKEND_DISPLAY[backend];
  const isFallback = Boolean(attempt?.isFallback || options?.fallbackReason);
  const fallbackReason = options?.fallbackReason ?? attempt?.fallbackReason;

  let label: string;
  if (status === 'loading') {
    const pct =
      options?.progress !== undefined ? ` ${Math.round(Math.min(1, Math.max(0, options.progress)) * 100)}%` : '';
    label = isFallback
      ? `已降級：載入緊 ${presetLabel}（${backendLabel}）${pct}`
      : `載入緊 ${presetLabel}（${backendLabel}）${pct}`;
  } else if (status === 'generating') {
    label = isFallback
      ? `已降級：${presetLabel}（${backendLabel}）・生成緊`
      : `${presetLabel}（${backendLabel}）・生成緊`;
  } else if (status === 'ready') {
    label = isFallback
      ? `已降級：${presetLabel}（${backendLabel}）`
      : `${presetLabel}（${backendLabel}）`;
  } else if (status === 'error') {
    label = `${presetLabel}・載入失敗`;
  } else {
    label = `${presetLabel}・未載入`;
  }

  return {
    status,
    requestedPreset,
    activePreset,
    backend,
    label,
    ...(options?.progress !== undefined ? { progress: options.progress } : {}),
    ...(isFallback ? { isFallback: true } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isUnsupportedWasmOpError(error: unknown): boolean {
  const message = getErrorMessage(error);
  return /GatherBlockQuantized|unsupported|not implemented|kernel|operator|\bop\b/i.test(message);
}

function formatFallbackReason(baseReason: string | undefined, error: unknown): string {
  const message = getErrorMessage(error);
  if (/GatherBlockQuantized/i.test(message)) {
    return '瀏覽器 WASM 唔支援 GatherBlockQuantized 運算子，已自動降級至輕量模式。';
  }
  if (isUnsupportedWasmOpError(error)) {
    return '瀏覽器 WASM 唔支援呢個模型嘅部分運算子，已自動降級至輕量模式。';
  }
  return baseReason ?? '目前模型未能喺呢部裝置運行，已自動降級至輕量模式。';
}

// ---------------------------------------------------------------------------
// Safe disposal
// ---------------------------------------------------------------------------

async function interruptAndAwaitGeneration(): Promise<void> {
  const inFlight = activeGenerationPromise;
  if (!inFlight) return;
  isInterrupted = true;
  stoppingCriteria.interrupt();
  try {
    await inFlight;
  } catch {
    /* swallow abort errors while unwinding */
  }
}

async function disposeCurrentModelOnly(): Promise<void> {
  const modelToDispose = loadedModel;
  loadedModel = null;
  loadedTokenizer = null;
  loadedAttempt = null;
  hasVerifiedFirstInference = false;
  if (modelToDispose && typeof modelToDispose.dispose === 'function') {
    try {
      await modelToDispose.dispose();
    } catch {
      /* ignore disposal errors on partially failed instances */
    }
  }
}

async function safeDisposeModel(): Promise<void> {
  await interruptAndAwaitGeneration();
  await disposeCurrentModelOnly();
}

function discardQueuedGenerate(): void {
  if (!latestQueuedGenerate) return;
  const stale = latestQueuedGenerate;
  latestQueuedGenerate = null;
  post({ type: 'aborted', requestId: stale.requestId });
}

// ---------------------------------------------------------------------------
// Model loading
// ---------------------------------------------------------------------------

function createProgressAggregator(requestId: string, requestedPreset: SlmPresetId, attempt: LoadAttempt) {
  const fileProgress = new Map<string, { loaded: number; total: number; ratio: number }>();
  let highestProgress = 0;

  return (info: ProgressInfo): void => {
    const fileKey = info.file ?? '__overall__';
    if (typeof info.loaded === 'number' && typeof info.total === 'number' && info.total > 0) {
      fileProgress.set(fileKey, {
        loaded: info.loaded,
        total: info.total,
        ratio: Math.min(1, Math.max(0, info.loaded / info.total)),
      });
    } else if (typeof info.progress === 'number') {
      fileProgress.set(fileKey, {
        loaded: Math.min(100, Math.max(0, info.progress)),
        total: 100,
        ratio: Math.min(1, Math.max(0, info.progress / 100)),
      });
    } else if (info.status === 'done') {
      const prev = fileProgress.get(fileKey);
      fileProgress.set(fileKey, {
        loaded: prev?.total ?? 1,
        total: prev?.total ?? 1,
        ratio: 1,
      });
    }

    let aggregate = highestProgress;
    if (fileProgress.size > 0) {
      let loadedSum = 0;
      let totalSum = 0;
      let hasByteTotals = false;
      let ratioSum = 0;
      for (const entry of fileProgress.values()) {
        ratioSum += entry.ratio;
        if (entry.total > 0 && entry.total !== 100 && entry.total !== 1) {
          hasByteTotals = true;
          loadedSum += entry.loaded;
          totalSum += entry.total;
        }
      }
      const computed =
        hasByteTotals && totalSum > 0 ? loadedSum / totalSum : ratioSum / fileProgress.size;
      aggregate = Math.min(1, Math.max(highestProgress, computed));
      highestProgress = aggregate;
    }

    post({ type: 'progress', requestId, progress: aggregate, ...(info.file ? { file: info.file } : {}) });
    post({
      type: 'status',
      requestId,
      badge: buildBadge('loading', requestedPreset, attempt, { progress: aggregate }),
    });
  };
}

async function loadFromAttempts(
  requestedPreset: SlmPresetId,
  attempts: readonly LoadAttempt[],
  requestId: string,
): Promise<LoadAttempt> {
  let lastError: unknown = new Error('冇可用嘅模型載入方案。');
  let carriedFallbackReason: string | undefined;

  for (const baseAttempt of attempts) {
    const attempt: LoadAttempt =
      carriedFallbackReason && baseAttempt.isFallback
        ? { ...baseAttempt, fallbackReason: carriedFallbackReason }
        : baseAttempt;

    post({
      type: 'status',
      requestId,
      badge: buildBadge('loading', requestedPreset, attempt, { progress: 0 }),
    });

    const onProgress = createProgressAggregator(requestId, requestedPreset, attempt);
    let candidateModel: CausalLmLike | null = null;

    try {
      const tokenizer = (await AutoTokenizer.from_pretrained(attempt.modelId, {
        progress_callback: onProgress,
      })) as unknown as TokenizerLike;

      candidateModel = (await AutoModelForCausalLM.from_pretrained(attempt.modelId, {
        dtype: attempt.dtype,
        device: attempt.device,
        progress_callback: onProgress,
      })) as unknown as CausalLmLike;

      loadedTokenizer = tokenizer;
      loadedModel = candidateModel;
      loadedAttempt = attempt;
      currentRequestedPreset = requestedPreset;
      hasVerifiedFirstInference = false;
      return attempt;
    } catch (error) {
      lastError = error;
      if (candidateModel && typeof candidateModel.dispose === 'function') {
        try {
          await candidateModel.dispose();
        } catch {
          /* ignore cleanup failure */
        }
      }
      if (isUnsupportedWasmOpError(error) || attempt.device === 'wasm' || attempt.preset !== requestedPreset) {
        carriedFallbackReason = formatFallbackReason(baseAttempt.fallbackReason, error);
      } else if (requestedPreset === 'quality') {
        carriedFallbackReason =
          '高質模型（1.7B）WebGPU 載入失敗，唔會喺 CPU (WASM) 載入；已自動降級至輕量模式。';
      }
    }
  }

  throw lastError;
}

async function ensurePresetLoaded(preset: SlmPresetId, requestId: string): Promise<LoadAttempt> {
  if (loadedModel && loadedTokenizer && loadedAttempt && currentRequestedPreset === preset) {
    return loadedAttempt;
  }
  await disposeCurrentModelOnly();
  currentRequestedPreset = preset;
  const caps = await probeWebGpu();
  const plan = buildAttemptPlan(preset, caps);
  return loadFromAttempts(preset, plan, requestId);
}

// ---------------------------------------------------------------------------
// Inference & WASM op safety net on first generate()
// ---------------------------------------------------------------------------

async function runGenerateOnce(
  request: GenerateRequest,
  tokenizer: TokenizerLike,
  model: CausalLmLike,
): Promise<string[]> {
  const messages = buildMessages(request.scenario, request.tokens, request.personalEntities);
  const prompt = tokenizer.apply_chat_template(messages, {
    add_generation_prompt: true,
    tokenize: false,
    enable_thinking: false,
  });
  const inputs = tokenizer(prompt);
  const dims = inputs.input_ids.dims;
  const inputLength = dims.length > 0 ? dims[dims.length - 1] : 0;

  stoppingCriteria.reset();
  const rawOutput = await model.generate({
    ...inputs,
    max_new_tokens: 96,
    do_sample: true,
    temperature: 0.7,
    top_p: 0.8,
    repetition_penalty: 1.1,
    stopping_criteria: [stoppingCriteria],
  });

  if (isInterrupted) {
    return [];
  }

  const sequences = 'sequences' in rawOutput ? rawOutput.sequences : rawOutput;
  const newTokenIds = sequences.slice(null, [inputLength, null]);
  const decoded = tokenizer.batch_decode(newTokenIds, { skip_special_tokens: true });
  const rawText = Array.isArray(decoded) ? (decoded[0] ?? '') : '';
  return sanitizeSlmCandidates(rawText, 3);
}

function getPostGenerateFallbackAttempts(failedAttempt: LoadAttempt, error: unknown): LoadAttempt[] {
  const reason = formatFallbackReason(undefined, error);
  if (failedAttempt.preset === 'lightweight' && failedAttempt.backend === 'wasm-q4') {
    return [makeAttempt('lightweight', 'wasm', 'q8', 'wasm-q8', true, reason)];
  }
  if (failedAttempt.preset === 'lightweight' && failedAttempt.backend === 'wasm-q8') {
    return [];
  }
  return buildLightweightWasmFallbackAttempts(reason);
}

async function executeGeneration(request: GenerateRequest): Promise<void> {
  isInterrupted = false;
  activeGenerationRequestId = request.requestId;

  try {
    let attempt = await ensurePresetLoaded(request.preset, request.requestId);
    if (isInterrupted) {
      post({ type: 'aborted', requestId: request.requestId });
      return;
    }

    if (!loadedTokenizer || !loadedModel) {
      throw new Error('模型尚未準備好。');
    }

    post({
      type: 'status',
      requestId: request.requestId,
      badge: buildBadge('generating', request.preset, attempt),
    });

    let candidates: string[];
    try {
      candidates = await runGenerateOnce(request, loadedTokenizer, loadedModel);
      if (isInterrupted) {
        post({ type: 'aborted', requestId: request.requestId });
        return;
      }
      hasVerifiedFirstInference = true;
    } catch (firstError) {
      if (isInterrupted) {
        post({ type: 'aborted', requestId: request.requestId });
        return;
      }
      const fallbackAttempts = !hasVerifiedFirstInference
        ? getPostGenerateFallbackAttempts(attempt, firstError)
        : [];
      if (fallbackAttempts.length === 0) {
        throw firstError;
      }

      // Safe disposal inside activeGenerationPromise: do not await self.
      await disposeCurrentModelOnly();
      attempt = await loadFromAttempts(request.preset, fallbackAttempts, request.requestId);
      if (isInterrupted) {
        post({ type: 'aborted', requestId: request.requestId });
        return;
      }
      if (!loadedTokenizer || !loadedModel) {
        throw firstError;
      }

      post({
        type: 'status',
        requestId: request.requestId,
        badge: buildBadge('generating', request.preset, attempt),
      });

      candidates = await runGenerateOnce(request, loadedTokenizer, loadedModel);
      if (isInterrupted) {
        post({ type: 'aborted', requestId: request.requestId });
        return;
      }
      hasVerifiedFirstInference = true;
    }

    post({
      type: 'result',
      requestId: request.requestId,
      candidates,
      badge: buildBadge('ready', request.preset, attempt),
    });
  } catch (error) {
    if (isInterrupted) {
      post({ type: 'aborted', requestId: request.requestId });
      return;
    }
    post({
      type: 'error',
      requestId: request.requestId,
      message: getErrorMessage(error),
      badge: buildBadge('error', request.preset, loadedAttempt),
    });
  }
}

function startGeneration(request: GenerateRequest): void {
  const runPromise = executeGeneration(request).finally(() => {
    if (activeGenerationPromise === runPromise) {
      activeGenerationPromise = null;
      activeGenerationRequestId = null;
    }
    if (latestQueuedGenerate && pendingLifecycleCount === 0) {
      const next = latestQueuedGenerate;
      latestQueuedGenerate = null;
      startGeneration(next);
    }
  });
  activeGenerationPromise = runPromise;
}

// ---------------------------------------------------------------------------
// Lifecycle queue (load / dispose)
// ---------------------------------------------------------------------------

function enqueueLifecycle(task: () => Promise<void>): void {
  pendingLifecycleCount += 1;
  discardQueuedGenerate();
  lifecycleQueue = lifecycleQueue
    .then(task)
    .catch(() => undefined)
    .finally(() => {
      pendingLifecycleCount -= 1;
    });
}

function handleLoad(request: Extract<SlmWorkerRequest, { type: 'load' }>): void {
  enqueueLifecycle(async () => {
    await safeDisposeModel();
    try {
      const attempt = await ensurePresetLoaded(request.preset, request.requestId);
      post({
        type: 'ready',
        requestId: request.requestId,
        badge: buildBadge('ready', request.preset, attempt),
      });
    } catch (error) {
      post({
        type: 'error',
        requestId: request.requestId,
        message: getErrorMessage(error),
        badge: buildBadge('error', request.preset, null),
      });
    }
  });
}

function handleDispose(request: Extract<SlmWorkerRequest, { type: 'dispose' }>): void {
  enqueueLifecycle(async () => {
    await safeDisposeModel();
    post({ type: 'disposed', requestId: request.requestId });
  });
}

function handleGenerate(request: GenerateRequest): void {
  if (activeGenerationPromise !== null) {
    if (latestQueuedGenerate) {
      post({ type: 'aborted', requestId: latestQueuedGenerate.requestId });
    }
    latestQueuedGenerate = request;
    isInterrupted = true;
    stoppingCriteria.interrupt();
    return;
  }

  if (pendingLifecycleCount > 0) {
    if (latestQueuedGenerate) {
      post({ type: 'aborted', requestId: latestQueuedGenerate.requestId });
    }
    latestQueuedGenerate = request;
    void lifecycleQueue.then(() => {
      if (activeGenerationPromise === null && pendingLifecycleCount === 0 && latestQueuedGenerate) {
        const next = latestQueuedGenerate;
        latestQueuedGenerate = null;
        startGeneration(next);
      }
    });
    return;
  }

  startGeneration(request);
}

function handleAbort(request: Extract<SlmWorkerRequest, { type: 'abort' }>): void {
  if (latestQueuedGenerate?.requestId === request.requestId) {
    latestQueuedGenerate = null;
    post({ type: 'aborted', requestId: request.requestId });
    return;
  }
  if (activeGenerationRequestId === request.requestId) {
    isInterrupted = true;
    stoppingCriteria.interrupt();
    return;
  }
  post({ type: 'aborted', requestId: request.requestId });
}

workerScope.addEventListener('message', (event: MessageEvent<SlmWorkerRequest>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'load':
      handleLoad(msg);
      break;
    case 'generate':
      handleGenerate(msg);
      break;
    case 'abort':
      handleAbort(msg);
      break;
    case 'dispose':
      handleDispose(msg);
      break;
  }
});
