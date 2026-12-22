# evm2-wasm

[evm2](https://github.com/alloy-rs/evm2) compiled to WebAssembly, with a typed JavaScript API. Run it in a browser without a Rust toolchain.

> **This is an UNOFFICIAL binding.** It is not affiliated with, endorsed by, or maintained by the evm2 project. evm2 is by the alloy-rs contributors, MIT OR Apache-2.0. All of the EVM in this package is theirs.

```bash
npm install evm2-wasm
```

```ts
import {createEvm2, MemoryStore} from 'evm2-wasm';
import {wasmUrl} from 'evm2-wasm/wasm-url';

const evm = await createEvm2({wasm: wasmUrl, state: new MemoryStore(), spec: 'CANCUN'});
const out = evm.call({from, to, data, gasLimit: 200_000n});

evm.engine; // 'evm2'
evm.engineVersion; // '1.0.0'
```

The API is the one [`revm-wasm`](https://github.com/wighawag/revm-wasm#readme) has, with `createEvm2` and `createEvm2Sync` in place of `createRevm` and `createRevmSync`. Its README documents every option, how to bring your own state, and how to load the wasm. The exceptions are `revmVersion` and `revmRevision`, which this package does not have: read `engineVersion` and `engineRevision`.

## evm2 or revm?

`revm-wasm` is the default choice. It has been in use for longer, and its artifact is about 10% smaller. evm2 is the revm authors' rewrite. Measured in Chromium, it is about 1.4x faster on arithmetic-heavy execution and about the same on keccak and on small `eth_call`s.

Results and gas do not depend on the choice. This package runs `revm-wasm`'s whole test suite, including outcomes recorded from native revm and compared byte for byte, in Node, Chromium and WebKit. Rejected transactions are reported in revm's words too (`NonceTooLow`, `LackOfFundForMaxFee`).

`createEvm2` refuses `revm.wasm`, and `createRevm` refuses `evm2.wasm`, so you cannot run one while believing it is the other.

## Licence

MIT. See [LICENSE](LICENSE), and [NOTICE](NOTICE) for evm2 and the other code compiled into the artifact.
