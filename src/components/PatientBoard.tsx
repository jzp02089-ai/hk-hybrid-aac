import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { incrementTransitionWeight } from '../db/aacDb';
import { applyTransitionTapInMemory, rankNextWords } from '../engine/habituation';
import { speakZhHk } from '../services/tts';
import {
  SCENARIOS,
  START_TOKEN,
  type AppSettings,
  type CandidateDisplayItem,
  type ScenarioId,
  type SlmRuntimeBadge,
  type TransitionRecord,
} from '../types/aac';
import type { ISlmClient } from '../workers/slmClient';
import { CandidateBar, type CandidateBarState } from './CandidateBar';
import { TokenStrip } from './TokenStrip';
import { WordGrid } from './WordGrid';

const AUTO_EXPAND_DEBOUNCE_MS = 600;
const MAX_CANDIDATES = 6;

export interface PatientBoardProps {
  transitions: TransitionRecord[];
  settings: AppSettings;
  badge: SlmRuntimeBadge;
  slmClient: ISlmClient;
  onTransitionsChange: (next: TransitionRecord[]) => void;
  onScenarioChange: (scenario: ScenarioId) => void;
  onOpenCaregiver: () => void;
}

const BADGE_TONE: Record<SlmRuntimeBadge['status'], string> = {
  idle: 'border-slate-700 bg-slate-100 text-slate-900',
  loading: 'border-amber-800 bg-amber-100 text-amber-950',
  ready: 'border-emerald-800 bg-emerald-100 text-emerald-950',
  generating: 'border-sky-800 bg-sky-100 text-sky-950',
  error: 'border-rose-800 bg-rose-100 text-rose-950',
  stub: 'border-slate-700 bg-slate-100 text-slate-900',
};

export function PatientBoard({
  transitions,
  settings,
  badge,
  slmClient,
  onTransitionsChange,
  onScenarioChange,
  onOpenCaregiver,
}: PatientBoardProps): ReactElement {
  const [tokens, setTokens] = useState<string[]>([]);
  const [candidates, setCandidates] = useState<CandidateDisplayItem[]>([]);
  const [barState, setBarState] = useState<CandidateBarState>('idle');
  const [barMessage, setBarMessage] = useState<string | undefined>(undefined);

  const requestSeq = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isModelLoaded =
    badge.activePreset !== null && (badge.status === 'ready' || badge.status === 'generating');

  const isModelLoadedRef = useRef(isModelLoaded);
  const activePresetRef = useRef(badge.activePreset);
  const prevModelLoadedRef = useRef(isModelLoaded);
  const tokensRef = useRef(tokens);
  const candidatesRef = useRef(candidates);
  const barStateRef = useRef(barState);
  const tier2EnabledRef = useRef(settings.tier2Enabled);

  useEffect(() => {
    isModelLoadedRef.current = isModelLoaded;
    activePresetRef.current = badge.activePreset;
    tokensRef.current = tokens;
    candidatesRef.current = candidates;
    barStateRef.current = barState;
    tier2EnabledRef.current = settings.tier2Enabled;
  }, [isModelLoaded, badge.activePreset, tokens, candidates, barState, settings.tier2Enabled]);

  const scenario = settings.activeScenario;
  const prevWord = tokens.length > 0 ? tokens[tokens.length - 1] : START_TOKEN;

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      globalThis.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  // Tier 1: purely synchronous ranking — no SLM, no IndexedDB access here.
  const ranked = useMemo(
    () => rankNextWords(transitions, prevWord, scenario),
    [transitions, prevWord, scenario],
  );
  const visibleTier1Words = useMemo(() => ranked.map((item) => item.word), [ranked]);
  const visibleTier1WordsRef = useRef<string[]>(visibleTier1Words);

  useEffect(() => {
    visibleTier1WordsRef.current = visibleTier1Words;
  }, [visibleTier1Words]);

  const displayedCandidates = useMemo(() => {
    const blocked = new Set([...tokens, ...visibleTier1Words]);
    const seen = new Set<string>();
    const out: CandidateDisplayItem[] = [];
    for (const item of candidates) {
      if (blocked.has(item.text) || seen.has(item.text)) continue;
      seen.add(item.text);
      out.push(item);
      if (out.length >= MAX_CANDIDATES) break;
    }
    return out;
  }, [candidates, tokens, visibleTier1Words]);

  const autoLoadedRef = useRef(false);

  // Background auto-load on startup when enabled (runs once per mount or re-enable).
  useEffect(() => {
    if (!settings.autoLoadSlm) {
      autoLoadedRef.current = false;
      return;
    }
    if (settings.tier2Enabled && badge.status === 'idle' && !autoLoadedRef.current) {
      autoLoadedRef.current = true;
      void slmClient.load().catch(() => undefined);
    }
  }, [settings.tier2Enabled, settings.autoLoadSlm, badge.status, slmClient]);

  const runExpand = useCallback(
    async (targetTokens: readonly string[]) => {
      if (targetTokens.length === 0 || !tier2EnabledRef.current) return;
      clearDebounce();
      const seq = ++requestSeq.current;
      setBarState('loading');
      setBarMessage(undefined);
      const activePreset = activePresetRef.current ?? settings.slmPreset;
      const customPrompt =
        settings.presetPrompts[activePreset]?.trim() ||
        settings.presetPrompts[settings.slmPreset]?.trim() ||
        undefined;
      try {
        const result = await slmClient.expand({
          preset: settings.slmPreset,
          scenario,
          tokens: targetTokens,
          excludeWords: visibleTier1WordsRef.current,
          personalEntities: settings.personalEntities.map((e) => e.label),
          ...(customPrompt ? { systemPrompt: customPrompt } : {}),
        });
        if (seq !== requestSeq.current || result.source === 'aborted') return;
        if (result.candidates.length === 0) {
          setCandidates([]);
          setBarState('empty');
          setBarMessage('暫未有額外補充詞彙，可用「讀出已揀詞彙」');
          return;
        }
        setCandidates(result.candidates);
        setBarState('ready');
      } catch {
        if (seq !== requestSeq.current) return;
        setCandidates([]);
        setBarState('error');
        setBarMessage('生成失敗，請用「讀出已揀詞彙」');
      }
    },
    [
      clearDebounce,
      slmClient,
      settings.slmPreset,
      settings.personalEntities,
      settings.presetPrompts,
      scenario,
    ],
  );

  // Cache-first lookup + 600 ms debounced auto-suggest on token/scenario/preset change.
  // Intentionally excludes `badge.status` and `visibleTier1Words` so updates never abort in-flight runs.
  useEffect(() => {
    clearDebounce();
    slmClient.abort();
    const seq = ++requestSeq.current;
    setCandidates([]);
    setBarState('idle');
    setBarMessage(undefined);

    if (tokens.length === 0) return;

    void slmClient
      .lookupCache(scenario, tokens, settings.slmPreset, visibleTier1WordsRef.current)
      .then((items) => {
        if (seq !== requestSeq.current) return;
        if (items.length > 0) {
          setCandidates(items);
          setBarState('ready');
          return;
        }
        if (tokens.length >= 1 && settings.tier2Enabled && isModelLoadedRef.current) {
          debounceTimerRef.current = globalThis.setTimeout(() => {
            debounceTimerRef.current = null;
            void runExpand(tokens);
          }, AUTO_EXPAND_DEBOUNCE_MS);
        }
      })
      .catch(() => undefined);

    return () => {
      clearDebounce();
      slmClient.abort();
    };
  }, [tokens, scenario, settings.slmPreset, settings.tier2Enabled, slmClient, clearDebounce, runExpand]);

  // If the model finishes loading while >= 1 token is already selected with no candidates, trigger debounce once.
  useEffect(() => {
    const becameLoaded = !prevModelLoadedRef.current && isModelLoaded;
    prevModelLoadedRef.current = isModelLoaded;
    if (!becameLoaded) return;
    if (
      tokensRef.current.length >= 1 &&
      tier2EnabledRef.current &&
      candidatesRef.current.length === 0 &&
      barStateRef.current === 'idle'
    ) {
      clearDebounce();
      const snapshot = [...tokensRef.current];
      debounceTimerRef.current = globalThis.setTimeout(() => {
        debounceTimerRef.current = null;
        void runExpand(snapshot);
      }, AUTO_EXPAND_DEBOUNCE_MS);
    }
  }, [isModelLoaded, clearDebounce, runExpand]);

  const reinforceTransition = useCallback(
    (fromWord: string, word: string) => {
      const { nextTransitions, updatedRecord } = applyTransitionTapInMemory(
        transitions,
        scenario,
        fromWord,
        word,
      );
      setTokens((current) => [...current, word]);
      onTransitionsChange(nextTransitions);
      // Async persistence — never blocks the synchronous UI update above.
      void incrementTransitionWeight(
        updatedRecord.scenario,
        updatedRecord.prevWord,
        updatedRecord.nextWord,
        updatedRecord.lastUsed,
      ).catch((error: unknown) => console.error('儲存失敗', error));
    },
    [transitions, scenario, onTransitionsChange],
  );

  const handleTapWord = useCallback(
    (word: string) => {
      reinforceTransition(prevWord, word);
    },
    [reinforceTransition, prevWord],
  );

  const speak = useCallback(
    (text: string) => {
      speakZhHk(text, { rate: settings.ttsRate, voiceURI: settings.ttsVoiceURI });
    },
    [settings.ttsRate, settings.ttsVoiceURI],
  );

  const handleExpand = useCallback(() => {
    if (tokens.length === 0 || !isModelLoadedRef.current) return;
    void runExpand(tokens);
  }, [tokens, runExpand]);

  // Tapping an AI word chip appends it and teaches Tier 1 permanently via IndexedDB without speaking.
  const handlePickCandidate = useCallback(
    (item: CandidateDisplayItem) => {
      reinforceTransition(prevWord, item.text);
    },
    [reinforceTransition, prevWord],
  );

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-3 p-3">
      <header className="flex flex-wrap items-stretch gap-2" aria-label="頂部工具列">
        <nav aria-label="情境切換" className="flex flex-1 flex-wrap gap-2">
          {SCENARIOS.map((s) => {
            const active = s.id === scenario;
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={active}
                onClick={() => onScenarioChange(s.id)}
                className={`min-h-[56px] min-w-[56px] flex-1 rounded-xl border-2 px-4 text-lg font-bold ${
                  active
                    ? 'border-slate-950 bg-slate-950 text-white'
                    : 'border-slate-800 bg-white text-slate-950 hover:bg-slate-100'
                }`}
              >
                <span aria-hidden="true">{s.emoji} </span>
                {s.label}
              </button>
            );
          })}
        </nav>
        <div
          role="status"
          aria-live="polite"
          data-testid="slm-badge"
          title={badge.fallbackReason ?? badge.label}
          className={`flex min-h-[56px] min-w-[56px] items-center rounded-xl border-2 px-3 text-base font-semibold ${BADGE_TONE[badge.status]}`}
        >
          {badge.label}
        </div>
        <button
          type="button"
          onClick={onOpenCaregiver}
          className="min-h-[56px] min-w-[56px] rounded-xl border-2 border-indigo-950 bg-indigo-900 px-4 text-lg font-bold text-white hover:bg-indigo-950"
        >
          照護者模式
        </button>
      </header>

      <TokenStrip
        tokens={tokens}
        isExpanding={barState === 'loading'}
        tier2Enabled={settings.tier2Enabled}
        tier2Ready={isModelLoaded}
        onRemoveToken={(index) => setTokens((cur) => cur.filter((_, i) => i !== index))}
        onSpeakLiteral={() => speak(tokens.join(''))}
        onExpand={() => void handleExpand()}
        onClear={() => setTokens([])}
      />

      <CandidateBar
        state={barState}
        candidates={displayedCandidates}
        message={barMessage}
        onPick={handlePickCandidate}
      />

      <WordGrid words={ranked} onTapWord={handleTapWord} />
    </div>
  );
}
