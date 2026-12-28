---
'solidity-debug-wasm': minor
---

The sources of deployed contracts, from the records of rocketh or hardhat-deploy: `readDeployments` of `solidity-debug-wasm/deployments`, and `solidity-debug-sources --deployments deployments/sepolia`. Each is compiled again from its metadata and must be the code that was deployed. Proxies that came compiled in a package are among them.
