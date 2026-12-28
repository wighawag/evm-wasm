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

The standard format repeats the stack and the memory at each step: 27 MB for a transaction of 6,322 steps. So past `stepsWithMemory` steps (25,000) the memory is left out, which `session.notes` says, and past `mostSteps` (200,000) it is refused. Both are set by memory: 200,000 steps are about 190 MB of text and 370 MB of heap. They do not apply to webevm.

A `TraceError` says why a node could not answer, in `problem`. `chainId` refuses a node of another chain, and `signal` stops it all. A `request` gets that signal as its second argument, and can stop its download with it.

**Give it the `request` of your app's own node, not that of the user's wallet**: a wallet may refuse the methods that trace, or ask the user about them.

For anything else, give a `Recorded`: a recording of [evm2-wasm](https://github.com/wighawag/evm-wasm/tree/main/packages/evm2-wasm#readme) with its steps, stack, memory, storage and return data, and two functions that read code and storage. `recordingOf` makes a recording from standard steps.

## Where the sources come from

`sources` is an object, or a function that gets the codes that ran and returns one. A contract is found by its code. Its immutables and the addresses of its libraries may differ. Its metadata may not: with it, the same code is the same sources.

```bash
solidity-debug-sources --root contracts --output src/generated/solidity-debug
```

reads what Hardhat or forge compiled, and writes `sources.json` and a module that loads it. **A production build by Vite has none of it**, unless you pass `--in-production`: the module reads `import.meta.env.DEV`, which Vite sets from `NODE_ENV` (a build with `NODE_ENV=test` counts as development). That is tested with Vite alone. Another bundler may still write the file out, unused, so look for it in what you publish. With `--watch` it writes them again each time something is compiled. When a contract that ran is not the one the sources are of, the debugger says that they look older or newer.

For contracts that are deployed, `--deployments deployments/sepolia` reads the records of rocketh or hardhat-deploy in place of the project, or `readDeployments` of `solidity-debug-wasm/deployments` does. They are of the code that is there, whatever the project has become since, and proxies that came compiled in a package are among them. A record has the metadata of the contract and no source map, so it is compiled again, with the official build of solc it names, which is downloaded once and checked. What comes out must be the code that was deployed, or it is left out with a warning.

It warns when a debugger will not be able to show something, and says what to change. `solidity-debug-wasm/files` has the same as functions, for Node.

`solidity-debug-wasm/sources` makes the same format in a browser: `sourcesOfSolc`, `sourcesOfHardhat`, `sourcesOfForge`, `sourcesOfSourcify`, and `mergeSources`.

## What it shows, and what it does not

A wrong value is worse than none. So a local, a result or a parameter is shown only where the recording confirms its place on the stack, and is said to be unknown, with the reason, everywhere else.

**Confirmed by the recording**, at every step:

- the place of a local or a result: the instruction that filled it last is the one solc reserves that variable with;
- the place of the parameters of a function, and of the contract's own constructor: they end where the stack was when its body was entered. Their number comes from the source and their size from their types, so this is weaker than the first.

**Not confirmed, only tested** (see "How it is checked"): how a value is read once its place is known, state variables (their places are those of the compiler's `storageLayout`), the line, the line that failed, and the reason. A fault there would show something wrong as if it were certain. The confirmation itself takes the compiler's source map as right.

**Never shown**: what a modifier or the constructor of a base contract was given, and the locals and parameters of a build with `viaIR`, with the optimizer passes `cse` or `deduplicate`, or of a solc outside 0.8.20 to 0.9.

What each build gives:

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
- a variable whose place on the stack the recording does not confirm, such as those declared after a slice of the calldata, a mapping, or an unnamed result of a `try`;
- what a modifier, or the constructor of a base contract, was given: the function or the contract that gives it shows it;
- in calldata, a struct that holds more than plain values, and an array of structs, strings or bytes. And a struct in storage that an external library was given;
- transient state variables, which are not listed at all.

## How it is checked

`pnpm test:values` generates contracts that log their own variables, on solc 0.8.20 to 0.9.0, without the optimizer and with the settings above, and compares what is shown with what they said.

It covers locals, parameters, results, state variables, structs, arrays, strings, modifiers, libraries, inheritance, proxies, constructors, loops, `try`, `unchecked` and assembly, at the start of a line. It does not cover the middle of a line, function names, lines, reasons of a failure, the usual optimizer, `viaIR`, transient state variables, or what a node leaves out of its trace. Other tests hold cases of most of these, each found by a review. `viaIR` and the usual optimizer have a few, and transient state variables none.

A trace comes from a node and sources from a registry, so neither is trusted: `test/hostile.test.ts` damages both, and what comes of it is an error or a session that answers, and soon.

## Size

The WebAssembly is 223 kB gzipped and imports nothing. Load it when a person asks to debug.
