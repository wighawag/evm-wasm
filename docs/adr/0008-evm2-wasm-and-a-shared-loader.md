# ADR 0008: evm2 ships as `evm2-wasm`, on a loader it shares with `revm-wasm`

- Status: accepted
- Date: 2026-12-22
- Applies to: `packages/*`, `crates-evm2/`, `scripts/build-wasm.sh`, `.github/workflows/ci.yml`

## Context

[evm2](https://github.com/alloy-rs/evm2) is the revm authors' rewrite of revm. 1.0.0 was released on 2026-12-03. A spike (branch `spike/evm2`; findings in webevm's `docs/spikes/evm2-and-kingfisher-as-wasm-engines/`) put it behind this repository's exact wasm ABI, and it reproduced every recorded native-revm outcome byte for byte, with identical gas. It is about 1.4x faster on arithmetic, no faster on keccak or small reads, and 10% larger gzipped. The reason to ship it is that the revm team's development is moving there.

It was held back at first because upstream did not test wasm. It now does, on pushes to its `main` (alloy-rs/evm2#1211). Its pull requests are not tested on wasm, so a regression can still land there before it is noticed.

## Decision

**Three packages in this repository.**

| package | contents |
| --- | --- |
| `evm-wasm-loader` | the TypeScript: loading, request encoding, outcome decoding, the state-store adapter. No EVM. |
| `revm-wasm` | `revm.wasm`, and the API it has always had, on the loader |
| `evm2-wasm` | `evm2.wasm` and `createEvm2`, on the loader |

The alternatives were a second artifact inside `revm-wasm` (every revm user would install evm2 too, in a package named after the other engine) and replacing revm in a major version (every consumer moved to a three-week-old engine with no way to opt out). A separate loader follows from choosing two packages: otherwise `evm2-wasm` would depend on `revm-wasm` and install its 1.2 MB artifact for nothing.

**An artifact says which engine it is, and the loader checks.** Both engines speak the same ABI, so the wrong `.wasm` would run perfectly and nothing would show it. `evm2.wasm` reports `engine`, `version` and `rev`. `revm.wasm` predates engine names and is unchanged: an artifact with no `engine` is revm. The loader exposes `evm.engine`, `evm.engineVersion` and `evm.engineRevision`, and its `expectEngine` option refuses any other engine by name. `createRevm` and `createEvm2` always set it, so `revmVersion` can never hold evm2's version.

**The ABI keeps its names.** The exports are `revm_wasm_*` and the import module is `revm_wasm_host` for both engines. Renaming them would be a new ABI version, and would break existing artifacts for a cosmetic gain.

**evm2 has its own Rust workspace and its own pins.** evm2 1.0.0 needs rustc 1.100, and `revm.wasm` is pinned to 1.91.1 (ADR 0005). `crates-evm2/` therefore pins 1.100.1 in its own `rust-toolchain.toml`, evm2 by exact version, and everything else through its `Cargo.lock`. wasm-opt and its flags are shared, in `scripts/build-wasm.sh`. evm2's default features stay off (C and assembly backends), and so does its `std` feature, which would add wasm-bindgen imports to the artifact. A test asserts that the artifact imports only the host.

**evm2 is held to revm's tests.** `packages/evm2-wasm` runs `revm-wasm`'s suite files themselves, not copies, against `evm2.wasm`, in Node, Chromium and WebKit. That includes the outcomes recorded from native revm, compared byte for byte. One more test checks that both engines leave a host store in the same state after the whole corpus. CI also rebuilds each artifact on its own toolchain and reruns the tests on the result.

## Consequences

- `crates-evm2/src/abi.rs` is a near copy of `crates/wasm/src/lib.rs`. A change to the ABI has to be made in both, and the shared suite is what catches one that is not.
- If the two engines ever disagree, the recorded native-revm outcomes decide what this repository expects. If a future fork makes evm2 right and revm wrong, that is a decision to record here, not an expectation to edit quietly.
- evm2's rejections are translated to revm's wording, because consumers match on it. A rejection with no revm counterpart keeps evm2's own text.
- In the outcome, the balance, nonce and code hash of a **deleted** account are reconstructed for evm2, which does not keep them. They match revm on the corpus. A host removes a deleted account, so nothing should read them.
- The loader's encoder and decoder throw errors prefixed `evm-wasm-loader:` rather than `revm-wasm:`. Errors from an EVM instance still name the package the user installed.
- A new engine that speaks this ABI needs a crate, a package and a `test/engine.ts`.
