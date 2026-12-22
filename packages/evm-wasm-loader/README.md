# evm-wasm-loader

The JavaScript half of [`revm-wasm`](https://github.com/wighawag/revm-wasm#readme) and [`evm2-wasm`](https://github.com/wighawag/revm-wasm/tree/main/packages/evm2-wasm#readme). It loads an EVM compiled to WebAssembly behind their shared ABI, encodes requests, decodes outcomes, and connects the EVM to your state store.

**It contains no EVM.** Most people want one of those two packages, which re-export everything here. Install this one directly if your code should work with either engine and the caller brings the `.wasm`:

```ts
import {createEvm} from 'evm-wasm-loader';

const evm = await createEvm({wasm, state: myStore});
evm.engine; // 'revm' or 'evm2', as the artifact reports it
```

Pass `expectEngine: 'evm2'` to refuse any other engine. Both speak the same ABI, so without it the wrong artifact runs and nothing says so.

The options and the state-store interface are documented in the [`revm-wasm` README](https://github.com/wighawag/revm-wasm#readme).

MIT licensed.
