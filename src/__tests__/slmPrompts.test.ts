import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRESET_PROMPTS,
  SLM_PRESET_PROMPT_PROFILES,
  buildSlmMessages,
  getPresetPromptProfile,
  resolvePresetSystemPrompt,
} from '../engine/slmPrompts';
import { findSimplifiedChars } from '../engine/zhHkGuard';
import { SLM_PRESET_IDS } from '../types/aac';

describe('slmPrompts per-preset profiles', () => {
  it('defines distinct default system prompts and decoding configs for all 3 presets', () => {
    const prompts = new Set(SLM_PRESET_IDS.map((id) => DEFAULT_PRESET_PROMPTS[id]));
    expect(prompts.size).toBe(3);

    const lightweight = getPresetPromptProfile('lightweight');
    const balanced = getPresetPromptProfile('balanced');
    const quality = getPresetPromptProfile('quality');

    expect(lightweight.decoding.temperature).toBeLessThan(balanced.decoding.temperature);
    expect(balanced.decoding.temperature).toBeLessThan(quality.decoding.temperature);
    expect(lightweight.decoding.max_new_tokens).toBeLessThan(balanced.decoding.max_new_tokens);
    expect(balanced.decoding.max_new_tokens).toBeLessThan(quality.decoding.max_new_tokens);

    // Compact 2-shot (4 turns) for WASM lightweight vs 3-shot (6 turns) for balanced/quality.
    expect(lightweight.fewShot).toHaveLength(4);
    expect(balanced.fewShot).toHaveLength(6);
    expect(quality.fewShot).toHaveLength(6);
  });

  it('contains zero Simplified Chinese across all built-in prompts, summaries, and few-shot turns', () => {
    for (const id of SLM_PRESET_IDS) {
      const profile = SLM_PRESET_PROMPT_PROFILES[id];
      expect(findSimplifiedChars(profile.profileSummary)).toEqual([]);
      expect(findSimplifiedChars(profile.defaultSystemPrompt)).toEqual([]);
      for (const msg of profile.fewShot) {
        expect(findSimplifiedChars(msg.content)).toEqual([]);
      }
    }
  });

  it('resolves custom prompt overrides with fallback to the preset default', () => {
    expect(resolvePresetSystemPrompt('balanced', {})).toBe(DEFAULT_PRESET_PROMPTS.balanced);
    expect(resolvePresetSystemPrompt('balanced', { balanced: '   ' })).toBe(
      DEFAULT_PRESET_PROMPTS.balanced,
    );
    expect(resolvePresetSystemPrompt('balanced', { balanced: '自訂提示詞' })).toBe('自訂提示詞');
    expect(resolvePresetSystemPrompt('quality', { balanced: '自訂提示詞' })).toBe(
      DEFAULT_PRESET_PROMPTS.quality,
    );
  });

  it('builds chat messages with custom override, personalEntities, few-shot count, and scenario turn', () => {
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

  it('uses compact 2-shot examples when building lightweight messages', () => {
    const messages = buildSlmMessages({
      preset: 'lightweight',
      scenario: 'dining',
      tokens: ['飲水'],
    });
    // 1 system + 4 few-shot + 1 live user turn
    expect(messages).toHaveLength(6);
    expect(messages[0].content).toBe(DEFAULT_PRESET_PROMPTS.lightweight);
    expect(messages[0].content).not.toContain('個人常用名稱');
  });
});
