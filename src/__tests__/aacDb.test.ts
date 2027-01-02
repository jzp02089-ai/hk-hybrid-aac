import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearSentenceCache,
  closeAacDb,
  exportVocabularyJson,
  getAcceptedSentences,
  getAllTransitions,
  getAutoCachedSentences,
  getSettings,
  importVocabularyJson,
  incrementTransitionWeight,
  initAacDb,
  lookupSentenceCandidates,
  makeAcceptedCacheKey,
  makeAutoCacheKey,
  openAacDb,
  recordAcceptedSentence,
  saveAutoCachedSentences,
  saveSettings,
} from '../db/aacDb';
import { makeTransitionId } from '../data/seedVocabulary';
import { START_TOKEN, type VocabularyExportV1 } from '../types/aac';

let counter = 0;

beforeEach(async () => {
  await closeAacDb();
  await initAacDb(`aac-test-${Date.now()}-${counter++}`);
});

afterEach(async () => {
  await closeAacDb();
});

function vocabJson(overrides: Partial<VocabularyExportV1> & Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    locale: 'zh-HK',
    exportedAt: new Date().toISOString(),
    transitions: [
      {
        scenario: 'home',
        prevWord: '我',
        nextWord: '想睇戲',
        weight: 7,
        lastUsed: 1_700_000_000_000,
      },
    ],
    personalEntities: [{ id: 'p1', label: '阿嫲', category: '家人' }],
    ...overrides,
  });
}

describe('seeding & settings', () => {
  it('seeds all three scenarios starting from 我/唔該/想/好/請問', async () => {
    const all = await getAllTransitions();
    expect(all.length).toBeGreaterThan(100);
    for (const scenario of ['hospital', 'home', 'dining'] as const) {
      const starts = all.filter((t) => t.scenario === scenario && t.prevWord === START_TOKEN).map((t) => t.nextWord);
      for (const w of ['我', '唔該', '想', '好', '請問']) expect(starts).toContain(w);
    }
  });

  it('does not re-seed when transitions already exist', async () => {
    const before = (await getAllTransitions()).length;
    await incrementTransitionWeight('home', '我', '想');
    const snapshot = await initAacDb();
    expect(snapshot.transitions.length).toBe(before);
  });

  it('defaults to slmPreset "balanced" with autoLoadSlm enabled and persists setting patches', async () => {
    expect(await getSettings()).toMatchObject({ slmPreset: 'balanced', autoLoadSlm: true });
    await saveSettings({ slmPreset: 'quality', tier2Enabled: false });
    const s = await getSettings();
    expect(s).toMatchObject({ slmPreset: 'quality', tier2Enabled: false, caregiverPin: '1234' });
  });
});

describe('transition persistence', () => {
  it('increments an existing edge and survives a reopen (simulated refresh)', async () => {
    const id = makeTransitionId('hospital', START_TOKEN, '我');
    const before = (await getAllTransitions()).find((t) => t.id === id)!;
    const updated = await incrementTransitionWeight('hospital', START_TOKEN, '我', before.lastUsed + 1000);
    expect(updated.weight).toBe(before.weight + 1);
    expect(updated.lastUsed).toBe(before.lastUsed + 1000);

    const db = await openAacDb();
    const name = db.name;
    await closeAacDb();
    await initAacDb(name);
    const reloaded = (await getAllTransitions()).find((t) => t.id === id)!;
    expect(reloaded.weight).toBe(before.weight + 1);
  });

  it('creates new edges with weight 1', async () => {
    const rec = await incrementTransitionWeight('dining', '我', '想食燒鵝', 123);
    expect(rec).toMatchObject({ id: 'dining::我::想食燒鵝', weight: 1, lastUsed: 123 });
  });
});

describe('sentenceCache split keys', () => {
  it('builds the documented key formats', () => {
    expect(makeAcceptedCacheKey('home', ['我', '想'])).toBe('accepted::home::我|想');
    expect(makeAutoCacheKey('quality', 'home', ['我', '想'])).toBe('auto::words::v1::quality::home::我|想');
  });

  it('stores accepted and auto rows under different namespaces', async () => {
    await recordAcceptedSentence('home', ['我', '想'], '我想飲水');
    await saveAutoCachedSentences('balanced', 'home', ['我', '想'], ['開燈', '冷氣']);
    const db = await openAacDb();
    const keys = (await db.getAllKeys('sentenceCache')).map(String).sort();
    expect(keys).toEqual(['accepted::home::我|想', 'auto::words::v1::balanced::home::我|想']);
  });

  it('stores up to 8 auto-cached word chips per entry', async () => {
    const tenChips = ['醫生', '開燈', '冷氣', '張被', '廁所', '止痛藥', '眼鏡', '電話', '飲品', '枕頭'];
    const saved = await saveAutoCachedSentences('balanced', 'hospital', ['唔該'], tenChips);
    expect(saved?.candidates).toHaveLength(8);
    expect(await getAutoCachedSentences('balanced', 'hospital', ['唔該'])).toEqual(tenChips.slice(0, 8));
  });

  it('ignores legacy auto:: and auto::v2:: rows while keeping accepted:: user-confirmed entries intact', async () => {
    const tokens = ['唔該', '飲水'];
    const db = await openAacDb();
    await db.put('sentenceCache', {
      key: 'auto::balanced::hospital::唔該|飲水',
      scope: 'auto',
      scenario: 'hospital',
      tokens,
      slmPreset: 'balanced',
      candidates: ['舊版暖水建議。'],
      updatedAt: Date.now(),
      hitCount: 0,
    });
    await db.put('sentenceCache', {
      key: 'auto::v2::balanced::hospital::唔該|飲水',
      scope: 'auto',
      scenario: 'hospital',
      tokens,
      slmPreset: 'balanced',
      candidates: ['舊版句子建議。'],
      updatedAt: Date.now(),
      hitCount: 0,
    });
    await recordAcceptedSentence('hospital', tokens, '唔該姑娘，我想飲杯水。');

    expect(await getAutoCachedSentences('balanced', 'hospital', tokens)).toEqual([]);
    expect(await lookupSentenceCandidates('balanced', 'hospital', tokens)).toEqual([
      { text: '唔該姑娘，我想飲杯水。', source: 'accepted' },
    ]);
  });

  it('filters auto-cached entries against excludeWords at display time when provided', async () => {
    await saveAutoCachedSentences('balanced', 'hospital', ['唔該'], ['醫生', '開燈', '冷氣', '張被']);
    expect(await lookupSentenceCandidates('balanced', 'hospital', ['唔該'], ['醫生', '冷氣'])).toEqual([
      { text: '開燈', source: 'auto' },
      { text: '張被', source: 'auto' },
    ]);
  });

  it('never serves another preset\'s auto cache, but always serves accepted sentences', async () => {
    const tokens = ['我', '好', '痛'];
    await saveAutoCachedSentences('lightweight', 'hospital', tokens, ['心口']);
    await recordAcceptedSentence('hospital', tokens, '我頭好痛');

    expect(await getAutoCachedSentences('quality', 'hospital', tokens)).toEqual([]);
    const upgraded = await lookupSentenceCandidates('quality', 'hospital', tokens);
    expect(upgraded).toEqual([{ text: '我頭好痛', source: 'accepted' }]);

    const same = await lookupSentenceCandidates('lightweight', 'hospital', tokens);
    expect(same).toEqual([
      { text: '我頭好痛', source: 'accepted' },
      { text: '心口', source: 'auto' },
    ]);
  });

  it('keeps accepted sentences scenario-specific, de-duplicated and capped at 3', async () => {
    const tokens = ['想'];
    for (const s of ['甲甲', '乙乙', '丙丙', '丁丁', '甲甲']) await recordAcceptedSentence('home', tokens, s);
    expect(await getAcceptedSentences('home', tokens)).toEqual(['甲甲', '丁丁', '丙丙']);
    expect(await getAcceptedSentences('dining', tokens)).toEqual([]);
  });

  it('does not cache empty auto results', async () => {
    expect(await saveAutoCachedSentences('balanced', 'home', ['我'], [])).toBeNull();
  });

  it('clearSentenceCache("auto") keeps accepted rows; "all" clears everything', async () => {
    await recordAcceptedSentence('home', ['我'], '我想休息');
    await saveAutoCachedSentences('balanced', 'home', ['我'], ['開燈']);
    await saveAutoCachedSentences('quality', 'home', ['我'], ['冷氣']);

    await clearSentenceCache('auto');
    const db = await openAacDb();
    expect((await db.getAllKeys('sentenceCache')).map(String)).toEqual(['accepted::home::我']);

    await clearSentenceCache('all');
    expect(await db.count('sentenceCache')).toBe(0);
  });
});

describe('vocabulary export / import', () => {
  it('exports a versioned zh-HK schema', async () => {
    const parsed = JSON.parse(await exportVocabularyJson()) as VocabularyExportV1;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.locale).toBe('zh-HK');
    expect(parsed.transitions.length).toBeGreaterThan(100);
    expect(Array.isArray(parsed.personalEntities)).toBe(true);
  });

  it('round-trips through replace import', async () => {
    const exported = await exportVocabularyJson();
    const before = await getAllTransitions();
    await incrementTransitionWeight('home', '我', '想', 5);
    const result = await importVocabularyJson(exported, 'replace');
    expect(result).toMatchObject({ ok: true, mode: 'replace', imported: before.length });
    expect((await getAllTransitions()).length).toBe(before.length);
  });

  it('merge keeps existing records and adds new ones directly in IndexedDB', async () => {
    const before = (await getAllTransitions()).length;
    const result = await importVocabularyJson(vocabJson(), 'merge');
    expect(result.ok).toBe(true);
    const after = await getAllTransitions();
    expect(after.length).toBe(before + 1);
    expect(after.find((t) => t.id === 'home::我::想睇戲')).toMatchObject({ weight: 7 });
    expect((await getSettings()).personalEntities).toEqual([{ id: 'p1', label: '阿嫲', category: '家人' }]);
  });

  it('merge keeps the higher weight and latest lastUsed for an existing edge', async () => {
    const id = makeTransitionId('home', '我', '想');
    const existing = (await getAllTransitions()).find((t) => t.id === id)!;
    const json = vocabJson({
      transitions: [
        { scenario: 'home', prevWord: '我', nextWord: '想', weight: 99, lastUsed: existing.lastUsed - 5000 },
      ] as never,
    });
    await importVocabularyJson(json, 'merge');
    const merged = (await getAllTransitions()).find((t) => t.id === id)!;
    expect(merged.weight).toBe(99);
    expect(merged.lastUsed).toBe(existing.lastUsed);
  });

  it('replace wipes old transitions and personal entities', async () => {
    await importVocabularyJson(vocabJson(), 'merge');
    const result = await importVocabularyJson(vocabJson({ personalEntities: [] }), 'replace');
    expect(result.ok).toBe(true);
    const all = await getAllTransitions();
    expect(all).toHaveLength(1);
    expect(all[0].nextWord).toBe('想睇戲');
    expect((await getSettings()).personalEntities).toEqual([]);
  });

  it('survives a simulated hard refresh after import', async () => {
    await importVocabularyJson(vocabJson(), 'replace');
    const db = await openAacDb();
    const name = db.name;
    await closeAacDb();
    const snapshot = await initAacDb(name);
    expect(snapshot.transitions).toHaveLength(1); // not re-seeded: store is non-empty
  });

  describe('strict validation (nothing is written on failure)', () => {
    const cases: Array<[string, string]> = [
      ['invalid JSON', '{not json'],
      ['non-object root', '[]'],
      ['wrong schemaVersion', vocabJson({ schemaVersion: 2 as never })],
      ['wrong locale', vocabJson({ locale: 'zh-CN' as never })],
      ['transitions not an array', vocabJson({ transitions: {} as never })],
      [
        'unknown scenario',
        vocabJson({ transitions: [{ scenario: 'office', prevWord: '我', nextWord: '想', weight: 1, lastUsed: 1 }] as never }),
      ],
      [
        'non-positive weight',
        vocabJson({ transitions: [{ scenario: 'home', prevWord: '我', nextWord: '想', weight: 0, lastUsed: 1 }] as never }),
      ],
      [
        'missing lastUsed',
        vocabJson({ transitions: [{ scenario: 'home', prevWord: '我', nextWord: '想', weight: 1 }] as never }),
      ],
      [
        'empty nextWord',
        vocabJson({ transitions: [{ scenario: 'home', prevWord: '我', nextWord: ' ', weight: 1, lastUsed: 1 }] as never }),
      ],
      [
        'Simplified Chinese word',
        vocabJson({ transitions: [{ scenario: 'home', prevWord: '我', nextWord: '喝热水', weight: 1, lastUsed: 1 }] as never }),
      ],
      ['bad personalEntities', vocabJson({ personalEntities: [{ id: 1 }] as never })],
    ];

    it.each(cases)('rejects %s', async (_name, json) => {
      const before = await getAllTransitions();
      for (const mode of ['merge', 'replace'] as const) {
        const result = await importVocabularyJson(json, mode);
        expect(result.ok).toBe(false);
        expect(result.errors.length).toBeGreaterThan(0);
        expect(result.imported).toBe(0);
      }
      expect(await getAllTransitions()).toEqual(before);
    });

    it('rejects an empty transitions list in replace mode but allows it in merge mode', async () => {
      const json = vocabJson({ transitions: [] });
      expect((await importVocabularyJson(json, 'replace')).ok).toBe(false);
      expect((await importVocabularyJson(json, 'merge')).ok).toBe(true);
    });

    it('rejects Simplified Chinese and invalid preset keys in settings.presetPrompts', async () => {
      const simplifiedPrompt = vocabJson({
        settings: { presetPrompts: { balanced: '请用简体字回答' } } as never,
      });
      expect((await importVocabularyJson(simplifiedPrompt, 'merge')).ok).toBe(false);

      const unknownPreset = vocabJson({
        settings: { presetPrompts: { ultra: '有效繁體提示詞' } } as never,
      });
      expect((await importVocabularyJson(unknownPreset, 'merge')).ok).toBe(false);
    });
  });
});

describe('presetPrompts persistence and backup round-trip', () => {
  it('persists and exports/imports custom per-preset prompts', async () => {
    await saveSettings({ presetPrompts: { balanced: '只寫三句自然香港廣東話口語。' } });
    expect((await getSettings()).presetPrompts).toEqual({
      balanced: '只寫三句自然香港廣東話口語。',
    });

    const exported = await exportVocabularyJson();
    await saveSettings({ presetPrompts: {} });
    const imported = await importVocabularyJson(exported, 'merge');
    expect(imported.ok).toBe(true);
    expect((await getSettings()).presetPrompts).toEqual({
      balanced: '只寫三句自然香港廣東話口語。',
    });
  });
});
