import type { ReactElement } from 'react';
import type { RankedWordCandidate } from '../types/aac';

export interface WordGridProps {
  words: RankedWordCandidate[];
  onTapWord: (word: string) => void;
}

export function WordGrid({ words, onTapWord }: WordGridProps): ReactElement {
  return (
    <section aria-label="下一個字" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {words.map((item) => (
        <button
          key={item.word}
          type="button"
          onClick={() => onTapWord(item.word)}
          className="flex min-h-[76px] min-w-[56px] flex-col items-center justify-center rounded-2xl border-2 border-slate-900 bg-white px-2 py-2 text-slate-900 shadow hover:bg-amber-50 active:bg-amber-100"
        >
          <span className="text-2xl font-extrabold leading-tight">{item.word}</span>
          <span className="text-sm font-semibold text-slate-700">{item.weight} 次</span>
        </button>
      ))}
    </section>
  );
}
