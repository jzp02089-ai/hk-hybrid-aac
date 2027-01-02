/**
 * Per-preset Hong Kong Cantonese (`zh-HK`) prompt and decoding profiles for Tier 2 SLM.
 * Pure, worker-safe module (zero `@huggingface/transformers` imports).
 */
import {
  SCENARIOS,
  type PresetPromptOverrides,
  type ScenarioId,
  type SlmPresetId,
} from '../types/aac';

export const MAX_CUSTOM_PROMPT_LENGTH = 1200;

export interface SlmChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface SlmDecodingConfig {
  max_new_tokens: number;
  do_sample: boolean;
  temperature: number;
  top_p: number;
  repetition_penalty: number;
}

export interface SlmPresetPromptProfile {
  preset: SlmPresetId;
  /** Short zh-HK summary shown in CaregiverModal. */
  profileSummary: string;
  /** Default zh-HK system prompt tuned for this model's capacity. */
  defaultSystemPrompt: string;
  /** Concise Hong Kong Cantonese few-shot examples matching the profile. */
  fewShot: readonly SlmChatMessage[];
  /** Tuned sampling parameters for this preset. */
  decoding: SlmDecodingConfig;
}

const SHOT_HOSPITAL: readonly SlmChatMessage[] = [
  { role: 'user', content: '場景：醫院病房｜詞彙：唔該、姑娘、飲水' },
  {
    role: 'assistant',
    content: [
      '唔該姑娘，我想飲水。',
      '唔該姑娘，可以幫我斟杯暖水嗎？',
      '姑娘唔該晒，我好口渴，想飲少少暖水呀。',
    ].join('\n'),
  },
];

const SHOT_HOME: readonly SlmChatMessage[] = [
  { role: 'user', content: '場景：屋企日常｜詞彙：好、熱、開冷氣' },
  {
    role: 'assistant',
    content: [
      '好熱呀，想開冷氣。',
      '唔該幫我開少少冷氣好嗎？',
      '呢度有啲熱，麻煩開著冷氣涼少少呀。',
    ].join('\n'),
  },
];

const SHOT_DINING: readonly SlmChatMessage[] = [
  { role: 'user', content: '場景：食飯飲茶｜詞彙：我、想、飲奶茶、走冰' },
  {
    role: 'assistant',
    content: [
      '我想飲奶茶，走冰唔該。',
      '唔該幫我叫杯凍奶茶走冰呀。',
      '麻煩俾杯奶茶我，要走冰唔該晒。',
    ].join('\n'),
  },
];

const COMPACT_FEW_SHOT: readonly SlmChatMessage[] = [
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

export const SLM_PRESET_PROMPT_PROFILES: Record<SlmPresetId, SlmPresetPromptProfile> = {
  lightweight: {
    preset: 'lightweight',
    profileSummary: '精簡口語・低隨機度（適合 0.6B／WASM，減少離題同書面語）',
    defaultSystemPrompt: [
      '你係香港廣東話輔助溝通（AAC）造句助手。',
      '根據「場景」同「詞彙」，直接寫 3 句簡短香港廣東話口語句子。',
      '嚴格規則：',
      '1. 每行 1 句，只輸出 3 行，每句 6 至 14 字。',
      '2. 必須保留用戶揀嘅詞彙意思，唔好自己加無關情節。',
      '3. 只用香港繁體字同自然口語（唔該、想、喺、啲、嘅、呀、嗎），唔好用書面語（的、沒有、請問可以給我）。',
      '4. 嚴禁簡體字、編號、引號、括號或任何解釋。',
    ].join('\n'),
    fewShot: COMPACT_FEW_SHOT,
    decoding: {
      max_new_tokens: 72,
      do_sample: true,
      temperature: 0.45,
      top_p: 0.75,
      repetition_penalty: 1.12,
    },
  },
  balanced: {
    preset: 'balanced',
    profileSummary: '三種實用句式・三場景示例（適合 0.8B，兼顧準確同多樣性）',
    defaultSystemPrompt: [
      '你係香港醫院同日常生活嘅廣東話輔助溝通（AAC）句子擴展助手。',
      '根據「場景」同用戶揀嘅「詞彙」，寫啱啱好 3 句自然、有禮貌嘅香港廣東話口語句子，方便即時朗讀溝通。',
      '三句變化要求：',
      '- 第 1 句：最直接簡短（約 6 至 12 字）。',
      '- 第 2 句：禮貌客氣嘅請求或表達（約 8 至 16 字）。',
      '- 第 3 句：加少少自然廣東話語氣或細節（約 10 至 18 字）。',
      '嚴格規則：',
      '1. 每行一句，總共只輸出 3 行；3 句意思要貼近原詞，唔好離題或虛構病徵。',
      '2. 必須使用香港繁體中文同地道口語（例如：唔該、想、喺、啲、嘅、呀、嗎、晒、呢度），避免生硬書面語。',
      '3. 嚴禁使用任何簡體字。',
      '4. 唔好加編號、項目符號、引號、標題或任何解釋。',
    ].join('\n'),
    fewShot: [...SHOT_HOSPITAL, ...SHOT_HOME, ...SHOT_DINING],
    decoding: {
      max_new_tokens: 96,
      do_sample: true,
      temperature: 0.55,
      top_p: 0.8,
      repetition_penalty: 1.12,
    },
  },
  quality: {
    preset: 'quality',
    profileSummary: '地道港式口語・三段語氣分層（適合 1.7B WebGPU，自然融入個人名稱）',
    defaultSystemPrompt: [
      '你係專為香港使用者而設嘅廣東話輔助溝通（AAC）語言助手，幫未能直接講嘢嘅人士將幾個關鍵詞擴展成自然、有禮、易聽懂嘅香港廣東話口語句子。',
      '根據「場景」、「詞彙」同個人常用名稱（如有），提供啱啱好 3 個唔同語氣但同樣貼題嘅朗讀選項：',
      '- 第 1 句：簡潔直接，最快講出重點（約 6 至 12 字）。',
      '- 第 2 句：溫和有禮，適合對醫護或店員講（約 8 至 18 字）。',
      '- 第 3 句：親切自然，可按場景微調語氣或自然融入相關個人名稱（約 10 至 22 字）。',
      '嚴格規則：',
      '1. 每行一句，總共只輸出 3 行；忠實保留用戶詞彙原意，切勿加入未提及嘅痛楚或醫療指示。',
      '2. 必須使用道地香港廣東話口語同香港繁體用詞（例如：姑娘、暖水、冷氣、走冰、少甜、唔舒服、幫手、唔該晒），禁止書面語腔調。',
      '3. 嚴禁使用任何簡體字。',
      '4. 唔好輸出編號、項目符號、引號、標籤或任何補充說明。',
    ].join('\n'),
    fewShot: [...SHOT_HOSPITAL, ...SHOT_HOME, ...SHOT_DINING],
    decoding: {
      max_new_tokens: 112,
      do_sample: true,
      temperature: 0.65,
      top_p: 0.85,
      repetition_penalty: 1.1,
    },
  },
};

export const DEFAULT_PRESET_PROMPTS: Record<SlmPresetId, string> = {
  lightweight: SLM_PRESET_PROMPT_PROFILES.lightweight.defaultSystemPrompt,
  balanced: SLM_PRESET_PROMPT_PROFILES.balanced.defaultSystemPrompt,
  quality: SLM_PRESET_PROMPT_PROFILES.quality.defaultSystemPrompt,
};

export function getPresetPromptProfile(preset: SlmPresetId): SlmPresetPromptProfile {
  return SLM_PRESET_PROMPT_PROFILES[preset];
}

export function resolvePresetSystemPrompt(
  preset: SlmPresetId,
  overrides?: PresetPromptOverrides,
): string {
  const custom = overrides?.[preset]?.trim();
  return custom && custom.length > 0
    ? custom
    : SLM_PRESET_PROMPT_PROFILES[preset].defaultSystemPrompt;
}

function getScenarioLabel(scenario: ScenarioId): string {
  return SCENARIOS.find((s) => s.id === scenario)?.label ?? '日常溝通';
}

export interface BuildSlmMessagesParams {
  preset: SlmPresetId;
  scenario: ScenarioId;
  tokens: readonly string[];
  personalEntities?: readonly string[];
  customSystemPrompt?: string;
}

export function buildSlmMessages({
  preset,
  scenario,
  tokens,
  personalEntities,
  customSystemPrompt,
}: BuildSlmMessagesParams): SlmChatMessage[] {
  const profile = getPresetPromptProfile(preset);
  const trimmedCustom = customSystemPrompt?.trim();
  const basePrompt =
    trimmedCustom && trimmedCustom.length > 0 ? trimmedCustom : profile.defaultSystemPrompt;
  const entities = (personalEntities ?? []).map((e) => e.trim()).filter(Boolean);
  const systemContent =
    entities.length > 0
      ? `${basePrompt}\n個人常用名稱（有需要時自然用）：${entities.join('、')}`
      : basePrompt;

  return [
    { role: 'system', content: systemContent },
    ...profile.fewShot,
    {
      role: 'user',
      content: `場景：${getScenarioLabel(scenario)}｜詞彙：${tokens.join('、')}`,
    },
  ];
}
