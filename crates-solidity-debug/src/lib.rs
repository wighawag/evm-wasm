//! What a debugger page asks of a recorded transaction: where each step is in the
//! Solidity source, what the variables hold there, and which step comes next.
//!
//! The work is SolDB's (`soldb-core`, `soldb-ethdebug`, `soldb-debugger`). This
//! crate reads evm2-wasm's recording into its trace, hands it the compiler's
//! output, and refuses to show a value it cannot stand behind.

#[cfg(target_arch = "wasm32")]
mod abi;
pub mod layout;
pub mod origin;
pub mod reason;
pub mod recording;
pub mod session;
