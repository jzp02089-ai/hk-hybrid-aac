import type { ReactElement } from 'react';
import type { CandidateDisplayItem } from '../types/aac';

export type CandidateBarState = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export interface CandidateBarProps {
  state: CandidateBarState;
  candidates: CandidateDisplayItem[];
  message?: string;
  onPick: (item: CandidateDisplayItem) => void;
}

const SOURCE_LABEL: Record<CandidateDisplayItem['source'], string> = {
  accepted: '常用',
  auto: 'AI 快取',
  slm: '本機 AI',
};

const SLOT_CLASS =
  'flex h-full min-h-[56px] w-full items-center justify-between gap-2 overflow-hidden rounded-xl border-2 px-4 text-left';

/**
 * Always renders exactly 3 slots inside a fixed-height container so nothing
 * moves while loading / idle / error (motor-accessibility layout stability).
 */
export function CandidateBar({ state, candidates, message, onPick }: CandidateBarProps): ReactElement {
  const slots = [0, 1, 2].map((i) => candidates[i] ?? null);
  const placeholder =
    state === 'loading'
      ? '生成緊句子…'
      : state === 'error'
        ? (message ?? '暫時未能生成句子')
        : state === 'empty'
          ? (message ?? '未有建議句子')
          : '揀字後㩒「AI 擴展句子」';

  return (
    <section
      aria-label="AI 句子建議"
      aria-busy={state === 'loading'}
      data-testid="candidate-bar"
      className="h-[244px] shrink-0 overflow-hidden md:h-[136px]"
    >
      <ul className="grid h-full grid-cols-1 grid-rows-3 gap-2 md:grid-cols-3 md:grid-rows-1">
        {slots.map((item, index) => (
          <li key={index} className="h-full min-h-0">
            {item ? (
              <button
                type="button"
                onClick={() => onPick(item)}
                className={`${SLOT_CLASS} border-sky-900 bg-sky-50 text-slate-900 hover:bg-sky-100`}
              >
                <span className="line-clamp-3 text-xl font-bold leading-snug">{item.text}</span>
                <span className="shrink-0 rounded-full bg-sky-900 px-2 py-1 text-sm font-bold text-white">
                  {SOURCE_LABEL[item.source]}
                </span>
              </button>
            ) : (
              <div
                aria-hidden={index !== 0}
                className={`${SLOT_CLASS} border-dashed border-slate-400 bg-slate-100 text-slate-600 ${
                  state === 'loading' ? 'animate-pulse' : ''
                }`}
              >
                <span className="line-clamp-2 text-lg">{index === 0 ? placeholder : '\u00A0'}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
