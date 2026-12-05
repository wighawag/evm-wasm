//! SPIKE: evm2 behind revm-wasm's ABI. See `core.rs`.
pub mod core;
#[cfg(target_arch = "wasm32")]
mod abi;
