//! The trace recorder (ADR 0010): what a debugger shows, as one stream of events
//! in the order they happened. The layout is in `docs/outcome-format.md`.
//!
//! A step holds only what changed since the step before it in the same frame, so
//! the reader rebuilds the stack and the memory. Only the steps of the window that
//! was asked for are written; the others are counted.

use alloy_primitives::{Address, Log, U256};
use evm2::{
    BaseEvmTypes, Inspector, InspectorConfig,
    interpreter::{InstrStop, Interpreter, Message, MessageResult, op},
};

/// What to record. Calls and creates always are.
pub mod options {
    /// The steps of the window.
    pub const STEPS: u32 = 1 << 0;
    /// Their stacks.
    pub const STACK: u32 = 1 << 1;
    /// Their memory.
    pub const MEMORY: u32 = 1 << 2;
    /// Every SLOAD and SSTORE up to the end of the window.
    pub const STORAGE: u32 = 1 << 3;
    /// Their return data buffer.
    pub const RETURN_DATA: u32 = 1 << 4;
    /// Every JUMP and JUMPI, with the number of its step.
    pub const JUMPS: u32 = 1 << 5;
    /// The inputs and outputs of calls and creates.
    pub const DATA: u32 = 1 << 6;
    /// The logs and the selfdestructs.
    pub const LOGS: u32 = 1 << 7;
    /// Of the calls and creates, their data and the logs: only the transaction's own.
    pub const TOP_ONLY: u32 = 1 << 8;
}
use options::*;

#[derive(Clone, Copy, Debug, Default)]
pub struct TraceRequest {
    pub options: u32,
    /// Bytes of events held at most. Past it nothing more is recorded.
    pub max_bytes: u32,
    /// The window: the first step, counted from 0, and how many.
    pub from: u64,
    pub count: u64,
}

mod event {
    pub const ENTER: u8 = 1;
    pub const EXIT: u8 = 2;
    pub const STEP: u8 = 3;
    pub const COST: u8 = 4;
    pub const FAULT: u8 = 5;
    pub const STORAGE: u8 = 6;
    pub const LOG: u8 = 7;
    pub const SELFDESTRUCT: u8 = 8;
    pub const JUMP: u8 = 9;
}

/// Flags of a step: which parts follow.
const HAS_REFUND: u8 = 1;
const HAS_STACK: u8 = 2;
const HAS_MEMORY: u8 = 4;
const HAS_RETURN_DATA: u8 = 8;

/// What the reader knows of a running frame, and what its current step may change.
#[derive(Default)]
struct Open {
    address: Address,
    /// One more than the program counter of its last instruction, 0 when it ran none.
    last_pc: u64,
    /// The reader has the stack and the memory of an earlier step of this frame.
    synced: bool,
    stack_len: usize,
    opcode: u8,
    memory_len: usize,
    /// Where the last step wrote to memory, at most.
    written: Option<(usize, usize)>,
    /// Gas before the current step, while its cost is not known.
    gas: Option<u64>,
    /// The current step is in the window.
    recorded: bool,
    /// The slot the current SLOAD or SSTORE names, and the value an SSTORE writes.
    slot: Option<(U256, Option<U256>)>,
}

pub struct TraceRecorder {
    request: TraceRequest,
    buf: Vec<u8>,
    open: Vec<Open>,
    steps: u64,
    refund: u64,
    truncated: bool,
}

fn varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(value as u8 | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn word(out: &mut Vec<u8>, value: &U256) {
    let bytes = value.to_be_bytes::<32>();
    let skip = value.leading_zeros() / 8;
    out.push(32 - skip as u8);
    out.extend_from_slice(&bytes[skip..]);
}

/// How many of the `before` items of the stack an instruction left as they were, at least.
fn untouched(opcode: u8, before: usize, after: usize) -> usize {
    let common = before.min(after);
    match opcode {
        // these push one item or none, and change no other
        0x50 | 0x52 | 0x53 | 0x55 | 0x56 | 0x57 | 0x5b | 0x5d | 0x5f..=0x8f => common,
        0x90..=0x9f => common.saturating_sub(opcode as usize - 0x8e),
        // DUPN, SWAPN and EXCHANGE name their depth in the code
        0xe6..=0xe8 => 0,
        _ => common.saturating_sub(1),
    }
}

impl TraceRecorder {
    pub fn new(request: TraceRequest) -> Self {
        Self { request, buf: Vec::new(), open: Vec::new(), steps: 0, refund: 0, truncated: false }
    }

    fn has(&self, option: u32) -> bool {
        self.request.options & option != 0
    }

    /// The running frame is left out.
    fn is_hidden(&self) -> bool {
        self.open.len() > 1 && self.has(TOP_ONLY)
    }

    /// Whether `bytes` more can be held. When not, nothing is recorded from here on, and
    /// what was is given up: the reader refuses a cut trace.
    fn fits(&mut self, bytes: usize) -> bool {
        // 160: more than the fixed part of any event
        if self.truncated || self.buf.len() + bytes + 160 > self.request.max_bytes as usize {
            self.truncated = true;
            self.buf = Vec::new();
        }
        !self.truncated
    }

    fn bytes(&mut self, bytes: &[u8]) {
        varint(&mut self.buf, bytes.len() as u64);
        self.buf.extend_from_slice(bytes);
    }

    /// The current step of the running frame has charged all it will: `forwarded` is what a
    /// create hands to its frame, which is not part of its cost.
    fn charge(&mut self, remaining: u64, forwarded: u64) {
        let Some(open) = self.open.last_mut() else { return };
        let Some(before) = open.gas.take() else { return };
        if open.recorded && !self.truncated {
            self.buf.push(event::COST);
            varint(&mut self.buf, before.saturating_sub(remaining.saturating_add(forwarded)));
        }
    }

    fn enter(&mut self, interp: &Interpreter<'_, '_, BaseEvmTypes>, message: &Message<BaseEvmTypes>) {
        let forwarded = if message.kind.is_create() { message.gas_limit } else { 0 };
        self.charge(interp.gas().remaining(), forwarded);
        self.open.push(Open { address: message.destination, ..Default::default() });
        if self.is_hidden() {
            return;
        }
        let input = if self.has(DATA) { message.input.len() } else { 0 };
        if !self.fits(input) {
            return;
        }
        self.buf.push(event::ENTER);
        self.buf.push(message.kind as u8);
        varint(&mut self.buf, self.steps);
        for address in [&message.caller, &message.destination, &message.call_target, &message.code_address] {
            self.buf.extend_from_slice(address.as_slice());
        }
        word(&mut self.buf, &message.value);
        varint(&mut self.buf, message.gas_limit);
        if input > 0 {
            let input = message.input.to_bytes(interp.memory());
            self.bytes(&input);
        } else {
            self.buf.push(0);
        }
    }

    fn exit(&mut self, message: &Message<BaseEvmTypes>, result: &MessageResult<BaseEvmTypes>) {
        let hidden = self.is_hidden();
        let last_pc = self.open.pop().map_or(0, |open| open.last_pc);
        if hidden {
            return;
        }
        let output: &[u8] = if self.has(DATA) { result.output.as_ref() } else { &[] };
        if !self.fits(output.len()) {
            return;
        }
        self.buf.push(event::EXIT);
        self.buf.push(match result.stop {
            s if s.is_success() => 0,
            InstrStop::Revert => 1,
            _ => 2,
        });
        varint(&mut self.buf, self.steps);
        varint(&mut self.buf, message.gas_limit.saturating_sub(result.gas.remaining()));
        varint(&mut self.buf, last_pc);
        self.stop(result.stop);
        self.bytes(output);
    }

    /// The step `interp` is about to run, as what changed since the frame's last one.
    fn record(&mut self, interp: &mut Interpreter<'_, '_, BaseEvmTypes>, opcode: u8, open: &mut Open) {
        let frame_refund = interp.gas().refunded();
        let refund = interp.host().tx_refunded(frame_refund).max(0) as u64;
        let stack = interp.stack();
        let stack = stack.as_slice();
        let kept = if open.synced { untouched(open.opcode, open.stack_len, stack.len()) } else { 0 };
        let memory = interp.memory().as_slice();
        // What the reader does not know of the memory. It extends it with zeroes by itself.
        let (offset, end) = match (open.synced, open.written.take()) {
            (false, _) => (0, memory.len()),
            (true, None) => (0, 0),
            (true, Some((offset, len))) => {
                let offset = offset.min(memory.len());
                (offset, offset.saturating_add(len).min(memory.len()))
            }
        };
        let return_data = interp.return_data().as_ref();
        // Only these change it. It is not compared: it can be large, and gas bounds no comparison.
        let may_have_returned = !open.synced || matches!(open.opcode, 0xf0..=0xf2 | 0xf4 | 0xf5 | 0xfa);
        let has_stack = self.has(STACK);
        let has_memory = self.has(MEMORY) && (end > offset || memory.len() != open.memory_len);
        let has_return_data = self.has(RETURN_DATA) && may_have_returned && !(return_data.is_empty() && !open.synced);
        let size = if has_stack { 33 * (stack.len() - kept) } else { 0 }
            + if has_memory { end - offset } else { 0 }
            + if has_return_data { return_data.len() } else { 0 };
        if !self.fits(size) {
            return;
        }
        let has_refund = refund != self.refund;
        self.buf.push(event::STEP);
        self.buf.push(
            u8::from(has_refund) * HAS_REFUND
                | u8::from(has_stack) * HAS_STACK
                | u8::from(has_memory) * HAS_MEMORY
                | u8::from(has_return_data) * HAS_RETURN_DATA,
        );
        self.buf.push(opcode);
        varint(&mut self.buf, interp.pc() as u64);
        varint(&mut self.buf, interp.gas().remaining());
        if has_refund {
            varint(&mut self.buf, refund);
            self.refund = refund;
        }
        if has_stack {
            varint(&mut self.buf, kept as u64);
            varint(&mut self.buf, (stack.len() - kept) as u64);
            for item in &stack[kept..] {
                word(&mut self.buf, item);
            }
        }
        if has_memory {
            varint(&mut self.buf, memory.len() as u64);
            varint(&mut self.buf, offset as u64);
            self.bytes(&memory[offset..end]);
        }
        if has_return_data {
            self.bytes(return_data);
        }
        open.synced = true;
        open.opcode = opcode;
        open.stack_len = stack.len();
        open.memory_len = memory.len();
        open.written = if self.has(MEMORY) { memory_written(opcode, stack) } else { None };
        open.gas = Some(interp.gas().remaining());
    }

    /// evm2's name for a stop, which is the vocabulary: no number of evm2's leaks out.
    fn stop(&mut self, stop: InstrStop) {
        self.bytes(format!("{stop:?}").as_bytes());
    }
}

/// Where `opcode` will write to memory, from the operands it is about to pop.
fn memory_written(opcode: u8, stack: &[U256]) -> Option<(usize, usize)> {
    let at = |n: usize| stack.len().checked_sub(n + 1).and_then(|i| usize::try_from(stack[i]).ok());
    let (offset, len) = match opcode {
        op::MSTORE => (at(0)?, 32),
        op::MSTORE8 => (at(0)?, 1),
        op::CALLDATACOPY | op::CODECOPY | op::RETURNDATACOPY | op::MCOPY => (at(0)?, at(2)?),
        op::EXTCODECOPY => (at(1)?, at(3)?),
        op::CALL | op::CALLCODE => (at(5)?, at(6)?),
        op::DELEGATECALL | op::STATICCALL => (at(4)?, at(5)?),
        _ => return None,
    };
    (len > 0).then_some((offset, len))
}

impl Inspector<BaseEvmTypes> for TraceRecorder {
    fn inspector_config(&self) -> InspectorConfig {
        // The number of a frame's first step needs them all counted.
        if self.has(STEPS | JUMPS) { InspectorConfig::new() } else { InspectorConfig::without_steps() }
    }

    fn step(&mut self, interp: &mut Interpreter<'_, '_, BaseEvmTypes>) {
        // another recorder may have asked for the steps
        if !self.has(STEPS | JUMPS) {
            return;
        }
        let index = self.steps;
        self.steps += 1;
        if self.truncated {
            return;
        }
        let opcode = interp.opcode();
        let pc = interp.pc() as u64;
        if let Some(open) = self.open.last_mut() {
            open.last_pc = pc + 1;
        }
        if self.has(JUMPS) && matches!(opcode, op::JUMP | op::JUMPI) && self.fits(0) {
            self.buf.push(event::JUMP);
            varint(&mut self.buf, index);
            varint(&mut self.buf, pc);
        }
        if !self.has(STEPS) {
            return;
        }
        let Some(mut open) = self.open.pop() else { return };
        let past = index.saturating_sub(self.request.from) >= self.request.count;
        open.recorded = index >= self.request.from && !past;
        open.slot = None;
        if self.has(STORAGE) && !past {
            open.slot = match (opcode, interp.stack().as_slice()) {
                (op::SLOAD, [.., key]) => Some((*key, None)),
                (op::SSTORE, [.., value, key]) => Some((*key, Some(*value))),
                _ => None,
            };
        }
        if open.recorded {
            self.record(interp, opcode, &mut open);
        }
        self.open.push(open);
    }

    fn step_end(&mut self, interp: &mut Interpreter<'_, '_, BaseEvmTypes>) {
        if !self.has(STEPS) || self.truncated {
            return;
        }
        let Some(open) = self.open.last_mut() else { return };
        let fault = interp.result().err().filter(|stop| stop.is_halt());
        if let Some(stop) = fault {
            open.gas = None;
            if open.recorded && self.fits(0) {
                self.buf.push(event::FAULT);
                self.stop(stop);
            }
            return;
        }
        if let Some((key, written)) = open.slot.take() {
            let address = open.address;
            let value = written.or_else(|| interp.stack().peek(0)).unwrap_or_default();
            if self.fits(0) {
                self.buf.push(event::STORAGE);
                self.buf.extend_from_slice(address.as_slice());
                word(&mut self.buf, &key);
                word(&mut self.buf, &value);
            }
        }
        self.charge(interp.gas().remaining(), 0);
    }

    fn log(&mut self, log: &Log, _host: &mut evm2::Evm<'_, BaseEvmTypes>) {
        if !self.has(LOGS) || self.is_hidden() || !self.fits(log.data.data.len() + 32 * 4) {
            return;
        }
        self.buf.push(event::LOG);
        self.buf.extend_from_slice(log.address.as_slice());
        self.buf.push(log.topics().len() as u8);
        for topic in log.topics() {
            self.buf.extend_from_slice(topic.as_slice());
        }
        self.bytes(log.data.data.as_ref());
    }

    fn selfdestruct(&mut self, contract: &Address, target: &Address, value: &U256, _host: &mut evm2::Evm<'_, BaseEvmTypes>) {
        if self.has(LOGS) && !self.is_hidden() && self.fits(0) {
            self.buf.push(event::SELFDESTRUCT);
            self.buf.extend_from_slice(contract.as_slice());
            self.buf.extend_from_slice(target.as_slice());
            word(&mut self.buf, value);
        }
    }

    fn call(
        &mut self,
        interp: &mut Interpreter<'_, '_, BaseEvmTypes>,
        message: &mut Message<BaseEvmTypes>,
    ) -> Option<MessageResult<BaseEvmTypes>> {
        self.enter(interp, message);
        None
    }

    fn call_end(
        &mut self,
        _interp: &mut Interpreter<'_, '_, BaseEvmTypes>,
        message: &Message<BaseEvmTypes>,
        result: &mut MessageResult<BaseEvmTypes>,
    ) {
        self.exit(message, result);
    }

    fn create(
        &mut self,
        interp: &mut Interpreter<'_, '_, BaseEvmTypes>,
        message: &mut Message<BaseEvmTypes>,
    ) -> Option<MessageResult<BaseEvmTypes>> {
        self.enter(interp, message);
        None
    }

    fn create_end(
        &mut self,
        _interp: &mut Interpreter<'_, '_, BaseEvmTypes>,
        message: &Message<BaseEvmTypes>,
        result: &mut MessageResult<BaseEvmTypes>,
    ) {
        self.exit(message, result);
    }
}

/// How long [`encode_trace`] makes it.
pub fn trace_len(recorder: &TraceRecorder) -> usize {
    recorder.buf.len() + 13
}

pub fn encode_trace(out: &mut Vec<u8>, recorder: &TraceRecorder) {
    // exactly: it can be large, and a vector that grows is there twice
    out.reserve_exact(trace_len(recorder));
    let start = out.len();
    out.extend_from_slice(&recorder.steps.to_le_bytes());
    out.push(u8::from(recorder.truncated));
    out.extend_from_slice(&recorder.buf);
    let section_len = (out.len() - start) as u32;
    out.extend_from_slice(&section_len.to_le_bytes());
}
