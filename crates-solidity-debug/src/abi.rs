//! The wasm surface: bytes in, JSON out, no wasm-bindgen (ADR 0002).
//!
//! ONE INSTANCE HOLDS ONE TRANSACTION. Linear memory never shrinks, so the way to
//! give it back is to drop the instance, and that is what closing a session does.

use std::cell::RefCell;

use crate::session::{Loaded, Session};

const ABI_VERSION: u32 = 1;

enum Held {
    Nothing,
    Loaded(Loaded),
    Open(Session),
}

struct State {
    input: Vec<u8>,
    output: Vec<u8>,
    held: Held,
}

thread_local! {
    static STATE: RefCell<State> = const { RefCell::new(State { input: Vec::new(), output: Vec::new(), held: Held::Nothing }) };
}

#[unsafe(no_mangle)]
pub extern "C" fn solidity_debug_abi_version() -> u32 {
    ABI_VERSION
}

/// Room for `len` bytes of input. The pointer holds until the next call.
#[unsafe(no_mangle)]
pub extern "C" fn solidity_debug_input(len: u32) -> u32 {
    STATE.with(|s| {
        let input = &mut s.borrow_mut().input;
        input.clear();
        input.shrink_to(len as usize);
        input.resize(len as usize, 0);
        input.as_mut_ptr() as u32
    })
}

/// Where the last answer is. Its length is what the call returned.
#[unsafe(no_mangle)]
pub extern "C" fn solidity_debug_output() -> u32 {
    STATE.with(|s| s.borrow().output.as_ptr() as u32)
}

/// The input is a recording: `{"calls": [...]}`, or `{"error": "..."}`.
#[unsafe(no_mangle)]
pub extern "C" fn solidity_debug_load() -> u32 {
    run(|input, held| {
        let loaded = Loaded::new(&input)?;
        let answer = loaded.calls();
        *held = Held::Loaded(loaded);
        Ok(answer)
    })
}

/// The input is what is known of the transaction and of the programs it ran.
#[unsafe(no_mangle)]
pub extern "C" fn solidity_debug_open() -> u32 {
    run(|input, held| match std::mem::replace(held, Held::Nothing) {
        Held::Loaded(loaded) => {
            let session = loaded.open(&input)?;
            let answer = session.summary();
            *held = Held::Open(session);
            Ok(answer)
        }
        other => {
            *held = other;
            Err("no recording is loaded".to_owned())
        }
    })
}

/// The input is a question: see `Session::ask`.
#[unsafe(no_mangle)]
pub extern "C" fn solidity_debug_ask() -> u32 {
    run(|input, held| match held {
        Held::Open(session) => session.ask(&input),
        _ => Err("no transaction is open".to_owned()),
    })
}

fn run(work: impl FnOnce(Vec<u8>, &mut Held) -> Result<String, String>) -> u32 {
    STATE.with(|s| {
        let s = &mut *s.borrow_mut();
        let input = std::mem::take(&mut s.input);
        let answer = work(input, &mut s.held).unwrap_or_else(|error| serde_json::json!({ "error": error }).to_string());
        s.output = answer.into_bytes();
        s.output.len() as u32
    })
}
