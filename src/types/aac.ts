/**
 * Shared types for the offline-first Hybrid AAC app (zh-HK / Cantonese).
 * All user-facing labels in this file are Hong Kong Traditional Chinese.
 */

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

export type ScenarioId = 'hospital' | 'home' | 'dining';

export interface ScenarioDefinition {
  id: ScenarioId;
  label: string;
  emoji: string;
}

export const SCENARIOS: readonly ScenarioDefinition[] = [
  { id: 'hospital', label: '醫院病房', emoji: '🏥' },
  { id: 'home', label: '屋企日常', emoji: '🏠' },
  { id: 'dining', label: '食飯飲茶', emoji: '🍵' },
] as const;

export const SCENARIO_IDS: readonly ScenarioId[] = SCENARIOS.map((s) => s.id);

export function isScenarioId(value: unknown): value is ScenarioId {
  return typeof value === 'string' && (SCENARIO_IDS as readonly string[]).includes(value);
}

/** Virtual previous-word used for the first token of a sentence. */
export const START_TOKEN = '__START__';

// ---------------------------------------------------------------------------
// SLM presets (Tier 2)
// ---------------------------------------------------------------------------

export type SlmPresetId = 'balanced' | 'lightweight' | 'quality';

export interface SlmPresetConfig {
  id: SlmPresetId;
  /** zh-HK label shown in caregiver UI. */
  label: string;
  modelId: string;
  /** Honest cache-size label shown in the UI. */
  sizeLabel: string;
  /** Whether WASM CPU fallback is allowed (never for the 1.7B model). */
  allowWasmCpu: boolean;
}

export const SLM_PRESETS: Record<SlmPresetId, SlmPresetConfig> = {
  balanced: {
    id: 'balanced',
    label: '平衡推薦（0.8B）',
    modelId: 'onnx-community/Qwen3.5-0.8B-Text-ONNX',
    sizeLabel: '約 470 MB (q4f16) / 約 551 MB (q4)',
    allowWasmCpu: true,
  },
  lightweight: {
    id: 'lightweight',
    label: '輕量極速（0.6B）',
    modelId: 'onnx-community/Qwen3-0.6B-ONNX-OPT',
    sizeLabel: '輕量優化 (q4f16 / q4 / q8)',
    allowWasmCpu: true,
  },
  quality: {
    id: 'quality',
    label: '高質粵語（1.7B）',
    modelId: 'onnx-community/Qwen3-1.7B-ONNX',
    sizeLabel: '約 1.43 GB (WebGPU q4f16)',
    allowWasmCpu: false,
  },
};

export const SLM_PRESET_IDS: readonly SlmPresetId[] = ['balanced', 'lightweight', 'quality'];

export function isSlmPresetId(value: unknown): value is SlmPresetId {
  return typeof value === 'string' && (SLM_PRESET_IDS as readonly string[]).includes(value);
}

export type SlmExecutionBackend =
  | 'webgpu-q4f16'
  | 'webgpu-q4'
  | 'wasm-q4'
  | 'wasm-q8'
  | 'stub'
  | 'none';

export type SlmLifecycleStatus = 'idle' | 'loading' | 'ready' | 'generating' | 'error' | 'stub';

export interface SlmRuntimeBadge {
  status: SlmLifecycleStatus;
  requestedPreset: SlmPresetId;
  activePreset: SlmPresetId | null;
  backend: SlmExecutionBackend;
  /** Short zh-HK text for the top-bar badge. */
  label: string;
  /** 0..1 download progress while loading. */
  progress?: number;
  isFallback?: boolean;
  fallbackReason?: string;
}

// ---------------------------------------------------------------------------
// Persistence records
// ---------------------------------------------------------------------------

export interface TransitionRecord {
  /** `${scenario}::${prevWord}::${nextWord}` */
  id: string;
  scenario: ScenarioId;
  prevWord: string;
  nextWord: string;
  weight: number;
  /** Epoch ms of last use. */
  lastUsed: number;
  isSeed?: boolean;
}

export type SentenceCacheScope = 'accepted' | 'auto';

export interface SentenceCacheRecord {
  /**
   * accepted::${scenario}::${tokens.join('|')}                     (preset-agnostic)
   * auto::words::v1::${slmPreset}::${scenario}::${tokens.join('|')} (preset-scoped)
   */
  key: string;
  scope: SentenceCacheScope;
  scenario: ScenarioId;
  tokens: string[];
  slmPreset?: SlmPresetId;
  candidates: string[];
  updatedAt: number;
  hitCount: number;
}

export interface PersonalEntity {
  id: string;
  label: string;
  category: string;
}

export type PresetPromptOverrides = Partial<Record<SlmPresetId, string>>;

export interface AppSettings {
  id: 'app-settings';
  activeScenario: ScenarioId;
  slmPreset: SlmPresetId;
  autoLoadSlm: boolean;
  tier2Enabled: boolean;
  caregiverPin: string;
  personalEntities: PersonalEntity[];
  presetPrompts: PresetPromptOverrides;
  ttsRate: number;
  ttsVoiceURI: string | null;
  highContrast: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  id: 'app-settings',
  activeScenario: 'hospital',
  slmPreset: 'balanced',
  autoLoadSlm: true,
  tier2Enabled: true,
  caregiverPin: '1234',
  personalEntities: [],
  presetPrompts: {},
  ttsRate: 0.95,
  ttsVoiceURI: null,
  highContrast: false,
};

// ---------------------------------------------------------------------------
// Vocabulary export / import (versioned)
// ---------------------------------------------------------------------------

export const VOCABULARY_SCHEMA_VERSION = 1 as const;

export interface VocabularyExportV1 {
  schemaVersion: typeof VOCABULARY_SCHEMA_VERSION;
  locale: 'zh-HK';
  exportedAt: string;
  transitions: TransitionRecord[];
  personalEntities: PersonalEntity[];
  settings?: Partial<Omit<AppSettings, 'id' | 'personalEntities'>>;
}

export type VocabularyImportMode = 'merge' | 'replace';

export interface VocabularyImportResult {
  ok: boolean;
  mode: VocabularyImportMode;
  imported: number;
  /** zh-HK error messages when `ok` is false. */
  errors: string[];
}

// ---------------------------------------------------------------------------
// Tier 1 ranking output / candidate display
// ---------------------------------------------------------------------------

export interface RankedWordCandidate {
  word: string;
  weight: number;
  score: number;
  lastUsed: number;
  isFallback: boolean;
  recordId?: string;
}

export interface CandidateDisplayItem {
  text: string;
  source: 'accepted' | 'auto' | 'slm';
}

// ---------------------------------------------------------------------------
// Worker messages (implemented in Prompt 3; types fixed here)
// ---------------------------------------------------------------------------

export type SlmWorkerRequest =
  | { type: 'load'; requestId: string; preset: SlmPresetId }
  | {
      type: 'generate';
      requestId: string;
      preset: SlmPresetId;
      scenario: ScenarioId;
      tokens: string[];
      excludeWords: string[];
      personalEntities?: string[];
      systemPrompt?: string;
    }
  | { type: 'abort'; requestId: string }
  | { type: 'dispose'; requestId: string };

export type SlmWorkerResponse =
  | { type: 'status'; requestId: string; badge: SlmRuntimeBadge }
  | { type: 'progress'; requestId: string; progress: number; file?: string }
  | { type: 'ready'; requestId: string; badge: SlmRuntimeBadge }
  | { type: 'result'; requestId: string; candidates: string[]; badge: SlmRuntimeBadge }
  | { type: 'aborted'; requestId: string }
  | { type: 'disposed'; requestId: string }
  | { type: 'error'; requestId: string; message: string; badge?: SlmRuntimeBadge };
