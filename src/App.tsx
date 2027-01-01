import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { CaregiverModal } from './components/CaregiverModal';
import { PatientBoard } from './components/PatientBoard';
import {
  clearSentenceCache,
  deleteTransition,
  getAllTransitions,
  getSettings,
  importVocabularyJson,
  initAacDb,
  resetVocabularyToSeed,
  saveSettings,
  upsertTransition,
} from './db/aacDb';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type ScenarioId,
  type SlmRuntimeBadge,
  type TransitionRecord,
  type VocabularyImportMode,
  type VocabularyImportResult,
} from './types/aac';
import { createSlmClient } from './workers/slmClient';

export default function App(): ReactElement {
  const slmClient = useMemo(() => createSlmClient(DEFAULT_APP_SETTINGS.slmPreset), []);
  const [transitions, setTransitions] = useState<TransitionRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [badge, setBadge] = useState<SlmRuntimeBadge>(slmClient.getBadge());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caregiverOpen, setCaregiverOpen] = useState(false);

  // Hydrate from IndexedDB (auto-seeds on first run).
  useEffect(() => {
    let cancelled = false;
    initAacDb()
      .then(async (snapshot) => {
        if (cancelled) return;
        setTransitions(snapshot.transitions);
        setSettings(snapshot.settings);
        await slmClient.switchPreset(snapshot.settings.slmPreset);
        setReady(true);
      })
      .catch((e: unknown) => {
        console.error(e);
        if (!cancelled) setError('無法開啟本機資料庫，請檢查瀏覽器是否容許儲存資料。');
      });
    return () => {
      cancelled = true;
    };
  }, [slmClient]);

  useEffect(() => slmClient.subscribe(setBadge), [slmClient]);

  useEffect(() => {
    return () => {
      void slmClient.dispose();
    };
  }, [slmClient]);

  useEffect(() => {
    document.documentElement.classList.toggle('high-contrast', settings.highContrast);
  }, [settings.highContrast]);

  const handleSaveSettings = useCallback(
    async (patch: Partial<Omit<AppSettings, 'id'>>) => {
      const next = await saveSettings(patch);
      setSettings(next);
      if (patch.tier2Enabled === false) {
        slmClient.abort();
      }
      if (patch.slmPreset) {
        await slmClient.switchPreset(patch.slmPreset);
      }
    },
    [slmClient],
  );

  const handleScenarioChange = useCallback((scenario: ScenarioId) => {
    setSettings((cur) => ({ ...cur, activeScenario: scenario }));
    void saveSettings({ activeScenario: scenario }).catch(console.error);
  }, []);

  const handleUpsertTransition = useCallback(async (record: TransitionRecord) => {
    await upsertTransition(record);
    setTransitions((current) => {
      const index = current.findIndex((item) => item.id === record.id);
      if (index === -1) return [...current, record];
      const next = current.slice();
      next[index] = record;
      return next;
    });
  }, []);

  const handleDeleteTransition = useCallback(async (id: string) => {
    await deleteTransition(id);
    setTransitions((current) => current.filter((item) => item.id !== id));
  }, []);

  const handleResetToSeed = useCallback(async () => {
    const seeded = await resetVocabularyToSeed();
    setTransitions(seeded);
  }, []);

  const handleImport = useCallback(
    async (json: string, mode: VocabularyImportMode): Promise<VocabularyImportResult> => {
      const result = await importVocabularyJson(json, mode);
      if (result.ok) {
        // Imported rows are already in IndexedDB; reload them into React state.
        const [freshTransitions, freshSettings] = await Promise.all([
          getAllTransitions(),
          getSettings(),
        ]);
        setTransitions(freshTransitions);
        setSettings(freshSettings);
        if (freshSettings.slmPreset !== settings.slmPreset) {
          void slmClient.switchPreset(freshSettings.slmPreset).catch(() => undefined);
        }
      }
      return result;
    },
    [settings.slmPreset, slmClient],
  );

  const handleLoadSlm = useCallback(() => slmClient.load(), [slmClient]);
  const handleDisposeSlm = useCallback(() => slmClient.dispose(), [slmClient]);

  if (error) {
    return (
      <main className="p-6">
        <p role="alert" className="text-2xl font-bold text-rose-800">
          {error}
        </p>
      </main>
    );
  }
  if (!ready) {
    return (
      <main className="p-6">
        <p className="text-2xl font-bold text-slate-900">載入緊本機詞庫…</p>
      </main>
    );
  }

  return (
    <>
      <PatientBoard
        transitions={transitions}
        settings={settings}
        badge={badge}
        slmClient={slmClient}
        onTransitionsChange={setTransitions}
        onScenarioChange={handleScenarioChange}
        onOpenCaregiver={() => setCaregiverOpen(true)}
      />
      {caregiverOpen && (
        <CaregiverModal
          settings={settings}
          badge={badge}
          transitions={transitions}
          onClose={() => setCaregiverOpen(false)}
          onSaveSettings={handleSaveSettings}
          onUpsertTransition={handleUpsertTransition}
          onDeleteTransition={handleDeleteTransition}
          onImport={handleImport}
          onClearCache={clearSentenceCache}
          onResetToSeed={handleResetToSeed}
          onLoadSlm={handleLoadSlm}
          onDisposeSlm={handleDisposeSlm}
        />
      )}
    </>
  );
}
