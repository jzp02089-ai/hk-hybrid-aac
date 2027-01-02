/**
 * IndexedDB persistence layer (via `idb`). Everything stays on-device.
 *
 * Stores
 *  - transitions   key `${scenario}::${prevWord}::${nextWord}`
 *  - sentenceCache split key namespace:
 *        accepted::${scenario}::${tokens.join('|')}                     (preset-agnostic)
 *        auto::words::v1::${slmPreset}::${scenario}::${tokens.join('|')} (preset-scoped)
 *  - settings      single `AppSettings` row
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { MAX_CUSTOM_PROMPT_LENGTH } from '../engine/slmPrompts';
import { containsSimplifiedChinese } from '../engine/zhHkGuard';
import { createSeedTransitions, makeTransitionId } from '../data/seedVocabulary';
import {
  DEFAULT_APP_SETTINGS,
  START_TOKEN,
  VOCABULARY_SCHEMA_VERSION,
  isScenarioId,
  isSlmPresetId,
  type AppSettings,
  type CandidateDisplayItem,
  type PersonalEntity,
  type PresetPromptOverrides,
  type ScenarioId,
  type SentenceCacheRecord,
  type SentenceCacheScope,
  type SlmPresetId,
  type TransitionRecord,
  type VocabularyExportV1,
  type VocabularyImportMode,
  type VocabularyImportResult,
} from '../types/aac';

export const DEFAULT_DB_NAME = 'hk-hybrid-aac';
export const DB_VERSION = 4;
export const MAX_CACHED_CANDIDATES = 3;
export const MAX_CACHED_WORD_CHIPS = 8;

interface AacDbSchema extends DBSchema {
  transitions: {
    key: string;
    value: TransitionRecord;
    indexes: {
      'by-scenario': ScenarioId;
      'by-scenario-prev': [ScenarioId, string];
    };
  };
  sentenceCache: {
    key: string;
    value: SentenceCacheRecord;
    indexes: {
      'by-scope': SentenceCacheScope;
      'by-updatedAt': number;
    };
  };
  settings: {
    key: string;
    value: AppSettings;
  };
}

export type AacDatabase = IDBPDatabase<AacDbSchema>;

let dbPromise: Promise<AacDatabase> | null = null;

export function openAacDb(dbName: string = DEFAULT_DB_NAME): Promise<AacDatabase> {
  if (!dbPromise) {
    dbPromise = openDB<AacDbSchema>(dbName, DB_VERSION, {
      upgrade(db, oldVersion, _newVersion, transaction) {
        if (oldVersion < 1) {
          const transitions = db.createObjectStore('transitions', { keyPath: 'id' });
          transitions.createIndex('by-scenario', 'scenario');
          transitions.createIndex('by-scenario-prev', ['scenario', 'prevWord']);

          const cache = db.createObjectStore('sentenceCache', { keyPath: 'key' });
          cache.createIndex('by-scope', 'scope');
          cache.createIndex('by-updatedAt', 'updatedAt');

          db.createObjectStore('settings', { keyPath: 'id' });
        } else {
          if (oldVersion < 2) {
            // One-time upgrade so browsers created before auto-load became default opt in once.
            const settingsStore = transaction.objectStore('settings');
            void settingsStore.get(DEFAULT_APP_SETTINGS.id).then((existing) => {
              if (existing && !existing.autoLoadSlm) {
                return settingsStore.put({ ...existing, autoLoadSlm: true });
              }
              return undefined;
            });
          }
          if (oldVersion < 4) {
            // Invalidate pre-patient-role auto-cached sentences while keeping accepted favorites.
            const cacheStore = transaction.objectStore('sentenceCache');
            void cacheStore
              .index('by-scope')
              .getAllKeys('auto')
              .then((keys) => Promise.all(keys.map((k) => cacheStore.delete(k))));
          }
        }
      },
    });
  }
  return dbPromise;
}

/** Close the current connection (used by tests and before reopening another DB). */
export async function closeAacDb(): Promise<void> {
  if (!dbPromise) return;
  const pending = dbPromise;
  dbPromise = null;
  try {
    (await pending).close();
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Key helpers (split sentenceCache namespace)
// ---------------------------------------------------------------------------

export function makeAcceptedCacheKey(scenario: ScenarioId, tokens: readonly string[]): string {
  return `accepted::${scenario}::${tokens.join('|')}`;
}

export const AUTO_CACHE_KEY_PREFIX = 'auto::words::v1::';

export function makeAutoCacheKey(
  slmPreset: SlmPresetId,
  scenario: ScenarioId,
  tokens: readonly string[],
): string {
  return `${AUTO_CACHE_KEY_PREFIX}${slmPreset}::${scenario}::${tokens.join('|')}`;
}

// ---------------------------------------------------------------------------
// Init + seeding
// ---------------------------------------------------------------------------

export interface AacDbSnapshot {
  transitions: TransitionRecord[];
  settings: AppSettings;
}

export async function initAacDb(dbName: string = DEFAULT_DB_NAME): Promise<AacDbSnapshot> {
  const db = await openAacDb(dbName);

  if ((await db.count('transitions')) === 0) {
    const tx = db.transaction('transitions', 'readwrite');
    await Promise.all([...createSeedTransitions().map((r) => tx.store.put(r)), tx.done]);
  }
  if (!(await db.get('settings', DEFAULT_APP_SETTINGS.id))) {
    await db.put('settings', { ...DEFAULT_APP_SETTINGS });
  }
  return {
    transitions: await getAllTransitions(),
    settings: await getSettings(),
  };
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

export async function getAllTransitions(): Promise<TransitionRecord[]> {
  return (await openAacDb()).getAll('transitions');
}

export async function upsertTransition(record: TransitionRecord): Promise<void> {
  await (await openAacDb()).put('transitions', record);
}

export async function deleteTransition(id: string): Promise<void> {
  await (await openAacDb()).delete('transitions', id);
}

/** Persist a tap: +1 weight (or create with weight 1) and refresh `lastUsed`. */
export async function incrementTransitionWeight(
  scenario: ScenarioId,
  prevWord: string,
  nextWord: string,
  now: number = Date.now(),
): Promise<TransitionRecord> {
  const db = await openAacDb();
  const id = makeTransitionId(scenario, prevWord, nextWord);
  const tx = db.transaction('transitions', 'readwrite');
  const existing = await tx.store.get(id);
  const record: TransitionRecord = existing
    ? { ...existing, weight: existing.weight + 1, lastUsed: now }
    : { id, scenario, prevWord, nextWord, weight: 1, lastUsed: now };
  await tx.store.put(record);
  await tx.done;
  return record;
}

// ---------------------------------------------------------------------------
// Sentence cache
// ---------------------------------------------------------------------------

export async function getAcceptedSentences(
  scenario: ScenarioId,
  tokens: readonly string[],
): Promise<string[]> {
  const row = await (await openAacDb()).get('sentenceCache', makeAcceptedCacheKey(scenario, tokens));
  return row ? row.candidates : [];
}

/** User-accepted sentences are preset-agnostic and survive preset switches. */
export async function recordAcceptedSentence(
  scenario: ScenarioId,
  tokens: readonly string[],
  sentence: string,
): Promise<SentenceCacheRecord> {
  const db = await openAacDb();
  const key = makeAcceptedCacheKey(scenario, tokens);
  const tx = db.transaction('sentenceCache', 'readwrite');
  const existing = await tx.store.get(key);
  const candidates = [sentence, ...(existing?.candidates ?? []).filter((c) => c !== sentence)].slice(
    0,
    MAX_CACHED_CANDIDATES,
  );
  const record: SentenceCacheRecord = {
    key,
    scope: 'accepted',
    scenario,
    tokens: [...tokens],
    candidates,
    updatedAt: Date.now(),
    hitCount: (existing?.hitCount ?? 0) + 1,
  };
  await tx.store.put(record);
  await tx.done;
  return record;
}

export async function getAutoCachedSentences(
  slmPreset: SlmPresetId,
  scenario: ScenarioId,
  tokens: readonly string[],
): Promise<string[]> {
  const row = await (
    await openAacDb()
  ).get('sentenceCache', makeAutoCacheKey(slmPreset, scenario, tokens));
  return row ? row.candidates : [];
}

/** Auto-cached SLM generations are scoped to the preset that produced them (up to 8 word chips). */
export async function saveAutoCachedSentences(
  slmPreset: SlmPresetId,
  scenario: ScenarioId,
  tokens: readonly string[],
  candidates: readonly string[],
): Promise<SentenceCacheRecord | null> {
  const cleaned = candidates.slice(0, MAX_CACHED_WORD_CHIPS);
  if (cleaned.length === 0) return null;
  const record: SentenceCacheRecord = {
    key: makeAutoCacheKey(slmPreset, scenario, tokens),
    scope: 'auto',
    scenario,
    tokens: [...tokens],
    slmPreset,
    candidates: cleaned,
    updatedAt: Date.now(),
    hitCount: 0,
  };
  await (await openAacDb()).put('sentenceCache', record);
  return record;
}

/**
 * Accepted sentences first, then auto-cached ones from the *current* preset
 * only (never another preset's), max 3 unique. When `excludeWords` is provided,
 * filters matching auto-cached entries at display time.
 */
export async function lookupSentenceCandidates(
  slmPreset: SlmPresetId,
  scenario: ScenarioId,
  tokens: readonly string[],
  excludeWords?: readonly string[],
): Promise<CandidateDisplayItem[]> {
  if (tokens.length === 0) return [];
  const [accepted, auto] = await Promise.all([
    getAcceptedSentences(scenario, tokens),
    getAutoCachedSentences(slmPreset, scenario, tokens),
  ]);
  const blocked =
    excludeWords !== undefined ? new Set([...tokens, ...excludeWords]) : null;
  const out: CandidateDisplayItem[] = [];
  const seen = new Set<string>();
  for (const text of accepted) {
    if (!seen.has(text) && out.length < MAX_CACHED_CANDIDATES) {
      seen.add(text);
      out.push({ text, source: 'accepted' });
    }
  }
  for (const text of auto) {
    if (blocked?.has(text)) continue;
    if (!seen.has(text) && out.length < MAX_CACHED_CANDIDATES) {
      seen.add(text);
      out.push({ text, source: 'auto' });
    }
  }
  return out;
}

export async function clearSentenceCache(scope: 'auto' | 'all'): Promise<void> {
  const db = await openAacDb();
  if (scope === 'all') {
    await db.clear('sentenceCache');
    return;
  }
  const tx = db.transaction('sentenceCache', 'readwrite');
  const keys = await tx.store.index('by-scope').getAllKeys('auto');
  await Promise.all([...keys.map((k) => tx.store.delete(k)), tx.done]);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function getSettings(): Promise<AppSettings> {
  const stored = await (await openAacDb()).get('settings', DEFAULT_APP_SETTINGS.id);
  return {
    ...DEFAULT_APP_SETTINGS,
    ...(stored ?? {}),
    presetPrompts: { ...(stored?.presetPrompts ?? {}) },
    id: 'app-settings',
  };
}

export async function saveSettings(patch: Partial<Omit<AppSettings, 'id'>>): Promise<AppSettings> {
  const db = await openAacDb();
  const tx = db.transaction('settings', 'readwrite');
  const stored = await tx.store.get(DEFAULT_APP_SETTINGS.id);
  const next: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...(stored ?? {}),
    ...patch,
    presetPrompts: { ...(patch.presetPrompts ?? stored?.presetPrompts ?? {}) },
    id: 'app-settings',
  };
  await tx.store.put(next);
  await tx.done;
  return next;
}

// ---------------------------------------------------------------------------
// Vocabulary JSON export / import
// ---------------------------------------------------------------------------

export async function exportVocabularyJson(): Promise<string> {
  const [transitions, settings] = await Promise.all([getAllTransitions(), getSettings()]);
  const { id: _id, personalEntities, ...restSettings } = settings;
  void _id;
  const payload: VocabularyExportV1 = {
    schemaVersion: VOCABULARY_SCHEMA_VERSION,
    locale: 'zh-HK',
    exportedAt: new Date().toISOString(),
    transitions,
    personalEntities,
    settings: restSettings,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Clears transitions and sentence caches and re-seeds the default HK vocabulary
 * in a single readwrite transaction. Preserves caregiver settings & PIN.
 */
export async function resetVocabularyToSeed(): Promise<TransitionRecord[]> {
  const db = await openAacDb();
  const seeded = createSeedTransitions();
  const tx = db.transaction(['transitions', 'sentenceCache'], 'readwrite');
  const transitionStore = tx.objectStore('transitions');
  const cacheStore = tx.objectStore('sentenceCache');
  await transitionStore.clear();
  await cacheStore.clear();
  for (const record of seeded) {
    await transitionStore.put(record);
  }
  await tx.done;
  return seeded;
}

const MAX_REPORTED_ERRORS = 20;

interface ValidatedVocabulary {
  transitions: TransitionRecord[];
  personalEntities: PersonalEntity[];
  settings?: Partial<Omit<AppSettings, 'id' | 'personalEntities'>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateVocabulary(
  json: string,
  mode: VocabularyImportMode,
): { ok: true; data: ValidatedVocabulary } | { ok: false; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, errors: ['檔案唔係有效嘅 JSON 格式。'] };
  }
  if (!isRecord(parsed)) return { ok: false, errors: ['詞庫檔案根節點必須係物件。'] };

  const errors: string[] = [];
  const addError = (msg: string) => {
    if (errors.length < MAX_REPORTED_ERRORS) errors.push(msg);
  };

  if (parsed.schemaVersion !== VOCABULARY_SCHEMA_VERSION) {
    addError(`schemaVersion 必須係 ${VOCABULARY_SCHEMA_VERSION}。`);
  }
  if (parsed.locale !== 'zh-HK') addError('locale 必須係 "zh-HK"。');
  if (!Array.isArray(parsed.transitions)) {
    addError('transitions 必須係陣列。');
    return { ok: false, errors };
  }

  const transitions = new Map<string, TransitionRecord>();
  parsed.transitions.forEach((item, index) => {
    const at = `transitions[${index}]`;
    if (!isRecord(item)) return addError(`${at} 必須係物件。`);
    const { scenario, prevWord, nextWord, weight, lastUsed } = item;
    if (!isScenarioId(scenario)) return addError(`${at}.scenario 無效。`);
    if (typeof prevWord !== 'string' || prevWord.trim() === '') return addError(`${at}.prevWord 無效。`);
    if (typeof nextWord !== 'string' || nextWord.trim() === '') return addError(`${at}.nextWord 無效。`);
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) {
      return addError(`${at}.weight 必須係正數。`);
    }
    if (typeof lastUsed !== 'number' || !Number.isFinite(lastUsed) || lastUsed < 0) {
      return addError(`${at}.lastUsed 必須係時間戳。`);
    }
    if (
      (prevWord !== START_TOKEN && containsSimplifiedChinese(prevWord)) ||
      containsSimplifiedChinese(nextWord)
    ) {
      return addError(`${at} 含有簡體字，請使用香港繁體中文。`);
    }
    const id = makeTransitionId(scenario, prevWord, nextWord);
    const record: TransitionRecord = {
      id,
      scenario,
      prevWord,
      nextWord,
      weight,
      lastUsed,
      ...(item.isSeed === true ? { isSeed: true } : {}),
    };
    const dup = transitions.get(id);
    if (!dup || record.weight >= dup.weight) transitions.set(id, record);
  });

  const personalEntities: PersonalEntity[] = [];
  if (parsed.personalEntities !== undefined) {
    if (!Array.isArray(parsed.personalEntities)) {
      addError('personalEntities 必須係陣列。');
    } else {
      parsed.personalEntities.forEach((item, index) => {
        const at = `personalEntities[${index}]`;
        if (
          !isRecord(item) ||
          typeof item.id !== 'string' ||
          typeof item.label !== 'string' ||
          item.label.trim() === '' ||
          typeof item.category !== 'string'
        ) {
          return addError(`${at} 格式無效。`);
        }
        if (containsSimplifiedChinese(item.label)) return addError(`${at} 含有簡體字。`);
        if (containsSimplifiedChinese(item.category)) return addError(`${at}.category 含有簡體字。`);
        personalEntities.push({ id: item.id, label: item.label, category: item.category });
      });
    }
  }

  let settingsPatch: Partial<Omit<AppSettings, 'id' | 'personalEntities'>> | undefined;
  if (parsed.settings !== undefined) {
    if (!isRecord(parsed.settings)) {
      addError('settings 必須係物件。');
    } else {
      const s = parsed.settings;
      const patch: Partial<Omit<AppSettings, 'id' | 'personalEntities'>> = {};

      if (s.activeScenario !== undefined) {
        if (!isScenarioId(s.activeScenario)) addError('settings.activeScenario 無效。');
        else patch.activeScenario = s.activeScenario;
      }
      if (s.slmPreset !== undefined) {
        if (!isSlmPresetId(s.slmPreset)) addError('settings.slmPreset 無效。');
        else patch.slmPreset = s.slmPreset;
      }
      if (s.autoLoadSlm !== undefined) {
        if (typeof s.autoLoadSlm !== 'boolean') addError('settings.autoLoadSlm 必須係布林值。');
        else patch.autoLoadSlm = s.autoLoadSlm;
      }
      if (s.tier2Enabled !== undefined) {
        if (typeof s.tier2Enabled !== 'boolean') addError('settings.tier2Enabled 必須係布林值。');
        else patch.tier2Enabled = s.tier2Enabled;
      }
      if (s.highContrast !== undefined) {
        if (typeof s.highContrast !== 'boolean') addError('settings.highContrast 必須係布林值。');
        else patch.highContrast = s.highContrast;
      }
      if (s.caregiverPin !== undefined) {
        if (typeof s.caregiverPin !== 'string' || !/^\d{4,8}$/.test(s.caregiverPin)) {
          addError('settings.caregiverPin 必須係 4 至 8 位數字。');
        } else {
          patch.caregiverPin = s.caregiverPin;
        }
      }
      if (s.ttsRate !== undefined) {
        if (typeof s.ttsRate !== 'number' || !Number.isFinite(s.ttsRate) || s.ttsRate < 0.5 || s.ttsRate > 2.0) {
          addError('settings.ttsRate 必須介乎 0.5 至 2.0。');
        } else {
          patch.ttsRate = s.ttsRate;
        }
      }
      if (s.ttsVoiceURI !== undefined) {
        if (s.ttsVoiceURI !== null && typeof s.ttsVoiceURI !== 'string') {
          addError('settings.ttsVoiceURI 必須係字串或 null。');
        } else {
          patch.ttsVoiceURI = s.ttsVoiceURI;
        }
      }
      if (s.presetPrompts !== undefined) {
        if (!isRecord(s.presetPrompts)) {
          addError('settings.presetPrompts 必須係物件。');
        } else {
          const validatedPrompts: PresetPromptOverrides = {};
          for (const [presetKey, promptVal] of Object.entries(s.presetPrompts)) {
            if (!isSlmPresetId(presetKey)) {
              addError(`settings.presetPrompts.${presetKey} 係無效嘅模型預設。`);
              continue;
            }
            if (typeof promptVal !== 'string' || promptVal.trim() === '') {
              addError(`settings.presetPrompts.${presetKey} 必須係非空字串。`);
              continue;
            }
            const trimmed = promptVal.trim();
            if (trimmed.length > MAX_CUSTOM_PROMPT_LENGTH) {
              addError(
                `settings.presetPrompts.${presetKey} 唔可以超過 ${MAX_CUSTOM_PROMPT_LENGTH} 字。`,
              );
              continue;
            }
            if (containsSimplifiedChinese(trimmed)) {
              addError(`settings.presetPrompts.${presetKey} 含有簡體字，請使用香港繁體中文。`);
              continue;
            }
            validatedPrompts[presetKey] = trimmed;
          }
          patch.presetPrompts = validatedPrompts;
        }
      }

      settingsPatch = patch;
    }
  }

  if (mode === 'replace' && errors.length === 0 && transitions.size === 0) {
    addError('取代模式唔可以匯入空嘅詞庫。');
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    data: {
      transitions: Array.from(transitions.values()),
      personalEntities,
      ...(settingsPatch ? { settings: settingsPatch } : {}),
    },
  };
}

/**
 * Strictly validate then write directly to IndexedDB in one transaction.
 * Nothing is written when validation fails. Callers reload state from
 * `getAllTransitions()` / `getSettings()` afterwards.
 */
export async function importVocabularyJson(
  jsonString: string,
  mode: VocabularyImportMode,
): Promise<VocabularyImportResult> {
  const validated = validateVocabulary(jsonString, mode);
  if (!validated.ok) return { ok: false, mode, imported: 0, errors: validated.errors };

  const { transitions, personalEntities, settings } = validated.data;
  const db = await openAacDb();
  const tx = db.transaction(['transitions', 'settings'], 'readwrite');
  const transitionStore = tx.objectStore('transitions');
  const settingsStore = tx.objectStore('settings');

  if (mode === 'replace') await transitionStore.clear();

  for (const incoming of transitions) {
    if (mode === 'merge') {
      const existing = await transitionStore.get(incoming.id);
      if (existing) {
        await transitionStore.put({
          ...existing,
          weight: Math.max(existing.weight, incoming.weight),
          lastUsed: Math.max(existing.lastUsed, incoming.lastUsed),
        });
        continue;
      }
    }
    await transitionStore.put(incoming);
  }

  const stored = await settingsStore.get(DEFAULT_APP_SETTINGS.id);
  const base: AppSettings = { ...DEFAULT_APP_SETTINGS, ...(stored ?? {}), id: 'app-settings' };
  let nextEntities: PersonalEntity[];
  if (mode === 'replace') {
    nextEntities = personalEntities;
  } else {
    const byId = new Map(base.personalEntities.map((e) => [e.id, e]));
    for (const e of personalEntities) byId.set(e.id, e);
    nextEntities = Array.from(byId.values());
  }
  await settingsStore.put({
    ...base,
    ...(settings ?? {}),
    personalEntities: nextEntities,
    id: 'app-settings',
  });
  await tx.done;

  return { ok: true, mode, imported: transitions.length, errors: [] };
}
