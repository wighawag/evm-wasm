//! One transaction, open for questions.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{json, Value};
use soldb_core::{opcode, TraceCapabilities, TransactionTrace};
use soldb_debugger::stepping::{ContractDebugInfo, JumpMarker, LocalsStatus, SourceCache, StepLocation, StepMap, VariableKind};
use soldb_debugger::{
    error_abis, state_value, state_variables, ChainStorage, CodeGenerator, DebugValue, DebugValueStatus, ErrorRegistry,
    SourceFunction, SourceParam, StateVariable, StorageLayout, StorageTape,
};
use soldb_ethdebug::metadata::{EthdebugInfo, Instruction, SourceLocation, SourceMapContext, SourceMapJump};
use soldb_ethdebug::source_map::{build_pc_to_instruction_map, parse_srcmap};

use crate::layout::{self, Audit, Renames};
use crate::origin;
use crate::reason;
use crate::recording::{self, Key, Kind, Recording};

type Slot = [u8; 32];

const UNPROVEN: &str = "where it is on the stack could not be confirmed";

/// What the host knows of the transaction, and of the code it ran.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Opening {
    /// Each program, once. A call names it by its place here.
    programs: Vec<Program>,
    /// By call, in the order of `Loaded::calls`: its program, or why it has none.
    calls: Vec<CallProgram>,
}

#[derive(Deserialize, Clone)]
#[serde(untagged)]
enum CallProgram {
    Known(usize),
    Unknown(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Program {
    name: String,
    is_creation: bool,
    /// Without `0x`. Places a deployment fills in may hold anything.
    code: String,
    source_map: String,
    /// The number a source map uses, the path, and the text when it is known.
    sources: Vec<(u64, String, Option<String>)>,
    /// Why no variable of this program can be shown.
    no_variables: Option<String>,
    /// Why its lines may be off.
    approximate: Option<String>,
    storage: Option<Value>,
    errors: Option<Value>,
    /// Those of the other contracts of its build.
    other_errors: Option<Value>,
    /// Signature by selector, without `0x`.
    functions: Option<BTreeMap<String, String>>,
    /// Whether it has a `receive` or a `fallback`, when that is known.
    catches_all: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Question {
    /// A step, with its line, its path and its variables.
    At(usize),
    /// The step another way leads to.
    Move { from: usize, how: Way },
    /// The value at a path such as `pieces[5].owner`.
    Read { at: usize, path: String },
    /// Words of storage as they were before the transaction, `null` when unknown.
    Give(Vec<(String, String, Option<String>)>),
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Way {
    /// The next line here or in a caller, over the calls this one makes.
    Next,
    /// The next line anywhere.
    Into,
    /// Back in the caller.
    Out,
    /// The same three, backwards.
    Back,
    BackInto,
    BackOut,
}

/// A recording, read, that waits for the programs it ran.
pub struct Loaded(Recording);

impl Loaded {
    pub fn new(bytes: &[u8]) -> Result<Self, String> {
        recording::read(bytes).map(Self)
    }

    /// Every call, for the host to find its program.
    pub fn calls(&self) -> String {
        let artifacts = &self.0.artifacts;
        let calls: Vec<Value> = self
            .0
            .frames
            .iter()
            .map(|frame| match frame.kind {
                Kind::Call(index) => {
                    let call = &artifacts.calls[index];
                    json!({"type": call.call_type, "to": call.to, "codeAddress": call.bytecode_address,
                        "steps": frame.end_step - frame.first_step})
                }
                Kind::Creation(index) => {
                    let creation = &artifacts.creations[index];
                    json!({"type": creation.create_type, "to": creation.address, "initCode": creation.init_code,
                        // the code it left, which a transaction that fails takes away again
                        "deployed": (!frame.failed).then_some(&frame.output),
                        "steps": frame.end_step - frame.first_step})
                }
            })
            .collect();
        json!({"calls": calls, "steps": self.0.steps.len()}).to_string()
    }

    pub fn open(self, input: &[u8]) -> Result<Session, String> {
        let opening: Opening = serde_json::from_slice(input).map_err(|error| error.to_string())?;
        Session::new(self.0, opening)
    }
}

pub struct Session {
    trace: TransactionTrace,
    frames: Vec<recording::Frame>,
    map: StepMap,
    tape: StorageTape,
    errors: ErrorRegistry,
    /// solc does not list an error that is only raised in assembly, and the library that
    /// declares it does.
    other_errors: ErrorRegistry,
    storage: Storage,
    /// By name in SolDB's map, which is a program's place in the opening.
    facts: Vec<Facts>,
    /// By call: its program, or why it has none.
    calls: Vec<CallProgram>,
    audit: Audit,
}

/// What the page is told of a program besides what SolDB knows.
struct Facts {
    name: String,
    no_variables: Option<String>,
    approximate: Option<String>,
    has_storage: bool,
    renames: Renames,
    is_creation: bool,
    /// Every type its sources declare.
    declared: HashSet<String>,
    catches_all: Option<bool>,
    /// Names of types that mean two things.
    ambiguous: Vec<String>,
    functions: Option<BTreeMap<String, String>>,
}

/// Storage at a step. SolDB has a tape of its own, which is left empty: it forgets a
/// write that repeats one that was undone.
struct Storage {
    /// What the recording says of it.
    held: BTreeMap<Key, Vec<(usize, Option<Slot>)>>,
    /// What the recording says of it before the transaction.
    touched: BTreeMap<Key, Option<Slot>>,
    given: HashMap<Key, Option<Slot>>,
    /// Asked and not known yet.
    wanted: RefCell<Vec<Key>>,
    step: Cell<usize>,
}

impl ChainStorage for Storage {
    fn word(&self, address: &str, slot: &Slot) -> Option<Slot> {
        let key = (address.to_ascii_lowercase(), *slot);
        if let Some(held) = self.held.get(&key) {
            let next = held.partition_point(|(from, _)| *from <= self.step.get());
            if let Some((_, Some(word))) = next.checked_sub(1).map(|last| held[last]) {
                return Some(word);
            }
        }
        if let Some(Some(word)) = self.touched.get(&key) {
            return Some(*word);
        }
        if let Some(word) = self.given.get(&key) {
            return *word;
        }
        let mut wanted = self.wanted.borrow_mut();
        if !wanted.contains(&key) {
            wanted.push(key);
        }
        None
    }
    fn label(&self) -> &str {
        "the chain"
    }
}

fn bytes_of(text: &str) -> Vec<u8> {
    let digit = |byte: u8| char::from(byte).to_digit(16).unwrap_or(0) as u8;
    let digits = text.strip_prefix("0x").unwrap_or(text).as_bytes();
    // a library that is not linked reads as zeros
    digits.chunks_exact(2).map(|pair| digit(pair[0]) << 4 | digit(pair[1])).collect()
}

fn word_of(text: &str) -> Result<Slot, String> {
    let digits = text.strip_prefix("0x").unwrap_or(text);
    if digits.len() > 64 || !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("{text:?} is not a word"));
    }
    let bytes = bytes_of(&format!("{digits:0>64}"));
    Ok(bytes.try_into().expect("64 digits are 32 bytes"))
}

fn debug_info(
    program: &Program,
    index: usize,
    renames: &Renames,
    address: Option<&str>,
    cache: &mut SourceCache,
) -> Result<ContractDebugInfo, String> {
    let failed = |error: soldb_core::SoldbError| format!("{}: {error}", program.name);
    let code = bytes_of(&program.code);
    let entries = parse_srcmap(&program.source_map).map_err(failed)?;
    let texts: BTreeMap<u64, String> =
        program.sources.iter().filter_map(|(id, _, text)| Some((*id, layout::readable(text.as_deref()?, renames)))).collect();
    let mut instructions = Vec::with_capacity(entries.len());
    for (pc, place) in build_pc_to_instruction_map(&code) {
        let Some(entry) = entries.get(place) else { break };
        let place = u64::try_from(entry.file_index)
            .ok()
            .zip(u64::try_from(entry.offset).ok())
            .zip(u64::try_from(entry.length).ok())
            .map(|((source_id, offset), length)| SourceLocation { source_id, offset, length });
        // a place outside its text would be a line of something else
        let place = place.filter(|p| texts.get(&p.source_id).is_some_and(|t| p.offset + p.length <= t.len() as u64));
        let jump = match entry.jump_type.as_str() {
            "i" => SourceMapJump::Into,
            "o" => SourceMapJump::Out,
            _ => SourceMapJump::Regular,
        };
        let context = SourceMapContext { code: place, jump, modifier_depth: entry.modifier_depth };
        instructions.extend(Instruction::from_bytecode(&code, pc, context));
    }
    let info = EthdebugInfo {
        compilation: json!({"compiler": {"name": "solc"}}),
        // the page's name is in `Facts`: two contracts may share one
        contract_name: index.to_string(),
        environment: if program.is_creation { "create" } else { "call" }.to_owned(),
        instructions,
        sources: program.sources.iter().map(|(id, path, _)| (*id, path.clone())).collect(),
        variable_locations: BTreeMap::new(),
    };
    let storage = program.storage.as_ref().map(StorageLayout::parse).transpose().map_err(failed)?;
    let generator = program.no_variables.is_none().then_some(CodeGenerator::Legacy);
    Ok(ContractDebugInfo::with_source_cache(address, &index.to_string(), info, texts, cache)
        .with_code_generator(generator.or(Some(CodeGenerator::ViaIr)))
        .with_code_hash(Some(&code_name(index)))
        .with_storage_layout(storage))
}

/// SolDB matches a call to its code by hash. Any name both sides give will do.
fn code_name(program: usize) -> String {
    format!("0x{program:x}")
}

/// Stands for code that is not known. SolDB 0.4.8 takes the only contract it has for
/// the transaction's own when nothing says otherwise (fixed in its #243, after 0.4.8),
/// so something always does.
fn unknown(address: &str, call: usize) -> ContractDebugInfo {
    let info = EthdebugInfo {
        compilation: Value::Null,
        contract_name: "?".to_owned(),
        environment: "call".to_owned(),
        instructions: Vec::new(),
        sources: BTreeMap::new(),
        variable_locations: BTreeMap::new(),
    };
    ContractDebugInfo::new(Some(address), "?", info, BTreeMap::new()).with_code_hash(Some(&format!("0xunknown{call}")))
}

impl Session {
    fn new(recording: Recording, opening: Opening) -> Result<Self, String> {
        let Recording { steps, mut artifacts, frames, touched, storage } = recording;
        let Opening { programs, calls } = opening;
        if calls.len() != frames.len() {
            return Err("each call needs a program, or a reason to have none".to_owned());
        }
        let mut cache = SourceCache::default();
        let renames: Vec<Renames> = programs
            .iter()
            .map(|p| Renames::new(&p.sources.iter().filter_map(|(_, _, text)| text.as_deref()).collect::<Vec<_>>()))
            .collect();
        let mut infos = Vec::new();
        let mut made = Vec::new();
        for (index, frame) in frames.iter().enumerate() {
            let (address, hash) = match frame.kind {
                Kind::Call(call) => {
                    let call = &mut artifacts.calls[call];
                    (Some(call.bytecode_address.clone()), &mut call.code_hash)
                }
                Kind::Creation(creation) => {
                    let creation = &mut artifacts.creations[creation];
                    (creation.address.clone(), &mut creation.code_hash)
                }
            };
            let address = address.unwrap_or_default();
            match &calls[index] {
                CallProgram::Known(program) => {
                    let known = programs.get(*program).ok_or("a call names a program that is not there")?;
                    *hash = Some(code_name(*program));
                    if !made.contains(&(address.clone(), *program)) {
                        infos.push(debug_info(known, *program, &renames[*program], Some(&address), &mut cache)?);
                        made.push((address, *program));
                    }
                }
                CallProgram::Unknown(_) => {
                    *hash = Some(format!("0xunknown{index}"));
                    infos.push(unknown(&address, index));
                }
            }
        }
        let mut errors = ErrorRegistry::default();
        let mut other_errors = ErrorRegistry::default();
        for program in &programs {
            if let Some(known) = &program.other_errors {
                other_errors.extend(error_abis(known).map_err(|error| error.to_string())?);
            }
            if let Some(known) = &program.errors {
                errors.extend(error_abis(known).map_err(|error| error.to_string())?);
            }
        }
        let root = &frames[0];
        let (from, to, value, input, created) = match root.kind {
            Kind::Call(index) => {
                let c = &artifacts.calls[index];
                (c.from.clone(), Some(c.to.clone()), c.value.clone(), c.input.clone(), None)
            }
            Kind::Creation(index) => {
                let c = &artifacts.creations[index];
                (c.caller.clone(), None, c.value.clone(), c.init_code.clone(), c.address.clone())
            }
        };
        let trace = TransactionTrace {
            tx_hash: None,
            from_addr: from,
            to_addr: to,
            value,
            input_data: input,
            gas_used: 0,
            output: root.output.clone(),
            success: !root.failed,
            error: None,
            debug_trace_available: true,
            contract_address: created,
            backend: None,
            capabilities: TraceCapabilities {
                opcode_steps: true,
                stack: true,
                memory: true,
                storage: true,
                call_trace: true,
                return_data: true,
                ..Default::default()
            },
            artifacts,
            steps,
        };
        let map = StepMap::new(&trace, infos);
        let tape = StorageTape::new(&trace, &map);
        let texts: Vec<HashMap<u64, String>> = programs
            .iter()
            .zip(&renames)
            .map(|(p, renames)| match p.no_variables {
                Some(_) => HashMap::new(),
                None => p.sources.iter().filter_map(|(id, _, text)| Some((*id, layout::readable(text.as_deref()?, renames)))).collect(),
            })
            .collect();
        // the ones without variables have a state to show
        let types: Vec<(Vec<String>, HashSet<String>)> = programs
            .iter()
            .zip(&renames)
            .map(|(p, renames)| {
                let texts: Vec<String> = p.sources.iter().filter_map(|(_, _, text)| Some(layout::readable(text.as_deref()?, renames))).collect();
                let texts = || texts.iter().map(String::as_str);
                (layout::ambiguous_types(texts()), layout::declared_types(texts()))
            })
            .collect();
        let audit = Audit::new(&trace, &map, &frames, |name, source| {
            texts.get(name.parse::<usize>().ok()?)?.get(&source).map(String::as_str)
        });
        let facts = programs
            .into_iter()
            .zip(types)
            .zip(renames)
            .map(|((p, (ambiguous, declared)), renames)| Facts {
                is_creation: p.is_creation,
                declared,
                renames,
                catches_all: p.catches_all,
                ambiguous,
                name: p.name,
                no_variables: p.no_variables,
                approximate: p.approximate,
                has_storage: p.storage.is_some(),
                
                functions: p.functions,
            })
            .collect();
        let storage = Storage {
            held: storage,
            touched,
            given: HashMap::new(),
            wanted: RefCell::new(Vec::new()),
            step: Cell::new(0),
        };
        Ok(Self { trace, frames, map, tape, errors, other_errors, storage, facts, calls, audit })
    }

    /// How many steps, and how it failed when it did.
    pub fn summary(&self) -> String {
        json!({"steps": self.trace.steps.len(), "failure": self.failure()}).to_string()
    }

    pub fn ask(&mut self, input: &[u8]) -> Result<String, String> {
        let question: Question = serde_json::from_slice(input).map_err(|error| error.to_string())?;
        self.storage.wanted.borrow_mut().clear();
        let answer = match question {
            Question::At(step) => self.at(step),
            Question::Move { from, how } => Ok(json!(self.follow(from, how))),
            Question::Read { at, path } => self.read(at, &path),
            Question::Give(words) => {
                for (address, slot, word) in words {
                    let word = word.map(|word| word_of(&word)).transpose()?;
                    self.storage.given.insert((address.to_ascii_lowercase(), word_of(&slot)?), word);
                }
                Ok(Value::Null)
            }
        };
        // while words are missing it is asked again, and only the last answer counts
        let answer = if self.storage.wanted.borrow().is_empty() { answer? } else { answer.unwrap_or_default() };
        let wanted: Vec<Value> = self
            .storage
            .wanted
            .borrow()
            .iter()
            // a slot the transaction wrote cannot be read from the chain after it
            .map(|key| json!({"address": key.0, "slot": recording::hex(&key.1), "isWritten": self.storage.touched.contains_key(key)}))
            .collect();
        Ok(json!({"answer": answer, "wanted": wanted}).to_string())
    }

    fn facts_at(&self, step: usize) -> Option<&Facts> {
        self.facts_of(&self.map.contract_at_step(step)?.name)
    }

    fn facts_of(&self, name: &str) -> Option<&Facts> {
        self.facts.get(name.parse::<usize>().ok()?)
    }

    /// `program` tells apart two files of the same name.
    fn place(&self, step: usize, location: &StepLocation) -> Value {
        let program = self.map.contract_at_step(step).and_then(|contract| contract.name.parse::<usize>().ok());
        json!({"file": location.path, "line": location.line, "column": location.column, "program": program})
    }

    /// The call that runs at a step.
    fn call_at(&self, step: usize) -> usize {
        // calls start in order, and the last one that holds the step is the innermost
        let holds = |frame: &recording::Frame| frame.first_step <= step && step < frame.end_step;
        self.frames.iter().rposition(holds).unwrap_or(0)
    }

    fn check(&self, step: usize) -> Result<(), String> {
        if step < self.trace.steps.len() { Ok(()) } else { Err(format!("there is no step {step}")) }
    }

    fn at(&self, step: usize) -> Result<Value, String> {
        self.check(step)?;
        let view = self.trace.steps.step(step);
        let facts = self.facts_at(step);
        let mut answer = json!({
            "step": step, "op": view.mnemonic(), "pc": view.pc(), "gas": view.gas(),
            "path": self.path(step),
        });
        let mut say = |key: &str, value: Value| answer[key] = value;
        if let Some(location) = self.map.location(step) {
            say("place", self.outside(step).unwrap_or_else(|| self.place(step, &location)));
        }
        match (&self.calls[self.call_at(step)], facts) {
            (CallProgram::Unknown(why), _) => {
                say("noSource", json!(why));
                return Ok(answer);
            }
            (_, Some(facts)) => {
                if let Some(why) = &facts.approximate {
                    say("approximate", json!(why));
                }
            }
            _ => {}
        }
        self.storage.step.set(step);
        let words = self.tape.at_step(&self.map, step).with_chain(Some(&self.storage));
        let mut why = facts.and_then(|facts| facts.no_variables.clone());
        if why.is_none() {
            why = self.hidden(step).map(str::to_owned);
        }
        match (self.map.locals_at(step), why) {
            (_, Some(why)) => say("noVariables", json!(why)),
            (LocalsStatus::Unavailable(why), _) => say("noVariables", json!(why)),
            (LocalsStatus::Inferred(_), None) => {
                let locals = self.map.inferred_variables(&self.trace, step, Some(&words));
                let proven = self.proven(step);
                let shown = |(index, v): (usize, &soldb_debugger::DebugVariable)| {
                    let found = self.local(step, &v.name, &v.ty, &v.value);
                    if proven.get(index) == Some(&true) {
                        return Some(found);
                    }
                    self.is_there(step, &v.name).then(|| match found.get("unknown") {
                        Some(_) => found,
                        None => json!({"name": found["name"], "type": found["type"], "unknown": UNPROVEN}),
                    })
                };
                say("variables", locals.iter().enumerate().filter_map(shown).collect());
            }
        }
        match self.map.contract_at_step(step).and_then(|contract| contract.storage_layout.as_ref()) {
            Some(layout) => {
                let all = state_variables(layout, &words);
                let all = all.iter().map(|found| self.state(step, found));
                say("state", all.collect());
            },
            None if facts.is_some_and(|facts| !facts.has_storage) => {
                say("noState", json!("the build does not say where state variables are"));
            }
            None => {}
        }
        Ok(answer)
    }

    /// The functions that are running, the innermost first.
    fn path(&self, step: usize) -> Value {
        let mut path: Vec<Value> = Vec::new();
        // the call that is looked at, and the last step it has run
        let mut reached: Option<(usize, usize)> = None;
        for frame in self.map.frames(step) {
            let facts = frame.contract_name.as_deref().and_then(|name| self.facts_of(name));
            // In the code that creates a contract SolDB keeps the functions that returned.
            let call = self.call_at(frame.step);
            if reached.is_none_or(|(of, _)| of != call) {
                reached = Some((call, frame.step));
            }
            let now = reached.map_or(frame.step, |(_, step)| step);
            let is_left = facts.is_some_and(|facts| facts.is_creation && facts.approximate.is_none())
                && frame.location.as_ref().and_then(|location| location.function).is_some_and(|id| !self.is_running(now, id.function));
            if is_left && !frame.external {
                continue;
            }
            // The dispatcher of a contract is a frame below its first function. It says
            // nothing the function does not.
            if frame.external
                && frame.function_name.is_none()
                && let Some(inner) = path.last_mut()
                && inner["isCall"] == json!(false)
                && (inner["address"] == json!(frame.address) || inner["address"].is_null())
            {
                inner["isCall"] = json!(true);
                continue;
            }
            let mut entry = json!({
                "step": frame.step, "isCall": frame.external,
                // a node may not say what a creation that failed would have had
                "address": frame.address.as_deref().filter(|address| !is_zero(address)),
                "contract": facts.map(|facts| &facts.name), "function": frame.function_name.as_deref().filter(|_| !is_left).map(|name| facts.map_or(name, |facts| facts.renames.real(name))),
            });
            if let Some(location) = &frame.location {
                entry["place"] = self.outside(frame.step).unwrap_or_else(|| self.place(frame.step, location));
            }
            path.push(entry);
        }
        Value::Array(path)
    }

    /// A variable read off the stack. solc cleans a small number when it uses it, not
    /// when it computes it, so the word may hold more than the variable does.
    fn local(&self, step: usize, name: &str, ty: &str, value: &DebugValue) -> Value {
        let name = self.real(step, name);
        if self.is_being_set(step, name) {
            return json!({"name": name, "type": ty, "unknown": "it has no value yet: this line sets it"});
        }
        if let Some(why) = self.ambiguous(step, ty) {
            return json!({"name": name, "type": ty, "unknown": why});
        }
        if self.is_undeclared(step, ty) {
            return json!({"name": name, "type": ty, "unknown": "where its type is declared was not found"});
        }
        if self.is_unset_pointer(step, name, ty) {
            return json!({"name": name, "type": ty, "unknown": "it points to nothing yet"});
        }
        if ty == "string calldata"
            && let Some(text) = value.display.strip_prefix('"').and_then(|text| text.strip_suffix('"'))
        {
            // as SolDB writes one in memory
            return json!({"name": name, "type": ty, "value": json!(text).to_string()});
        }
        if ty == "address payable"
            && let Some(word) = value.raw.as_deref().and_then(|raw| word_of(raw).ok())
        {
            return json!({"name": name, "type": ty, "value": recording::hex(&word[12..])});
        }
        let underlying = self.map.function_id(step).and_then(|id| {
            let contract = &self.map.contracts()[id.contract];
            let function = &contract.functions[id.function];
            let scope = contract.types.scope_at(function.source_id, function.declaration_start);
            contract.types.underlying(scope, ty)
        });
        let cleaned = value.raw.as_deref().and_then(|raw| cleaned(underlying.unwrap_or(ty), raw));
        match cleaned {
            Some(text) if value.status == DebugValueStatus::Decoded => json!({"name": name, "type": ty, "value": text}),
            _ => variable(name, ty, value),
        }
    }

    fn state(&self, step: usize, found: &StateVariable) -> Value {
        if let Some(why) = self.ambiguous(step, &found.ty) {
            return json!({"name": found.name, "type": found.ty, "unknown": why});
        }
        let mut entry = variable(&found.name, &found.ty, &found.value);
        if entry["unknown"].as_str().is_some_and(|why| why.starts_with("unknown: slot")) {
            entry["unknown"] = json!("what it held could not be read");
        }
        entry
    }

    /// Whether a type has a name no source declares, such as one it was imported under.
    /// SolDB takes it for a contract, and shows an address.
    fn is_undeclared(&self, step: usize, ty: &str) -> bool {
        let Some(facts) = self.facts_at(step) else { return false };
        // solc's own names, of what is in storage, say what they are
        if ["struct ", "enum ", "contract "].iter().any(|said| ty.starts_with(said)) {
            return false;
        }
        let name = ty.split([' ', '[']).next().unwrap_or_default().rsplit('.').next().unwrap_or_default();
        !name.is_empty() && !ty.starts_with("mapping") && !layout::is_built_in(name) && !facts.declared.contains(facts.renames.given(name)) && !facts.declared.contains(name)
    }

    /// A pointer to storage that nothing was given to is zero, which is the place of
    /// other variables. One to what is really there is not told from it.
    fn is_unset_pointer(&self, step: usize, name: &str, ty: &str) -> bool {
        let LocalsStatus::Inferred(variables) = self.map.locals_at(step) else { return false };
        let view = self.trace.steps.step(step);
        let height = view.stack().len();
        ty.ends_with(" storage")
            && variables.iter().any(|variable| {
                let word = variable.slot.and_then(|slot| view.stack().peek(height.checked_sub(slot + 1)?));
                variable.kind != VariableKind::Parameter && self.real(step, &variable.name) == name && word.is_some_and(|word| word.is_zero())
            })
    }

    /// Where a step is that runs in no function, after one that returned: what a contract
    /// does with its variables before its constructor. SolDB gives it the place of the
    /// function that returned.
    fn outside(&self, step: usize) -> Option<Value> {
        let contract = self.map.contract_at_step(step)?;
        let facts = self.facts_at(step)?;
        if !facts.is_creation || facts.approximate.is_some() {
            return None;
        }
        let own = contract.location_at_pc(self.trace.steps.step(step).pc())?;
        let shown = self.map.function_id(step)?.function;
        if contract.function_for_location(&own).is_some() || self.is_running(step, shown) {
            return None;
        }
        Some(json!({"file": contract.source_path(own.source_id)?, "line": contract.line_of(own.source_id, own.offset)?,
            "column": contract.column_of(own.source_id, own.offset)?, "program": contract.name.parse::<usize>().ok()}))
    }

    /// Whether a function of the code that creates a contract was entered and not left.
    fn is_running(&self, step: usize, function: usize) -> bool {
        let is_constructor = self.map.contract_at_step(step).is_some_and(|contract| contract.functions[function].name == "constructor");
        is_constructor || self.entered(step).iter().any(|one| one.function == Some(function))
    }

    fn ambiguous(&self, step: usize, ty: &str) -> Option<String> {
        let names = &self.facts_at(step)?.ambiguous;
        let (_, word) = layout::words_of(ty).find(|(_, word)| names.iter().any(|name| name == word))?;
        Some(format!("two files declare a type {}, each its own way", self.real(step, word)))
    }

    /// A name as the source has it (`layout::Renames`).
    fn real<'a>(&'a self, step: usize, name: &'a str) -> &'a str {
        self.facts_at(step).map_or(name, |facts| facts.renames.real(name))
    }

    /// Whether the step is in the statement that declares a variable. solc has given it a
    /// place by then, with nothing in it.
    fn is_being_set(&self, step: usize, name: &str) -> bool {
        let is_set_here = || {
            let contract = self.map.contract_at_step(step)?;
            let function = &contract.functions[self.map.function_id(step)?.function];
            let statement = self.audit.statement(step)?;
            Some(function.locals.iter().any(|local| self.real(step, &local.name) == name && local.statement.contains(statement)))
        };
        is_set_here().unwrap_or(false)
    }

    /// Why the variables at a step are not where SolDB 0.4.8 looks for them.
    fn hidden(&self, step: usize) -> Option<&'static str> {
        if self.map.function_id(step).is_none() || self.map.location(step).is_none() {
            return Some("the compiler added this code, and it is in no function");
        }
        if self.outside(step).is_some() {
            return Some("this is in no function");
        }
        self.audit.is_left(step).then_some(layout::LEFT)
    }

    fn proven(&self, step: usize) -> Vec<bool> {
        origin::proven(&self.trace, &self.map, self.frames[self.call_at(step)].first_step, step, self.misplaced_modifier(step).is_none())
    }

    /// Whether solc knows a variable that SolDB lists and that is not where it says: not one
    /// of a `for` that ended, nor a result whose name SolDB made up.
    fn is_there(&self, step: usize, name: &str) -> bool {
        let known = || {
            let contract = self.map.contract_at_step(step)?;
            let function = &contract.functions[self.map.function_id(step)?.function];
            let at = contract.location_at_pc(self.trace.steps.step(step).pc())?.offset;
            let mut named = function.locals.iter().filter(|local| local.name == name).peekable();
            if named.peek().is_none() {
                let is_made_up = name.strip_prefix("ret").is_some_and(|rest| rest.parse::<u8>().is_ok());
                return Some(!(is_made_up && function.returns.iter().any(|result| result.name == name)));
            }
            Some(named.any(|local| local.scope.contains(at) && !self.audit.is_past_loop(&contract.name, function.source_id, local.declaration.start, at)))
        };
        known().unwrap_or(true)
    }

    /// Whether the variable a name means at a step is where it is read.
    fn is_proven(&self, step: usize, name: &str) -> bool {
        let LocalsStatus::Inferred(variables) = self.map.locals_at(step) else { return false };
        let index = variables.iter().rposition(|variable| self.real(step, &variable.name) == name);
        index.is_none_or(|index| self.proven(step).get(index) == Some(&true))
    }

    /// Why the variables of a modifier are not where SolDB 0.4.8 reads them, when they
    /// are not. It keeps the places a modifier had when it ran for another call, and
    /// takes those of the outer call when a modifier runs inside itself.
    fn misplaced_modifier(&self, step: usize) -> Option<&'static str> {
        const WHY: &str = "this modifier ran for another call too, and its variables cannot be told from the other's";
        let contract = self.map.contract_at_step(step)?;
        let modifier = &contract.functions[self.map.function_id(step)?.function];
        modifier.placeholder?;
        let LocalsStatus::Inferred(variables) = self.map.locals_at(step) else { return None };
        // declared, and placed: a modifier without variables has nothing to read
        let first = variables.first()?.slot?;
        let entered = self.entered(step);
        let has_it = |entry: &&Entered| entry.function.is_some_and(|f| contract.functions[f].modifiers.contains(&modifier.name));
        if entered.iter().filter(has_it).count() > 1 {
            return Some(WHY);
        }
        let Some(call) = entered.iter().rev().find(has_it) else { return Some(WHY) };
        let function = &contract.functions[call.function?];
        if function.modifiers.iter().filter(|name| **name == modifier.name).count() > 1 {
            return Some("this function has this modifier more than once, and its variables cannot be told apart");
        }
        // solc puts them right above the parameters and the results of the function, and
        // the variables of the modifiers before it
        let mut due = call.height + function.returns.len();
        for name in function.modifiers.iter().take_while(|name| **name != modifier.name) {
            let named = |candidate: &&SourceFunction| candidate.placeholder.is_some() && candidate.name == *name;
            if contract.functions.iter().filter(named).count() > 1 {
                return Some("another contract has a modifier of the name of one that runs before this one, and they cannot be told apart");
            }
            let before = contract.functions.iter().find(named)?;
            let placeholder = before.placeholder?;
            due += before.params.iter().map(slots).sum::<usize>();
            due += before.locals.iter().filter(|l| l.declaration.start < placeholder && l.scope.contains(placeholder)).count();
        }
        (first != due).then_some(WHY)
    }

    /// The functions entered in this call and not left, by solc's marks on its jumps.
    fn entered(&self, step: usize) -> Vec<Entered> {
        let Some(contract) = self.map.contract_at_step(step) else { return Vec::new() };
        let depth = self.trace.steps.step(step).depth();
        let mut entered: Vec<Entered> = Vec::new();
        let first = self.frames[self.call_at(step)].first_step;
        for index in first..step {
            let view = self.trace.steps.step(index);
            if view.op() != opcode::JUMP || view.depth() != depth {
                continue;
            }
            match contract.jump_marker_at_pc(view.pc()) {
                JumpMarker::Call => {
                    let landing = self.trace.steps.step(index + 1);
                    let place = contract.location_at_pc(landing.pc());
                    entered.push(Entered {
                        function: place.and_then(|place| contract.function_for_location(&place)),
                        height: landing.stack().len(),
                    });
                }
                JumpMarker::Return => {
                    entered.pop();
                }
                JumpMarker::None => {}
            }
        }
        entered
    }

    fn follow(&self, from: usize, how: Way) -> Option<usize> {
        let mut step = from;
        loop {
            step = match how {
                Way::Next => self.map.next_source(step),
                Way::Into => self.map.step_into(step),
                Way::Out => self.map.finish(step),
                Way::Back => self.map.previous_source(step),
                Way::BackInto => self.map.reverse_step_into(step),
                Way::BackOut => self.map.reverse_finish(step),
            }?;
            // SolDB stops at the start of the line it is in the middle of, too
            let is_same = !matches!(how, Way::Out | Way::BackOut)
                && self.map.line_key(step) == self.map.line_key(from)
                && self.map.frame_depth(step) == self.map.frame_depth(from);
            // code without a line is nowhere to stop
            if self.map.location(step).is_some() && !is_same {
                return Some(step);
            }
        }
    }

    fn read(&self, step: usize, path: &str) -> Result<Value, String> {
        // The layout gives an item past the end of an array a place too, and it holds
        // zeros, or what was there before.
        let mut is_key = false;
        for byte in path.chars() {
            is_key = byte == '[' || is_key && byte != ']';
            // SolDB takes a path apart by bytes
            if !byte.is_ascii() && !is_key {
                return Err(format!("{path} is not a variable"));
            }
        }
        for at in brackets(path) {
            let array = self.value_at(step, &path[..at])?;
            if let Some(length) = array["length"].as_u64() {
                let written = path[at + 1..].split(']').next().unwrap_or_default().trim();
                let index = match written.strip_prefix("0x") {
                    Some(digits) => u64::from_str_radix(digits, 16),
                    None => written.parse(),
                };
                if index.map_or(true, |index| index >= length) || written.starts_with('+') {
                    return Err(format!("{} has {length} items, and none at {written}", &path[..at]));
                }
            }
            if array["isMapping"] == json!(true) {
                let key = key_at(&path[at + 1..]);
                let ty = array["type"].as_str().unwrap_or_default();
                if ty.starts_with("mapping(enum") {
                    return Err(format!("{} has an enum for a key, which cannot be asked for here", &path[..at]));
                }
                // a type of the contract is what it is made of
                let named = ty.strip_prefix("mapping(").and_then(|rest| rest.split("=>").next()).map(str::trim).unwrap_or_default();
                let made_of = self.map.contract_at_step(step).and_then(|contract| {
                    let (scope, name) = named.rsplit_once('.').map_or((None, named), |(scope, name)| (Some(scope), name));
                    contract.types.underlying(scope, name)
                });
                let checked = made_of.map_or_else(|| ty.to_owned(), |made_of| ty.replacen(named, made_of, 1));
                if !is_key_of(&checked, key) {
                    return Err(format!("{key} is not a key of {}, a {ty}", &path[..at]));
                }
            }
            if let Some(why) = array["unknown"].as_str()
                && array["type"].as_str().is_some_and(|ty| ty.ends_with("[]"))
            {
                return Err(why.to_owned());
            }
        }
        self.value_at(step, path)
    }

    fn value_at(&self, step: usize, path: &str) -> Result<Value, String> {
        self.check(step)?;
        if let Some(why) = self.facts_at(step).and_then(|facts| facts.no_variables.clone())
            && self.map.contract_at_step(step).is_none_or(|contract| contract.storage_layout.is_none())
        {
            return Err(why);
        }
        self.storage.step.set(step);
        let words = self.tape.at_step(&self.map, step).with_chain(Some(&self.storage));
        let root = path.split(['.', '[']).next().unwrap_or_default().trim();
        // a variable of the function hides one of the contract that has its name
        if let Some(why) = self.why_not_local(step, root) {
            return Err(why);
        }
        let local = format!("{}{}", self.facts_at(step).map_or(root, |facts| facts.renames.given(root)), path.trim_start().get(root.len()..).unwrap_or_default());
        if self.hidden(step).is_none()
            && let Some(found) = self.map.local_path(&self.trace, step, Some(&words), &local)
        {
            if self.is_being_set(step, root) {
                return Err(format!("{root} has no value yet: this line sets it"));
            }
            if !self.is_proven(step, root) {
                return Err(UNPROVEN.to_owned());
            }
            return found.map(|v| {
                let mut shown = self.local(step, &v.name, &v.ty, &v.value);
                shown["name"] = json!(path);
                shown
            });
        }
        let contract = self.map.contract_at_step(step).ok_or("the source of this contract is not known")?;
        let layout = contract.storage_layout.as_ref().ok_or("the build does not say where state variables are")?;
        if layout.variables.iter().filter(|variable| variable.label == root).count() > 1 {
            return Err(format!("two contracts this one is made of have a variable named {root}"));
        }
        state_value(layout, &words, path).map(|found| self.state(step, &found))
    }

    /// Why a name cannot be read, when it is one the function that runs declares.
    fn why_not_local(&self, step: usize, name: &str) -> Option<String> {
        let contract = self.map.contract_at_step(step)?;
        let function = &contract.functions[self.map.function_id(step)?.function];
        let names = function.params.iter().map(|p| &p.name).chain(function.returns.iter().chain(&function.locals).map(|l| &l.name));
        if !names.into_iter().any(|declared| self.real(step, declared) == name) {
            return None;
        }
        let why = self.facts_at(step).and_then(|facts| facts.no_variables.clone());
        why.or_else(|| self.hidden(step).map(str::to_owned))
    }

    /// The step that shows best why a call ended at `last`: code that solc shares between
    /// failures, or adds, is not where the contract failed.
    fn telling_step(&self, call: usize, last: usize) -> usize {
        let first = self.frames[call].first_step;
        let own = |from: usize| (first..=from).rev().filter(|step| self.call_at(*step) == call);
        let Some(placed) = own(last).find(|step| self.map.location(*step).is_some()) else { return last };
        let is_moved = self.facts_at(placed).is_some_and(|facts| facts.approximate.is_some());
        let place = self.map.contract_at_step(placed).and_then(|contract| {
            let place = contract.location_at_pc(self.trace.steps.step(placed).pc())?;
            contract.function_for_location(&place)
        });
        let is_entered = place.is_some() && self.entered(placed).last().is_some_and(|last| last.function == place);
        if !is_moved {
            return placed;
        }
        let function = |step: usize| self.map.location(step).and_then(|location| Some(location.function?.function));
        let is_elsewhere = |step: &usize| function(*step).is_some_and(|other| Some(other) != place);
        // the condition it failed on is not shared, as what it jumps to
        let condition = own(placed).find(|step| self.trace.steps.step(*step).op() == JUMPI && function(*step).is_some());
        match condition {
            // called, and failed without a condition of its own
            Some(step) if is_entered && is_elsewhere(&step) => placed,
            Some(step) => step,
            None if is_entered => placed,
            None => own(placed).find(is_elsewhere).unwrap_or(placed),
        }
    }

    /// Where it failed: in the innermost call whose failure ended the transaction.
    fn failure(&self) -> Option<Value> {
        let mut index = 0;
        if !self.frames[0].failed {
            return None;
        }
        let children = |of: usize| self.frames.iter().enumerate().filter(move |(_, frame)| frame.parent == Some(of));
        while let Some((child, _)) =
            children(index).last().filter(|(_, child)| reason::is_passed_on(&self.trace, &self.frames[index], child))
        {
            index = child;
        }
        let frame = &self.frames[index];
        // a call that ran nothing, such as a precompile, failed where it was made
        let step = frame.end_step.saturating_sub(1).max(frame.first_step.saturating_sub(1));
        let (input, value, address) = match frame.kind {
            Kind::Call(call) => {
                let call = &self.trace.artifacts.calls[call];
                (call.input.as_str(), call.value.as_str(), Some(call.to.clone()))
            }
            Kind::Creation(creation) => {
                let creation = &self.trace.artifacts.creations[creation];
                (creation.init_code.as_str(), creation.value.as_str(), creation.address.clone())
            }
        };
        let address = address.filter(|address| !is_zero(address));
        let mut answer = json!({"step": self.telling_step(index, step), "data": self.frames[0].output, "address": address});
        if let Some(error) = self.errors.decode(&frame.output).or_else(|| self.other_errors.decode(&frame.output)) {
            answer["error"] = json!(error);
        } else if frame.stop != "Revert" {
            answer["reason"] = json!(reason::halt(&frame.stop));
        } else if frame.output == "0x" {
            let child = children(index).last().map(|(_, child)| {
                let address = match child.kind {
                    Kind::Call(call) => self.trace.artifacts.calls[call].bytecode_address.clone(),
                    Kind::Creation(_) => String::new(),
                };
                (child, address)
            });
            let is_creation = matches!(frame.kind, Kind::Creation(_));
            let functions = match &self.calls[index] {
                CallProgram::Known(program) => self.facts[*program].functions.as_ref(),
                CallProgram::Unknown(_) => None,
            };
            let is_in_function =
                is_creation || self.map.location(step).is_some_and(|location| location.function_name.is_some());
            // what is not known is not claimed
            let catches_all = self.facts_at(step).and_then(|facts| facts.catches_all).unwrap_or(true);
            let is_in_function = is_in_function || catches_all;
            let knows = |selector: &str| functions.map(|functions| functions.contains_key(selector));
            let why = reason::silent_revert(&self.trace, frame, child, input, value, is_in_function, knows);
            answer["reason"] = json!(why.unwrap_or_else(|| "it reverted, and did not say why".to_owned()));
        } else {
            answer["reason"] = json!(format!("it reverted with an error that is not known here: {}", frame.output.get(..10).unwrap_or(&frame.output)));
        }
        Some(answer)
    }
}

const JUMPI: u8 = 0x57;

/// A function that was entered, and how high the stack was then: its parameters are on top.
struct Entered {
    function: Option<usize>,
    height: usize,
}

fn is_zero(address: &str) -> bool {
    address.bytes().skip(2).all(|byte| byte == b'0')
}

/// Where the brackets open that are not in a key in quotes.
fn brackets(path: &str) -> Vec<usize> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(open) = path[at..].find('[').map(|open| at + open) {
        found.push(open);
        at = path.len() - path[open + 1..].trim_start().len();
        if path[at..].starts_with('"') {
            at += key_at(&path[at..]).len();
        }
    }
    found
}

/// What is between a bracket that was open and its end. A key can hold brackets in quotes.
fn key_at(rest: &str) -> &str {
    let mut is_quoted = false;
    let end = rest.char_indices().find(|(at, c)| {
        if *c == '"' && !rest[..*at].ends_with('\\') {
            is_quoted = !is_quoted;
        }
        *c == ']' && !is_quoted
    });
    rest[..end.map_or(rest.len(), |(at, _)| at)].trim()
}

/// Whether a key can be one of this mapping. SolDB reads what a wrong one leads to: zero.
fn is_key_of(mapping: &str, key: &str) -> bool {
    let Some(ty) = mapping.strip_prefix("mapping(").and_then(|rest| rest.split("=>").next()).map(str::trim) else {
        return false;
    };
    let is_quoted = key.len() > 1 && key.starts_with('"') && key.ends_with('"');
    if matches!(ty, "string" | "bytes") {
        return is_quoted || ty == "bytes" && key.starts_with("0x");
    }
    let hex = key.strip_prefix("0x").filter(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_hexdigit()));
    let bits = |digits: &str| digits.parse::<u32>().unwrap_or(256);
    let digits = key.strip_prefix('-').unwrap_or(key);
    if let Some(size) = ty.strip_prefix("bytes") {
        return hex.is_some_and(|hex| hex.len() == 2 * size.parse::<usize>().unwrap_or(0));
    }
    let magnitude = || match hex {
        Some(hex) if hex.trim_start_matches('0').len() <= 32 => u128::from_str_radix(hex, 16).ok(),
        Some(_) => None,
        None => digits.parse::<u128>().ok(),
    };
    let is_number = hex.is_some() || !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
    if let Some(size) = ty.strip_prefix("uint").map(bits) {
        return is_number && !key.starts_with('-') && (size > 128 || magnitude().is_some_and(|value| size == 128 || value >> size == 0));
    }
    if let Some(size) = ty.strip_prefix("int").map(bits) {
        let most = |value: u128| if key.starts_with('-') { value <= 1 << (size - 1) } else { value < 1 << (size - 1) };
        return is_number && (size > 128 || magnitude().is_some_and(most));
    }
    if ty.starts_with("address") || ty.starts_with("contract") {
        return hex.is_some_and(|hex| hex.len() <= 40);
    }
    true
}

/// The words of the stack a parameter takes.
fn slots(parameter: &SourceParam) -> usize {
    let is_dynamic = matches!(parameter.ty.as_str(), "bytes" | "string") || parameter.ty.ends_with("[]");
    let takes_two = parameter.location.as_deref() == Some("calldata") && is_dynamic || parameter.ty.starts_with("function");
    if takes_two { 2 } else { 1 }
}

/// What a number of fewer than 256 bits holds, when its word holds more. `None` when it
/// is as SolDB says.
fn cleaned(ty: &str, raw: &str) -> Option<String> {
    let (is_signed, bits) = match (ty.strip_prefix("uint"), ty.strip_prefix("int")) {
        (Some(bits), _) => (false, bits),
        (_, Some(bits)) => (true, bits),
        _ => return None,
    };
    let bits: usize = bits.parse().ok().filter(|bits| bits % 8 == 0 && (8..256).contains(bits))?;
    let word = word_of(raw).ok()?;
    let unused = 32 - bits / 8;
    let is_negative = is_signed && word[unused] & 0x80 != 0;
    let mut clean = word;
    clean[..unused].fill(if is_negative { 0xff } else { 0 });
    if clean == word {
        return None;
    }
    if is_negative {
        // two's complement
        let mut carry = true;
        for byte in clean.iter_mut().rev() {
            let (value, more) = (!*byte).overflowing_add(u8::from(carry));
            *byte = value;
            carry = more;
        }
    }
    let magnitude = if clean[..16].iter().all(|byte| *byte == 0) {
        u128::from_be_bytes(clean[16..].try_into().expect("16 bytes")).to_string()
    } else {
        soldb_core::EvmWord(clean).to_string()
    };
    Some(if is_negative { format!("-{magnitude}") } else { magnitude })
}

/// A value, or why there is none. SolDB writes what it cannot read in `<...>`.
fn variable(name: &str, ty: &str, value: &DebugValue) -> Value {
    match value.status {
        // what has parts to be asked for, by `read`
        DebugValueStatus::Decoded if value.display == "<mapping; index it with [key]>" => {
            json!({"name": name, "type": ty, "isMapping": true})
        }
        DebugValueStatus::Decoded => {
            let count = value.display.strip_prefix('<').and_then(|text| text.strip_suffix(" element(s); index it with [i]>"));
            match count.and_then(|count| count.parse::<u64>().ok()) {
                Some(count) => json!({"name": name, "type": ty, "length": count}),
                None => json!({"name": name, "type": ty, "value": value.display}),
            }
        }
        DebugValueStatus::Raw | DebugValueStatus::Unavailable => {
            let why = value.display.trim_start_matches('<').trim_end_matches('>');
            let why = if why == "unavailable" { "it has no value here yet, or its place is not known" } else { why };
            json!({"name": name, "type": ty, "unknown": why})
        }
    }
}
