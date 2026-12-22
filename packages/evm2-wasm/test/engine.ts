/**
 * evm2, under the names `revm-wasm`'s suites use for the engine under test. See
 * `packages/revm-wasm/test/engine.ts`.
 *
 * No Node dependencies: the browser suite bundles this too.
 */
export {
	createEvm2 as createRevm,
	createEvm2Sync as createRevmSync,
	Evm as Revm,
} from '../src/index.js';

/** The artifact, relative to `packages/`. */
export const WASM_FILE = 'evm2-wasm/wasm/evm2.wasm';
