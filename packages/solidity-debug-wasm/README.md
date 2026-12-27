# solidity-debug-wasm

Step through an Ethereum transaction in its Solidity source, with its variables, in a browser or in Node. It opens at the line that failed.

> **This is an UNOFFICIAL binding.** It is not affiliated with, endorsed by, or maintained by [SolDB](https://github.com/walnuthq/soldb), whose crates it compiles to WebAssembly. SolDB is by Walnut and its contributors, GPL-3.0-only OR MIT, used here under MIT. What this package knows about source maps and variables is theirs.

```bash
npm install solidity-debug-wasm
```

```ts
import {fromNode, openSession} from 'solidity-debug-wasm';
import {wasmUrl} from 'solidity-debug-wasm/wasm-url';

const recorded = await fromNode(provider.request, hash);
const session = await openSession(recorded, {wasm: wasmUrl, sources});

session.failure; // {step: 6292, error: 'IllegalMove(5, 9)', ...}, or undefined
const view = await session.at(session.failure.step);
view.place; // {file: 'src/Game.sol', line: 866, column: 28}
session.textOf(view.place); // the source of that file
view.path; // the functions that run, the innermost first
view.variables; // [{name: 'legal', type: 'bool', value: 'false'}, ...]
view.state; // the state variables, as they are at this step

const next = session.move(view.step, 'next'); // or into, out, back, backInto, backOut
await session.read(view.step, 'pieces[5].owner');

session.close(); // gives its memory back
```

There is no page here, only what one needs. **Names, values and errors come from contracts: never treat them as HTML.**

## Where the trace comes from

`fromNode` takes the `request` of any EIP-1193 provider, and `fromCall` does the same for a call that was refused before it was sent.

| node           |                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------- |
| webevm         | gives its recording as it is, when it has the tracer for it. An older one is read as any node |
| Hardhat 3      | works as it is                                                                                |
| anvil          | start it with `--steps-tracing`. Without it there are no steps, and the error says so         |
| a live network | works where `debug_traceTransaction` is served                                                |

The standard format repeats the stack and the memory at each step: 27 MB for a transaction of 6,322 steps. So past `stepsWithMemory` steps (60,000) the memory is left out, which `session.notes` says, and past `mostSteps` (400,000) it is refused. A `TraceError` says why a node could not answer, in `problem`.

For anything else, give a `Recorded`: a recording of [evm2-wasm](https://github.com/wighawag/evm-wasm/tree/main/packages/evm2-wasm#readme) with its steps, stack, memory, storage and return data, and two functions that read code and storage. `recordingOf` makes a recording from standard steps.

## Where the sources come from

`sources` is an object, or a function that gets the codes that ran and returns one. A contract is found by its code. Its immutables and the addresses of its libraries may differ. Its metadata may not: with it, the same code is the same sources.

```bash
solidity-debug-sources --root contracts --output src/generated/solidity-debug
```

reads what Hardhat or forge compiled, and writes `sources.json` and a module that loads it. **A production build by Vite has none of it**, unless you pass `--in-production`: the module reads `import.meta.env.DEV`, which Vite sets from `NODE_ENV` (a build with `NODE_ENV=test` counts as development). That is tested with Vite alone. Another bundler may still write the file out, unused, so look for it in what you publish. It warns when a debugger will not be able to show something, and says what to change. `solidity-debug-wasm/files` has the same as functions, for Node.

`solidity-debug-wasm/sources` makes the same format in a browser: `sourcesOfSolc`, `sourcesOfHardhat`, `sourcesOfForge`, `sourcesOfSourcify`, and `mergeSources`.

## What it shows, and what it does not

A wrong value is worse than none, so it shows no value it is not sure of, and says why.

| build                                     | lines, calls, errors                      | state variables | locals and parameters |
| ----------------------------------------- | ----------------------------------------- | --------------- | --------------------- |
| no optimizer, Hardhat's default           | yes                                       | yes             | yes                   |
| optimizer without `cse` and `deduplicate` | yes                                       | yes             | yes                   |
| optimizer as usual                        | yes, sometimes a line off, and it says so | yes             | no                    |
| `viaIR`                                   | yes, sometimes a line off, and it says so | yes             | no                    |

State variables need `storageLayout` in the output of the compiler. A contract that is too large without the optimizer can use this, which is about 23% larger than an optimized one in the game it was tried on:

```toml
[profile.debug]
optimizer = true
optimizer_runs = 200
extra_output = ["storageLayout"]
use_literal_content = true

[profile.debug.optimizer_details]
cse = false
deduplicate = false
inliner = false
yul = true
constantOptimizer = true
```

Not shown, and it says so:

- a variable while the line that declares it runs;
- the variables of a statement where their places cannot be confirmed, such as those after a slice of the calldata, a mapping, or an unnamed result of a `try`;
- those of a modifier that a function has twice, that runs after one whose name two contracts share, or that ran for another call too;
- those of a type that two files declare under one name, each its own way;
- a struct or an array of structs in calldata, and a struct in storage that an external library was given;
- transient state variables, which are not listed at all.

`pnpm test:values` checks the variables and the state of the first two rows. It generates contracts that log their own variables, on solc 0.8.20 to 0.9.0, and compares what is shown with what they said. Older versions have no variables.

## Size

The WebAssembly is 223 kB gzipped and imports nothing. Load it when a person asks to debug.
