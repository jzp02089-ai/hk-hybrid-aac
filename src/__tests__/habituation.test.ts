import { describe, expect, it } from 'vitest';
import { createSeedTransitions } from '../data/seedVocabulary';
import {
  MIN_RECENCY_FACTOR,
  RECENCY_HALF_LIFE_HOURS,
  SCENARIO_BONUS,
  applyTransitionTapInMemory,
  rankNextWords,
  recencyDecay,
  scoreTransition,
} from '../engine/habituation';
import { START_TOKEN, type TransitionRecord } from '../types/aac';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

function edge(
  scenario: TransitionRecord['scenario'],
  prevWord: string,
  nextWord: string,
  weight: number,
  lastUsed = NOW,
): TransitionRecord {
  return { id: `${scenario}::${prevWord}::${nextWord}`, scenario, prevWord, nextWord, weight, lastUsed };
}

describe('recencyDecay', () => {
  it('is 1 for just-used words', () => {
    expect(recencyDecay(NOW, NOW)).toBe(1);
  });

  it('halves after one half-life', () => {
    const d = recencyDecay(NOW - RECENCY_HALF_LIFE_HOURS * HOUR, NOW);
    expect(d).toBeCloseTo(0.5, 5);
  });

  it('decreases monotonically and never drops below the floor', () => {
    const a = recencyDecay(NOW - 10 * HOUR, NOW);
    const b = recencyDecay(NOW - 100 * HOUR, NOW);
    expect(b).toBeLessThan(a);
    expect(recencyDecay(NOW - 100_000 * HOUR, NOW)).toBe(MIN_RECENCY_FACTOR);
  });

  it('treats future timestamps as fresh', () => {
    expect(recencyDecay(NOW + HOUR, NOW)).toBe(1);
  });
});

describe('scoreTransition / scenario boost', () => {
  it('adds the scenario bonus only for the active scenario', () => {
    const inScenario = edge('hospital', 'x', 'y', 3);
    const other = edge('home', 'x', 'y', 3);
    expect(scoreTransition(inScenario, 'hospital', NOW)).toBe(3 + SCENARIO_BONUS);
    expect(scoreTransition(other, 'hospital', NOW)).toBe(3);
  });

  it('lets an active-scenario edge beat a slightly heavier edge from another scenario', () => {
    const ranked = rankNextWords(
      [edge('home', START_TOKEN, '甲', 5), edge('hospital', START_TOKEN, '乙', 3)],
      START_TOKEN,
      'hospital',
      { now: NOW, limit: 2 },
    );
    expect(ranked.map((r) => r.word)).toEqual(['乙', '甲']);
  });
});

describe('rankNextWords', () => {
  it('orders by weight * recency decay', () => {
    const transitions = [
      edge('hospital', '我', '想', 10, NOW - 5 * RECENCY_HALF_LIFE_HOURS * HOUR), // stale
      edge('hospital', '我', '好', 4, NOW), // fresh
    ];
    const ranked = rankNextWords(transitions, '我', 'hospital', { now: NOW });
    expect(ranked[0].word).toBe('好');
    expect(ranked[1].word).toBe('想');
  });

  it('only returns edges leaving prevWord and keeps the best edge per word', () => {
    const transitions = [
      edge('hospital', '我', '想', 2),
      edge('home', '我', '想', 9),
      edge('hospital', '好', '痛', 50),
    ];
    const ranked = rankNextWords(transitions, '我', 'hospital', { now: NOW, limit: 3 });
    const wants = ranked.filter((r) => r.word === '想');
    expect(wants).toHaveLength(1);
    expect(wants[0].weight).toBe(9); // home: 9 > hospital: 2 + bonus(4) = 6
    expect(ranked.some((r) => r.word === '痛')).toBe(false); // other prevWord edges ignored
  });

  it('pads to 12 buttons from core fallback words and marks them as fallback', () => {
    const ranked = rankNextWords([edge('dining', '我', '想', 3)], '我', 'dining', { now: NOW });
    expect(ranked).toHaveLength(12);
    expect(ranked[0]).toMatchObject({ word: '想', isFallback: false });
    expect(ranked.slice(1).every((r) => r.isFallback)).toBe(true);
    expect(new Set(ranked.map((r) => r.word)).size).toBe(12);
    expect(ranked.some((r) => r.word === '我')).toBe(false); // never pads prevWord
  });

  it('excludes requested words', () => {
    const ranked = rankNextWords([edge('home', '我', '想', 3), edge('home', '我', '好', 2)], '我', 'home', {
      now: NOW,
      excludeWords: ['想'],
    });
    expect(ranked.some((r) => r.word === '想')).toBe(false);
  });

  it('seed graph starts from 我/唔該/想/好/請問 in every scenario', () => {
    const seeds = createSeedTransitions(NOW);
    for (const scenario of ['hospital', 'home', 'dining'] as const) {
      const words = rankNextWords(seeds, START_TOKEN, scenario, { now: NOW, limit: 12 }).map((r) => r.word);
      for (const w of ['我', '唔該', '想', '好', '請問']) expect(words).toContain(w);
    }
  });

  it('ranks 500 edges in well under 5 ms', () => {
    const many: TransitionRecord[] = [];
    for (let i = 0; i < 500; i++) many.push(edge('hospital', '我', `詞${i}`, (i % 17) + 1, NOW - i * HOUR));
    rankNextWords(many, '我', 'hospital', { now: NOW }); // warm-up
    const t0 = performance.now();
    rankNextWords(many, '我', 'hospital', { now: NOW });
    expect(performance.now() - t0).toBeLessThan(5);
  });
});

describe('applyTransitionTapInMemory', () => {
  it('increments an existing edge without mutating the input', () => {
    const original = [edge('hospital', '我', '想', 2, NOW - HOUR)];
    const { nextTransitions, updatedRecord } = applyTransitionTapInMemory(original, 'hospital', '我', '想', NOW);
    expect(updatedRecord.weight).toBe(3);
    expect(updatedRecord.lastUsed).toBe(NOW);
    expect(nextTransitions[0]).toEqual(updatedRecord);
    expect(original[0].weight).toBe(2);
  });

  it('creates a new edge with weight 1', () => {
    const { nextTransitions, updatedRecord } = applyTransitionTapInMemory([], 'home', START_TOKEN, '我', NOW);
    expect(updatedRecord).toMatchObject({ id: `home::${START_TOKEN}::我`, weight: 1, lastUsed: NOW });
    expect(nextTransitions).toHaveLength(1);
  });

  it('boosts the tapped word in the next ranking', () => {
    const base = [edge('home', '我', '想', 3), edge('home', '我', '好', 3)];
    const { nextTransitions } = applyTransitionTapInMemory(base, 'home', '我', '好', NOW);
    const ranked = rankNextWords(nextTransitions, '我', 'home', { now: NOW });
    expect(ranked[0].word).toBe('好');
  });
});
