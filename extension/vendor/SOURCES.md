# Vendored libraries

These files are copied into the extension so a watch can run the small embedding
model without a network request. They are not minified.

| File | Package | Version | License |
|---|---|---|---|
| `transformers.js` | `@huggingface/transformers` | 3.7.6 | Apache-2.0 |
| `ort-wasm-simd-threaded.jsep.wasm` | `onnxruntime-web` (bundled by Transformers.js) | the build shipped with 3.7.6 | MIT |
| `ort-wasm-simd-threaded.jsep.mjs` | `onnxruntime-web` 1.22.0-dev.20250409-89f8206ba4 | the loader that 3.7.6 imports beside the wasm | MIT |

Model weights next to this directory, under `../models/Xenova/all-MiniLM-L6-v2/`,
are `Xenova/all-MiniLM-L6-v2` quantized to q8 (`onnx/model_quantized.onnx`).
License: Apache-2.0. The file is about 22 MB. SHA256 is in `SHA256SUMS` beside the model.

## Rebuild

```bash
npm install @huggingface/transformers@3.7.6
# from dist/:
#   transformers.js
#   ort-wasm-simd-threaded.jsep.wasm
#   ort-wasm-simd-threaded.jsep.mjs
```

Since 1.9.2.0 `transformers.js` is the official, unmodified 3.7.6 `dist/transformers.js`
(byte-identical to the npm package). The extension cannot fetch code or weights because
the background page sets these at runtime, before any model or WASM session is created:

- `env.allowRemoteModels = false`, `env.allowLocalModels = true`, `env.useBrowserCache = false`
- `env.localModelPath` = the packaged `models/` folder
- `env.backends.onnx.wasm.wasmPaths` = the packaged `vendor/` folder (the published default
  points at `cdn.jsdelivr.net`; it is replaced before first use, and the extension CSP
  `script-src 'self'` blocks remote code anyway).

`embed-page.js` only imports the library and hands `env` and `pipeline` to the
background page. `dtype` is `q8`. If WASM fails, the watch stays on the word check.
The `.mjs` loader has to sit next to the `.wasm` file; the runtime imports it by that name.

Do not copy `*.map` files or `node_modules`.
