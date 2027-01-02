/**
 * Tier 2 SLM client orchestrator.
 *
 * Runs the on-device SLM strictly inside a dedicated ES-module Web Worker
 * (`slm.worker.ts`) and checks the preset-scoped IndexedDB word-chip cache
 * before dispatching inference:
 *   1. `auto::words::v1::${activePreset}::${scenario}::${tokens.join('|')}`
 *   2. Filter out currently visible Tier 1 `excludeWords` and `selectedTokens`
 *      at display time (without invalidating cached 8-chip entries)
 *   3. Worker inference on cache miss -> persist up to 8 chips under `auto::words::v1::`
 *
 * Single-flight rule: newer requests immediately interrupt and supersede any
 * in-flight generation, and stale `requestId` responses are dropped.
 */
import {
  getAcceptedSentences,
  getAutoCachedSentences,
  recordAcceptedSentence,
  saveAutoCachedSentences,
} from '../db/aacDb';
import { normalizeToHkTraditional } from '../engine/zhHkGuard';
import { speakZhHk, type SpeakOptions } from '../services/tts';
import {
  SLM_PRESETS,
  type CandidateDisplayItem,
  type ScenarioId,
  type SentenceCacheRecord,
  type SlmPresetId,
  type SlmRuntimeBadge,
  type SlmWorkerRequest,
  type SlmWorkerResponse,
} from '../types/aac';

export const MAX_STORED_WORD_CHIPS = 8;
export const MAX_DISPLAY_WORD_CHIPS = 6;
const DEFAULT_DISPOSE_TIMEOUT_MS = 3000;

export interface SlmGenerateRequest {
  preset?: SlmPresetId;
  scenario: ScenarioId;
  tokens: readonly string[];
  excludeWords?: readonly string[];
  personalEntities?: readonly string[];
  systemPrompt?: string;
}

export interface SlmExpandResult {
  candidates: CandidateDisplayItem[];
  source: 'cache' | 'slm' | 'aborted';
}

export interface WorkerLike {
  postMessage(message: SlmWorkerRequest): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<SlmWorkerResponse>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent<SlmWorkerResponse>) => void,
  ): void;
  removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

export interface SentenceCacheAdapter {
  getAccepted(scenario: ScenarioId, tokens: readonly string[]): Promise<string[]>;
  getAuto(
    slmPreset: SlmPresetId,
    scenario: ScenarioId,
    tokens: readonly string[],
  ): Promise<string[]>;
  saveAuto(
    slmPreset: SlmPresetId,
    scenario: ScenarioId,
    tokens: readonly string[],
    candidates: readonly string[],
  ): Promise<SentenceCacheRecord | null>;
  recordAccepted(
    scenario: ScenarioId,
    tokens: readonly string[],
    sentence: string,
  ): Promise<SentenceCacheRecord>;
}

export type SpeakFn = (text: string, options?: SpeakOptions) => boolean;

export interface SlmClientOptions {
  createWorker?: () => WorkerLike;
  cache?: SentenceCacheAdapter;
  speak?: SpeakFn;
  disposeTimeoutMs?: number;
}

export interface ISlmClient {
  getBadge(): SlmRuntimeBadge;
  subscribe(listener: (badge: SlmRuntimeBadge) => void): () => void;
  /** Switch preset safely (interrupts active generation; reloads only if worker is active). */
  switchPreset(presetId: SlmPresetId): Promise<void>;
  /** Alias of `switchPreset` kept for existing callers. */
  setPreset(preset: SlmPresetId): Promise<void>;
  load(): Promise<void>;
  /** Read-only preset-scoped word-chip cache lookup filtered against `excludeWords` and `tokens`. */
  lookupCache(
    scenario: ScenarioId,
    tokens: readonly string[],
    preset?: SlmPresetId,
    excludeWords?: readonly string[],
  ): Promise<CandidateDisplayItem[]>;
  /** Cache-first single-flight word-chip lookup returning up to 6 display-filtered items and source. */
  expand(request: SlmGenerateRequest): Promise<SlmExpandResult>;
  /** Resolves to up to 6 sanitized, display-filtered zh-HK word chips. */
  generate(request: SlmGenerateRequest): Promise<string[]>;
  /** Speak candidate via offline TTS and promote it into preset-agnostic `accepted::` cache. */
  acceptCandidate(
    scenario: ScenarioId,
    tokens: readonly string[],
    sentence: string,
    ttsOptions?: SpeakOptions,
  ): Promise<SentenceCacheRecord>;
  abort(): void;
  dispose(): Promise<void>;
}

interface PendingLoad {
  requestId: string;
  preset: SlmPresetId;
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason: Error) => void;
}

interface PendingGenerate {
  requestId: string;
  seq: number;
  targetPreset: SlmPresetId;
  scenario: ScenarioId;
  tokens: string[];
  excludeWords: string[];
  resolve: (result: SlmExpandResult) => void;
  reject: (reason: Error) => void;
}

interface PendingDispose {
  requestId: string;
  resolve: () => void;
}

const DEFAULT_CACHE_ADAPTER: SentenceCacheAdapter = {
  getAccepted: getAcceptedSentences,
  getAuto: getAutoCachedSentences,
  saveAuto: saveAutoCachedSentences,
  recordAccepted: recordAcceptedSentence,
};

function defaultCreateWorker(): WorkerLike {
  return new Worker(new URL('./slm.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

function idleBadge(preset: SlmPresetId): SlmRuntimeBadge {
  return {
    status: 'idle',
    requestedPreset: preset,
    activePreset: null,
    backend: 'none',
    label: `${SLM_PRESETS[preset].label}・未載入`,
  };
}

function loadingBadge(preset: SlmPresetId): SlmRuntimeBadge {
  return {
    status: 'loading',
    requestedPreset: preset,
    activePreset: null,
    backend: 'none',
    label: `載入緊 ${SLM_PRESETS[preset].label}…`,
    progress: 0,
  };
}

function errorBadge(preset: SlmPresetId, current: SlmRuntimeBadge): SlmRuntimeBadge {
  return {
    status: 'error',
    requestedPreset: preset,
    activePreset: current.activePreset,
    backend: current.backend,
    label: `${SLM_PRESETS[preset].label}・載入失敗`,
    ...(current.isFallback ? { isFallback: true } : {}),
    ...(current.fallbackReason ? { fallbackReason: current.fallbackReason } : {}),
  };
}

export function filterDisplayWordChips(
  chips: readonly string[],
  selectedTokens: readonly string[],
  excludeWords: readonly string[],
  maxCount: number = MAX_DISPLAY_WORD_CHIPS,
): string[] {
  const blocked = new Set(
    [...selectedTokens, ...excludeWords]
      .map((w) => normalizeToHkTraditional(w.trim()))
      .filter(Boolean),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of chips) {
    const word = normalizeToHkTraditional(raw.trim());
    if (!word || blocked.has(word) || seen.has(word)) continue;
    seen.add(word);
    out.push(word);
    if (out.length >= maxCount) break;
  }
  return out;
}

export function createSlmClient(
  initialPreset: SlmPresetId = 'balanced',
  options: SlmClientOptions = {},
): ISlmClient {
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const cache = options.cache ?? DEFAULT_CACHE_ADAPTER;
  const speak = options.speak ?? speakZhHk;
  const disposeTimeoutMs = options.disposeTimeoutMs ?? DEFAULT_DISPOSE_TIMEOUT_MS;

  let requestedPreset: SlmPresetId = initialPreset;
  let badge: SlmRuntimeBadge = idleBadge(initialPreset);
  const listeners = new Set<(next: SlmRuntimeBadge) => void>();

  let worker: WorkerLike | null = null;
  let reqCounter = 0;
  let latestGenSeq = 0;
  let pendingLoad: PendingLoad | null = null;
  let activeGenerate: PendingGenerate | null = null;
  let pendingDispose: PendingDispose | null = null;

  const nextId = (prefix: 'load' | 'gen' | 'dispose'): string => `${prefix}-${++reqCounter}`;

  const emit = (): void => {
    for (const listener of listeners) {
      listener(badge);
    }
  };

  const setBadge = (next: SlmRuntimeBadge): void => {
    badge = next;
    emit();
  };

  const resolveCachePreset = (explicitPreset?: SlmPresetId): SlmPresetId => {
    if (explicitPreset !== undefined && explicitPreset !== requestedPreset) {
      return explicitPreset;
    }
    if (badge.activePreset !== null && badge.requestedPreset === requestedPreset) {
      return badge.activePreset;
    }
    return explicitPreset ?? requestedPreset;
  };

  const cancelActiveGenerate = (notifyWorker: boolean): void => {
    latestGenSeq += 1;
    const stale = activeGenerate;
    if (!stale) return;
    activeGenerate = null;
    if (notifyWorker && worker) {
      worker.postMessage({ type: 'abort', requestId: stale.requestId });
    }
    stale.resolve({ candidates: [], source: 'aborted' });
  };

  const rejectPendingLoad = (reason: string): void => {
    const stale = pendingLoad;
    if (!stale) return;
    pendingLoad = null;
    stale.reject(new Error(reason));
  };

  const handleWorkerMessage = (event: MessageEvent<SlmWorkerResponse>): void => {
    const msg = event.data;
    switch (msg.type) {
      case 'status': {
        if (msg.requestId.startsWith('gen-') && msg.requestId !== activeGenerate?.requestId) {
          return;
        }
        if (msg.requestId.startsWith('load-') && msg.requestId !== pendingLoad?.requestId) {
          return;
        }
        setBadge(msg.badge);
        break;
      }
      case 'progress': {
        const matchesLoad = pendingLoad?.requestId === msg.requestId;
        const matchesGen = activeGenerate?.requestId === msg.requestId;
        if (!matchesLoad && !matchesGen) return;
        setBadge({
          ...badge,
          status: 'loading',
          progress: msg.progress,
        });
        break;
      }
      case 'ready': {
        if (pendingLoad?.requestId !== msg.requestId) {
          if (msg.requestId.startsWith('load-')) return;
          setBadge(msg.badge);
          return;
        }
        const done = pendingLoad;
        pendingLoad = null;
        setBadge(msg.badge);
        done.resolve();
        break;
      }
      case 'result': {
        if (!activeGenerate || activeGenerate.requestId !== msg.requestId) {
          return;
        }
        if (activeGenerate.seq !== latestGenSeq) {
          const stale = activeGenerate;
          activeGenerate = null;
          stale.resolve({ candidates: [], source: 'aborted' });
          return;
        }
        const done = activeGenerate;
        activeGenerate = null;
        setBadge(msg.badge);

        const storedChips = msg.candidates.slice(0, MAX_STORED_WORD_CHIPS);
        const visibleChips = filterDisplayWordChips(
          storedChips,
          done.tokens,
          done.excludeWords,
          MAX_DISPLAY_WORD_CHIPS,
        );
        const savePreset = msg.badge.activePreset ?? done.targetPreset;

        void (async () => {
          if (storedChips.length > 0 && done.seq === latestGenSeq) {
            await cache
              .saveAuto(savePreset, done.scenario, done.tokens, storedChips)
              .catch(() => undefined);
          }
          if (done.seq !== latestGenSeq) {
            done.resolve({ candidates: [], source: 'aborted' });
            return;
          }
          done.resolve({
            candidates: visibleChips.map((text) => ({ text, source: 'slm' as const })),
            source: 'slm',
          });
        })();
        break;
      }
      case 'aborted': {
        if (activeGenerate?.requestId !== msg.requestId) return;
        const done = activeGenerate;
        activeGenerate = null;
        done.resolve({ candidates: [], source: 'aborted' });
        break;
      }
      case 'disposed': {
        if (pendingDispose?.requestId !== msg.requestId) return;
        const done = pendingDispose;
        pendingDispose = null;
        done.resolve();
        break;
      }
      case 'error': {
        if (pendingLoad?.requestId === msg.requestId) {
          const done = pendingLoad;
          pendingLoad = null;
          setBadge(msg.badge ?? errorBadge(done.preset, badge));
          done.reject(new Error(msg.message));
          return;
        }
        if (activeGenerate?.requestId === msg.requestId) {
          const done = activeGenerate;
          activeGenerate = null;
          setBadge(msg.badge ?? errorBadge(done.targetPreset, badge));
          done.reject(new Error(msg.message));
          return;
        }
        if (msg.requestId.startsWith('gen-') || msg.requestId.startsWith('load-')) {
          return;
        }
        setBadge(msg.badge ?? errorBadge(requestedPreset, badge));
        break;
      }
    }
  };

  const handleWorkerError = (): void => {
    const crashMessage = '本機 AI 工作執行緒發生錯誤。';
    const crashedWorker = worker;
    worker = null;
    if (crashedWorker) {
      crashedWorker.removeEventListener('message', handleWorkerMessage);
      crashedWorker.removeEventListener('error', handleWorkerError);
      crashedWorker.terminate();
    }
    if (pendingDispose) {
      const done = pendingDispose;
      pendingDispose = null;
      done.resolve();
    }
    rejectPendingLoad(crashMessage);
    if (activeGenerate) {
      const done = activeGenerate;
      activeGenerate = null;
      done.reject(new Error(crashMessage));
    }
    setBadge({
      status: 'error',
      requestedPreset,
      activePreset: null,
      backend: 'none',
      label: `${SLM_PRESETS[requestedPreset].label}・執行緒錯誤`,
    });
  };

  const ensureWorker = (): WorkerLike => {
    if (worker) return worker;
    const created = createWorker();
    created.addEventListener('message', handleWorkerMessage);
    created.addEventListener('error', handleWorkerError);
    worker = created;
    return created;
  };

  const sendLoad = (preset: SlmPresetId): Promise<void> => {
    if (pendingLoad && pendingLoad.preset === preset) {
      return pendingLoad.promise;
    }
    if (pendingLoad) {
      rejectPendingLoad('已切換模型預設。');
    }
    const targetWorker = ensureWorker();
    const requestId = nextId('load');

    let resolveLoad!: () => void;
    let rejectLoad!: (reason: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolveLoad = resolve;
      rejectLoad = reject;
    });
    pendingLoad = {
      requestId,
      preset,
      promise,
      resolve: resolveLoad,
      reject: rejectLoad,
    };
    setBadge(loadingBadge(preset));
    targetWorker.postMessage({ type: 'load', requestId, preset });
    return promise;
  };

  const switchPreset = async (presetId: SlmPresetId): Promise<void> => {
    cancelActiveGenerate(true);
    requestedPreset = presetId;

    // Lazy startup: never spawn/download a model before the user or auto-load requests it.
    if (!worker) {
      setBadge(idleBadge(presetId));
      return;
    }

    if (
      badge.requestedPreset === presetId &&
      badge.activePreset !== null &&
      badge.status === 'ready' &&
      !pendingLoad
    ) {
      return;
    }

    await sendLoad(presetId);
  };

  const lookupCache = async (
    scenario: ScenarioId,
    tokens: readonly string[],
    preset?: SlmPresetId,
    excludeWords: readonly string[] = [],
  ): Promise<CandidateDisplayItem[]> => {
    if (tokens.length === 0) return [];
    const auto = await cache.getAuto(resolveCachePreset(preset), scenario, tokens);
    return filterDisplayWordChips(auto, tokens, excludeWords, MAX_DISPLAY_WORD_CHIPS).map(
      (text) => ({ text, source: 'auto' as const }),
    );
  };

  const expand = async (request: SlmGenerateRequest): Promise<SlmExpandResult> => {
    cancelActiveGenerate(true);
    if (request.tokens.length === 0) {
      return { candidates: [], source: 'cache' };
    }

    const mySeq = latestGenSeq;
    const tokensCopy = [...request.tokens];
    const excludeCopy = [...(request.excludeWords ?? [])];
    const targetPreset = request.preset ?? requestedPreset;
    const cachePreset = resolveCachePreset(targetPreset);

    // 1. Preset-scoped word-chip cache, filtered against visible Tier 1 words & selected tokens.
    const auto = await cache.getAuto(cachePreset, request.scenario, tokensCopy);
    if (mySeq !== latestGenSeq) {
      return { candidates: [], source: 'aborted' };
    }
    const visibleCached = filterDisplayWordChips(
      auto,
      tokensCopy,
      excludeCopy,
      MAX_DISPLAY_WORD_CHIPS,
    );
    if (visibleCached.length > 0) {
      return {
        candidates: visibleCached.map((text) => ({ text, source: 'auto' as const })),
        source: 'cache',
      };
    }

    // 2. Cache miss (or all cached chips currently visible in Tier 1) -> dispatch single-flight generation.
    const targetWorker = ensureWorker();
    const requestId = nextId('gen');
    const entities = request.personalEntities ? [...request.personalEntities] : undefined;
    const trimmedPrompt = request.systemPrompt?.trim() || undefined;

    return new Promise<SlmExpandResult>((resolve, reject) => {
      if (mySeq !== latestGenSeq) {
        resolve({ candidates: [], source: 'aborted' });
        return;
      }
      activeGenerate = {
        requestId,
        seq: mySeq,
        targetPreset,
        scenario: request.scenario,
        tokens: tokensCopy,
        excludeWords: excludeCopy,
        resolve,
        reject,
      };
      targetWorker.postMessage({
        type: 'generate',
        requestId,
        preset: targetPreset,
        scenario: request.scenario,
        tokens: tokensCopy,
        excludeWords: excludeCopy,
        ...(entities ? { personalEntities: entities } : {}),
        ...(trimmedPrompt ? { systemPrompt: trimmedPrompt } : {}),
      });
    });
  };

  const dispose = async (): Promise<void> => {
    cancelActiveGenerate(true);
    rejectPendingLoad('本機 AI 模型已卸載。');

    const targetWorker = worker;
    worker = null;
    if (!targetWorker) {
      setBadge(idleBadge(requestedPreset));
      return;
    }

    const requestId = nextId('dispose');
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await new Promise<void>((resolve) => {
        pendingDispose = { requestId, resolve };
        timer = globalThis.setTimeout(() => {
          if (pendingDispose?.requestId === requestId) {
            pendingDispose = null;
            resolve();
          }
        }, disposeTimeoutMs);
        targetWorker.postMessage({ type: 'dispose', requestId });
      });
    } finally {
      if (timer !== null) {
        globalThis.clearTimeout(timer);
      }
      targetWorker.removeEventListener('message', handleWorkerMessage);
      targetWorker.removeEventListener('error', handleWorkerError);
      targetWorker.terminate();
      setBadge(idleBadge(requestedPreset));
    }
  };

  return {
    getBadge: () => badge,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    switchPreset,
    setPreset: switchPreset,
    async load() {
      if (
        worker &&
        badge.requestedPreset === requestedPreset &&
        badge.activePreset !== null &&
        badge.status === 'ready' &&
        !pendingLoad
      ) {
        return;
      }
      await sendLoad(requestedPreset);
    },
    lookupCache,
    expand,
    async generate(request) {
      const result = await expand(request);
      return result.candidates.map((item) => item.text);
    },
    acceptCandidate(scenario, tokens, sentence, ttsOptions) {
      speak(sentence, ttsOptions);
      return cache.recordAccepted(scenario, tokens, sentence);
    },
    abort() {
      cancelActiveGenerate(true);
    },
    dispose,
  };
}
