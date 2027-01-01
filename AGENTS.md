# Hybrid AAC App — Workspace Rules

## Hard Constraints
1. 100% Local-First & Offline: Never integrate cloud LLM APIs, external telemetry, or remote databases. All vocabulary, habituation graphs, sentence caches, and model weights stay on-device.
2. Language Standard: UI labels, seed vocabulary, and SLM outputs must use Hong Kong Traditional Chinese / natural spoken Cantonese (`zh-HK`). Strictly prohibit Simplified Chinese characters.
3. Tier 1 Latency Isolation: Tier 1 next-word prediction must remain synchronous or local-DB fast (under 5 ms per tap) and completely decoupled from Tier 2 SLM loading or inference.
4. Layout Stability (Motor Accessibility): All touch targets must be at least 56x56 px with high contrast. The 3-slot Tier 2 candidate bar must keep a fixed height so buttons never jump while loading.
5. Vite + Transformers.js Worker Safety: Always run `@huggingface/transformers` inside a dedicated ES Module Web Worker (`new Worker(new URL('./slm.worker.ts', import.meta.url), { type: 'module' })`) and configure `worker: { format: 'es' }` in `vite.config.ts`.
6. Persistence Guarantee: Any user tap, edited word, or imported JSON word bank must immediately persist to IndexedDB and survive a full page refresh.
