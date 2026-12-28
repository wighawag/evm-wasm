# ADR 0011: a Solidity debugger, from SolDB's crates, that shows no value it is not sure of

- Status: accepted
- Date: 2026-12-27
- Applies to: `packages/solidity-debug-wasm`, `crates-solidity-debug`

## Context

[ADR 0010](0010-trace-recorder.md) records every step of a transaction. To show them in Solidity takes source maps, the functions that run, and where solc put each variable. [SolDB](https://github.com/walnuthq/soldb) has all of it, in Rust crates that compile to WebAssembly.

## Decision

**SolDB's published crates, unmodified, at exact versions** (`=0.4.8`), under their MIT option. Its versions change what it decodes, so an upgrade is made when the value test passes on it. If it stops, the crates can be copied: MIT allows it.

**A raw ABI, no `wasm-bindgen`**, as in [ADR 0002](0002-raw-abi-no-wasm-bindgen.md): JSON in, JSON out. **One instance per session**, since the memory of an instance never shrinks: dropping it is the only way to give it back.

**It reads evm2-wasm's recording and nothing else.** Steps from any other node are turned into that recording first. There is one path to test, and a node's steps shrink about 240 times.

**It never reads storage by itself.** It answers with the words it lacks, the caller gives them, and it is asked again. A word the caller cannot find is "unknown", not zero.

**No value it is not sure of.** solc says nothing about where its variables are, so SolDB works it out from how solc generates code. That holds without the optimizer, and without two of its passes, `cse` and `deduplicate`. With either, or with `viaIR`, no variable is shown. The build's settings decide, not a guess about the code.

**A variable is shown only where the recording proves its place** (`origin.rs`). SolDB works out from the source where each variable is, and there is always a declaration it does not count, and all that is declared after it is then read from the wrong place. But solc takes the place of each variable with an instruction whose source is the declaration of that variable, and leaves it there until its scope ends. The recording says which step filled each place of the stack last. So the place SolDB gives is right when the step that filled it is the one of that declaration, and whatever is anywhere else was filled by something else. The two do not depend on each other, and a variable is said to be unknown where they disagree. Parameters have no such instruction. Those of a function are what was on top when it was entered, and those of the contract's own constructor what the code that reads them left. What a modifier or the constructor of a base contract is given has no moment that the recording marks, and is never shown. Three rules for it were tried, one that counts from the source and two that look for the code in the header, and two reviews found contracts for which each was wrong. It hides about one variable in 150.

Before this there was a rule for each way to be wrong that was known, by the height of the stack when a statement starts. Four reviews each found one more. The proof replaced the rules, shows more than they did, and none of the shapes that had been found is wrong with it. `test/values/places.ts` has the contracts that were written to break it.

It proves the place, not how a value is read there: a type under another name, or memory that assembly left as it was. Those are separate checks. It takes solc's source map as right, and does not hold for `viaIR`.

**SolDB reads the source without its comments and its strings.** It looks for braces and names in the text, and finds them there too. They are blanked, byte for byte, and the real text is what is shown.

**Storage at a step is worked out here**, and SolDB's own tape stays empty: it forgets a write that repeats one a failed call had made.

**A test that judges it**, `test:values`: random contracts log each variable they have, and what is shown at that step must be the same. It passed while three reviews found wrong values, each in a shape its generator did not make. It makes them now, and `test/hard.test.ts` and `test/shapes.test.ts` hold them by name, and looks at every step where the generator looks at the start of a line. A new way to be wrong is to be added to both. The third of them judged it on real projects instead, by adding a log before each statement of their sources, which found shapes nobody had thought of.

**Neither the node nor the registry is trusted.** What they say is read by code that can fail: a trap in the module is an error of that session, whose instance is dropped. A source nested deeper than a person writes is shown and not analysed, since reading it takes time that grows with its square.

**The sources are a format of this package**, not of a build tool: the texts once, and per contract its code, source map, storage layout and errors. The maker of that file is here too, so the two cannot disagree. It leaves production builds without sources unless asked, as they hold the whole source of an app's contracts.

## Consequences

- 233 kB gzipped, loaded apart from the engines.
- The whole recording must be in memory: SolDB has no windows. 1.3 million steps took 484 MB in the prototype, so `fromNode` refuses very long transactions from ordinary nodes.
- CI downloads solc for one job. Nothing else needs a compiler: the contracts of the other tests are committed compiled.
