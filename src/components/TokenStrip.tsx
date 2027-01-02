import type { ReactElement } from 'react';

export interface TokenStripProps {
  tokens: string[];
  isExpanding: boolean;
  tier2Enabled: boolean;
  tier2Ready?: boolean;
  onRemoveToken: (index: number) => void;
  onSpeakLiteral: () => void;
  onExpand: () => void;
  onClear: () => void;
}

const BTN =
  'min-h-[56px] min-w-[56px] rounded-xl px-5 text-lg font-bold text-white shadow focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50';

export function TokenStrip({
  tokens,
  isExpanding,
  tier2Enabled,
  tier2Ready = true,
  onRemoveToken,
  onSpeakLiteral,
  onExpand,
  onClear,
}: TokenStripProps): ReactElement {
  const empty = tokens.length === 0;
  return (
    <section aria-label="已選詞語" className="rounded-2xl border-2 border-slate-700 bg-white p-3">
      <div className="flex min-h-[84px] flex-wrap items-center gap-2" data-testid="token-chips">
        {empty ? (
          <p className="px-2 text-xl text-slate-600">請揀字，例如「我」「想」「唔該」</p>
        ) : (
          tokens.map((token, index) => (
            <button
              key={`${token}-${index}`}
              type="button"
              onClick={() => onRemoveToken(index)}
              aria-label={`移除「${token}」`}
              className="flex min-h-[56px] min-w-[56px] items-center gap-2 rounded-xl border-2 border-slate-800 bg-amber-100 px-4 text-xl font-bold text-slate-900"
            >
              <span>{token}</span>
              <span aria-hidden="true" className="text-2xl leading-none text-rose-700">
                ×
              </span>
            </button>
          ))
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <button
          type="button"
          onClick={onSpeakLiteral}
          disabled={empty}
          className={`${BTN} bg-emerald-700 hover:bg-emerald-800`}
        >
          讀出已揀詞彙
        </button>
        <button
          type="button"
          onClick={onExpand}
          disabled={empty || isExpanding || !tier2Enabled || !tier2Ready}
          className={`${BTN} bg-sky-800 hover:bg-sky-900`}
        >
          {isExpanding ? '搵緊詞彙…' : 'AI 補充詞彙'}
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={empty}
          className={`${BTN} bg-slate-700 hover:bg-slate-800`}
        >
          清除
        </button>
      </div>
    </section>
  );
}
