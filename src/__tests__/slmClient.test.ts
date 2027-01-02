import { describe, expect, it, vi } from 'vitest';
import {
  createSlmClient,
  filterDisplayWordChips,
  type SentenceCacheAdapter,
  type WorkerLike,
} from '../workers/slmClient';
import type {
  ScenarioId,
  SentenceCacheRecord,
  SlmPresetId,
  SlmRuntimeBadge,
  SlmWorkerRequest,
  SlmWorkerResponse,
} from '../types/aac';

class MockWorker implements WorkerLike {
  readonly sent: SlmWorkerRequest[] = [];
  terminated = false;
  private messageListeners = new Set<(event: MessageEvent<SlmWorkerResponse>) => void>();
  private errorListeners = new Set<(event: ErrorEvent) => void>();

  postMessage(message: SlmWorkerRequest): void {
    this.sent.push(message);
  }

  addEventListener(type: 'message', listener: (event: MessageEvent<SlmWorkerResponse>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  addEventListener(
    type: 'message' | 'error',
    listener: ((event: MessageEvent<SlmWorkerResponse>) => void) | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(listener as (event: MessageEvent<SlmWorkerResponse>) => void);
    } else {
      this.errorListeners.add(listener as (event: ErrorEvent) => void);
    }
  }

  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent<SlmWorkerResponse>) => void,
  ): void;
  removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  removeEventListener(
    type: 'message' | 'error',
    listener: ((event: MessageEvent<SlmWorkerResponse>) => void) | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.delete(listener as (event: MessageEvent<SlmWorkerResponse>) => void);
    } else {
      this.errorListeners.delete(listener as (event: ErrorEvent) => void);
    }
  }

  terminate(): void {
    this.terminated = true;
  }

  emitMessage(data: SlmWorkerResponse): void {
    const event = { data } as MessageEvent<SlmWorkerResponse>;
    for (const listener of this.messageListeners) {
      listener(event);
    }
  }

  emitError(message: string): void {
    const event = { message } as ErrorEvent;
    for (const listener of this.errorListeners) {
      listener(event);
    }
  }
}

class MockSentenceCache implements SentenceCacheAdapter {
  readonly accepted = new Map<string, string[]>();
  readonly auto = new Map<string, string[]>();
  readonly getAcceptedSpy = vi.fn(async (scenario: ScenarioId, tokens: readonly string[]) => {
    return this.accepted.get(`accepted::${scenario}::${tokens.join('|')}`) ?? [];
  });
  readonly getAutoSpy = vi.fn(
    async (preset: SlmPresetId, scenario: ScenarioId, tokens: readonly string[]) => {
      return this.auto.get(`auto::words::v1::${preset}::${scenario}::${tokens.join('|')}`) ?? [];
    },
  );
  readonly saveAutoSpy = vi.fn(
    async (
      preset: SlmPresetId,
      scenario: ScenarioId,
      tokens: readonly string[],
      candidates: readonly string[],
    ): Promise<SentenceCacheRecord | null> => {
      const cleaned = candidates.slice(0, 8);
      if (cleaned.length === 0) return null;
      const key = `auto::words::v1::${preset}::${scenario}::${tokens.join('|')}`;
      this.auto.set(key, cleaned);
      return {
        key,
        scope: 'auto',
        scenario,
        tokens: [...tokens],
        slmPreset: preset,
        candidates: cleaned,
        updatedAt: Date.now(),
        hitCount: 0,
      };
    },
  );
  readonly recordAcceptedSpy = vi.fn(
    async (
      scenario: ScenarioId,
      tokens: readonly string[],
      sentence: string,
    ): Promise<SentenceCacheRecord> => {
      const key = `accepted::${scenario}::${tokens.join('|')}`;
      const existing = this.accepted.get(key) ?? [];
      const next = [sentence, ...existing.filter((s) => s !== sentence)].slice(0, 3);
      this.accepted.set(key, next);
      return {
        key,
        scope: 'accepted',
        scenario,
        tokens: [...tokens],
        candidates: next,
        updatedAt: Date.now(),
        hitCount: 1,
      };
    },
  );

  getAccepted(scenario: ScenarioId, tokens: readonly string[]): Promise<string[]> {
    return this.getAcceptedSpy(scenario, tokens);
  }

  getAuto(
    slmPreset: SlmPresetId,
    scenario: ScenarioId,
    tokens: readonly string[],
  ): Promise<string[]> {
    return this.getAutoSpy(slmPreset, scenario, tokens);
  }

  saveAuto(
    slmPreset: SlmPresetId,
    scenario: ScenarioId,
    tokens: readonly string[],
    candidates: readonly string[],
  ): Promise<SentenceCacheRecord | null> {
    return this.saveAutoSpy(slmPreset, scenario, tokens, candidates);
  }

  recordAccepted(
    scenario: ScenarioId,
    tokens: readonly string[],
    sentence: string,
  ): Promise<SentenceCacheRecord> {
    return this.recordAcceptedSpy(scenario, tokens, sentence);
  }
}

function makeReadyBadge(
  requestedPreset: SlmPresetId,
  activePreset: SlmPresetId = requestedPreset,
  extra?: Partial<SlmRuntimeBadge>,
): SlmRuntimeBadge {
  return {
    status: 'ready',
    requestedPreset,
    activePreset,
    backend: 'webgpu-q4f16',
    label: `${activePreset} ready`,
    ...extra,
  };
}

function setup(initialPreset: SlmPresetId = 'balanced') {
  const workers: MockWorker[] = [];
  const cache = new MockSentenceCache();
  const speak = vi.fn(() => true);
  const client = createSlmClient(initialPreset, {
    createWorker: () => {
      const w = new MockWorker();
      workers.push(w);
      return w;
    },
    cache,
    speak,
    disposeTimeoutMs: 50,
  });
  return { client, workers, cache, speak };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe('slmClient word-choice cache and display-time filtering', () => {
  it('filters visible Tier 1 excludeWords and selectedTokens without mutating cached 8-chip entry', async () => {
    const { client, workers, cache } = setup('balanced');
    const eightChips = ['醫生', '開燈', '冷氣', '張被', '廁所', '止痛藥', '眼鏡', '電話'];
    cache.auto.set('auto::words::v1::balanced::hospital::唔該', eightChips);

    const lookup = await client.lookupCache('hospital', ['唔該'], 'balanced', ['醫生', '冷氣']);
    expect(lookup).toEqual([
      { text: '開燈', source: 'auto' },
      { text: '張被', source: 'auto' },
      { text: '廁所', source: 'auto' },
      { text: '止痛藥', source: 'auto' },
      { text: '眼鏡', source: 'auto' },
      { text: '電話', source: 'auto' },
    ]);

    // When Tier 1 re-ranks and hides different words, cached chips still remain intact.
    const expanded = await client.expand({
      scenario: 'hospital',
      tokens: ['唔該'],
      excludeWords: ['開燈', '張被'],
    });
    expect(expanded.source).toBe('cache');
    expect(expanded.candidates.map((c) => c.text)).toEqual([
      '醫生',
      '冷氣',
      '廁所',
      '止痛藥',
      '眼鏡',
      '電話',
    ]);
    expect(cache.auto.get('auto::words::v1::balanced::hospital::唔該')).toEqual(eightChips);
    expect(workers).toHaveLength(0);
  });

  it('ignores legacy accepted:: sentence rows during word-chip lookup', async () => {
    const { client, workers, cache } = setup('balanced');
    cache.accepted.set('accepted::hospital::唔該', ['唔該姑娘，我想飲杯水。']);
    cache.auto.set('auto::words::v1::balanced::hospital::唔該', ['醫生', '冷氣']);

    const res = await client.expand({ scenario: 'hospital', tokens: ['唔該'], excludeWords: [] });
    expect(res).toEqual({
      source: 'cache',
      candidates: [
        { text: '醫生', source: 'auto' },
        { text: '冷氣', source: 'auto' },
      ],
    });
    expect(cache.getAcceptedSpy).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it('supports 1-token trigger, forwards excludeWords, stores 8 chips, and displays max 6', async () => {
    const { client, workers, cache } = setup('balanced');

    const pending = client.expand({
      scenario: 'hospital',
      tokens: ['唔該'],
      excludeWords: ['姑娘', '水'],
    });
    await flushMicrotasks();

    expect(workers).toHaveLength(1);
    const req = workers[0].sent[0];
    expect(req.type).toBe('generate');
    if (req.type !== 'generate') throw new Error('expected generate request');
    expect(req.tokens).toEqual(['唔該']);
    expect(req.excludeWords).toEqual(['姑娘', '水']);

    const workerChips = ['醫生', '開燈', '冷氣', '張被', '廁所', '止痛藥', '眼鏡', '電話', '多餘'];
    workers[0].emitMessage({
      type: 'result',
      requestId: req.requestId,
      candidates: workerChips,
      badge: makeReadyBadge('balanced'),
    });

    const first = await pending;
    expect(first.source).toBe('slm');
    expect(first.candidates).toHaveLength(6);
    expect(first.candidates.map((c) => c.text)).toEqual(workerChips.slice(0, 6));
    expect(cache.auto.get('auto::words::v1::balanced::hospital::唔該')).toEqual(
      workerChips.slice(0, 8),
    );
  });

  it('calls worker when all cached chips are excluded by visible Tier 1 words', async () => {
    const { client, workers, cache } = setup('balanced');
    cache.auto.set('auto::words::v1::balanced::hospital::唔該', ['醫生', '冷氣']);

    const pending = client.expand({
      scenario: 'hospital',
      tokens: ['唔該'],
      excludeWords: ['醫生', '冷氣'],
    });
    await flushMicrotasks();

    expect(workers).toHaveLength(1);
    const req = workers[0].sent[0];
    if (req.type !== 'generate') throw new Error('expected generate request');
    expect(req.excludeWords).toEqual(['醫生', '冷氣']);

    workers[0].emitMessage({
      type: 'result',
      requestId: req.requestId,
      candidates: ['張被', '電話'],
      badge: makeReadyBadge('balanced'),
    });
    expect(await pending).toEqual({
      source: 'slm',
      candidates: [
        { text: '張被', source: 'slm' },
        { text: '電話', source: 'slm' },
      ],
    });
  });

  it('filterDisplayWordChips caps, normalizes, and deduplicates cleanly', () => {
    expect(
      filterDisplayWordChips(['饮水', '醫生', '冷氣', '医生', '張被', '廁所', '止痛藥', '眼鏡', '電話'], ['飲水'], ['冷氣']),
    ).toEqual(['醫生', '張被', '廁所', '止痛藥', '眼鏡', '電話']);
  });
});

describe('slmClient preset-switch cache isolation', () => {
  it('isolates auto::words::v1:: cache keys across presets', async () => {
    const { client, workers, cache } = setup('lightweight');
    cache.auto.set('auto::words::v1::lightweight::hospital::痛', ['心口']);

    const loadPromise = client.load();
    const loadReq = workers[0].sent[0];
    if (loadReq.type !== 'load') throw new Error('expected load request');
    workers[0].emitMessage({
      type: 'ready',
      requestId: loadReq.requestId,
      badge: makeReadyBadge('lightweight'),
    });
    await loadPromise;

    const switchPromise = client.switchPreset('quality');
    const switchReq = workers[0].sent.find((m) => m.type === 'load' && m.preset === 'quality');
    if (!switchReq || switchReq.type !== 'load') throw new Error('expected quality load');
    workers[0].emitMessage({
      type: 'ready',
      requestId: switchReq.requestId,
      badge: makeReadyBadge('quality'),
    });
    await switchPromise;

    const missPromise = client.expand({ scenario: 'hospital', tokens: ['痛'], excludeWords: ['頭'] });
    await flushMicrotasks();
    const genReq = workers[0].sent.find((m) => m.type === 'generate');
    if (!genReq || genReq.type !== 'generate') throw new Error('expected generate for quality');
    expect(genReq.preset).toBe('quality');

    workers[0].emitMessage({
      type: 'result',
      requestId: genReq.requestId,
      candidates: ['隻腳', '條腰'],
      badge: makeReadyBadge('quality'),
    });
    const qualityRes = await missPromise;
    expect(qualityRes.source).toBe('slm');
    expect(cache.auto.get('auto::words::v1::quality::hospital::痛')).toEqual(['隻腳', '條腰']);
    expect(cache.auto.get('auto::words::v1::lightweight::hospital::痛')).toEqual(['心口']);
  });

  it('writes auto cache under active fallback preset instead of requested preset', async () => {
    const { client, workers, cache } = setup('quality');

    const pending = client.expand({ scenario: 'hospital', tokens: ['唔該'], excludeWords: [] });
    await flushMicrotasks();
    const req = workers[0].sent[0];
    if (req.type !== 'generate') throw new Error('expected generate');

    workers[0].emitMessage({
      type: 'result',
      requestId: req.requestId,
      candidates: ['醫生', '開燈'],
      badge: makeReadyBadge('quality', 'lightweight', {
        backend: 'wasm-q4',
        isFallback: true,
        fallbackReason: '已降級至輕量模式。',
      }),
    });

    await pending;
    expect(cache.auto.get('auto::words::v1::lightweight::hospital::唔該')).toEqual(['醫生', '開燈']);
    expect(cache.auto.get('auto::words::v1::quality::hospital::唔該')).toBeUndefined();
  });
});

describe('slmClient single-flight cancellation & stale dropping', () => {
  it('aborts request 1 when request 2 arrives and ignores late result from request 1', async () => {
    const { client, workers, cache } = setup('balanced');

    const p1 = client.expand({ scenario: 'hospital', tokens: ['痛'], excludeWords: [] });
    await flushMicrotasks();
    const req1 = workers[0].sent.find((m) => m.type === 'generate');
    if (!req1 || req1.type !== 'generate') throw new Error('expected req1');

    const p2 = client.expand({ scenario: 'hospital', tokens: ['痛', '頭'], excludeWords: [] });
    await flushMicrotasks();

    expect(await p1).toEqual({ candidates: [], source: 'aborted' });
    expect(workers[0].sent).toContainEqual({ type: 'abort', requestId: req1.requestId });

    const req2 = workers[0].sent.find(
      (m): m is Extract<SlmWorkerRequest, { type: 'generate' }> =>
        m.type === 'generate' && m.requestId !== req1.requestId,
    );
    expect(req2).toBeDefined();

    workers[0].emitMessage({
      type: 'result',
      requestId: req1.requestId,
      candidates: ['過期詞'],
      badge: makeReadyBadge('balanced'),
    });
    await flushMicrotasks();
    expect(cache.auto.get('auto::words::v1::balanced::hospital::痛')).toBeUndefined();

    workers[0].emitMessage({
      type: 'result',
      requestId: req2!.requestId,
      candidates: ['止痛藥', '好痛'],
      badge: makeReadyBadge('balanced'),
    });
    expect(await p2).toEqual({
      source: 'slm',
      candidates: [
        { text: '止痛藥', source: 'slm' },
        { text: '好痛', source: 'slm' },
      ],
    });
    expect(cache.auto.get('auto::words::v1::balanced::hospital::痛|頭')).toEqual(['止痛藥', '好痛']);
  });

  it('forwards trimmed systemPrompt overrides to the worker on cache miss', async () => {
    const { client, workers } = setup('balanced');
    const pending = client.expand({
      scenario: 'hospital',
      tokens: ['唔該'],
      excludeWords: ['水'],
      systemPrompt: '  只輸出短詞。  ',
    });
    await flushMicrotasks();

    const genReq = workers[0].sent.find((m) => m.type === 'generate');
    expect(genReq).toBeDefined();
    if (!genReq || genReq.type !== 'generate') throw new Error('expected generate');
    expect(genReq.systemPrompt).toBe('只輸出短詞。');

    workers[0].emitMessage({
      type: 'result',
      requestId: genReq.requestId,
      candidates: ['冷氣'],
      badge: makeReadyBadge('balanced'),
    });
    expect((await pending).source).toBe('slm');
  });

  it('emits badge updates and awaits disposed ack before terminating worker', async () => {
    const { client, workers } = setup('balanced');
    const seenStatuses: SlmRuntimeBadge['status'][] = [];
    const unsubscribe = client.subscribe((b) => seenStatuses.push(b.status));

    const loadPromise = client.load();
    const loadReq = workers[0].sent[0];
    if (loadReq.type !== 'load') throw new Error('expected load');
    workers[0].emitMessage({ type: 'progress', requestId: loadReq.requestId, progress: 0.5 });
    workers[0].emitMessage({
      type: 'ready',
      requestId: loadReq.requestId,
      badge: makeReadyBadge('balanced'),
    });
    await loadPromise;

    const disposePromise = client.dispose();
    const disposeReq = workers[0].sent.find((m) => m.type === 'dispose');
    expect(disposeReq).toBeDefined();
    expect(workers[0].terminated).toBe(false);

    if (!disposeReq) throw new Error('expected dispose');
    workers[0].emitMessage({ type: 'disposed', requestId: disposeReq.requestId });
    await disposePromise;

    expect(workers[0].terminated).toBe(true);
    expect(seenStatuses).toEqual(['loading', 'loading', 'ready', 'idle']);
    unsubscribe();
  });
});
