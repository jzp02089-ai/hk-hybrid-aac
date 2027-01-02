import { describe, expect, it } from 'vitest';
import { createSeedTransitions } from '../data/seedVocabulary';
import {
  SIMPLIFIED_ONLY_CHARS,
  SIMPLIFIED_TO_TRADITIONAL,
  cleanCandidateLine,
  containsSimplifiedChinese,
  findSimplifiedChars,
  normalizeToHkTraditional,
  sanitizeSlmCandidates,
  sanitizeWordChips,
  stripThinkAndFormatting,
} from '../engine/zhHkGuard';

describe('stripThinkAndFormatting', () => {
  it('removes closed <think> blocks (including multi-line)', () => {
    expect(stripThinkAndFormatting('<think>\n分析中\n</think>\n我想飲水')).toBe('我想飲水');
  });

  it('drops a truncated <think> block entirely', () => {
    expect(stripThinkAndFormatting('我想飲水\n<think>仲諗緊')).toBe('我想飲水');
    expect(stripThinkAndFormatting('<think>仲諗緊')).toBe('');
  });

  it('keeps only text after a stray </think>', () => {
    expect(stripThinkAndFormatting('隱藏嘅思考</think>我好痛')).toBe('我好痛');
  });
});

describe('cleanCandidateLine', () => {
  it.each([
    ['1. 我想飲水', '我想飲水'],
    ['2) 唔該幫我', '唔該幫我'],
    ['3、我好痛', '我好痛'],
    ['- 我想去廁所', '我想去廁所'],
    ['• 我想瞓覺', '我想瞓覺'],
    ['一、我想食藥', '我想食藥'],
    ['"我想飲水"', '我想飲水'],
    ['「我想飲水」', '我想飲水'],
    ['1. 「唔該幫我」', '唔該幫我'],
    ['**我好痛**', '我好痛'],
  ])('cleans %s', (input, expected) => {
    expect(cleanCandidateLine(input)).toBe(expected);
  });

  it('does not eat a leading digit that is part of the sentence', () => {
    expect(cleanCandidateLine('2個人')).toBe('2個人');
  });
});

describe('normalizeToHkTraditional', () => {
  it.each([
    ['饮', '飲'],
    ['点', '點'],
    ['帮', '幫'],
    ['药', '藥'],
    ['吗', '嗎'],
    ['个', '個'],
    ['冻', '凍'],
    ['热', '熱'],
    ['头', '頭'],
    ['医', '醫'],
    ['厕', '廁'],
    ['谢', '謝'],
    ['听', '聽'],
    ['没', '沒'],
    ['请', '請'],
    ['问', '問'],
    ['咸', '鹹'],
    ['痒', '癢'],
    ['肿', '腫'],
    ['镜', '鏡'],
  ])('maps %s → %s', (s, t) => {
    expect(normalizeToHkTraditional(s)).toBe(t);
  });

  it('applies HK lexical replacements', () => {
    expect(normalizeToHkTraditional('请开空调')).toBe('請開冷氣');
    expect(normalizeToHkTraditional('我想叫护士')).toBe('我想叫姑娘');
    expect(normalizeToHkTraditional('洗手间')).toBe('洗手間');
    expect(normalizeToHkTraditional('卫生间')).toBe('廁所');
  });

  it('only converts 面 → 麵 in food contexts', () => {
    expect(normalizeToHkTraditional('我想食汤面')).toBe('我想食湯麵');
    expect(normalizeToHkTraditional('炒面')).toBe('炒麵');
    expect(normalizeToHkTraditional('面包')).toBe('麵包');
    expect(normalizeToHkTraditional('出面好凍')).toBe('出面好凍');
    expect(normalizeToHkTraditional('洗面')).toBe('洗面');
    expect(normalizeToHkTraditional('見面')).toBe('見面');
  });

  it('only converts 里 → 裡 after place words, leaves 公里 alone', () => {
    expect(normalizeToHkTraditional('屋里')).toBe('屋裡');
    expect(normalizeToHkTraditional('这里')).toBe('這裡');
    expect(normalizeToHkTraditional('三公里')).toBe('三公里');
  });

  it('keeps authentic Cantonese / Traditional characters untouched', () => {
    const cantonese = '我唔舒服，嘅喺咗佢啲畀俾嘢嚟冇嗰咁攰瞓睇搵拎攞熄較床房窗扇痛茶冷暖甜辣粉粥咳喘累睡醒椅台晒';
    expect(normalizeToHkTraditional(cantonese)).toBe(cantonese);
    expect(containsSimplifiedChinese(cantonese)).toBe(false);
  });

  it('is idempotent', () => {
    const once = normalizeToHkTraditional('我想喝热汤，请给我药');
    expect(normalizeToHkTraditional(once)).toBe(once);
  });

  it('map is well-formed: no identity pairs and no traditional char listed as simplified', () => {
    for (const [s, t] of SIMPLIFIED_TO_TRADITIONAL) {
      expect(s).not.toBe(t);
      expect(SIMPLIFIED_TO_TRADITIONAL.has(t)).toBe(false);
    }
    for (const ch of '唔嘅喺咗佢啲畀俾嘢嚟冇嗰咁攰瞓睇搵拎攞熄較面里床房窗扇痛茶冷暖甜辣粉粥咳喘累睡醒椅沒台晒') {
      expect(SIMPLIFIED_ONLY_CHARS.has(ch)).toBe(false);
    }
  });
});

describe('Simplified detection', () => {
  it('detects Simplified-only characters', () => {
    expect(containsSimplifiedChinese('我想喝热水')).toBe(true); // 热
    expect(findSimplifiedChars('请给我药')).toEqual(expect.arrayContaining(['请', '给', '药']));
  });

  it('flags unmapped Simplified-only characters', () => {
    expect(containsSimplifiedChinese('我好担忧')).toBe(true); // 忧 mapped
    expect(containsSimplifiedChinese('这个医院好大')).toBe(true);
    expect(containsSimplifiedChinese('妈妈')).toBe(true); // 妈 detected but not mapped
  });

  it('accepts Traditional text', () => {
    expect(containsSimplifiedChinese('我想飲熱水，唔該')).toBe(false);
  });
});

describe('sanitizeSlmCandidates', () => {
  it('normalizes a leaked Simplified character instead of dropping the line', () => {
    expect(sanitizeSlmCandidates('我想饮水')).toEqual(['我想飲水']);
  });

  it('rejects lines that still contain unmapped Simplified characters', () => {
    expect(sanitizeSlmCandidates('妈妈喺邊度\n我想飲水')).toEqual(['我想飲水']);
  });

  it('strips <think>, numbering and quotes in one pass', () => {
    const raw = '<think>用廣東話</think>\n1. 「我想飲水」\n2. "唔該幫我開燈"\n- 我好痛';
    expect(sanitizeSlmCandidates(raw)).toEqual(['我想飲水', '唔該幫我開燈', '我好痛']);
  });

  it('enforces 2–28 character length', () => {
    const tooLong = '我'.repeat(29);
    const boundaryLong = '我'.repeat(28);
    expect(sanitizeSlmCandidates(`好\n${tooLong}\n${boundaryLong}\n我好`)).toEqual([boundaryLong, '我好']);
  });

  it('rejects lines without any Chinese characters', () => {
    expect(sanitizeSlmCandidates('OK\n12\n我好')).toEqual(['我好']);
  });

  it('de-duplicates (including after normalization) and keeps at most 3', () => {
    const raw = '我想飲水\n我想饮水\n我想食藥\n我想瞓覺\n我想去廁所\n我想見醫生';
    expect(sanitizeSlmCandidates(raw)).toEqual(['我想飲水', '我想食藥', '我想瞓覺']);
  });

  it('returns [] for empty or reasoning-only output', () => {
    expect(sanitizeSlmCandidates('')).toEqual([]);
    expect(sanitizeSlmCandidates('<think>仲諗緊')).toEqual([]);
  });
});

describe('sanitizeWordChips', () => {
  it('accepts 1 to 5 code-point words and rejects 6+ character entries', () => {
    const raw = ['水', '痛', '凍', '唔舒服', '五個字短語', '超過五個字啦'].join('\n');
    expect(sanitizeWordChips(raw, [], [])).toEqual(['水', '痛', '凍', '唔舒服', '五個字短語']);
  });

  it('rejects multi-clause or full-sentence fragments containing sentence punctuation', () => {
    const raw = ['我想飲水。', '幫我開燈！', '好唔好？', '冷氣；', '止痛藥'].join('\n');
    expect(sanitizeWordChips(raw, [], [])).toEqual(['止痛藥']);
  });

  it('strips closed and unclosed <think> blocks and stray closing tags', () => {
    expect(sanitizeWordChips('<think>\n考慮中\n</think>\n醫生\n冷氣', [], [])).toEqual(['醫生', '冷氣']);
    expect(sanitizeWordChips('電話\n<think>仲諗緊未完', [], [])).toEqual(['電話']);
    expect(sanitizeWordChips('隱藏思考</think>眼鏡\n張被', [], [])).toEqual(['眼鏡', '張被']);
  });

  it('strips markdown code-fence markers while preserving inner words', () => {
    const raw = '```text\n醫生\n冷氣\n張被\n```';
    expect(sanitizeWordChips(raw, [], [])).toEqual(['醫生', '冷氣', '張被']);
  });

  it('splits comma, dunghao, pipe, and slash separators and cleans bullets/quotes', () => {
    const raw = '1. 「醫生」，開燈、冷氣｜張被 / 『廁所』';
    expect(sanitizeWordChips(raw, [], [])).toEqual(['醫生', '開燈', '冷氣', '張被', '廁所']);
  });

  it('deduplicates against selectedTokens, excludeWords, and prior chips (after normalization)', () => {
    const raw = '饮水\n水\n醫生\n医生\n冷氣\n止痛药\n止痛藥\n開燈';
    expect(sanitizeWordChips(raw, ['飲水'], ['水', '醫生'])).toEqual(['冷氣', '止痛藥', '開燈']);
  });

  it('normalizes mapped Simplified words and rejects residual unmapped Simplified or pure ASCII/digits', () => {
    const raw = '药\n妈妈\nOK\n123\n护士\n冷氣';
    expect(sanitizeWordChips(raw, [], [])).toEqual(['藥', '姑娘', '冷氣']);
  });

  it('caps output at maxChips (default 8)', () => {
    const raw = ['醫生', '開燈', '冷氣', '張被', '廁所', '止痛藥', '眼鏡', '電話', '飲品', '枕頭'].join('\n');
    expect(sanitizeWordChips(raw, [], [])).toHaveLength(8);
    expect(sanitizeWordChips(raw, [], [], 6)).toHaveLength(6);
    expect(sanitizeWordChips(raw, [], [], 0)).toEqual([]);
  });
});

describe('seed vocabulary audit', () => {
  it('contains no Simplified characters', () => {
    const offenders = createSeedTransitions().filter(
      (t) => containsSimplifiedChinese(t.prevWord) || containsSimplifiedChinese(t.nextWord),
    );
    expect(offenders).toEqual([]);
  });
});
