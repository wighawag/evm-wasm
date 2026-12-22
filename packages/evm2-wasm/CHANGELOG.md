# evm2-wasm

## 0.1.0

### Minor Changes

- 0d5a26a: New package `evm2-wasm`: [evm2](https://github.com/alloy-rs/evm2) 1.0.0, the revm authors' rewrite of revm, with the same API as `revm-wasm`. It passes `revm-wasm`'s whole test suite, including the outcomes recorded from native revm byte for byte.

  New package `evm-wasm-loader`: the JavaScript both packages share. `revm-wasm` now depends on it and re-exports it, so its own imports and API do not change, and `revm.wasm` is the same file as before.

  Changes in `revm-wasm`:

  - An instance also reports `engine`, `engineVersion` and `engineRevision`. `revmVersion` and `revmRevision` stay.
  - `createRevm` and `createRevmSync` refuse another engine's artifact by name.
  - Errors thrown while encoding a request or decoding an outcome (a value of the wrong length, an unknown spec, a malformed section) now start with `evm-wasm-loader:` instead of `revm-wasm:`. Errors thrown by the instance itself are unchanged.

### Patch Changes

- Updated dependencies [0d5a26a]
  - evm-wasm-loader@0.1.0
