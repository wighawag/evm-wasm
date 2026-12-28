//! Why a call failed when it says nothing: no message, no error, no data.
//!
//! Read from the last steps of the call, where solc's own checks have a shape that
//! nothing a contract writes has. Anything else gets no reason.

use soldb_core::{opcode, TransactionTrace};

use crate::recording::Frame;

/// How far back from the end one of solc's checks can start.
const CHECK: usize = 14;
/// How many steps solc takes from the end of a call to giving up on its answer.
const AFTER_CALL: usize = 60;

const EXTCODESIZE: u8 = 0x3b;
const RETURNDATACOPY: u8 = 0x3e;
const RETURNDATASIZE: u8 = 0x3d;
const SLT: u8 = 0x12;
const CALLVALUE: u8 = 0x34;
const JUMPI: u8 = 0x57;

/// Whether an instruction moves a condition around, and nothing else.
fn only_branches(op: u8) -> bool {
    // ISZERO, POP, JUMP, JUMPI, JUMPDEST, and the PUSH, DUP and SWAP instructions
    matches!(op, 0x15 | 0x50 | 0x56 | 0x57 | 0x5b | 0x5f..=0x9f)
}

/// What evm2 calls a halt, in words.
pub fn halt(stop: &str) -> String {
    let words = match stop {
        "OutOfGas" | "MemoryOOG" | "MemoryLimitOOG" | "PrecompileOOG" | "InvalidOperandOOG" => "it ran out of gas",
        "ReentrancySentryOOG" => "too little gas was left to write storage",
        "InvalidFEOpcode" => "it ran the INVALID instruction, as a failed assert did before Solidity 0.8",
        "OpcodeNotFound" | "NotActivated" => "it ran an instruction this chain does not have",
        "InvalidJump" => "it jumped to a place that is not code",
        "StackUnderflow" | "StackOverflow" => "its stack was too small or too large",
        "OutOfOffset" => "it read past the end of what a call returned",
        "CallNotAllowedInsideStatic" | "StateChangeDuringStaticCall" => "it changed something inside a call that may only read",
        "OutOfFunds" => "it sent more than it has",
        "CallTooDeep" => "calls were nested too deep",
        "CreateCollision" => "there is already a contract at the address it creates",
        "CreateContractSizeLimit" => "the contract it creates is over the size limit",
        "CreateInitCodeSizeLimit" => "the code that creates the contract is over the size limit",
        "CreateContractStartingWithEF" => "the contract it creates starts with 0xef, which is reserved",
        "PrecompileError" => "a precompiled contract refused its input",
        "Unknown" => "it stopped, and the node does not say why",
        "Refused" => "it was refused before it ran, or is a precompiled contract that refused its input",
        other => return format!("it stopped with {other}"),
    };
    words.to_owned()
}

/// The reason of a `REVERT` without data. `knows` says whether the contract has a
/// function with this selector, when that is known.
pub fn silent_revert(
    trace: &TransactionTrace,
    frame: &Frame,
    last_child: Option<(&Frame, String)>,
    input: &str,
    value: &str,
    is_in_function: bool,
    knows: impl Fn(&str) -> Option<bool>,
) -> Option<String> {
    let end = frame.end_step;
    let from = end.saturating_sub(CHECK).max(frame.first_step);
    let op = |step: usize| trace.steps.step(step).op();
    if end == frame.first_step || op(end - 1) != opcode::REVERT {
        return None;
    }
    // From the word that is tested to the REVERT, solc's own checks only branch on it. What
    // a contract writes compares it with something, or has a condition of its own after.
    let tested = |wanted: u8| {
        (from..end).rev().find(|step| op(*step) == wanted).filter(|step| {
            let rest = || (step + 1..end - 1).map(op);
            rest().all(only_branches) && rest().filter(|op| *op == JUMPI).count() == 1
        })
    };
    if tested(CALLVALUE).is_some() && value != "0x0" {
        return Some("ETH was sent, and it takes none".to_owned());
    }
    // before a call that then never happens
    if let Some(step) = tested(EXTCODESIZE)
        && trace.steps.get(step + 1).is_some_and(|next| next.stack().peek(0).is_some_and(|size| size.is_zero()))
    {
        let address = trace.steps.step(step).stack().peek(0).map(address_of);
        return Some(format!("there is no contract at {}", address.unwrap_or_else(|| "an address it needs".to_owned())));
    }
    // `SLT(size of the answer, 32 for each value it is to hold)`
    let is_no_answer = |step: usize| {
        let stack = trace.steps.step(step);
        let word = |place: usize| stack.stack().peek(place).map(|word| *word.as_bytes());
        let due = word(1).map(|word| (word[..30].iter().all(|byte| *byte == 0), u16::from_be_bytes([word[30], word[31]])));
        word(0) == Some([0; 32]) && due.is_some_and(|(is_small, due)| is_small && due > 0 && due % 32 == 0)
    };
    if let Some((child, address)) = last_child
        && child.first_step == child.end_step
        && !child.failed
        && child.output == "0x"
        && end - child.end_step < AFTER_CALL
        && (child.end_step..end).any(|step| op(step) == RETURNDATASIZE)
        && tested(SLT).is_some_and(is_no_answer)
        && !(child.end_step..end).any(|step| op(step) == RETURNDATACOPY)
    {
        return Some(format!("it called {address}, where there is no contract, and got no answer to read"));
    }
    if !is_in_function {
        if input == "0x" {
            return Some("it was called without data, and has no receive or fallback function".to_owned());
        }
        if input.len() >= 10 && knows(&input[2..10]) == Some(false) {
            return Some(format!("it has no function with the selector {}, and no fallback function", &input[..10]));
        }
    }
    None
}

pub fn address_of(word: soldb_core::EvmWord) -> String {
    crate::recording::hex(&word.as_bytes()[12..])
}

/// Whether `child`'s failure is what ended `parent`: solc hands the data of a failed
/// call on, right after it.
pub fn is_passed_on(trace: &TransactionTrace, parent: &Frame, child: &Frame) -> bool {
    child.failed
        && child.output == parent.output
        // A contract may have more to do between the two (Safe, a governor), and an error
        // that says something is not the same twice by chance. One that says nothing is.
        && parent.end_step - child.end_step < if child.output == "0x" { AFTER_CALL } else { usize::MAX }
        && (child.end_step..parent.end_step).any(|step| trace.steps.step(step).op() == RETURNDATACOPY)
        && !(child.end_step..parent.end_step).any(|step| writes_error(trace, step, &child.output))
}

/// Whether a step writes the selector of an error, as solc does for one the contract raises.
fn writes_error(trace: &TransactionTrace, step: usize, output: &str) -> bool {
    let view = trace.steps.step(step);
    view.op() == 0x52
        && output.len() >= 10
        && view.stack().peek(1).is_some_and(|word| crate::recording::hex(&word.as_bytes()[..4]) == output[..10] && word.as_bytes()[4..].iter().all(|byte| *byte == 0))
}
