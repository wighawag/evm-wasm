---
'evm-wasm-loader': minor
'evm2-wasm': minor
---

`recordTrace` records what a debugger shows: the steps of a window with their stack, memory, return data and storage, the jumps, the calls and creates, the logs and the selfdestructs. `readTrace` reads it.

- It changes nothing about the execution, and nothing is recorded unless asked.
- A recording that passes `maxBytes` (32 MiB unless set) is given up and says so in `truncated`. It is never cut.
- evm2 only, from outcome format 7. `revm.wasm` is unchanged, and the option is refused on it by name.
- `evm2.wasm` grows by 4.6 kB gzipped.
