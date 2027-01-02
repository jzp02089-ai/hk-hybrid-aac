import { describe, expect, it } from 'vitest';
import {
  AAC_FEW_SHOT_MESSAGES,
  AAC_PATIENT_ROLE_PROMPT,
  DEFAULT_PRESET_PROMPTS,
  SLM_PRESET_PROMPT_PROFILES,
  buildSlmMessages,
  getPresetPromptProfile,
  resolvePresetSystemPrompt,
} from '../engine/slmPrompts';
import { findSimplifiedChars, sanitizeSlmCandidates } from '../engine/zhHkGuard';
import { SLM_PRESET_IDS } from '../types/aac';

describe('slmPrompts patient-role prompt and 3-shot examples', () => {
  it('uses AAC_PATIENT_ROLE_PROMPT and all 3 shots across all presets with distinct decoding configs', () => {
    for (const id of SLM_PRESET_IDS) {
      const profile = getPresetPromptProfile(id);
      expect(DEFAULT_PRESET_PROMPTS[id]).toBe(AAC_PATIENT_ROLE_PROMPT);
      expect(profile.defaultSystemPrompt).toBe(AAC_PATIENT_ROLE_PROMPT);
      expect(profile.fewShot).toBe(AAC_FEW_SHOT_MESSAGES);
      expect(profile.fewShot).toHaveLength(6);
    }

    const lightweight = getPresetPromptProfile('lightweight');
    const balanced = getPresetPromptProfile('balanced');
    const quality = getPresetPromptProfile('quality');

    expect(lightweight.decoding.temperature).toBeLessThan(balanced.decoding.temperature);
    expect(balanced.decoding.temperature).toBeLessThan(quality.decoding.temperature);
    expect(lightweight.decoding.max_new_tokens).toBeLessThan(balanced.decoding.max_new_tokens);
    expect(balanced.decoding.max_new_tokens).toBeLessThan(quality.decoding.max_new_tokens);
  });

  it('includes the out-of-order aphasia example and avoids inventing temperature in Shot 1', () => {
    expect(AAC_FEW_SHOT_MESSAGES[0]).toEqual({
      role: 'user',
      content: '場景：醫院病房｜詞彙：唔該、姑娘、飲水',
    });
    expect(AAC_FEW_SHOT_MESSAGES[1].content).not.toMatch(/[暖凍]/);

    expect(AAC_FEW_SHOT_MESSAGES[4]).toEqual({
      role: 'user',
      content: '場景：屋企日常｜詞彙：痛、頭、暈、想、瞓',
    });
    expect(AAC_FEW_SHOT_MESSAGES[5].content).toBe(
      [
        '我個頭好痛又有啲暈，我想瞓陣先。',
        '我依家頭痛頭暈，想抖一抖瞓覺。',
        '我覺得個頭好痛好暈，想瞓陣呀。',
      ].join('\n'),
    );
  });

  it('passes zhHkGuard unchanged for every few-shot assistant turn', () => {
    for (const msg of AAC_FEW_SHOT_MESSAGES) {
      if (msg.role === 'assistant') {
        expect(sanitizeSlmCandidates(msg.content, 3)).toEqual(msg.content.split('\n'));
      }
    }
  });

  it('contains zero Simplified Chinese across prompt, few-shot turns, and summaries', () => {
    expect(findSimplifiedChars(AAC_PATIENT_ROLE_PROMPT)).toEqual([]);
    for (const msg of AAC_FEW_SHOT_MESSAGES) {
      expect(findSimplifiedChars(msg.content)).toEqual([]);
    }
    for (const id of SLM_PRESET_IDS) {
      const profile = SLM_PRESET_PROMPT_PROFILES[id];
      expect(findSimplifiedChars(profile.profileSummary)).toEqual([]);
      expect(findSimplifiedChars(profile.defaultSystemPrompt)).toEqual([]);
    }
  });

  it('resolves custom prompt overrides with fallback to the preset default', () => {
    expect(resolvePresetSystemPrompt('balanced', {})).toBe(AAC_PATIENT_ROLE_PROMPT);
    expect(resolvePresetSystemPrompt('balanced', { balanced: '   ' })).toBe(
      AAC_PATIENT_ROLE_PROMPT,
    );
    expect(resolvePresetSystemPrompt('balanced', { balanced: '自訂提示詞' })).toBe('自訂提示詞');
    expect(resolvePresetSystemPrompt('quality', { balanced: '自訂提示詞' })).toBe(
      AAC_PATIENT_ROLE_PROMPT,
    );
  });

  it('builds chat messages with custom override, personalEntities, 3-shot examples, and scenario turn', () => {
    const messages = buildSlmMessages({
      preset: 'quality',
      scenario: 'hospital',
      tokens: ['唔該', '幫我'],
      personalEntities: ['阿明', ' '],
      customSystemPrompt: '請保持極短廣東話回覆。',
    });

    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('請保持極短廣東話回覆。');
    expect(messages[0].content).toContain('個人常用名稱（有需要時自然用）：阿明');
    // 1 system + 6 few-shot + 1 live user turn
    expect(messages).toHaveLength(8);
    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: '場景：醫院病房｜詞彙：唔該、幫我',
    });
  });

  it('includes all 3 few-shot examples when building lightweight messages', () => {
    const messages = buildSlmMessages({
      preset: 'lightweight',
      scenario: 'dining',
      tokens: ['飲水'],
    });
    // 1 system + 6 few-shot + 1 live user turn
    expect(messages).toHaveLength(8);
    expect(messages[0].content).toBe(AAC_PATIENT_ROLE_PROMPT);
    expect(messages[0].content).not.toContain('個人常用名稱');
  });
});
