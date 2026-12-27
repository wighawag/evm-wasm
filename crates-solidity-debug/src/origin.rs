//! Whether a word of the stack is the variable it is taken for, from the recording alone.
//!
//! solc takes the place of a variable with an instruction whose source is the declaration
//! of that variable, and leaves the variable there until its scope ends. The recording
//! says which step filled each place of the stack last. So the place SolDB worked out from
//! the source is right when the step that filled it is the one of that declaration, and
//! what is anywhere else, for whatever reason, was filled by something else.
//!
//! Parameters have no such instruction. Those of a function are on top when it is entered.
//! Those of a modifier are counted from there, over the results and the modifiers before
//! it, and those of a constructor from where the code that read its arguments ended.

use soldb_core::TransactionTrace;
use soldb_debugger::stepping::{JumpMarker, LocalsStatus, StepMap, VariableKind};
use soldb_debugger::SourceLocal;

const JUMP: u8 = 0x56;

/// For each variable at `step`, whether it is where SolDB says. `first` is the first step
/// of the call.
pub fn proven(trace: &TransactionTrace, map: &StepMap, first: usize, step: usize, is_modifier_right: bool) -> Vec<bool> {
    let LocalsStatus::Inferred(variables) = map.locals_at(step) else { return Vec::new() };
    let mut proven = vec![false; variables.len()];
    let (Some(contract), Some(id)) = (map.contract_at_step(step), map.function_id(step)) else { return proven };
    let function = &contract.functions[id.function];
    let depth = trace.steps.step(step).depth();
    let (filled, entry) = filled(trace, map, first, step);
    let place = |at: usize| contract.location_at_pc(trace.steps.step(at).pc());
    let floor = entry.map_or(0, |(_, height)| height);
    let is_of = |slot: usize, start: u64, end: u64| {
        // one of a call that waits for this one is not of this one
        let by = filled.get(slot).copied().flatten().and_then(place);
        slot >= floor && by.is_some_and(|place| place.source_id == function.source_id && place.offset == start && place.offset + place.length == end)
    };
    let is_modifier = function.placeholder.is_some();
    // where the parameters end
    let after_parameters = if is_modifier {
        None
    } else {
        let is_whole = |at: usize| place(at).is_some_and(|place| place.offset == function.declaration_start && place.offset + place.length >= function.body_end);
        match entry {
            Some((at, height)) if is_whole(at) => Some(height),
            Some(_) => None,
            // a constructor: its code follows the one that reads its arguments
            None => {
                let mut own = (first..=step).filter(|at| trace.steps.step(*at).depth() == depth);
                let inside = own.find(|at| place(*at).is_some_and(|place| place.source_id == function.source_id && place.offset > function.declaration_start && place.offset + place.length <= function.body_end));
                inside.and_then(|inside| {
                    let last = (first..inside).rev().filter(|at| trace.steps.step(*at).depth() == depth).find(|at| is_whole(*at))?;
                    Some(trace.steps.step(last + 1).stack().len())
                })
            }
        }
    };
    let parameters = || variables.iter().filter(|variable| variable.kind == VariableKind::Parameter);
    let words: usize = parameters().map(|variable| variable.words).sum();
    let is_sized = function.params.len() == parameters().count() && function.params.iter().zip(parameters()).all(|(parameter, variable)| words_of(&parameter.ty, parameter.location.as_deref()) == variable.words);
    let base = variables.iter().find(|variable| variable.kind == VariableKind::Parameter).and_then(|variable| variable.slot);
    let is_base = function.name == "constructor" && entry.is_none() && after_parameters.is_none();
    let are_parameters_right = if is_modifier {
        // counted from where the function was entered, over its results and the modifiers before
        is_modifier_right && entry.is_some()
    } else if is_base {
        // given right above what the constructor of the contract itself was given
        let is_constructor = |at: usize| {
            place(at).is_some_and(|place| {
                contract.functions.iter().any(|other| other.name == "constructor" && other.source_id == place.source_id && other.declaration_start == place.offset && place.offset + place.length >= other.body_end)
            })
        };
        let last = (first..step).rev().filter(|at| trace.steps.step(*at).depth() == depth).find(|at| is_constructor(*at));
        base.zip(last).is_some_and(|(base, last)| base == trace.steps.step(last + 1).stack().len())
    } else {
        base.zip(after_parameters).is_some_and(|(base, end)| base + words == end)
    };
    let mut after = 0;
    let mut result = 0;
    for (index, variable) in variables.iter().enumerate() {
        proven[index] = match (variable.kind, variable.slot) {
            (VariableKind::Parameter, _) => is_sized && are_parameters_right,
            (VariableKind::Return, slot) => {
                let index = result;
                result += 1;
                // one without a name has the place of its type
                let which = slot.and_then(|slot| filled.get(slot).copied().flatten()).and_then(place).and_then(|place| {
                    let is_it = |declared: &SourceLocal| {
                        let inner = &declared.declaration;
                        let is_same = place.offset == inner.start && place.offset + place.length == inner.end;
                        let is_type = place.length == declared.declared_type().len() as u64 && inner.start <= place.offset && place.offset <= inner.end;
                        is_same || is_type
                    };
                    let mut found = (0..function.returns.len()).filter(|index| is_it(&function.returns[*index]));
                    let one = found.next()?;
                    (place.source_id == function.source_id && found.next().is_none()).then_some(one)
                });
                which == Some(index) && !function.returns[index].ty.starts_with("function") && words_of(&function.returns[index].ty, function.returns[index].location.as_deref()) == 1
            }
            (VariableKind::Local, slot) => {
                let declared = slot.and_then(|slot| {
                    function.locals.iter().find(|local| {
                        local.name == variable.name && local.declared_type() == variable.ty && is_of(slot, local.declaration.start, local.declaration.end)
                    })
                });
                // of two of one name, SolDB gives the one declared first first
                let is_next = declared.is_some_and(|local| local.declaration.start >= after);
                if let Some(local) = declared {
                    after = local.declaration.end;
                }
                is_next && declared.is_some_and(|local| words_of(&local.ty, local.location.as_deref()) == variable.words)
            }
        };
    }
    proven
}

/// By place, the step that filled it last, and where the function that runs was entered:
/// at which step, and how high the stack was.
pub fn filled(trace: &TransactionTrace, map: &StepMap, first: usize, step: usize) -> (Vec<Option<usize>>, Option<(usize, usize)>) {
    let Some(contract) = map.contract_at_step(step) else { return Default::default() };
    let depth = trace.steps.step(step).depth();
    let top = trace.steps.step(step).stack().len();
    let mut filled: Vec<Option<usize>> = vec![None; top];
    let mut open = top;
    let mut entry: Option<(usize, usize)> = None;
    let mut left = 0usize;
    for at in (first..step).rev() {
        let view = trace.steps.step(at);
        if view.depth() != depth {
            continue;
        }
        let height = view.stack().len();
        while open > height {
            open -= 1;
            filled[open] = Some(at);
        }
        if view.op() == JUMP && entry.is_none() {
            match contract.jump_marker_at_pc(view.pc()) {
                JumpMarker::Return => left += 1,
                JumpMarker::Call if left > 0 => left -= 1,
                JumpMarker::Call => entry = Some((at + 1, trace.steps.step(at + 1).stack().len())),
                JumpMarker::None => {}
            }
        }
        if open == 0 && entry.is_some() {
            break;
        }
    }
    (filled, entry)
}

/// How many words of the stack a variable takes.
fn words_of(ty: &str, location: Option<&str>) -> usize {
    let is_slice = location == Some("calldata") && (matches!(ty, "bytes" | "string") || ty.ends_with("[]"));
    let is_outside = ty.starts_with("function") && ty.contains(" external");
    if is_slice || is_outside { 2 } else { 1 }
}
