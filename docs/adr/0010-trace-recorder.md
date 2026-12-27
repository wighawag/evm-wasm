# ADR 0010: record a trace as one stream of events, by windows

- Status: accepted
- Date: 2026-12-27
- Applies to: `ExecuteOptions.recordTrace`, `Outcome.recordedTrace`, `readTrace`, flag bit 11, outcome format v7, `crates-evm2/src/trace.rs`

## Context

A debugger shows each step with its stack and its memory, and a node answers `debug_traceTransaction` with them. The frames of [ADR 0009](0009-frame-recorder.md) are not enough: they have no step, no log and no selfdestruct, and they keep the jumps of failed frames only.

A step in geth's format is about a kilobyte, more with memory, and a transaction can have millions of them.

## Decision

**One recorder, one stream, in the order things happened.** The caller chooses what goes in: steps, their stack, memory and return data, storage, jumps, the data of calls, logs. `readTrace` calls a visitor for each event. Everything a tracer shows (geth's struct logs, its `callTracer`, a list of jumps) is made of these events, above this package, which knows no such format.

**A step holds what changed** since the one before it in the same frame: the items of the stack from the first that may differ, and the bytes the last instruction may have written to memory. About 15 bytes a step, against copying the stack and the memory each time, as geth's format does.

**A window.** The caller names the first step and how many, and the others only count. An execution is the same each time, so a debugger runs it again for each window: about 100 ms for one of 2 million steps, on a developer's machine, against 26 without recording. Steps of a window begin with a whole stack and a whole memory. The slots touched BEFORE the window are recorded too, since geth's format shows all the slots of a contract at each access.

**All or nothing.** A recording that passes `maxBytes` (32 MiB unless set) is given up, and says so. The transaction runs to its end. A cut trace looks complete to someone who does not read a flag, and the caller has better answers: a window, or fewer things.

**Costs as geth counts them.** A call's cost has the gas it hands over, a create's has not. A step that halts has a fault and no cost. The name of the fault is evm2's.

**evm2 only**, for the reason in ADR 0009, and best on `evm.sibling()`.

**Not `evm2-inspectors`**, evm2's own geth tracers. They need a stub of `getrandom` to build for wasm, take 25 kB gzipped against 4.6, and write geth's JSON inside the wasm: a million steps of it do not fit in the memory of a tab, whatever the window.

## Consequences

- `evm2.wasm` grows by 4.6 kB gzipped (470,418 to 475,007 bytes). A request without the bit takes the path it took before.
- A recording is read more slowly than it is made: 2 million steps with their stacks take 0.3 s to record and as much to read.
