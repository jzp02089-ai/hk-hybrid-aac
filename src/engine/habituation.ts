/**
 * Tier 1 habituation engine: synchronous next-word ranking.
 *
 *   score = weight * recencyDecay(lastUsed) + scenarioBonus
 *
 * Pure functions only — no IndexedDB, no SLM, no async — so each tap stays
 * well under 5 ms and is fully decoupled from Tier 2.
 */
import { CORE_FALLBACK_WORDS, makeTransitionId } from '../data/seedVocabulary';
import type { RankedWordCandidate, ScenarioId, TransitionRecord } from '../types/aac';

export const RECENCY_HALF_LIFE_HOURS = 72;
export const SCENARIO_BONUS = 4;
export const MIN_RECENCY_FACTOR = 0.1;
export const DEFAULT_GRID_SIZE = 12;

const MS_PER_HOUR = 3_600_000;

/** 1.0 when just used, 0.5 after one half-life, floored so learned words never vanish. */
export function recencyDecay(
  lastUsed: number,
  now: number = Date.now(),
  halfLifeHours: number = RECENCY_HALF_LIFE_HOURS,
): number {
  const ageHours = Math.max(0, (now - lastUsed) / MS_PER_HOUR);
  const factor = Math.pow(0.5, ageHours / halfLifeHours);
  return Math.max(MIN_RECENCY_FACTOR, factor);
}

export function scoreTransition(
  record: TransitionRecord,
  activeScenario: ScenarioId,
  now: number = Date.now(),
): number {
  const bonus = record.scenario === activeScenario ? SCENARIO_BONUS : 0;
  return record.weight * recencyDecay(record.lastUsed, now) + bonus;
}

export interface RankOptions {
  limit?: number;
  now?: number;
  /** Words that must not appear (e.g. already-selected tokens). */
  excludeWords?: readonly string[];
}

export function rankNextWords(
  transitions: readonly TransitionRecord[],
  prevWord: string,
  activeScenario: ScenarioId,
  options: RankOptions = {},
): RankedWordCandidate[] {
  const limit = options.limit ?? DEFAULT_GRID_SIZE;
  const now = options.now ?? Date.now();
  const excluded = new Set(options.excludeWords ?? []);

  // Keep the best-scoring edge per nextWord.
  const best = new Map<string, RankedWordCandidate>();
  for (const record of transitions) {
    if (record.prevWord !== prevWord) continue;
    if (excluded.has(record.nextWord)) continue;
    const score = scoreTransition(record, activeScenario, now);
    const existing = best.get(record.nextWord);
    if (!existing || score > existing.score) {
      best.set(record.nextWord, {
        word: record.nextWord,
        weight: record.weight,
        score,
        lastUsed: record.lastUsed,
        isFallback: false,
        recordId: record.id,
      });
    }
  }

  const ranked = Array.from(best.values()).sort(
    (a, b) =>
      b.score - a.score ||
      b.weight - a.weight ||
      b.lastUsed - a.lastUsed ||
      a.word.localeCompare(b.word, 'zh-HK'),
  );
  const result = ranked.slice(0, limit);

  // Pad from core fallback words so the grid is always full.
  if (result.length < limit) {
    const used = new Set(result.map((r) => r.word));
    for (const word of CORE_FALLBACK_WORDS[activeScenario]) {
      if (result.length >= limit) break;
      if (used.has(word) || word === prevWord || excluded.has(word)) continue;
      used.add(word);
      result.push({ word, weight: 0, score: 0, lastUsed: 0, isFallback: true });
    }
  }
  return result;
}

export interface TapUpdate {
  nextTransitions: TransitionRecord[];
  updatedRecord: TransitionRecord;
}

/**
 * Synchronously reflect a tap in the in-memory edge list (new array; input is
 * not mutated). The caller persists `updatedRecord` to IndexedDB asynchronously.
 */
export function applyTransitionTapInMemory(
  transitions: readonly TransitionRecord[],
  scenario: ScenarioId,
  prevWord: string,
  nextWord: string,
  now: number = Date.now(),
): TapUpdate {
  const id = makeTransitionId(scenario, prevWord, nextWord);
  const index = transitions.findIndex((t) => t.id === id);
  if (index === -1) {
    const updatedRecord: TransitionRecord = {
      id,
      scenario,
      prevWord,
      nextWord,
      weight: 1,
      lastUsed: now,
    };
    return { nextTransitions: [...transitions, updatedRecord], updatedRecord };
  }
  const updatedRecord: TransitionRecord = {
    ...transitions[index],
    weight: transitions[index].weight + 1,
    lastUsed: now,
  };
  const nextTransitions = transitions.slice();
  nextTransitions[index] = updatedRecord;
  return { nextTransitions, updatedRecord };
}
