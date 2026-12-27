//! Whether a word of the stack is the variable it is taken for, from the recording alone.
//!
//! solc takes the place of a variable with an instruction whose source is the declaration
//! of that variable, and leaves the variable there until its scope ends. The recording
//! says which step filled each place of the stack last. So the place SolDB worked out from
//! the source is right when the step that filled it is the one of that declaration, and
//! what is anywhere else, for whatever reason, was filled by something else.
//!
//! Parameters have no such instruction. Those of a function are on top when it is entered.
//! Those of a modifier are what the header of the function gave, right before the modifier
//! starts, and those of a constructor end where the code that read its arguments ended.
//! Nothing here is counted from the source: SolDB does that, and two who count the same
//! way are wrong together.

use soldb_core::TransactionTrace;
use soldb_debugger::stepping::{JumpMarker, LocalsStatus, StepMap, VariableKind};
use soldb_debugger::SourceLocal;
use soldb_ethdebug::metadata::SourceLocation;

const JUMP: u8 = 0x56;

/// For each variable at `step`, whether it is where SolDB says. `first` is the first step
/// of the call.
pub fn proven(trace: &TransactionTrace, map: &StepMap, first: usize, step: usize, parameter_count: Option<usize>) -> Vec<bool> {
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
    let is_sized = parameter_count == Some(function.params.len()) && function.params.len() == parameters().count() && function.params.iter().zip(parameters()).all(|(parameter, variable)| words_of(&parameter.ty, parameter.location.as_deref()) == variable.words);
    let base = variables.iter().find(|variable| variable.kind == VariableKind::Parameter).and_then(|variable| variable.slot);
    // What a modifier is given is read in the header of the function, or is a constant,
    // which has the place of its own declaration, or none where the optimizer made it.
    let is_constant = |place: &SourceLocation| {
        !contract.functions.iter().any(|other| other.source_id == place.source_id && other.declaration_start <= place.offset && place.offset < other.body_end)
    };
    let is_in_header = |place: &SourceLocation| {
        contract.functions.iter().any(|other| other.source_id == place.source_id && other.declaration_start < place.offset && place.offset + place.length <= other.body_start)
    };
    let is_result = |place: &SourceLocation| {
        let is_it = |result: &SourceLocal| result.declaration.start <= place.offset && place.offset + place.length <= result.declaration.end;
        contract.functions.iter().filter(|other| other.source_id == place.source_id).any(|other| other.returns.iter().any(is_it))
    };
    let is_given = |at: usize| place(at).is_none_or(|place| is_constant(&place) || is_in_header(&place));
    // whether a run of this modifier starts right above a place
    let is_last_given = |slot: usize| {
        let Some(by) = filled.get(slot).copied().flatten() else { return false };
        let after = (by + 1..=step).filter(|at| trace.steps.step(*at).depth() == depth).find(|at| !is_given(*at));
        let is_inside = |at: usize| place(at).is_some_and(|place| place.source_id == function.source_id && function.declaration_start <= place.offset && place.offset < function.body_end);
        is_given(by) && after.is_some_and(|at| trace.steps.step(at).stack().len() == slot + 1 && is_inside(at))
    };
    // A constant may be what the modifier reads and not the last it is given. Then what is
    // below the first is given too, or is the modifier's own.
    let is_first_given = |base: usize| {
        let of = |slot: usize| filled.get(slot).copied().flatten().and_then(place);
        let is_own = |place: &SourceLocation| place.source_id == function.source_id && function.declaration_start <= place.offset && place.offset < function.body_end;
        let is_sure = of(base + words - 1).is_some_and(|place| !is_constant(&place));
        base <= floor || is_sure || of(base - 1).is_some_and(|place| !is_own(&place) && (is_result(&place) || !is_constant(&place) && !is_in_header(&place)))
    };
    let is_base = function.name == "constructor" && entry.is_none() && after_parameters.is_none();
    // of a constructor of another contract, which its header gave them
    let are_parameters_right = if is_modifier || is_base {
        base.is_some_and(|base| base >= floor && is_last_given(base + words - 1) && is_first_given(base) && !(base + words..filled.len()).any(is_last_given))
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
                // of two runs of a modifier, the one that runs is on top
                let is_top = declared.zip(slot).is_some_and(|(local, slot)| !(slot + 1..filled.len()).any(|above| is_of(above, local.declaration.start, local.declaration.end)));
                is_next && is_top && declared.is_some_and(|local| words_of(&local.ty, local.location.as_deref()) == variable.words)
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
    let ty = ty.trim_end();
    let is_list = ty.strip_suffix(']').is_some_and(|rest| rest.trim_end().ends_with('['));
    let is_slice = location == Some("calldata") && (matches!(ty, "bytes" | "string") || is_list);
    let mut depth = 0;
    let outer: String = ty.chars().map(|one| match one {
        '(' => { depth += 1; ' ' }
        ')' => { depth -= 1; ' ' }
        _ if depth > 0 => ' ',
        _ => one,
    }).collect();
    let is_outside = ty.starts_with("function") && !ty.ends_with(']') && outer.split_whitespace().any(|word| word == "external");
    if is_slice || is_outside { 2 } else { 1 }
}
