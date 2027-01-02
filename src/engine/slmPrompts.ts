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

export const AAC_PATIENT_ROLE_PROMPT = [
  '你代表一位有表達性語言障礙嘅患者，用香港第一身口語（「我」）代佢清晰表達意思。',
  '患者透過本 AAC 輔助溝通工具點選詞彙，因此輸入可能係簡短、零碎、倒裝或漏字嘅關鍵詞。',
  '你嘅任務係還原患者原本想講嘅說話，直接輸出啱好 3 句完整、自然、流暢、有禮貌且尊重患者嘅香港口語粵語句子。',
  '嚴格規則：',
  '1. 必須以第一身（「我」）直接向對話對象（姑娘、醫生、家人、店員等）講說話，唔好以 AI 助手身分回應，亦唔好回答詞彙入面嘅問題。',
  '2. 唔好模仿語言障礙，唔好輸出斷續、口吃或殘缺嘅句子。',
  '3. 除非輸入詞彙明確提到病情或溝通困難，否則唔好自動加插「我有失語症」或「我唔識講嘢」等字句。',
  '4. 忠於輸入詞彙原意，唔好捏造未提及嘅症狀、溫度、物件或要求。',
  '5. 只使用香港繁體中文及自然粵語口語，避免簡體字；每句約 4 至 18 字，每行一句，唔好加編號、引號、解說或思考過程。',
].join('\n');

export const AAC_FEW_SHOT_MESSAGES: readonly SlmChatMessage[] = [
  // Shot 1: Polite hospital request (avoids inventing temperature like 暖/凍)
  { role: 'user' as const, content: '場景：醫院病房｜詞彙：唔該、姑娘、飲水' },
  {
    role: 'assistant' as const,
    content: [
      '唔該姑娘，我想飲杯水。',
      '唔該姑娘，可以幫我斟杯水嗎？',
      '姑娘唔該，我想飲少少水呀。',
    ].join('\n'),
  },
  // Shot 2: Dining request
  { role: 'user' as const, content: '場景：食飯飲茶｜詞彙：我、想、飲奶茶、走冰' },
  {
    role: 'assistant' as const,
    content: [
      '我想要一杯奶茶走冰，唔該。',
      '唔該幫我叫杯奶茶走冰呀。',
      '我想飲杯奶茶，要走冰唔該晒。',
    ].join('\n'),
  },
  // Shot 3: Out-of-order / fragmented keywords (common in expressive aphasia)
  { role: 'user' as const, content: '場景：屋企日常｜詞彙：痛、頭、暈、想、瞓' },
  {
    role: 'assistant' as const,
    content: [
      '我個頭好痛又有啲暈，我想瞓陣先。',
      '我依家頭痛頭暈，想抖一抖瞓覺。',
      '我覺得個頭好痛好暈，想瞓陣呀。',
    ].join('\n'),
  },
];

export const SLM_PRESET_PROMPT_PROFILES: Record<SlmPresetId, SlmPresetPromptProfile> = {
  lightweight: {
    preset: 'lightweight',
    profileSummary: '第一身患者口語・3組示例含倒裝重組・低隨機度（適合 0.6B／WASM）',
    defaultSystemPrompt: AAC_PATIENT_ROLE_PROMPT,
    fewShot: AAC_FEW_SHOT_MESSAGES,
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
    profileSummary: '第一身患者口語・3組示例含倒裝重組・均衡準確（適合 0.8B）',
    defaultSystemPrompt: AAC_PATIENT_ROLE_PROMPT,
    fewShot: AAC_FEW_SHOT_MESSAGES,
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
    profileSummary: '第一身患者口語・3組示例含倒裝重組・自然流暢（適合 1.7B WebGPU）',
    defaultSystemPrompt: AAC_PATIENT_ROLE_PROMPT,
    fewShot: AAC_FEW_SHOT_MESSAGES,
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
