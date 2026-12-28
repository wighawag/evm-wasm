//! evm2-wasm's recording (docs/outcome-format.md, "The trace section") as SolDB's
//! trace. Both keep what changed from one step to the next, so nothing is expanded.

use std::collections::BTreeMap;
use std::sync::Arc;

use soldb_core::{
    ContractCreation, EvmWord, ExecutionCall, ExecutionLog, StepRecord, StepTable, TraceArtifacts,
};

/// A recording, and what each call in it is.
pub struct Recording {
    pub steps: StepTable,
    pub artifacts: TraceArtifacts,
    /// Every call and creation, in the order they started.
    pub frames: Vec<Frame>,
    /// What each slot the transaction touched held before it, by account and slot:
    /// known when it was read first, `None` when it was written blind.
    pub touched: BTreeMap<Key, Option<[u8; 32]>>,
    /// What each slot held, from the step given on. `None` is what it held before the
    /// transaction, which a write that is undone brings back.
    pub storage: BTreeMap<Key, Vec<(usize, Option<[u8; 32]>)>>,
}

/// An account and a slot.
pub type Key = (String, [u8; 32]);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// An index into `artifacts.calls`.
    Call(usize),
    /// An index into `artifacts.creations`.
    Creation(usize),
}

/// What the two kinds of SolDB's records have in common.
#[derive(Debug, Clone)]
pub struct Frame {
    pub kind: Kind,
    /// An index into `Recording::frames`.
    pub parent: Option<usize>,
    pub first_step: usize,
    /// One past its last step. Equal to `first_step` when it ran nothing.
    pub end_step: usize,
    pub failed: bool,
    pub stop: String,
    pub output: String,
}

const SSTORE: u8 = 0x55;
const MALFORMED: &str = "the recording is malformed";
const KINDS: [&str; 6] = ["CALL", "DELEGATECALL", "CALLCODE", "CREATE", "CREATE2", "STATICCALL"];

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn u8(&mut self) -> Result<u8, String> {
        let byte = *self.bytes.get(self.at).ok_or(MALFORMED)?;
        self.at += 1;
        Ok(byte)
    }
    fn number(&mut self) -> Result<u64, String> {
        let mut value = 0_u64;
        let mut shift = 0;
        loop {
            let byte = self.u8()?;
            // an amount of gas over 64 bits cannot be written by the recorder
            let part = u64::from(byte & 0x7f);
            if shift > 63 || (shift == 63 && part > 1) {
                return Err(MALFORMED.to_owned());
            }
            value |= part << shift;
            if byte < 0x80 {
                return Ok(value);
            }
            shift += 7;
        }
    }
    fn size(&mut self) -> Result<usize, String> {
        usize::try_from(self.number()?).map_err(|_| MALFORMED.to_owned())
    }
    fn take(&mut self, length: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(length).filter(|end| *end <= self.bytes.len()).ok_or(MALFORMED)?;
        let taken = &self.bytes[self.at..end];
        self.at = end;
        Ok(taken)
    }
    fn bytes(&mut self) -> Result<&'a [u8], String> {
        let length = self.size()?;
        self.take(length)
    }
    fn word(&mut self) -> Result<EvmWord, String> {
        let length = usize::from(self.u8()?);
        EvmWord::from_be_slice(self.take(length)?).ok_or_else(|| MALFORMED.to_owned())
    }
    fn text(&mut self) -> Result<String, String> {
        Ok(String::from_utf8_lossy(self.bytes()?).into_owned())
    }
}

pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(2 + bytes.len() * 2);
    text.push_str("0x");
    for byte in bytes {
        text.push(char::from(DIGITS[usize::from(byte >> 4)]));
        text.push(char::from(DIGITS[usize::from(byte & 15)]));
    }
    text
}

/// A call that is running, and what its last step had.
struct Running {
    frame: usize,
    stack: Vec<EvmWord>,
    returned: Arc<str>,
    /// What it wrote over, to be brought back if it fails.
    undo: Vec<(Key, Option<[u8; 32]>)>,
}

/// A step waits for its cost or its fault, which say the rest about it.
struct Waiting {
    record: StepRecord,
    kept: usize,
}

struct Builder {
    steps: StepTable,
    running: Vec<Running>,
    waiting: Option<Waiting>,
    /// The call whose stack the step appended last had.
    last_frame: Option<usize>,
}

impl Builder {
    fn flush(&mut self) -> Result<(), String> {
        let Some(Waiting { record, kept }) = self.waiting.take() else {
            return Ok(());
        };
        let running = self.running.last().ok_or(MALFORMED)?;
        if self.last_frame == Some(running.frame) {
            self.steps.append_kept(record, kept, running.stack[kept..].iter().copied());
        } else {
            self.steps.append(record, running.stack.iter().copied());
            self.last_frame = Some(running.frame);
        }
        Ok(())
    }
}

pub fn read(bytes: &[u8]) -> Result<Recording, String> {
    let mut r = Reader { bytes, at: 0 };
    let mut b = Builder {
        steps: StepTable::with_capacity(bytes.len() / 24),
        running: Vec::new(),
        waiting: None,
        last_frame: None,
    };
    let mut artifacts = TraceArtifacts::default();
    let mut frames: Vec<Frame> = Vec::new();
    let mut touched = BTreeMap::new();
    let mut storage: BTreeMap<Key, Vec<(usize, Option<[u8; 32]>)>> = BTreeMap::new();
    while r.at < bytes.len() {
        match r.u8()? {
            // ENTER
            1 => {
                b.flush()?;
                let kind = *KINDS.get(usize::from(r.u8()?)).ok_or(MALFORMED)?;
                r.number()?;
                let from = hex(r.take(20)?);
                let to = hex(r.take(20)?);
                r.take(20)?;
                let code_address = hex(r.take(20)?);
                let value = r.word()?.to_string();
                let gas_limit = r.number()?;
                let input = hex(r.bytes()?);
                let first_step = b.steps.len();
                let depth = b.running.len() as u64 + 1;
                let parent = b.running.last().map(|running| running.frame);
                // SolDB takes a record without a parent for a transaction of its own
                let parent_id = parent;
                let kind = if kind.starts_with("CREATE") {
                    artifacts.creations.push(ContractCreation {
                        id: frames.len(),
                        parent_id,
                        depth,
                        entry_step: Some(first_step),
                        exit_step: None,
                        create_type: kind.to_owned(),
                        caller: from,
                        address: Some(to),
                        value,
                        init_code: input,
                        gas_limit,
                        gas_used: None,
                        output: None,
                        success: None,
                        error: None,
                        code_hash: None,
                    });
                    Kind::Creation(artifacts.creations.len() - 1)
                } else {
                    artifacts.calls.push(ExecutionCall {
                        id: frames.len(),
                        parent_id,
                        depth,
                        entry_step: Some(first_step),
                        exit_step: None,
                        call_type: kind.to_owned(),
                        from,
                        to,
                        bytecode_address: code_address,
                        value,
                        input,
                        gas_limit,
                        gas_used: None,
                        output: None,
                        success: None,
                        error: None,
                        code_hash: None,
                    });
                    Kind::Call(artifacts.calls.len() - 1)
                };
                b.running.push(Running { frame: frames.len(), stack: Vec::new(), returned: Arc::from(""), undo: Vec::new() });
                b.steps.start_memory_frame();
                frames.push(Frame {
                    kind,
                    parent,
                    first_step,
                    end_step: first_step,
                    failed: false,
                    stop: String::new(),
                    output: String::new(),
                });
            }
            // EXIT
            2 => {
                b.flush()?;
                let succeeded = r.u8()? == 0;
                r.number()?;
                let gas_used = Some(r.number()?);
                r.number()?;
                let stop = r.text()?;
                let output = hex(r.bytes()?);
                let running = b.running.pop().ok_or(MALFORMED)?;
                b.steps.end_memory_frame();
                if succeeded {
                    if let Some(caller) = b.running.last_mut() {
                        caller.undo.extend(running.undo);
                    }
                } else {
                    for (key, word) in running.undo.into_iter().rev() {
                        storage.entry(key).or_default().push((b.steps.len(), word));
                    }
                }
                let exit_step = Some(b.steps.len());
                let error = (!succeeded).then(|| stop.clone());
                let frame = &mut frames[running.frame];
                frame.end_step = b.steps.len();
                frame.failed = !succeeded;
                frame.stop = stop;
                frame.output.clone_from(&output);
                match frame.kind {
                    Kind::Call(index) => {
                        let call = &mut artifacts.calls[index];
                        call.exit_step = exit_step;
                        call.gas_used = gas_used;
                        call.output = Some(output);
                        call.success = Some(succeeded);
                        call.error = error;
                    }
                    Kind::Creation(index) => {
                        let creation = &mut artifacts.creations[index];
                        creation.exit_step = exit_step;
                        creation.gas_used = gas_used;
                        creation.output = Some(output);
                        creation.success = Some(succeeded);
                        creation.error = error;
                    }
                }
            }
            // STEP
            3 => {
                b.flush()?;
                let flags = r.u8()?;
                let op = r.u8()?;
                let pc = r.number()?;
                let gas = r.number()?;
                if flags & 1 != 0 {
                    r.number()?;
                }
                let depth = b.running.len() as u64;
                let running = b.running.last_mut().ok_or(MALFORMED)?;
                let mut kept = running.stack.len();
                if flags & 2 != 0 {
                    kept = r.size()?;
                    if kept > running.stack.len() {
                        return Err(MALFORMED.to_owned());
                    }
                    running.stack.truncate(kept);
                    for _ in 0..r.number()? {
                        running.stack.push(r.word()?);
                    }
                }
                if flags & 4 != 0 {
                    let size = r.number()?;
                    let offset = r.number()?;
                    let data = r.bytes()?;
                    b.steps.write_memory(offset, data, size).map_err(|error| error.to_string())?;
                }
                if flags & 8 != 0 {
                    running.returned = Arc::from(&hex(r.bytes()?)[2..]);
                }
                let return_data = Some(Arc::clone(&running.returned));
                b.waiting = Some(Waiting { record: StepRecord { pc, op, gas, depth, return_data, ..Default::default() }, kept });
            }
            // COST
            4 => {
                let cost = r.number()?;
                if let Some(waiting) = &mut b.waiting {
                    waiting.record.gas_cost = cost;
                }
                b.flush()?;
            }
            // FAULT
            5 => {
                let stop = r.text()?;
                if let Some(waiting) = &mut b.waiting {
                    waiting.record.error = Some(stop);
                }
                b.flush()?;
            }
            // STORAGE
            6 => {
                let account = hex(r.take(20)?);
                let slot = r.word()?;
                let after = r.word()?;
                let is_write = b.waiting.as_ref().is_some_and(|waiting| waiting.record.op == SSTORE);
                let key = (account, slot.0);
                let before = *touched.entry(key.clone()).or_insert_with(|| (!is_write).then_some(after.0));
                let held = storage.entry(key.clone()).or_default();
                let last = held.last().and_then(|(_, word)| *word);
                // a write is there from the next step on, and the one that waits is not counted yet
                if is_write {
                    held.push((b.steps.len() + 1, Some(after.0)));
                    b.running.last_mut().ok_or(MALFORMED)?.undo.push((key, last));
                } else if last.or(before) != Some(after.0) {
                    held.push((b.steps.len(), Some(after.0)));
                }
            }
            // LOG
            7 => {
                let address = hex(r.take(20)?);
                let count = r.u8()?;
                let topics = (0..count).map(|_| Ok(hex(r.take(32)?))).collect::<Result<Vec<_>, String>>()?;
                let data = hex(r.bytes()?);
                let depth = b.running.len() as u64;
                // its step is the one that waits
                artifacts.logs.push(ExecutionLog { index: b.steps.len(), depth, address, topics, data });
            }
            // SELFDESTRUCT
            8 => {
                r.take(40)?;
                r.word()?;
            }
            // JUMP
            9 => {
                r.number()?;
                r.number()?;
            }
            _ => return Err(MALFORMED.to_owned()),
        }
    }
    if !b.running.is_empty() || b.waiting.is_some() || frames.is_empty() {
        return Err(MALFORMED.to_owned());
    }
    Ok(Recording { steps: b.steps, artifacts, frames, touched, storage })
}
