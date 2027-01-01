# Local Verification Guide — 粵語溝通板 Hybrid AAC

Run these steps on a machine with npm registry access to verify types, tests, production build, local ORT WASM bundling, and offline PWA behavior.

## 1. Automated CLI Verification

```bash
npm install
npx tsc --noEmit
npm test
npm run build
npm run preview
```

Expected results:
- `npx tsc --noEmit` exits `0` with no errors.
- `npm test` runs all 4 Vitest suites (`habituation.test.ts`, `zhHkGuard.test.ts`, `aacDb.test.ts`, `slmClient.test.ts`) and passes.
- `npm run build` outputs `dist/ort/ort-wasm*.{wasm,mjs}`, `dist/sw.js`, and `dist/manifest.webmanifest` with no Workbox file-size errors.
- Open the local URL printed by `npm run preview` (default `http://localhost:4173`) in Chromium/Chrome/Edge.

## 2. Manual Browser Checks

### Check 1 — Tier 1 `< 5 ms` Tap & Fixed-Height `CandidateBar`
1. Open DevTools Console / Performance and tap 5 words in sequence (`我` → `想` → `飲水`, then switch scenarios).
2. Confirm the word grid updates immediately without waiting for any AI model or network call (sub-5 ms synchronous ranking).
3. Inspect the 3-slot `CandidateBar` (`[data-testid="candidate-bar"]`) during `idle`, `loading`, `ready`, `empty`, and `error` states:
   - Height stays fixed at `244px` (mobile `< 768px`) or `136px` (desktop `>= 768px`).
   - Buttons below it never shift vertically.
4. Confirm every interactive button (scenario switcher, word grid, token chips, action buttons, caregiver button, modal keypad/controls) is at least `56x56 px` with high contrast.

### Check 2 — Caregiver PIN `1234`, Presets & Persistence Across Hard Reload
1. Tap **照護者模式**, enter PIN `1234` using the touch keypad (or keyboard + `Enter`), and tap **解鎖**.
2. In **語音與本機 AI**, confirm all 3 preset cards render with accurate sizes (`平衡推薦（Qwen3.5 0.8B）`, `輕量極速（Qwen3 0.6B）`, `高質粵語（Qwen3 1.7B）`). Switch presets, toggle **高對比模式** or **自動載入本機 AI**, and verify the status badge updates.
3. In **詞庫與個人資料**, add a custom word/transition (e.g., `開頭 → 飲暖水`) and a `personalEntities` item (e.g., `陳姑娘` / `醫護`).
4. In **備份與還原**, click **匯出備份 JSON**, confirm a `.json` file downloads containing `schemaVersion: 1`, `locale: "zh-HK"`, `transitions`, `personalEntities`, and `settings`. Test re-importing with **合併 (Merge)** and **覆蓋 (Replace)**, and confirm Simplified Chinese inputs are rejected with a zh-HK validation error.
5. Perform a hard reload (`Cmd+Shift+R` / `Ctrl+Shift+R`) and verify the edited preset, word, weight counts, `personalEntities`, and theme persist from IndexedDB.

### Check 3 — Local `/ort/` WASM Loading (Zero CDN Calls)
1. Open DevTools **Network** tab and clear requests.
2. In **照護者模式 → 語音與本機 AI**, tap **載入／切換本機 AI** (or trigger **AI 擴展句子**).
3. Filter requests by `ort-wasm`:
   - Confirm `.wasm` and `.mjs` runtime files load from your own origin (`/ort/ort-wasm*.{wasm,mjs}`).
   - Confirm **zero** requests go to `cdn.jsdelivr.net`, `cdnjs.cloudflare.com`, or any external WASM CDN.
4. On non-WebGPU / non-`shader-f16` devices, confirm `高質粵語（Qwen3 1.7B）` does **not** download the 2.15 GB WASM `q4` file and instead falls back to `輕量極速（Qwen3 0.6B）` on WASM with the fallback notice shown in the badge and modal.
5. (First run only: model weights are downloaded from Hugging Face and cached in browser Cache API for subsequent offline use.)

### Check 4 — Offline Reload via Service Worker
1. While still on `npm run preview`, open DevTools **Application → Service Workers** and confirm the SW is **activated and running**.
2. Open **Cache Storage** and verify the Workbox precache contains app shell assets, `icons/icon.svg`, `icons/icon-maskable.svg`, and `ort/ort-wasm*.{wasm,mjs}`.
3. In DevTools **Network**, switch throttling to **Offline**.
4. Reload the page:
   - App shell loads completely offline with no network error screen.
   - Tier 1 word grid tapping and IndexedDB persistence continue working.
   - **直接讀出原詞** speaks via the device's installed `zh-HK` Web Speech voice.
   - Cached sentences (`accepted::` / `auto::`) appear immediately; if model weights were previously downloaded, Tier 2 local inference continues working offline.

## 3. Troubleshooting Notes for First Local Run
- **`@huggingface/transformers` v4 TypeScript checks**: If `tsc --noEmit` flags `env.backends.onnx?.wasm`, `AutoTokenizer.from_pretrained`, or `AutoModelForCausalLM.from_pretrained` option types in `src/workers/slm.worker.ts`, adjust the narrow local option/cast types to match the installed v4.x `.d.ts`.
- **`onnx-community/Qwen3-0.6B-ONNX-OPT` model availability**: Verify in the Network tab on first load that `q4f16`, `q4`, or `q8` files exist at `onnx-community/Qwen3-0.6B-ONNX-OPT`; if HF returns 404 for the `-OPT` repo, update `SLM_PRESETS.lightweight.modelId` in `src/types/aac.ts` to `onnx-community/Qwen3-0.6B-ONNX`.
- **`vite-plugin-static-copy` glob resolution**: Verify `dist/ort/` contains flat `ort-wasm*.{wasm,mjs}` files (no nested `node_modules/...` subdirectories).
