import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { makeTransitionId } from '../data/seedVocabulary';
import { exportVocabularyJson } from '../db/aacDb';
import {
  DEFAULT_PRESET_PROMPTS,
  MAX_CUSTOM_PROMPT_LENGTH,
  getPresetPromptProfile,
  resolvePresetSystemPrompt,
} from '../engine/slmPrompts';
import { containsSimplifiedChinese } from '../engine/zhHkGuard';
import {
  SCENARIOS,
  SLM_PRESET_IDS,
  START_TOKEN,
  type AppSettings,
  type PersonalEntity,
  type ScenarioId,
  type SlmExecutionBackend,
  type SlmPresetId,
  type SlmRuntimeBadge,
  type TransitionRecord,
  type VocabularyImportMode,
  type VocabularyImportResult,
} from '../types/aac';

export interface CaregiverModalProps {
  settings: AppSettings;
  badge: SlmRuntimeBadge;
  transitions: TransitionRecord[];
  onClose: () => void;
  onSaveSettings: (patch: Partial<Omit<AppSettings, 'id'>>) => Promise<void>;
  onUpsertTransition: (record: TransitionRecord) => Promise<void>;
  onDeleteTransition: (id: string) => Promise<void>;
  onImport: (json: string, mode: VocabularyImportMode) => Promise<VocabularyImportResult>;
  onClearCache: (scope: 'auto' | 'all') => Promise<void>;
  onResetToSeed: () => Promise<void>;
  onLoadSlm: () => Promise<void>;
  onDisposeSlm: () => Promise<void>;
}

type CaregiverTab = 'ai' | 'vocab' | 'backup';

const PRESET_CARDS: Record<
  SlmPresetId,
  { title: string; subtitle: string; hardware: string }
> = {
  balanced: {
    title: '平衡推薦（Qwen3.5 0.8B）',
    subtitle: '預設（~470–551 MB，一般平板／手提電腦）',
    hardware: '優先使用 WebGPU，唔支援時會嘗試 WASM 後備。',
  },
  lightweight: {
    title: '輕量極速（Qwen3 0.6B）',
    subtitle: '舊機／CPU 適用（WASM 安全後備）',
    hardware: '適合記憶體較少或無 WebGPU 嘅裝置。',
  },
  quality: {
    title: '高質粵語（Qwen3 1.7B）',
    subtitle: 'WebGPU 高階裝置適用（~1.43 GB，僅限 WebGPU）',
    hardware: '需要支援 shader-f16 嘅 WebGPU；否則自動降級至輕量模式。',
  },
};

const BACKEND_LABEL: Record<SlmExecutionBackend, string> = {
  'webgpu-q4f16': 'WebGPU q4f16',
  'webgpu-q4': 'WebGPU q4',
  'wasm-q4': 'WASM q4',
  'wasm-q8': 'WASM q8',
  stub: '未啟用',
  none: '未載入',
};

const ENTITY_CATEGORIES = ['家人', '照護者', '醫護', '飲品食物', '其他'] as const;
const TTS_RATES = [0.8, 0.95, 1.1] as const;
const KEYPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLEAR', '0', 'BACK'] as const;
const MAX_VISIBLE_TRANSITIONS = 80;

const BTN =
  'min-h-[56px] min-w-[56px] rounded-xl border-2 border-slate-900 bg-white px-4 text-lg font-bold text-slate-950 hover:bg-slate-100';
const BTN_PRIMARY =
  'min-h-[56px] min-w-[56px] rounded-xl border-2 border-slate-950 bg-slate-950 px-4 text-lg font-bold text-white hover:bg-slate-800';
const BTN_DANGER =
  'min-h-[56px] min-w-[56px] rounded-xl border-2 border-rose-900 bg-rose-800 px-4 text-lg font-bold text-white hover:bg-rose-900';

export function CaregiverModal({
  settings,
  badge,
  transitions,
  onClose,
  onSaveSettings,
  onUpsertTransition,
  onDeleteTransition,
  onImport,
  onClearCache,
  onResetToSeed,
  onLoadSlm,
  onDisposeSlm,
}: CaregiverModalProps): ReactElement {
  // Lock screen state
  const [unlocked, setUnlocked] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');

  // Navigation & feedback
  const [activeTab, setActiveTab] = useState<CaregiverTab>('ai');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  // Tab 1: AI, prompt editor & cache confirmation
  const [promptDraft, setPromptDraft] = useState(() =>
    resolvePresetSystemPrompt(settings.slmPreset, settings.presetPrompts),
  );
  const [pendingCacheClear, setPendingCacheClear] = useState<'auto' | 'all' | null>(null);
  const [isSwitchingModel, setIsSwitchingModel] = useState(false);

  useEffect(() => {
    setPromptDraft(resolvePresetSystemPrompt(settings.slmPreset, settings.presetPrompts));
  }, [settings.slmPreset, settings.presetPrompts]);

  // Tab 2: Vocabulary editor & personal entities
  const [vocabScenario, setVocabScenario] = useState<ScenarioId>(settings.activeScenario);
  const [prevWordMode, setPrevWordMode] = useState<'start' | 'custom'>('start');
  const [customPrevWord, setCustomPrevWord] = useState('');
  const [nextWord, setNextWord] = useState('');
  const [initialWeight, setInitialWeight] = useState('5');
  const [vocabSearch, setVocabSearch] = useState('');
  const [entityCategory, setEntityCategory] = useState<string>(ENTITY_CATEGORIES[0]);
  const [entityLabel, setEntityLabel] = useState('');

  // Tab 3: Backup, restore, reset & PIN editor
  const [importMode, setImportMode] = useState<VocabularyImportMode>('merge');
  const [confirmReset, setConfirmReset] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');

  const clearFeedback = () => {
    setStatusMessage('');
    setErrorMessage('');
  };

  // PIN unlock handlers
  const tryUnlock = () => {
    if (pinInput === settings.caregiverPin) {
      setUnlocked(true);
      setPinError('');
      setPinInput('');
    } else {
      setPinError('PIN 唔正確，請再試一次。');
    }
  };

  const pressKeypad = (key: (typeof KEYPAD_KEYS)[number]) => {
    setPinError('');
    if (key === 'CLEAR') {
      setPinInput('');
      return;
    }
    if (key === 'BACK') {
      setPinInput((cur) => cur.slice(0, -1));
      return;
    }
    setPinInput((cur) => (cur.length < 8 ? cur + key : cur));
  };

  // Tab 1 handlers
  const handleSelectPreset = async (presetId: SlmPresetId) => {
    clearFeedback();
    setIsSwitchingModel(true);
    try {
      await onSaveSettings({ slmPreset: presetId });
      setStatusMessage(`已切換至「${PRESET_CARDS[presetId].title}」。`);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? `切換失敗：${error.message}` : '切換模型失敗，請稍後再試。',
      );
    } finally {
      setIsSwitchingModel(false);
    }
  };

  const activeProfile = getPresetPromptProfile(settings.slmPreset);
  const currentSavedPrompt = resolvePresetSystemPrompt(settings.slmPreset, settings.presetPrompts);
  const isCustomPrompt = Boolean(settings.presetPrompts[settings.slmPreset]?.trim());
  const isPromptDirty = promptDraft.trim() !== currentSavedPrompt.trim();

  const handleSavePresetPrompt = async () => {
    clearFeedback();
    const trimmed = promptDraft.trim();
    if (!trimmed) {
      setErrorMessage('提示詞唔可以留空。');
      return;
    }
    if (trimmed.length > MAX_CUSTOM_PROMPT_LENGTH) {
      setErrorMessage(`提示詞唔可以超過 ${MAX_CUSTOM_PROMPT_LENGTH} 字。`);
      return;
    }
    if (containsSimplifiedChinese(trimmed)) {
      setErrorMessage('提示詞唔可以含有簡體字，請使用香港繁體中文。');
      return;
    }
    const nextPrompts = { ...settings.presetPrompts };
    if (trimmed === DEFAULT_PRESET_PROMPTS[settings.slmPreset]) {
      delete nextPrompts[settings.slmPreset];
    } else {
      nextPrompts[settings.slmPreset] = trimmed;
    }
    try {
      await onSaveSettings({ presetPrompts: nextPrompts });
      await onClearCache('auto');
      setStatusMessage(
        `已儲存「${PRESET_CARDS[settings.slmPreset].title}」提示詞並清除舊嘅自動造句快取。`,
      );
    } catch {
      setErrorMessage('儲存提示詞失敗，請稍後再試。');
    }
  };

  const handleResetPresetPrompt = async () => {
    clearFeedback();
    const nextPrompts = { ...settings.presetPrompts };
    delete nextPrompts[settings.slmPreset];
    try {
      await onSaveSettings({ presetPrompts: nextPrompts });
      await onClearCache('auto');
      setPromptDraft(DEFAULT_PRESET_PROMPTS[settings.slmPreset]);
      setStatusMessage(
        `已重設「${PRESET_CARDS[settings.slmPreset].title}」為系統預設提示詞。`,
      );
    } catch {
      setErrorMessage('重設提示詞失敗，請稍後再試。');
    }
  };

  const handleLoadModel = async () => {
    clearFeedback();
    setIsSwitchingModel(true);
    try {
      await onLoadSlm();
      setStatusMessage('本機 AI 模型已準備好。');
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? `載入失敗：${error.message}` : '載入模型失敗，請檢查裝置支援。',
      );
    } finally {
      setIsSwitchingModel(false);
    }
  };

  const handleDisposeModel = async () => {
    clearFeedback();
    setIsSwitchingModel(true);
    try {
      await onDisposeSlm();
      setStatusMessage('已卸載本機 AI 模型並釋放記憶體。');
    } catch {
      setErrorMessage('卸載模型時發生錯誤。');
    } finally {
      setIsSwitchingModel(false);
    }
  };

  const handleConfirmClearCache = async () => {
    if (!pendingCacheClear) return;
    const scope = pendingCacheClear;
    clearFeedback();
    try {
      await onClearCache(scope);
      setStatusMessage(
        scope === 'auto' ? '已清除 AI 自動造句快取。' : '已清除全部造句快取（包括常用句）。',
      );
    } catch {
      setErrorMessage('清除快取失敗，請再試一次。');
    } finally {
      setPendingCacheClear(null);
    }
  };

  // Tab 2 data & handlers
  const scenarioTransitions = useMemo(() => {
    const query = vocabSearch.trim();
    return transitions
      .filter((t) => t.scenario === vocabScenario)
      .filter((t) => {
        if (!query) return true;
        const prevText = t.prevWord === START_TOKEN ? '句子開頭' : t.prevWord;
        return prevText.includes(query) || t.nextWord.includes(query);
      })
      .sort((a, b) => b.weight - a.weight || b.lastUsed - a.lastUsed);
  }, [transitions, vocabScenario, vocabSearch]);

  const handleAddTransition = async () => {
    clearFeedback();
    const prev = prevWordMode === 'start' ? START_TOKEN : customPrevWord.trim();
    const next = nextWord.trim();
    const parsedWeight = Number(initialWeight);

    if (prevWordMode === 'custom' && prev === '') {
      setErrorMessage('請輸入前一個詞語，或改選「句子開頭」。');
      return;
    }
    if (next === '') {
      setErrorMessage('請輸入要新增嘅詞語。');
      return;
    }
    if (!Number.isFinite(parsedWeight) || parsedWeight <= 0) {
      setErrorMessage('權重必須係大過 0 嘅數字。');
      return;
    }
    if ((prev !== START_TOKEN && containsSimplifiedChinese(prev)) || containsSimplifiedChinese(next)) {
      setErrorMessage('詞語唔可以含有簡體字，請使用香港繁體中文。');
      return;
    }

    const record: TransitionRecord = {
      id: makeTransitionId(vocabScenario, prev, next),
      scenario: vocabScenario,
      prevWord: prev,
      nextWord: next,
      weight: Math.round(parsedWeight),
      lastUsed: Date.now(),
    };
    try {
      await onUpsertTransition(record);
      setNextWord('');
      if (prevWordMode === 'custom') setCustomPrevWord('');
      setStatusMessage(`已儲存詞語連結：「${prev === START_TOKEN ? '開頭' : prev} → ${next}」。`);
    } catch {
      setErrorMessage('儲存詞語連結失敗。');
    }
  };

  const handleDeleteTransition = async (record: TransitionRecord) => {
    clearFeedback();
    try {
      await onDeleteTransition(record.id);
      setStatusMessage(
        `已刪除：「${record.prevWord === START_TOKEN ? '開頭' : record.prevWord} → ${record.nextWord}」。`,
      );
    } catch {
      setErrorMessage('刪除詞語失敗。');
    }
  };

  const handleAddEntity = async () => {
    clearFeedback();
    const label = entityLabel.trim();
    if (label === '') {
      setErrorMessage('請輸入個人資料名稱。');
      return;
    }
    if (containsSimplifiedChinese(label) || containsSimplifiedChinese(entityCategory)) {
      setErrorMessage('個人資料唔可以含有簡體字，請使用香港繁體中文。');
      return;
    }
    const entity: PersonalEntity = {
      id: `entity-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label,
      category: entityCategory,
    };
    try {
      await onSaveSettings({ personalEntities: [...settings.personalEntities, entity] });
      setEntityLabel('');
      setStatusMessage(`已新增個人資料：「${label}」（${entityCategory}）。`);
    } catch {
      setErrorMessage('儲存個人資料失敗。');
    }
  };

  const handleDeleteEntity = async (entity: PersonalEntity) => {
    clearFeedback();
    const next = settings.personalEntities.filter((item) => item.id !== entity.id);
    try {
      await onSaveSettings({ personalEntities: next });
      setStatusMessage(`已移除個人資料：「${entity.label}」。`);
    } catch {
      setErrorMessage('移除個人資料失敗。');
    }
  };

  // Tab 3 handlers
  const handleExport = async () => {
    clearFeedback();
    try {
      const json = await exportVocabularyJson();
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `hk-aac-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMessage('已匯出完整詞庫同設定備份（JSON）。');
    } catch {
      setErrorMessage('匯出備份失敗。');
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    clearFeedback();
    try {
      const result = await onImport(await file.text(), importMode);
      if (result.ok) {
        const modeLabel = importMode === 'merge' ? '合併 (Merge)' : '覆蓋 (Replace)';
        setStatusMessage(`匯入成功：${result.imported} 條詞語連結（${modeLabel}），畫面已即時更新。`);
      } else {
        setErrorMessage(`匯入失敗：${result.errors.join(' ')}`);
      }
    } catch {
      setErrorMessage('讀取匯入檔案失敗。');
    }
  };

  const handleConfirmReset = async () => {
    clearFeedback();
    try {
      await onResetToSeed();
      setStatusMessage('已重設為預設香港粵語詞庫，並清除舊造句快取。');
    } catch {
      setErrorMessage('重設預設詞庫失敗。');
    } finally {
      setConfirmReset(false);
    }
  };

  const handleUpdatePin = async () => {
    clearFeedback();
    if (!/^\d{4,8}$/.test(newPin)) {
      setErrorMessage('新 PIN 必須係 4 至 8 位數字。');
      return;
    }
    if (newPin !== confirmNewPin) {
      setErrorMessage('兩次輸入嘅 PIN 唔一致。');
      return;
    }
    try {
      await onSaveSettings({ caregiverPin: newPin });
      setNewPin('');
      setConfirmNewPin('');
      setStatusMessage('已更新照護者 PIN，並已儲存至本機資料庫。');
    } catch {
      setErrorMessage('更新 PIN 失敗。');
    }
  };

  const progressRatio =
    badge.status === 'ready'
      ? 1
      : typeof badge.progress === 'number'
        ? Math.min(1, Math.max(0, badge.progress))
        : 0;
  const progressPercent = Math.round(progressRatio * 100);
  const isBusyModel = isSwitchingModel || badge.status === 'loading' || badge.status === 'generating';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="照護者模式"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3"
    >
      <div className="flex max-h-[95vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border-4 border-slate-950 bg-white text-slate-950 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b-2 border-slate-300 p-4">
          <h2 className="text-2xl font-extrabold">照護者模式</h2>
          <button type="button" onClick={onClose} className={BTN}>
            關閉
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {!unlocked ? (
            <div className="mx-auto flex max-w-md flex-col gap-4">
              <label className="text-xl font-bold" htmlFor="caregiver-pin">
                請輸入照護者 PIN（預設 1234）
              </label>
              <input
                id="caregiver-pin"
                inputMode="numeric"
                type="password"
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value.replace(/\D/g, '').slice(0, 8));
                  setPinError('');
                }}
                onKeyDown={(e) => e.key === 'Enter' && tryUnlock()}
                placeholder="輸入 4 至 8 位數字"
                className="min-h-[56px] rounded-xl border-2 border-slate-900 px-4 text-center text-3xl tracking-[0.4em]"
              />

              <div className="grid grid-cols-3 gap-2" aria-label="數字鍵盤">
                {KEYPAD_KEYS.map((key) => {
                  const label = key === 'CLEAR' ? '清除' : key === 'BACK' ? '退格' : key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => pressKeypad(key)}
                      className={`${BTN} text-2xl font-extrabold`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {pinError && (
                <p role="alert" className="rounded-xl border-2 border-rose-800 bg-rose-50 p-3 text-lg font-bold text-rose-900">
                  {pinError}
                </p>
              )}

              <button type="button" onClick={tryUnlock} className={BTN_PRIMARY}>
                解鎖
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div
                role="tablist"
                aria-label="照護者設定分頁"
                className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              >
                <TabButton
                  id="ai"
                  activeTab={activeTab}
                  label="語音與本機 AI"
                  onSelect={(tab) => {
                    clearFeedback();
                    setActiveTab(tab);
                  }}
                />
                <TabButton
                  id="vocab"
                  activeTab={activeTab}
                  label="詞庫與個人資料"
                  onSelect={(tab) => {
                    clearFeedback();
                    setActiveTab(tab);
                  }}
                />
                <TabButton
                  id="backup"
                  activeTab={activeTab}
                  label="備份與還原"
                  onSelect={(tab) => {
                    clearFeedback();
                    setActiveTab(tab);
                  }}
                />
              </div>

              {statusMessage && (
                <p
                  role="status"
                  className="rounded-xl border-2 border-emerald-800 bg-emerald-50 p-3 text-lg font-bold text-emerald-950"
                >
                  {statusMessage}
                </p>
              )}
              {errorMessage && (
                <p
                  role="alert"
                  className="rounded-xl border-2 border-rose-800 bg-rose-50 p-3 text-lg font-bold text-rose-950"
                >
                  {errorMessage}
                </p>
              )}

              {activeTab === 'ai' && (
                <div role="tabpanel" aria-label="語音與本機 AI" className="flex flex-col gap-5">
                  <section aria-label="本機 AI 模型預設">
                    <h3 className="mb-2 text-xl font-extrabold">本機 AI 模型預設</h3>
                    <div role="radiogroup" aria-label="選擇 AI 模型" className="flex flex-col gap-2">
                      {SLM_PRESET_IDS.map((id) => {
                        const card = PRESET_CARDS[id];
                        const selected = settings.slmPreset === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={isSwitchingModel}
                            onClick={() => void handleSelectPreset(id)}
                            className={`flex min-h-[76px] w-full items-start justify-between gap-3 rounded-xl border-2 px-4 py-3 text-left ${
                              selected
                                ? 'border-slate-950 bg-slate-950 text-white'
                                : 'border-slate-800 bg-white text-slate-950 hover:bg-slate-100'
                            }`}
                          >
                            <span>
                              <span className="block text-lg font-extrabold">{card.title}</span>
                              <span className="block text-base font-medium opacity-90">{card.subtitle}</span>
                              <span className="block text-sm opacity-80">{card.hardware}</span>
                            </span>
                            <span
                              aria-hidden="true"
                              className={`mt-1 shrink-0 rounded-full border-2 px-3 py-1 text-sm font-bold ${
                                selected
                                  ? 'border-amber-300 bg-amber-300 text-slate-950'
                                  : 'border-slate-500 text-slate-700'
                              }`}
                            >
                              {selected ? '已揀選' : '選擇'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  <section
                    aria-label="預設 AI 提示詞"
                    className="flex flex-col gap-3 rounded-2xl border-2 border-slate-800 bg-white p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xl font-extrabold">預設 AI 提示詞（優化回覆質素）</h3>
                      <span
                        className={`rounded-full border-2 px-3 py-1 text-sm font-bold ${
                          isCustomPrompt
                            ? 'border-amber-800 bg-amber-100 text-amber-950'
                            : 'border-slate-700 bg-slate-100 text-slate-900'
                        }`}
                      >
                        {isCustomPrompt ? '已自訂' : '系統預設'}
                      </span>
                    </div>

                    <p className="text-base font-bold text-slate-900">
                      目前預設：{PRESET_CARDS[settings.slmPreset].title}
                    </p>
                    <p className="text-sm font-medium text-slate-800">
                      {activeProfile.profileSummary}（T={activeProfile.decoding.temperature} · 最多{' '}
                      {activeProfile.decoding.max_new_tokens} tokens）
                    </p>

                    <textarea
                      aria-label="目前預設嘅 AI 系統提示詞"
                      rows={6}
                      maxLength={MAX_CUSTOM_PROMPT_LENGTH}
                      value={promptDraft}
                      onChange={(e) => setPromptDraft(e.target.value)}
                      className="w-full rounded-xl border-2 border-slate-900 bg-slate-50 p-3 text-base font-medium leading-relaxed text-slate-950 focus:border-sky-800 focus:bg-white focus:outline-none"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-slate-700">
                      <span>儲存後會自動清除舊嘅 AI 自動造句快取（保留常用句）。</span>
                      <span>
                        {promptDraft.trim().length} / {MAX_CUSTOM_PROMPT_LENGTH}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={!isPromptDirty}
                        onClick={() => void handleSavePresetPrompt()}
                        className={`${BTN_PRIMARY} flex-1 disabled:cursor-not-allowed disabled:opacity-50`}
                      >
                        儲存提示詞
                      </button>
                      <button
                        type="button"
                        disabled={!isCustomPrompt && !isPromptDirty}
                        onClick={() => void handleResetPresetPrompt()}
                        className={`${BTN} flex-1 disabled:cursor-not-allowed disabled:opacity-50`}
                      >
                        重設為預設提示詞
                      </button>
                    </div>
                  </section>

                  <section
                    aria-label="運行狀態與進度"
                    className="flex flex-col gap-3 rounded-2xl border-2 border-slate-800 bg-slate-50 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-lg font-bold">目前後端：{BACKEND_LABEL[badge.backend]}</span>
                      <span className="rounded-full border-2 border-slate-800 bg-white px-3 py-1 text-base font-bold">
                        {badge.label}
                      </span>
                    </div>

                    {badge.isFallback && badge.fallbackReason && (
                      <p
                        role="status"
                        className="rounded-xl border-2 border-amber-800 bg-amber-100 p-3 text-base font-bold text-amber-950"
                      >
                        後備提示：{badge.fallbackReason}
                      </p>
                    )}

                    <div className="flex flex-col gap-1">
                      <div className="flex justify-between text-base font-bold">
                        <span>下載／快取進度</span>
                        <span>{badge.status === 'loading' || badge.status === 'ready' ? `${progressPercent}%` : '—'}</span>
                      </div>
                      <div
                        role="progressbar"
                        aria-label="模型下載或快取進度"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={progressPercent}
                        className="h-4 w-full overflow-hidden rounded-full border-2 border-slate-800 bg-white"
                      >
                        <div
                          className="h-full bg-emerald-700 transition-all"
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isBusyModel || !settings.tier2Enabled}
                        onClick={() => void handleLoadModel()}
                        className={`${BTN_PRIMARY} flex-1`}
                      >
                        {badge.status === 'loading' ? '載入緊…' : '載入／切換本機 AI'}
                      </button>
                      {badge.activePreset !== null && (
                        <button
                          type="button"
                          disabled={isSwitchingModel}
                          onClick={() => void handleDisposeModel()}
                          className={BTN}
                        >
                          卸載模型
                        </button>
                      )}
                    </div>
                  </section>

                  <section aria-label="AI 同顯示開關" className="flex flex-col gap-2">
                    <ToggleRow
                      label="自動載入本機 AI（預設開啟）"
                      value={settings.autoLoadSlm}
                      onChange={(v) => void onSaveSettings({ autoLoadSlm: v })}
                    />
                    <ToggleRow
                      label="啟用本機 AI 擴展（關閉可省電）"
                      value={settings.tier2Enabled}
                      onChange={(v) => void onSaveSettings({ tier2Enabled: v })}
                    />
                    <ToggleRow
                      label="高對比模式"
                      value={settings.highContrast}
                      onChange={(v) => void onSaveSettings({ highContrast: v })}
                    />
                  </section>

                  <section aria-label="語音速度" className="flex flex-col gap-2">
                    <h3 className="text-xl font-extrabold">粵語語音速度</h3>
                    <div className="grid grid-cols-3 gap-2">
                      {TTS_RATES.map((rate) => {
                        const active = Math.abs(settings.ttsRate - rate) < 0.01;
                        return (
                          <button
                            key={rate}
                            type="button"
                            aria-pressed={active}
                            onClick={() => void onSaveSettings({ ttsRate: rate })}
                            className={active ? BTN_PRIMARY : BTN}
                          >
                            {rate}×
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  <section aria-label="清除造句快取" className="flex flex-col gap-2">
                    <h3 className="text-xl font-extrabold">清除造句快取</h3>
                    {pendingCacheClear === null ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setPendingCacheClear('auto')}
                          className={`${BTN} flex-1`}
                        >
                          清除造句快取（AI 自動）
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingCacheClear('all')}
                          className={`${BTN} flex-1`}
                        >
                          清除全部快取（含常用句）
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2 rounded-xl border-2 border-amber-800 bg-amber-50 p-3">
                        <p className="text-lg font-bold text-amber-950">
                          {pendingCacheClear === 'auto'
                            ? '確定清除所有 AI 自動生成嘅快取句子？（常用句會保留）'
                            : '確定清除全部造句快取，包括你點選過嘅常用句？'}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleConfirmClearCache()}
                            className={BTN_DANGER}
                          >
                            確認清除
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingCacheClear(null)}
                            className={BTN}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </section>
                </div>
              )}

              {activeTab === 'vocab' && (
                <div role="tabpanel" aria-label="詞庫與個人資料" className="flex flex-col gap-6">
                  <section aria-label="場景詞語管理" className="flex flex-col gap-3">
                    <h3 className="text-xl font-extrabold">場景詞語與常用連結</h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {SCENARIOS.map((s) => {
                        const active = s.id === vocabScenario;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setVocabScenario(s.id)}
                            className={active ? BTN_PRIMARY : BTN}
                          >
                            <span aria-hidden="true">{s.emoji} </span>
                            {s.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-col gap-2 rounded-2xl border-2 border-slate-800 bg-slate-50 p-3">
                      <p className="text-lg font-bold">新增詞語或連結</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          aria-pressed={prevWordMode === 'start'}
                          onClick={() => setPrevWordMode('start')}
                          className={prevWordMode === 'start' ? BTN_PRIMARY : BTN}
                        >
                          句子開頭
                        </button>
                        <button
                          type="button"
                          aria-pressed={prevWordMode === 'custom'}
                          onClick={() => setPrevWordMode('custom')}
                          className={prevWordMode === 'custom' ? BTN_PRIMARY : BTN}
                        >
                          接續某個詞
                        </button>
                      </div>

                      {prevWordMode === 'custom' && (
                        <input
                          type="text"
                          value={customPrevWord}
                          onChange={(e) => setCustomPrevWord(e.target.value)}
                          placeholder="前一個詞（例如：我、唔該）"
                          aria-label="前一個詞"
                          className="min-h-[56px] rounded-xl border-2 border-slate-900 bg-white px-4 text-lg"
                        />
                      )}

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_110px_auto]">
                        <input
                          type="text"
                          value={nextWord}
                          onChange={(e) => setNextWord(e.target.value)}
                          placeholder="下一個詞（例如：飲暖水）"
                          aria-label="下一個詞"
                          className="min-h-[56px] rounded-xl border-2 border-slate-900 bg-white px-4 text-lg"
                        />
                        <input
                          type="number"
                          min={1}
                          value={initialWeight}
                          onChange={(e) => setInitialWeight(e.target.value)}
                          aria-label="初始權重"
                          className="min-h-[56px] rounded-xl border-2 border-slate-900 bg-white px-3 text-lg"
                        />
                        <button type="button" onClick={() => void handleAddTransition()} className={BTN_PRIMARY}>
                          新增
                        </button>
                      </div>
                    </div>

                    <input
                      type="search"
                      value={vocabSearch}
                      onChange={(e) => setVocabSearch(e.target.value)}
                      placeholder="搜尋現有詞語…"
                      aria-label="搜尋現有詞語"
                      className="min-h-[56px] rounded-xl border-2 border-slate-900 px-4 text-lg"
                    />

                    <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
                      {scenarioTransitions.slice(0, MAX_VISIBLE_TRANSITIONS).map((t) => (
                        <li
                          key={t.id}
                          className="flex items-center justify-between gap-2 rounded-xl border-2 border-slate-300 bg-white p-2 pl-4"
                        >
                          <div className="min-w-0">
                            <span className="block truncate text-lg font-bold">
                              {t.prevWord === START_TOKEN ? '開頭' : t.prevWord} → {t.nextWord}
                            </span>
                            <span className="block text-sm font-semibold text-slate-700">
                              使用次數：{t.weight} 次
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTransition(t)}
                            aria-label={`刪除 ${t.prevWord === START_TOKEN ? '開頭' : t.prevWord} 到 ${t.nextWord}`}
                            className="min-h-[56px] min-w-[56px] shrink-0 rounded-xl border-2 border-rose-900 bg-rose-50 px-4 text-base font-bold text-rose-900 hover:bg-rose-100"
                          >
                            刪除
                          </button>
                        </li>
                      ))}
                      {scenarioTransitions.length === 0 && (
                        <li className="rounded-xl border-2 border-dashed border-slate-400 p-4 text-center text-lg text-slate-700">
                          搵唔到符合條件嘅詞語連結。
                        </li>
                      )}
                    </ul>
                    {scenarioTransitions.length > MAX_VISIBLE_TRANSITIONS && (
                      <p className="text-sm font-semibold text-slate-700">
                        顯示前 {MAX_VISIBLE_TRANSITIONS} 條（共 {scenarioTransitions.length} 條），請用搜尋縮小範圍。
                      </p>
                    )}
                  </section>

                  <section aria-label="個人資料" className="flex flex-col gap-3 border-t-2 border-slate-300 pt-4">
                    <h3 className="text-xl font-extrabold">個人資料（注入本機 AI 提示）</h3>
                    <p className="text-base text-slate-700">
                      例如屋企人稱呼、常用飲品／食物、姑娘或照護者名稱，AI 擴展句子時會優先自然採用。
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {ENTITY_CATEGORIES.map((category) => {
                        const active = entityCategory === category;
                        return (
                          <button
                            key={category}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setEntityCategory(category)}
                            className={active ? BTN_PRIMARY : BTN}
                          >
                            {category}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={entityLabel}
                        onChange={(e) => setEntityLabel(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void handleAddEntity()}
                        placeholder="輸入名稱（例如：阿明、凍檸茶少甜、陳姑娘）"
                        aria-label="個人資料名稱"
                        className="min-h-[56px] flex-1 rounded-xl border-2 border-slate-900 px-4 text-lg"
                      />
                      <button type="button" onClick={() => void handleAddEntity()} className={BTN_PRIMARY}>
                        新增資料
                      </button>
                    </div>

                    <ul className="flex flex-col gap-2">
                      {settings.personalEntities.map((entity) => (
                        <li
                          key={entity.id}
                          className="flex items-center justify-between gap-2 rounded-xl border-2 border-slate-300 bg-white p-2 pl-4"
                        >
                          <div className="min-w-0">
                            <span className="block truncate text-lg font-bold">{entity.label}</span>
                            <span className="block text-sm font-semibold text-slate-700">{entity.category}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteEntity(entity)}
                            aria-label={`刪除個人資料 ${entity.label}`}
                            className="min-h-[56px] min-w-[56px] shrink-0 rounded-xl border-2 border-rose-900 bg-rose-50 px-4 text-base font-bold text-rose-900 hover:bg-rose-100"
                          >
                            刪除
                          </button>
                        </li>
                      ))}
                      {settings.personalEntities.length === 0 && (
                        <li className="rounded-xl border-2 border-dashed border-slate-400 p-4 text-center text-lg text-slate-700">
                          未有新增個人資料。
                        </li>
                      )}
                    </ul>
                  </section>
                </div>
              )}

              {activeTab === 'backup' && (
                <div role="tabpanel" aria-label="備份與還原" className="flex flex-col gap-6">
                  <section aria-label="匯出備份" className="flex flex-col gap-2">
                    <h3 className="text-xl font-extrabold">匯出完整備份</h3>
                    <p className="text-base text-slate-700">
                      將本機 IndexedDB 入面嘅詞庫連結、個人資料同設定下載成 JSON 檔案（版本 1，zh-HK）。
                    </p>
                    <button type="button" onClick={() => void handleExport()} className={BTN_PRIMARY}>
                      匯出備份 JSON
                    </button>
                  </section>

                  <section aria-label="匯入備份" className="flex flex-col gap-3 border-t-2 border-slate-300 pt-4">
                    <h3 className="text-xl font-extrabold">匯入 JSON 備份</h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        aria-pressed={importMode === 'merge'}
                        onClick={() => setImportMode('merge')}
                        className={importMode === 'merge' ? BTN_PRIMARY : BTN}
                      >
                        合併 (Merge)
                      </button>
                      <button
                        type="button"
                        aria-pressed={importMode === 'replace'}
                        onClick={() => setImportMode('replace')}
                        className={importMode === 'replace' ? BTN_PRIMARY : BTN}
                      >
                        覆蓋 (Replace)
                      </button>
                    </div>
                    <label className={`${BTN} flex cursor-pointer items-center justify-center bg-sky-50`}>
                      選擇 JSON 檔案匯入
                      <input
                        type="file"
                        accept="application/json,.json"
                        className="sr-only"
                        onChange={(e) => {
                          void handleImportFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </section>

                  <section aria-label="重設預設詞庫" className="flex flex-col gap-2 border-t-2 border-slate-300 pt-4">
                    <h3 className="text-xl font-extrabold">重設為預設詞庫</h3>
                    {!confirmReset ? (
                      <button
                        type="button"
                        onClick={() => setConfirmReset(true)}
                        className={BTN}
                      >
                        重設為預設詞庫
                      </button>
                    ) : (
                      <div className="flex flex-col gap-2 rounded-xl border-2 border-rose-800 bg-rose-50 p-3">
                        <p className="text-lg font-bold text-rose-950">
                          確定要清除所有自訂詞語連結同造句快取，還原去預設香港粵語詞庫？（照護者設定同 PIN 會保留）
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={() => void handleConfirmReset()} className={BTN_DANGER}>
                            確認重設
                          </button>
                          <button type="button" onClick={() => setConfirmReset(false)} className={BTN}>
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </section>

                  <section aria-label="更改照護者 PIN" className="flex flex-col gap-2 border-t-2 border-slate-300 pt-4">
                    <h3 className="text-xl font-extrabold">更改照護者 PIN</h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="password"
                        inputMode="numeric"
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                        placeholder="新 PIN（4–8 位數字）"
                        aria-label="新 PIN"
                        className="min-h-[56px] rounded-xl border-2 border-slate-900 px-4 text-lg"
                      />
                      <input
                        type="password"
                        inputMode="numeric"
                        value={confirmNewPin}
                        onChange={(e) => setConfirmNewPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                        placeholder="再輸入一次確認"
                        aria-label="確認新 PIN"
                        className="min-h-[56px] rounded-xl border-2 border-slate-900 px-4 text-lg"
                      />
                    </div>
                    <button type="button" onClick={() => void handleUpdatePin()} className={BTN}>
                      更新 PIN
                    </button>
                  </section>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TabButton({
  id,
  activeTab,
  label,
  onSelect,
}: {
  id: CaregiverTab;
  activeTab: CaregiverTab;
  label: string;
  onSelect: (tab: CaregiverTab) => void;
}): ReactElement {
  const selected = id === activeTab;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={() => onSelect(id)}
      className={selected ? BTN_PRIMARY : BTN}
    >
      {label}
    </button>
  );
}

function ToggleRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
      className="flex min-h-[56px] items-center justify-between gap-3 rounded-xl border-2 border-slate-900 bg-white px-4 text-left text-lg font-bold text-slate-950 hover:bg-slate-100"
    >
      <span>{label}</span>
      <span
        className={`min-w-[56px] shrink-0 rounded-full px-3 py-1 text-center text-base font-bold text-white ${
          value ? 'bg-emerald-700' : 'bg-slate-600'
        }`}
      >
        {value ? '開' : '關'}
      </span>
    </button>
  );
}
