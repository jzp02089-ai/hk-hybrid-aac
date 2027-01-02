/**
 * Per-preset Hong Kong Cantonese (`zh-HK`) word-choice prompt and decoding profiles for Tier 2 SLM.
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
  /** Default zh-HK system prompt tuned for complementary word suggestions. */
  defaultSystemPrompt: string;
  /** Concise Hong Kong Cantonese few-shot examples demonstrating 8 word chips. */
  fewShot: readonly SlmChatMessage[];
  /** Tuned sampling parameters for short word-list generation. */
  decoding: SlmDecodingConfig;
}

export const AAC_WORD_CHOICE_SYSTEM_PROMPT = [
  '你代表一位有表達性語言障礙嘅患者，協助佢喺 AAC 輔助溝通板揀選「下一個詞語」。',
  '患者會逐個詞彙表達自己，你嘅任務唔係幫佢寫完整句子，而係提供額外嘅單詞或短詞選擇。',
  '根據場景、「已揀」詞彙同「畫面已有」詞彙，列出啱好 8 個患者接下來最可能想揀嘅新詞語。',
  '嚴格規則：',
  '1. 每個選項必須係 1 至 5 字嘅香港粵語單詞或短詞（例如：物件、部位、動作、感受、地點、人稱或禮貌詞），嚴禁寫完整句子。',
  '2. 唔好重複「已揀」或「畫面已有」入面列出嘅詞語。',
  '3. 只使用香港繁體中文及自然粵語詞彙，避免簡體字。',
  '4. 每行只輸出一個詞語，唔好加編號、解釋、標點符號或思考過程。',
].join('\n');

export const AAC_WORD_CHOICE_FEW_SHOT: readonly SlmChatMessage[] = [
  {
    role: 'user' as const,
    content: '場景：醫院病房｜已揀：唔該｜畫面已有：姑娘、幫手、水、紙巾',
  },
  {
    role: 'assistant' as const,
    content: ['醫生', '開燈', '冷氣', '張被', '廁所', '止痛藥', '眼鏡', '電話'].join('\n'),
  },
  {
    role: 'user' as const,
    content: '場景：醫院病房｜已揀：我、痛｜畫面已有：頭、肚、背脊、手',
  },
  {
    role: 'assistant' as const,
    content: ['心口', '隻腳', '條腰', '喉嚨', '牙齒', '好痛', '少少痛', '叫姑娘'].join('\n'),
  },
  {
    role: 'user' as const,
    content: '場景：食飯飲茶｜已揀：想飲、奶茶｜畫面已有：走冰、熱、凍、少甜',
  },
  {
    role: 'assistant' as const,
    content: ['走甜', '少冰', '茶走', '加奶', '多奶', '轉熱', '杯裝', '唔該'].join('\n'),
  },
];

export function buildWordChoiceUserMessage(
  scenarioLabel: string,
  selectedTokens: readonly string[],
  excludeWords: readonly string[],
  personalEntities?: readonly string[],
): string {
  const shown = excludeWords.slice(0, 12).join('、') || '無';
  const base = `場景：${scenarioLabel}｜已揀：${selectedTokens.join('、')}｜畫面已有：${shown}`;
  const entities = personalEntities?.map((s) => s.trim()).filter(Boolean) ?? [];
  return entities.length > 0
    ? `${base}｜常用人名／事物：${entities.slice(0, 8).join('、')}`
    : base;
}

const WORD_CHOICE_DECODING: SlmDecodingConfig = {
  max_new_tokens: 36,
  do_sample: true,
  temperature: 0.7,
  top_p: 0.8,
  repetition_penalty: 1.1,
};

export const SLM_PRESET_PROMPT_PROFILES: Record<SlmPresetId, SlmPresetPromptProfile> = {
  lightweight: {
    preset: 'lightweight',
    profileSummary: '補充詞彙（1–5 字）・3組示例・唔重複 Tier 1（適合 0.6B／WASM）',
    defaultSystemPrompt: AAC_WORD_CHOICE_SYSTEM_PROMPT,
    fewShot: AAC_WORD_CHOICE_FEW_SHOT,
    decoding: { ...WORD_CHOICE_DECODING },
  },
  balanced: {
    preset: 'balanced',
    profileSummary: '補充詞彙（1–5 字）・3組示例・唔重複 Tier 1（適合 0.8B）',
    defaultSystemPrompt: AAC_WORD_CHOICE_SYSTEM_PROMPT,
    fewShot: AAC_WORD_CHOICE_FEW_SHOT,
    decoding: { ...WORD_CHOICE_DECODING },
  },
  quality: {
    preset: 'quality',
    profileSummary: '補充詞彙（1–5 字）・3組示例・唔重複 Tier 1（適合 1.7B WebGPU）',
    defaultSystemPrompt: AAC_WORD_CHOICE_SYSTEM_PROMPT,
    fewShot: AAC_WORD_CHOICE_FEW_SHOT,
    decoding: { ...WORD_CHOICE_DECODING },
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
  excludeWords?: readonly string[];
  personalEntities?: readonly string[];
  customSystemPrompt?: string;
}

export function buildSlmMessages({
  preset,
  scenario,
  tokens,
  excludeWords,
  personalEntities,
  customSystemPrompt,
}: BuildSlmMessagesParams): SlmChatMessage[] {
  const profile = getPresetPromptProfile(preset);
  const trimmedCustom = customSystemPrompt?.trim();
  const systemContent =
    trimmedCustom && trimmedCustom.length > 0 ? trimmedCustom : profile.defaultSystemPrompt;

  return [
    { role: 'system', content: systemContent },
    ...profile.fewShot,
    {
      role: 'user',
      content: buildWordChoiceUserMessage(
        getScenarioLabel(scenario),
        tokens,
        excludeWords ?? [],
        personalEntities,
      ),
    },
  ];
}
