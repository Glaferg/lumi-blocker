# AMO review notes (Lumi Focus 1.9.1)

Packed xpi from `./build-xpi.py`: **22,120,096 bytes (21.1 MB)**. AMO's limit is 200 MB.

The archive holds, compressed:

- `models/Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx` — 22,972,370 bytes uncompressed, about 16.2 MB stored
- `vendor/ort-wasm-simd-threaded.jsep.wasm` — 21,596,019 bytes uncompressed, about 5.1 MB stored
- `vendor/transformers.js` — `@huggingface/transformers@3.7.6` (2,218,882 bytes)
- `vendor/ort-wasm-simd-threaded.jsep.mjs` — the ONNX loader that sits beside the wasm file

## What reviewers will see

- Manifest V2, `strict_min_version` 142, `data_collection_permissions.required` is `none`.
- Content Security Policy: `script-src 'self' 'wasm-unsafe-eval'; object-src 'none'`. `'wasm-unsafe-eval'` is required to compile the bundled ONNX WASM. There is no `'unsafe-eval'` for scripts and no remote script host.
- The published Transformers.js file assigns `wasmPaths` to `cdn.jsdelivr.net`. The copy in `extension/vendor/transformers.js` is patched to a local URL, and that assignment is skipped when `import.meta.url` cannot be a base. `allowRemoteModels` defaults to false and `allowLocalModels` defaults to true. `embed-page.js` loads that library on the background page and sets the same flags again, with `localModelPath` pointed at `models/`. Comment text and the unused `remoteHost` string still mention huggingface.co. Remote loads are refused. A Firefox worker could not import these packaged files reliably, so the library runs on the background page. If WASM fails, the watch stays on the word check.
- Source for the bundled library: npm package `@huggingface/transformers@3.7.6` (Apache-2.0) and the ONNX Runtime WASM it ships (MIT). Rebuild steps are in `extension/vendor/SOURCES.md`. The JS bundle is not minified. No source map is packed.
- The model is Xenova/all-MiniLM-L6-v2, quantized q8, Apache-2.0, stored in the xpi. The extension does not download it.
- `<all_urls>` is optional and is used only to read a word sample from a page the word check could not decide. The sample is folded into term weights and then discarded. Page text is not stored.
- Permissions otherwise: tabs, sessions, storage, alarms, nativeMessaging, menus. nativeMessaging is unused when the helper is not installed. The extension still loads and classifies without it.
- No payment flow. The README has one donationware sentence and no checkout.

## Icons

Listing and toolbar icons are generated from `extension/icons/lumi-active.svg`, `lumi-resting.svg`, and `lumi-happy.svg` (128×128 viewBox) by `tools/render-icons.py`. Sizes 16, 32, 48, 96, 128.
