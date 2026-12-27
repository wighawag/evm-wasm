//! Whether the variables of a function are where SolDB says.
//!
//! SolDB works out where solc puts them from the source, and there will always be a
//! declaration it does not see. So the result is checked: when a statement starts, solc
//! has the variables on the stack and nothing over them, and the stack is as high as
//! they say or they are not where they are said to be.

use soldb_core::{opcode, TransactionTrace};
use soldb_debugger::stepping::{JumpMarker, LocalsStatus, StepMap, VariableKind};
use soldb_debugger::SourceFunction;

use crate::recording::Frame;

/// Words of a program's source that SolDB does not take for a name, and the ones of the
/// same length it is given in their place.
///
/// It takes `from` and `error` for keywords, and knows no `$`: a function `take$` is no
/// function to it, and a variable `$` is not there.
#[derive(Default)]
pub struct Renames(Vec<(String, String)>);

impl Renames {
    /// For all the files of a program at once, so that a name given is in none of them.
    pub fn new(texts: &[&str]) -> Self {
        let mut words: Vec<&str> = texts.iter().flat_map(|text| words_of(text)).map(|(_, word)| word).collect();
        words.sort_unstable();
        words.dedup();
        let mut renames: Vec<(String, String)> = Vec::new();
        for word in &words {
            let is_renamed = matches!(*word, "from" | "error") || word.contains('$');
            if !is_renamed {
                continue;
            }
            let is_free = |name: &String| words.binary_search(&name.as_str()).is_err() && renames.iter().all(|(_, given)| given != name);
            let letters = || ('A'..='Z').chain('a'..='z');
            let given = if word.contains('$') {
                letters().map(|letter| word.replace('$', &letter.to_string())).find(is_free)
            } else {
                // in the place of its last letter but one
                letters().map(|letter| format!("{}{letter}{}", &word[..word.len() - 2], &word[word.len() - 1..])).find(is_free)
            };
            if let Some(given) = given {
                renames.push(((*word).to_owned(), given));
            }
        }
        Self(renames)
    }

    /// The name in the source.
    pub fn real<'a>(&'a self, name: &'a str) -> &'a str {
        self.0.iter().find(|(_, given)| given == name).map_or(name, |(real, _)| real)
    }

    /// The name SolDB is given.
    pub fn given<'a>(&'a self, name: &'a str) -> &'a str {
        self.0.iter().find(|(real, _)| real == name).map_or(name, |(_, given)| given)
    }
}

const fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

/// A source as SolDB can read it, byte for byte as long: comments and what is between
/// quotes are blank, since it takes the braces and the words in them for code.
pub fn readable(source: &str, renames: &Renames) -> String {
    let mut bytes = source.as_bytes().to_vec();
    let mut at = 0;
    while at < bytes.len() {
        let start = at;
        let (from, to) = match (bytes[at], bytes.get(at + 1)) {
            (b'/', Some(b'/')) => {
                while at < bytes.len() && bytes[at] != b'\n' {
                    at += 1;
                }
                (start, at)
            }
            (b'/', Some(b'*')) => {
                at += 2;
                while at < bytes.len() && !(bytes[at] == b'*' && bytes.get(at + 1) == Some(&b'/')) {
                    at += 1;
                }
                at = (at + 2).min(bytes.len());
                (start, at)
            }
            (quote @ (b'"' | b'\''), _) => {
                at += 1;
                while at < bytes.len() && bytes[at] != quote && bytes[at] != b'\n' {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                at = at.min(bytes.len());
                let end = at;
                at = (at + 1).min(bytes.len());
                (start + 1, end)
            }
            _ => {
                at += 1;
                continue;
            }
        };
        for byte in &mut bytes[from..to] {
            if *byte != b'\n' && *byte != b'\r' {
                *byte = b' ';
            }
        }
    }
    // Nothing a person writes is nested so deep, and what is made to be takes minutes to
    // read. Its lines are shown, and nothing else is known of it.
    if deepest(&bytes) > DEEPEST {
        for byte in &mut bytes {
            if *byte != b'\n' && *byte != b'\r' {
                *byte = b' ';
            }
        }
    }
    rename(&mut bytes, renames);
    String::from_utf8(bytes).unwrap_or_else(|_| source.to_owned())
}

const DEEPEST: usize = 128;

fn deepest(bytes: &[u8]) -> usize {
    let mut depth = 0_usize;
    let mut most = 0;
    for byte in bytes {
        match byte {
            b'{' | b'(' | b'[' => depth += 1,
            b'}' | b')' | b']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        most = most.max(depth);
    }
    most
}

/// Gives variables another name where theirs is a keyword to SolDB. The fields of a
/// struct keep theirs: it shows them.
fn rename(bytes: &mut [u8], renames: &Renames) {
    let mut at = 0;
    let mut depth = 0_usize;
    let mut kept_at = None;
    let mut is_struct_next = false;
    while at < bytes.len() {
        let start = at;
        match bytes[at] {
            b'{' => {
                if is_struct_next && kept_at.is_none() {
                    kept_at = Some(depth);
                }
                is_struct_next = false;
                depth += 1;
            }
            b'}' => {
                depth = depth.saturating_sub(1);
                if kept_at == Some(depth) {
                    kept_at = None;
                }
            }
            byte if is_word(byte) => {
                while at < bytes.len() && is_word(bytes[at]) {
                    at += 1;
                }
                if matches!(&bytes[start..at], b"struct" | b"enum") {
                    is_struct_next = true;
                }
                let before = bytes[..start].iter().rev().find(|byte| !byte.is_ascii_whitespace());
                let after = bytes[at..].iter().find(|byte| !byte.is_ascii_whitespace());
                let is_name = before != Some(&b'.') && after.is_some_and(|byte| !is_word(*byte) && *byte != b'"' && *byte != b'\'');
                let given = std::str::from_utf8(&bytes[start..at]).ok().map(|word| renames.given(word).to_owned());
                let has_dollar = bytes[start..at].contains(&b'$');
                if let Some(given) = given
                    && kept_at.is_none()
                    && (is_name || has_dollar)
                {
                    bytes[start..at].copy_from_slice(given.as_bytes());
                }
                continue;
            }
            _ => {}
        }
        at += 1;
    }
}

/// Where the parts of a body start and end that solc runs one after the other, with the
/// stack back where it was in between: statements, conditions, the three parts of a `for`.
fn statements(text: &str, function: &SourceFunction, found: &mut Vec<(u64, u64)>) {
    let bytes = text.as_bytes();
    let end = (function.body_end as usize).min(bytes.len());
    let mut at = function.body_start as usize;
    let mut put = |from: usize, to: usize| {
        let from = from + bytes[from..to].iter().take_while(|byte| byte.is_ascii_whitespace()).count();
        if from < to {
            found.push((from as u64, to as u64));
        }
    };
    // to the end of what is open at `from`, or to a `stop` that is in nothing
    let until = |from: usize, stop: &[u8]| {
        let mut depth = 0_usize;
        let mut i = from;
        while i < end {
            match bytes[i] {
                byte if depth == 0 && stop.contains(&byte) => return i,
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
            i += 1;
        }
        end
    };
    while at < end {
        if !is_word(bytes[at]) && bytes[at] != b'(' && bytes[at] != b'[' {
            at += 1;
            continue;
        }
        let start = at;
        let mut word_end = at;
        while word_end < end && is_word(bytes[word_end]) {
            word_end += 1;
        }
        match &bytes[start..word_end] {
            b"else" | b"do" | b"unchecked" => at = word_end,
            b"if" | b"while" => {
                let open = until(word_end, b"(") + 1;
                let close = until(open.min(end), b")");
                put(open.min(end), close);
                at = close + 1;
            }
            b"for" => {
                let mut from = (until(word_end, b"(") + 1).min(end);
                for stop in [b";", b";", b")"] {
                    let to = until(from, stop);
                    put(from, to);
                    from = (to + 1).min(end);
                }
                at = from;
            }
            b"try" => {
                // `f{value: 1}()`: a brace that opens the block comes after a `)`
                let mut to = word_end;
                loop {
                    to = until(to, b"{");
                    let before = bytes[start..to].iter().rev().find(|byte| !byte.is_ascii_whitespace());
                    if to >= end || before == Some(&b')') {
                        break;
                    }
                    to = until(to + 1, b"}") + 1;
                }
                put(word_end, to.min(end));
                at = to;
            }
            b"catch" => at = until(word_end, b"{"),
            b"assembly" => {
                let open = until(word_end, b"{");
                let close = until((open + 1).min(end), b"}");
                put(start, (close + 1).min(end));
                at = close + 1;
            }
            _ => {
                let to = until(start, b";");
                put(start, to);
                at = to + 1;
            }
        }
    }
}

/// The names of types that two files declare, each its own way, in contracts of one name
/// or in none. SolDB takes the first it finds for all of them.
pub fn ambiguous_types<'a>(texts: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut declared: std::collections::BTreeMap<(String, String), Vec<String>> = std::collections::BTreeMap::new();
    for text in texts {
        let mut scope: Option<(String, usize)> = None;
        let mut words = words_of(text).peekable();
        while let Some((at, word)) = words.next() {
            if scope.as_ref().is_some_and(|(_, end)| at >= *end) {
                scope = None;
            }
            let Some((name_at, name)) = words.peek().copied() else { break };
            let after = at + word.len();
            // `type(uint256).max` declares nothing, and `struct` or `enum` is always followed
            // by its name and a brace
            let rest = text[name_at + name.len()..].trim_ascii_start();
            let is_declared = text[after..name_at].trim_ascii().is_empty()
                && match word {
                    "type" => rest.strip_prefix("is").is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_whitespace())),
                    "struct" | "enum" => rest.starts_with('{'),
                    _ => true,
                };
            if !is_declared {
                continue;
            }
            match word {
                "contract" | "library" | "interface" => scope = Some((name.to_owned(), block_end(text, after))),
                "struct" | "enum" | "type" => {
                    let end = if word == "type" { text[after..].find(';').map_or(text.len(), |end| after + end) } else { block_end(text, after) };
                    let body = text[after..end].split_ascii_whitespace().collect::<Vec<_>>().join(" ");
                    let of = scope.as_ref().map(|(name, _)| name.clone()).unwrap_or_default();
                    let bodies = declared.entry((of, name.to_owned())).or_default();
                    if !bodies.contains(&body) {
                        bodies.push(body);
                    }
                }
                _ => {}
            }
        }
    }
    let mut found: Vec<String> = declared.iter().filter(|(_, bodies)| bodies.len() > 1).map(|((_, name), _)| name.clone()).collect();
    // and what is made of them
    loop {
        let made = declared.iter().filter(|((_, name), bodies)| {
            !found.contains(name) && bodies.iter().any(|body| words_of(body).any(|(_, word)| found.iter().any(|one| one == word)))
        });
        let more: Vec<String> = made.map(|((_, name), _)| name.clone()).collect();
        if more.is_empty() {
            return found;
        }
        found.extend(more);
    }
}

/// The names of all the types and contracts that are declared.
pub fn declared_types<'a>(texts: impl Iterator<Item = &'a str>) -> std::collections::HashSet<String> {
    let mut found = std::collections::HashSet::new();
    // `import {Side as Way}`: another file may declare a `Way` of its own
    let mut given = Vec::new();
    for text in texts {
        let mut before = "";
        for (_, word) in words_of(text) {
            if matches!(before, "struct" | "enum" | "type" | "contract" | "interface" | "library") {
                found.insert(word.to_owned());
            }
            if before == "as" {
                given.push(word.to_owned());
            }
            before = word;
        }
    }
    found.retain(|name| !given.contains(name));
    found
}

/// Whether a type is one Solidity has.
pub fn is_built_in(word: &str) -> bool {
    let sized = |name: &str| word.strip_prefix(name).is_some_and(|size| size.bytes().all(|byte| byte.is_ascii_digit()));
    sized("uint") || sized("int") || sized("bytes") || matches!(word, "address" | "payable" | "bool" | "string" | "function")
}

/// Where the block ends that opens after `from`.
fn block_end(text: &str, from: usize) -> usize {
    let mut depth = 0_usize;
    for (at, byte) in text.bytes().enumerate().skip(from) {
        match byte {
            b'{' => depth += 1,
            b'}' if depth <= 1 => return at + 1,
            b'}' => depth -= 1,
            _ => {}
        }
    }
    text.len()
}

/// The words of a type or a source, and where each starts.
pub fn words_of(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let bytes = text.as_bytes();
    let mut at = 0;
    std::iter::from_fn(move || {
        while at < bytes.len() && !is_word(bytes[at]) {
            at += 1;
        }
        let start = at;
        while at < bytes.len() && is_word(bytes[at]) {
            at += 1;
        }
        (at > start).then(|| (start, &text[start..at]))
    })
}

/// Where the statement ends that starts at `from`: one past its last byte.
fn end_of(bytes: &[u8], from: usize) -> usize {
    let skip = |mut at: usize| {
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
            at += 1;
        }
        at
    };
    let word = |at: usize| &bytes[at..at + bytes[at..].iter().take_while(|byte| is_word(**byte)).count()];
    let until = |at: usize, stop: u8| {
        let mut depth = 0_usize;
        for (i, byte) in bytes.iter().enumerate().skip(at) {
            match byte {
                byte if depth == 0 && *byte == stop => return i + 1,
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        bytes.len()
    };
    let at = skip(from);
    if bytes.get(at) == Some(&b'{') {
        return until(at + 1, b'}');
    }
    let head = |at: usize| until(until(at, b'('), b')');
    match word(at.min(bytes.len())) {
        b"if" => {
            let end = end_of(bytes, head(at));
            let next = skip(end);
            if next < bytes.len() && word(next) == b"else" { end_of(bytes, next + 4) } else { end }
        }
        b"for" | b"while" => end_of(bytes, head(at)),
        b"do" => until(end_of(bytes, at + 2), b';'),
        b"unchecked" | b"assembly" => until(until(at, b'{'), b'}'),
        _ => until(at, b';'),
    }
}

/// Whether SolDB keeps the variable of a `for` past its end: it looks for a `;` after a
/// body without braces, and finds that of the next statement.
fn is_past_loop(text: &str, function: &SourceFunction, start: u64) -> bool {
    let is_kept = |local: &soldb_debugger::SourceLocal| local.scope.start < local.declaration.start && local.scope.contains(start);
    function.locals.iter().any(|local| is_kept(local) && end_of(text.as_bytes(), local.scope.start as usize) as u64 <= start)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    /// Everything is where it is said to be.
    Checked,
    /// Something else is on the stack.
    Misplaced,
    /// solc moves the results where the parameters were.
    Left,
}

/// The last statement a function started.
#[derive(Clone, Copy)]
struct Mark {
    start: u64,
    /// How high the stack was then.
    height: usize,
    state: State,
}

/// Which statement each step is in, and whether its variables were where they are said to
/// be when it started.
pub struct Audit {
    marks: Vec<Mark>,
    /// By step, one more than a place in `marks`, or 0.
    by_step: Vec<u32>,
}

/// A function that runs.
#[derive(Clone, Copy)]
struct Invocation {
    function: Option<usize>,
    /// How high the stack was when it was entered: its parameters are on top.
    height: usize,
    mark: u32,
    /// The statement of the last step that has one.
    at: Option<u64>,
    /// How high the stack was before a constant was read, whose place is where it is
    /// declared: a statement can start with one.
    before: Option<usize>,
    /// The function its body is of, and how high the stack was when its first statement
    /// started, which is where its variables are.
    base: Option<(usize, usize)>,
}

pub const MISPLACED: &str = "this function has a variable whose place on the stack is not known, and so are those of the others";
pub const LEFT: &str = "this function does not run yet, or is being left, and has no variables here";

impl Audit {
    /// `texts` gives a contract's source as SolDB has it, and nothing where no variable is
    /// shown anyway.
    pub fn new<'a>(
        trace: &TransactionTrace,
        map: &StepMap,
        frames: &[Frame],
        texts: impl Fn(&str, u64) -> Option<&'a str>,
    ) -> Self {
        let mut tables: std::collections::HashMap<(String, u64), Vec<(u64, u64)>> = std::collections::HashMap::new();
        let mut audit = Self { marks: Vec::new(), by_step: vec![0; trace.steps.len()] };
        // the functions that run in each call that runs, outermost call first
        let mut running: Vec<(usize, Vec<Invocation>)> = Vec::new();
        let mut next_frame = 0;
        let outside = Invocation { function: None, height: 0, mark: 0, at: None, before: None, base: None };
        for step in 0..trace.steps.len() {
            while running.last().is_some_and(|(frame, _)| frames[*frame].end_step <= step) {
                running.pop();
            }
            while next_frame < frames.len() && frames[next_frame].first_step <= step {
                if frames[next_frame].end_step > step {
                    running.push((next_frame, vec![outside]));
                }
                next_frame += 1;
            }
            let (Some((_, invocations)), Some(contract)) = (running.last_mut(), map.contract_at_step(step)) else { continue };
            let view = trace.steps.step(step);
            let place = contract.location_at_pc(view.pc());
            let inside = invocations.last_mut().expect("a call has one");
            if place.is_none() {
                // what the optimizer makes of a large constant has no place
                inside.before.get_or_insert(view.stack().len());
            }
            if let Some(place) = &place
                && texts(&contract.name, place.source_id).is_some()
            {
                let table = tables.entry((contract.name.clone(), place.source_id)).or_insert_with(|| {
                    let text = texts(&contract.name, place.source_id).unwrap_or_default();
                    let mut found = Vec::new();
                    for function in contract.functions.iter().filter(|function| function.source_id == place.source_id) {
                        statements(text, function, &mut found);
                    }
                    found.sort_unstable();
                    found.dedup();
                    found
                });
                let within = table.partition_point(|(start, _)| *start <= place.offset).checked_sub(1).map(|index| table[index]);
                let within = within.filter(|(_, end)| place.offset + place.length <= *end + 1).map(|(start, _)| start);
                let now = view.stack().len();
                let is_outside = within.is_none() && contract.function_for_location(place).is_none();
                // what chooses the function to run has the place of the whole contract
                let is_choice = is_outside && contract.functions.iter().any(|function| place.offset <= function.body_start && place.offset + place.length >= function.body_end);
                let is_constant = is_outside && !is_choice;
                if is_choice {
                    inside.before = None;
                }
                if is_constant {
                    inside.before.get_or_insert(now);
                }
                let before = if within.is_some() { inside.before.take() } else { None };
                if let Some(start) = within
                    && inside.at != Some(start)
                {
                    let text = texts(&contract.name, place.source_id).unwrap_or_default();
                    let is_past = map.function_id(step).is_some_and(|id| is_past_loop(text, &contract.functions[id.function], start));
                    let is_modifier = map.function_id(step).is_some_and(|id| contract.functions[id.function].placeholder.is_some());
                    // The statement starts before the constant it reads first.
                    let mut height = before.unwrap_or(now);
                    let mut state = check(map, step, start, height, *inside);
                    if before.is_some() && is_modifier && state == State::Misplaced && check(map, step, start, now, *inside) == State::Checked {
                        // it was given to the modifier, whose variable it now is
                        (height, state) = (now, State::Checked);
                    }
                    if let Some(id) = map.function_id(step).filter(|_| !is_modifier) {
                        if inside.base.is_none_or(|(function, _)| function != id.function) {
                            inside.base = Some((id.function, height));
                        }
                        // SolDB may have taken a constant for the first variable
                        if inside.base.zip(first_local(map, step)).is_some_and(|((_, base), first)| base != first) {
                            state = State::Misplaced;
                        }
                    }
                    if is_past {
                        state = State::Misplaced;
                    }
                    audit.marks.push(Mark { start, height, state });
                    inside.mark = audit.marks.len() as u32;
                }
                // a constant read in the middle of a statement does not start it again
                if !is_constant {
                    inside.at = within;
                }
                let around = map.function_id(step).map(|id| id.function).filter(|id| {
                    let function = &contract.functions[*id];
                    place.offset <= function.body_start && place.offset + place.length >= function.body_end
                });
                // The code that reads the arguments, and writes the results, has the place
                // of the function too, and is before it is entered or after it is left.
                let is_outside = inside.mark != 0 || inside.function != around;
                if within.is_none() && around.is_some() && is_outside {
                    audit.marks.push(Mark { start: u64::MAX, height: now, state: State::Left });
                    inside.mark = audit.marks.len() as u32;
                }
            }
            let mark = inside.mark;
            audit.by_step[step] = mark;
            if view.op() == opcode::JUMP {
                match contract.jump_marker_at_pc(view.pc()) {
                    JumpMarker::Call if step + 1 < trace.steps.len() => {
                        // a constant can be a sum, which solc adds in a helper
                        let is_constant = place.as_ref().is_some_and(|place| contract.function_for_location(place).is_none());
                        if let Some(caller) = invocations.last_mut()
                            && !is_constant
                        {
                            caller.before = None;
                        }
                        let landing = trace.steps.step(step + 1);
                        let place = contract.location_at_pc(landing.pc());
                        invocations.push(Invocation {
                            function: place.and_then(|place| contract.function_for_location(&place)),
                            height: landing.stack().len(),
                            // a helper has no statement of its own, and runs for this one
                            mark: if contract.location_at_pc(landing.pc()).is_none() { mark } else { 0 },
                            at: None,
                            before: None,
                            base: None,
                        });
                    }
                    JumpMarker::Return if invocations.len() > 1 => {
                        invocations.pop();
                    }
                    _ => {}
                }
            }
        }
        audit
    }

    fn mark(&self, step: usize) -> Option<&Mark> {
        self.marks.get((*self.by_step.get(step)? as usize).checked_sub(1)?)
    }

    /// Where the statement starts that a step is in.
    pub fn statement(&self, step: usize) -> Option<u64> {
        self.mark(step).map(|mark| mark.start)
    }

    /// Why the variables at a step cannot be read.
    pub fn hidden(&self, step: usize, height: usize) -> Option<&'static str> {
        let mark = self.mark(step)?;
        match mark.state {
            State::Misplaced => Some(MISPLACED),
            State::Left => Some(LEFT),
            // `return` and `break` take variables away
            State::Checked => (height < mark.height).then_some(LEFT),
        }
    }
}

/// Where SolDB has the first variable of the body a step is in.
fn first_local(map: &StepMap, step: usize) -> Option<usize> {
    let LocalsStatus::Inferred(variables) = map.locals_at(step) else { return None };
    variables.iter().find(|variable| variable.kind == VariableKind::Local)?.slot
}

fn check(map: &StepMap, step: usize, start: u64, height: usize, invocation: Invocation) -> State {
    let is_right = || {
        let id = map.function_id(step)?;
        let function = &map.contract_at_step(step)?.functions[id.function];
        let LocalsStatus::Inferred(variables) = map.locals_at(step) else { return None };
        let of = |kind: VariableKind| variables.iter().filter(move |variable| variable.kind == kind);
        if invocation.function == Some(id.function)
            && let Some(first) = of(VariableKind::Parameter).next().and_then(|variable| variable.slot)
        {
            let words: usize = of(VariableKind::Parameter).map(|variable| variable.words).sum();
            if first + words != invocation.height {
                return Some(false);
            }
        }
        let below = variables.iter().filter(|variable| variable.kind != VariableKind::Local);
        let below = below.filter_map(|variable| Some(variable.slot? + variable.words)).max();
        let locals = function.locals.iter().filter(|local| local.scope.contains(start) && local.declaration.start < start).count();
        // the first of those in scope is where they all start
        Some(match (of(VariableKind::Local).next().and_then(|variable| variable.slot), below) {
            (Some(base), _) => base + locals == height,
            // solc puts the variables of a modifier in between
            (None, Some(below)) if function.has_modifiers => below <= height,
            (None, Some(below)) => below == height,
            (None, None) => true,
        })
    };
    if is_right().unwrap_or(true) { State::Checked } else { State::Misplaced }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blanks_what_is_not_code() {
        let source = "a // } é\n\"{\\\"\" /* ) */ b";
        let made = readable(source, &Renames::default());
        assert_eq!(made.len(), source.len());
        assert_eq!(made, format!("a {}\n\"{}\" {} b", " ".repeat("// } é".len()), "   ", "       "));
    }

    #[test]
    fn finds_types_of_two_meanings() {
        let one = "type Id is uint64; contract A { enum Kind { X } struct S { Kind kind; } struct Same { uint a; } }";
        let two = "type Id is int8; contract A { enum Kind { Y } struct Same {  uint a; } } contract B { enum Same { Z } }";
        let used = "contract C { function f() { uint256 a = type(uint256).max; uint b = type(uint8).max; g(type(C).name); } }";
        let other = "contract C { function f() { uint256 a = type(uint256).max - 1; type(C).creationCode; } }";
        assert!(ambiguous_types([used, other].into_iter()).is_empty());
        let mut found = ambiguous_types([one, two].into_iter());
        found.sort();
        assert_eq!(found, ["Id", "Kind", "S"]);
    }

    #[test]
    fn renames_variables_alone() {
        let source = "struct M { uint from; } error Bad(uint a); f(address from) { m.from = from; uint error = 1; }";
        let made = readable(source, &Renames::new(&[source]));
        assert_eq!(made, "struct M { uint from; } error Bad(uint a); f(address frAm) { m.from = frAm; uint errAr = 1; }");
    }

    #[test]
    fn gives_a_name_that_no_file_has() {
        let one = "function take$(uint a$) { M storage $ = a(); $.x = A; }";
        let two = "takeA";
        let renames = Renames::new(&[one, two]);
        assert_eq!(readable(one, &renames), "function takeB(uint aA) { M storage B = a(); B.x = A; }");
        assert_eq!((renames.real("takeB"), renames.real("B"), renames.given("$")), ("take$", "$", "B"));
        assert_eq!(renames.real("A"), "A");
    }
}
