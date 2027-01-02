import { describe, expect, it } from 'vitest';
import {
  AAC_WORD_CHOICE_FEW_SHOT,
  AAC_WORD_CHOICE_SYSTEM_PROMPT,
  DEFAULT_PRESET_PROMPTS,
  SLM_PRESET_PROMPT_PROFILES,
  buildSlmMessages,
  buildWordChoiceUserMessage,
  getPresetPromptProfile,
  resolvePresetSystemPrompt,
} from '../engine/slmPrompts';
import { findSimplifiedChars, sanitizeWordChips } from '../engine/zhHkGuard';
import { SLM_PRESET_IDS } from '../types/aac';

describe('slmPrompts word-choice prompt and 3-shot examples', () => {
  it('uses AAC_WORD_CHOICE_SYSTEM_PROMPT, 3-shot examples, and short word-list decoding across all presets', () => {
    for (const id of SLM_PRESET_IDS) {
      const profile = getPresetPromptProfile(id);
      expect(DEFAULT_PRESET_PROMPTS[id]).toBe(AAC_WORD_CHOICE_SYSTEM_PROMPT);
      expect(profile.defaultSystemPrompt).toBe(AAC_WORD_CHOICE_SYSTEM_PROMPT);
      expect(profile.fewShot).toBe(AAC_WORD_CHOICE_FEW_SHOT);
      expect(profile.fewShot).toHaveLength(6);
      expect(profile.decoding).toEqual({
        max_new_tokens: 36,
        do_sample: true,
        temperature: 0.7,
        top_p: 0.8,
        repetition_penalty: 1.1,
      });
    }
  });

  it('passes sanitizeWordChips unchanged for all 8 chips in every few-shot assistant turn', () => {
    for (const msg of AAC_WORD_CHOICE_FEW_SHOT) {
      if (msg.role === 'assistant') {
        expect(sanitizeWordChips(msg.content, [], [], 8)).toEqual(msg.content.split('\n'));
      }
    }
  });

  it('formats buildWordChoiceUserMessage with capped excludeWords and optional personalEntities', () => {
    expect(buildWordChoiceUserMessage('醫院病房', ['唔該'], [])).toBe(
      '場景：醫院病房｜已揀：唔該｜畫面已有：無',
    );
    expect(
      buildWordChoiceUserMessage(
        '醫院病房',
        ['唔該', '幫手'],
        Array.from({ length: 15 }, (_, i) => `詞${i}`),
        ['阿明', ' ', '暖水壺'],
      ),
    ).toBe(
      '場景：醫院病房｜已揀：唔該、幫手｜畫面已有：詞0、詞1、詞2、詞3、詞4、詞5、詞6、詞7、詞8、詞9、詞10、詞11｜常用人名／事物：阿明、暖水壺',
    );
  });

  it('contains zero Simplified Chinese across prompt, few-shot turns, and summaries', () => {
    expect(findSimplifiedChars(AAC_WORD_CHOICE_SYSTEM_PROMPT)).toEqual([]);
    for (const msg of AAC_WORD_CHOICE_FEW_SHOT) {
      expect(findSimplifiedChars(msg.content)).toEqual([]);
    }
    for (const id of SLM_PRESET_IDS) {
      const profile = SLM_PRESET_PROMPT_PROFILES[id];
      expect(findSimplifiedChars(profile.profileSummary)).toEqual([]);
      expect(findSimplifiedChars(profile.defaultSystemPrompt)).toEqual([]);
    }
  });

  it('resolves custom prompt overrides with fallback to the preset default', () => {
    expect(resolvePresetSystemPrompt('balanced', {})).toBe(AAC_WORD_CHOICE_SYSTEM_PROMPT);
    expect(resolvePresetSystemPrompt('balanced', { balanced: '   ' })).toBe(
      AAC_WORD_CHOICE_SYSTEM_PROMPT,
    );
    expect(resolvePresetSystemPrompt('balanced', { balanced: '自訂提示詞' })).toBe('自訂提示詞');
  });

  it('builds chat messages including excludeWords and personalEntities in the user turn', () => {
    const messages = buildSlmMessages({
      preset: 'balanced',
      scenario: 'dining',
      tokens: ['想飲', '奶茶'],
      excludeWords: ['走冰', '熱'],
      personalEntities: ['阿芳'],
      customSystemPrompt: '請提供額外短詞。',
    });

    expect(messages).toHaveLength(8);
    expect(messages[0]).toEqual({ role: 'system', content: '請提供額外短詞。' });
    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: '場景：食飯飲茶｜已揀：想飲、奶茶｜畫面已有：走冰、熱｜常用人名／事物：阿芳',
    });
  });
});
