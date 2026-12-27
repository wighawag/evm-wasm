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

**The result is checked, not the causes** (`layout.rs`). SolDB works out from the source where each variable is, and there is always a declaration it does not count: a slice of the calldata, a mapping, a name it takes for a keyword, an unnamed result of a `try`. All that is declared after it is then read from the wrong place. When a statement starts, solc has the variables on the stack and nothing over them. So at each one the height of the stack must be what the variables say, and where it is not, that statement shows none. A constant is read from where it is declared, outside the statement, so a statement that begins with one starts before that. And the variables of a function are where the stack was when its first statement started, which is checked too: SolDB can take such a constant for the first of them.

**SolDB reads the source without its comments and its strings.** It looks for braces and names in the text, and finds them there too. They are blanked, byte for byte, and the real text is what is shown.

**Storage at a step is worked out here**, and SolDB's own tape stays empty: it forgets a write that repeats one a failed call had made.

**A test that judges it**, `test:values`: random contracts log each variable they have, and what is shown at that step must be the same. It passed while three reviews found wrong values, each in a shape its generator did not make. It makes them now, and `test/hard.test.ts` and `test/shapes.test.ts` hold them by name, and looks at every step where the generator looks at the start of a line. A new way to be wrong is to be added to both. The third of them judged it on real projects instead, by adding a log before each statement of their sources, which found shapes nobody had thought of.

**Neither the node nor the registry is trusted.** What they say is read by code that can fail: a trap in the module is an error of that session, whose instance is dropped. A source nested deeper than a person writes is shown and not analysed, since reading it takes time that grows with its square.

**The sources are a format of this package**, not of a build tool: the texts once, and per contract its code, source map, storage layout and errors. The maker of that file is here too, so the two cannot disagree. It leaves production builds without sources unless asked, as they hold the whole source of an app's contracts.

## Consequences

- 230 kB gzipped, loaded apart from the engines.
- The whole recording must be in memory: SolDB has no windows. 1.3 million steps took 484 MB in the prototype, so `fromNode` refuses very long transactions from ordinary nodes.
- CI downloads solc for one job. Nothing else needs a compiler: the contracts of the other tests are committed compiled.
