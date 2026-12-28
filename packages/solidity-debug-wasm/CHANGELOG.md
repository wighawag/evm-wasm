# solidity-debug-wasm

## 0.2.1

### Patch Changes

- 4484276: A contract that is in two builds, such as the project and its deployment records, is one contract. It was said that "several contracts have this code" when one of the builds had other files too, such as the tests.

## 0.2.0

### Minor Changes

- 6d89a57: The sources of deployed contracts, from the records of rocketh or hardhat-deploy: `readDeployments` of `solidity-debug-wasm/deployments`, and `solidity-debug-sources --deployments deployments/sepolia`. Each is compiled again from its metadata and must be the code that was deployed. Proxies that came compiled in a package are among them.

## 0.1.1

### Patch Changes

- 88867a6: A reverted transaction traced by Besu says why it reverted. Besu leaves that out of the trace, and it was shown as "it reverted, and did not say why".

## 0.1.0

### Minor Changes

- 3b7cbb0: The first version: a recorded transaction, step by step in its Solidity source, with its variables, state, calls and the reason it failed. SolDB's crates in WebAssembly, over evm2-wasm's recording or the steps of any node that traces.
