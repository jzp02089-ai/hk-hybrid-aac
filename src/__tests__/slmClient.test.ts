import { describe, expect, it, vi } from 'vitest';
import {
  createSlmClient,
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
      return this.auto.get(`auto::${preset}::${scenario}::${tokens.join('|')}`) ?? [];
    },
  );
  readonly saveAutoSpy = vi.fn(
    async (
      preset: SlmPresetId,
      scenario: ScenarioId,
      tokens: readonly string[],
      candidates: readonly string[],
    ): Promise<SentenceCacheRecord | null> => {
      const cleaned = candidates.slice(0, 3);
      if (cleaned.length === 0) return null;
      const key = `auto::${preset}::${scenario}::${tokens.join('|')}`;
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

describe('slmClient split cache lookup', () => {
  it('returns accepted:: hits immediately and never calls the worker even when auto:: exists', async () => {
    const { client, workers, cache } = setup('balanced');
    cache.accepted.set('accepted::hospital::唔該|飲水', [
      '唔該姑娘我想飲水。',
      '可唔可以幫我斟杯水？',
      '唔該俾杯暖水我。',
    ]);
    cache.auto.set('auto::balanced::hospital::唔該|飲水', ['舊嘅 AI 建議。']);

    const res = await client.expand({ scenario: 'hospital', tokens: ['唔該', '飲水'] });

    expect(res).toEqual({
      source: 'cache',
      candidates: [
        { text: '唔該姑娘我想飲水。', source: 'accepted' },
        { text: '可唔可以幫我斟杯水？', source: 'accepted' },
        { text: '唔該俾杯暖水我。', source: 'accepted' },
      ],
    });
    expect(cache.getAutoSpy).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
  });

  it('orders accepted:: before deduplicated auto:: and caps at 3 without calling worker', async () => {
    const { client, workers, cache } = setup('balanced');
    cache.accepted.set('accepted::hospital::唔該|水', ['唔該俾杯水我。']);
    cache.auto.set('auto::balanced::hospital::唔該|水', [
      '唔該俾杯水我。',
      '我想飲杯暖水呀。',
      '姑娘唔該幫我斟水。',
      '多餘嘅第四句。',
    ]);

    const res = await client.expand({ scenario: 'hospital', tokens: ['唔該', '水'] });

    expect(res).toEqual({
      source: 'cache',
      candidates: [
        { text: '唔該俾杯水我。', source: 'accepted' },
        { text: '我想飲杯暖水呀。', source: 'auto' },
        { text: '姑娘唔該幫我斟水。', source: 'auto' },
      ],
    });
    expect(workers).toHaveLength(0);
  });

  it('returns auto:: hit when accepted:: is empty without calling worker', async () => {
    const { client, workers, cache } = setup('balanced');
    cache.auto.set('auto::balanced::dining::飲茶|走冰', ['我想要一杯凍奶茶走冰。']);

    const res = await client.expand({ scenario: 'dining', tokens: ['飲茶', '走冰'] });

    expect(res).toEqual({
      source: 'cache',
      candidates: [{ text: '我想要一杯凍奶茶走冰。', source: 'auto' }],
    });
    expect(workers).toHaveLength(0);
  });

  it('calls worker on miss, caches result under auto::, and hits auto:: on repeat', async () => {
    const { client, workers, cache } = setup('balanced');

    const pending = client.expand({ scenario: 'home', tokens: ['我', '想飲水'] });
    await flushMicrotasks();

    expect(workers).toHaveLength(1);
    const req = workers[0].sent[0];
    expect(req.type).toBe('generate');
    if (req.type !== 'generate') throw new Error('expected generate request');

    workers[0].emitMessage({
      type: 'result',
      requestId: req.requestId,
      candidates: ['我想飲杯暖水呀。', '唔該幫我攞杯水。'],
      badge: makeReadyBadge('balanced'),
    });

    const first = await pending;
    expect(first).toEqual({
      source: 'slm',
      candidates: [
        { text: '我想飲杯暖水呀。', source: 'slm' },
        { text: '唔該幫我攞杯水。', source: 'slm' },
      ],
    });
    expect(cache.auto.get('auto::balanced::home::我|想飲水')).toEqual([
      '我想飲杯暖水呀。',
      '唔該幫我攞杯水。',
    ]);

    const second = await client.expand({ scenario: 'home', tokens: ['我', '想飲水'] });
    expect(second).toEqual({
      source: 'cache',
      candidates: [
        { text: '我想飲杯暖水呀。', source: 'auto' },
        { text: '唔該幫我攞杯水。', source: 'auto' },
      ],
    });
    expect(workers[0].sent.filter((m) => m.type === 'generate')).toHaveLength(1);
  });

  it('acceptCandidate speaks immediately via TTS and promotes sentence into accepted::', async () => {
    const { client, cache, speak } = setup('balanced');

    await client.acceptCandidate('hospital', ['我', '好痛'], '我頭好痛呀。', { rate: 0.95 });

    expect(speak).toHaveBeenCalledWith('我頭好痛呀。', { rate: 0.95 });
    expect(cache.accepted.get('accepted::hospital::我|好痛')).toEqual(['我頭好痛呀。']);
  });
});

describe('slmClient preset-switch cache isolation', () => {
  it('updates idle badge without spawning a worker before first load', async () => {
    const { client, workers } = setup('balanced');
    await client.switchPreset('quality');

    expect(workers).toHaveLength(0);
    expect(client.getBadge()).toMatchObject({
      status: 'idle',
      requestedPreset: 'quality',
      activePreset: null,
    });
  });

  it('isolates auto:: cache keys across presets while keeping accepted:: hits', async () => {
    const { client, workers, cache } = setup('lightweight');
    cache.auto.set('auto::lightweight::hospital::我|痛', ['輕量模型舊結果。']);
    cache.accepted.set('accepted::hospital::唔該|水', ['唔該俾水我。']);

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

    // Preset-agnostic accepted:: hit survives preset switch.
    const acceptedHit = await client.expand({ scenario: 'hospital', tokens: ['唔該', '水'] });
    expect(acceptedHit).toEqual({
      source: 'cache',
      candidates: [{ text: '唔該俾水我。', source: 'accepted' }],
    });

    // auto::lightweight:: is NOT reused after switching to quality.
    const missPromise = client.expand({ scenario: 'hospital', tokens: ['我', '痛'] });
    await flushMicrotasks();
    const genReq = workers[0].sent.find((m) => m.type === 'generate');
    if (!genReq || genReq.type !== 'generate') throw new Error('expected generate for quality');
    expect(genReq.preset).toBe('quality');

    workers[0].emitMessage({
      type: 'result',
      requestId: genReq.requestId,
      candidates: ['我而家覺得好痛。'],
      badge: makeReadyBadge('quality'),
    });
    const qualityRes = await missPromise;
    expect(qualityRes.source).toBe('slm');
    expect(cache.auto.get('auto::quality::hospital::我|痛')).toEqual(['我而家覺得好痛。']);
    expect(cache.auto.get('auto::lightweight::hospital::我|痛')).toEqual(['輕量模型舊結果。']);
  });

  it('writes auto cache under active fallback preset instead of requested preset', async () => {
    const { client, workers, cache } = setup('quality');

    const pending = client.expand({ scenario: 'hospital', tokens: ['唔該', '姑娘'] });
    await flushMicrotasks();
    const req = workers[0].sent[0];
    if (req.type !== 'generate') throw new Error('expected generate');

    workers[0].emitMessage({
      type: 'result',
      requestId: req.requestId,
      candidates: ['唔該姑娘幫下我。'],
      badge: makeReadyBadge('quality', 'lightweight', {
        backend: 'wasm-q4',
        isFallback: true,
        fallbackReason: '已降級至輕量模式。',
      }),
    });

    await pending;
    expect(cache.auto.get('auto::lightweight::hospital::唔該|姑娘')).toEqual(['唔該姑娘幫下我。']);
    expect(cache.auto.get('auto::quality::hospital::唔該|姑娘')).toBeUndefined();
  });
});

describe('slmClient single-flight cancellation & stale dropping', () => {
  it('aborts request 1 when request 2 arrives and ignores late result from request 1', async () => {
    const { client, workers, cache } = setup('balanced');

    const p1 = client.expand({ scenario: 'hospital', tokens: ['我', '痛'] });
    await flushMicrotasks();
    const req1 = workers[0].sent.find((m) => m.type === 'generate');
    if (!req1 || req1.type !== 'generate') throw new Error('expected req1');

    const p2 = client.expand({ scenario: 'hospital', tokens: ['我', '痛', '頭'] });
    await flushMicrotasks();

    // First request resolves immediately as aborted and worker receives abort message.
    expect(await p1).toEqual({ candidates: [], source: 'aborted' });
    expect(workers[0].sent).toContainEqual({ type: 'abort', requestId: req1.requestId });

    const req2 = workers[0].sent.find(
      (m): m is Extract<SlmWorkerRequest, { type: 'generate' }> =>
        m.type === 'generate' && m.requestId !== req1.requestId,
    );
    expect(req2).toBeDefined();

    // Late stale response for req1 must be dropped and never cached.
    workers[0].emitMessage({
      type: 'result',
      requestId: req1.requestId,
      candidates: ['過期句子。'],
      badge: makeReadyBadge('balanced'),
    });
    await flushMicrotasks();
    expect(cache.auto.get('auto::balanced::hospital::我|痛')).toBeUndefined();

    // Valid response for req2 resolves and caches normally.
    workers[0].emitMessage({
      type: 'result',
      requestId: req2!.requestId,
      candidates: ['我頭好痛呀。'],
      badge: makeReadyBadge('balanced'),
    });
    expect(await p2).toEqual({
      source: 'slm',
      candidates: [{ text: '我頭好痛呀。', source: 'slm' }],
    });
    expect(cache.auto.get('auto::balanced::hospital::我|痛|頭')).toEqual(['我頭好痛呀。']);
  });

  it('drops a request superseded while awaiting async cache lookup without calling worker', async () => {
    const { client, workers, cache } = setup('balanced');
    let releaseFirstLookup!: () => void;
    let firstCall = true;
    cache.getAcceptedSpy.mockImplementation(async () => {
      if (firstCall) {
        firstCall = false;
        await new Promise<void>((resolve) => {
          releaseFirstLookup = resolve;
        });
      }
      return [];
    });

    const p1 = client.expand({ scenario: 'home', tokens: ['我', '熱'] });
    const p2 = client.expand({ scenario: 'home', tokens: ['我', '凍'] });
    releaseFirstLookup();
    await flushMicrotasks();

    expect(await p1).toEqual({ candidates: [], source: 'aborted' });
    const genMessages = workers[0].sent.filter((m) => m.type === 'generate');
    expect(genMessages).toHaveLength(1);
    if (genMessages[0].type !== 'generate') throw new Error('expected generate');
    expect(genMessages[0].tokens).toEqual(['我', '凍']);

    workers[0].emitMessage({
      type: 'result',
      requestId: genMessages[0].requestId,
      candidates: ['我好凍呀。'],
      badge: makeReadyBadge('balanced'),
    });
    expect(await p2).toEqual({
      source: 'slm',
      candidates: [{ text: '我好凍呀。', source: 'slm' }],
    });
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

  it('forwards trimmed systemPrompt overrides to the worker on cache miss', async () => {
    const { client, workers } = setup('balanced');
    const pending = client.expand({
      scenario: 'hospital',
      tokens: ['唔該', '幫手'],
      systemPrompt: '  請用簡短地道香港廣東話。  ',
    });
    await flushMicrotasks();

    const genReq = workers[0].sent.find((m) => m.type === 'generate');
    expect(genReq).toBeDefined();
    if (!genReq || genReq.type !== 'generate') throw new Error('expected generate');
    expect(genReq.systemPrompt).toBe('請用簡短地道香港廣東話。');

    workers[0].emitMessage({
      type: 'result',
      requestId: genReq.requestId,
      candidates: ['唔該幫手呀。'],
      badge: makeReadyBadge('balanced'),
    });
    expect((await pending).source).toBe('slm');
  });
});
