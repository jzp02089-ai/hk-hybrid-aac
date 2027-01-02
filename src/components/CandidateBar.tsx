import type { ReactElement } from 'react';
import type { CandidateDisplayItem } from '../types/aac';

export type CandidateBarState = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export interface CandidateBarProps {
  state: CandidateBarState;
  candidates: CandidateDisplayItem[];
  message?: string;
  onPick: (item: CandidateDisplayItem) => void;
}

const MAX_SLOTS = 6;

const SOURCE_LABEL: Record<CandidateDisplayItem['source'], string> = {
  accepted: '常用',
  auto: '快取',
  slm: 'AI',
};

const SLOT_CLASS =
  'flex h-full min-h-[56px] min-w-[56px] w-full items-center justify-center gap-1.5 overflow-hidden rounded-xl border-2 px-2.5 text-center';

/**
 * Fixed-height 6-slot AI補充詞彙 tray displaying complementary 1–5 char word
 * chips with distinct indigo styling so patients differentiate them from Tier 1
 * habituated words. Never changes height across idle / loading / empty / error.
 */
export function CandidateBar({ state, candidates, message, onPick }: CandidateBarProps): ReactElement {
  const unique: CandidateDisplayItem[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (!item.text || seen.has(item.text)) continue;
    seen.add(item.text);
    unique.push(item);
    if (unique.length >= MAX_SLOTS) break;
  }

  const slots = Array.from({ length: MAX_SLOTS }, (_, i) => unique[i] ?? null);
  const statusText =
    state === 'loading'
      ? '搵緊補充詞彙…'
      : state === 'error'
        ? (message ?? '暫時未能提供補充詞彙')
        : state === 'empty'
          ? (message ?? '暫未有額外補充詞彙')
          : state === 'ready' && unique.length > 0
            ? '點擊直接加入已揀詞彙'
            : '揀字後自動顯示額外詞彙';

  return (
    <section
      aria-label="AI 補充詞彙"
      aria-busy={state === 'loading'}
      data-testid="candidate-bar"
      className="flex h-[256px] shrink-0 flex-col gap-2 overflow-hidden rounded-2xl border-2 border-indigo-900 bg-indigo-50/80 p-2.5 sm:h-[188px] lg:h-[124px]"
    >
      <div className="flex h-6 shrink-0 items-center justify-between gap-2 px-1">
        <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-indigo-950">
          <span className="rounded-md bg-indigo-900 px-1.5 py-0.5 text-xs font-bold text-white">
            AI
          </span>
          <span>AI 補充詞彙</span>
        </span>
        <span className="truncate text-sm font-semibold text-indigo-900">{statusText}</span>
      </div>

      <ul className="grid min-h-0 flex-1 grid-cols-2 grid-rows-3 gap-2 sm:grid-cols-3 sm:grid-rows-2 lg:grid-cols-6 lg:grid-rows-1">
        {slots.map((item, index) => (
          <li key={item ? item.text : `empty-${index}`} className="h-full min-h-0">
            {item ? (
              <button
                type="button"
                onClick={() => onPick(item)}
                aria-label={`AI 補充詞彙：${item.text}`}
                className={`${SLOT_CLASS} border-indigo-900 bg-indigo-100 text-indigo-950 shadow-sm hover:bg-indigo-200 active:bg-indigo-300`}
              >
                <span className="truncate text-xl font-extrabold leading-none">{item.text}</span>
                <span className="shrink-0 rounded-full bg-indigo-900 px-1.5 py-0.5 text-[11px] font-bold leading-none text-white">
                  {SOURCE_LABEL[item.source]}
                </span>
              </button>
            ) : (
              <div
                aria-hidden="true"
                className={`${SLOT_CLASS} border-dashed border-indigo-300 bg-white/60 text-indigo-400 ${
                  state === 'loading' ? 'animate-pulse' : ''
                }`}
              >
                <span className="text-base font-bold">{state === 'loading' ? '…' : '—'}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
