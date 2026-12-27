//! evm2 (alloy-rs) behind `revm-wasm`'s ABI.
//!
//! `core` is the engine half: `crates/core` re-implemented on evm2. `abi` is the
//! wasm surface: `crates/wasm/src/lib.rs` with its imports and its self-report
//! changed. The two ABI files must stay equivalent, and what proves it is that
//! `packages/evm2-wasm` runs revm-wasm's own test suite, recorded native-revm
//! outcomes included (docs/adr/0008-evm2-wasm-and-a-shared-loader.md).

#[cfg(target_arch = "wasm32")]
mod abi;
pub mod core;
pub mod trace;
