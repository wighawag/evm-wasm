/**
 * The engine the shared suite runs against: here, revm.
 *
 * The suites import their engine from `engine-under-test`, an alias that
 * `vitest.config.ts` and the browser spec point at this file. `evm2-wasm` runs
 * the SAME files with the alias pointed at its own `test/engine.ts`, so both
 * engines are held to one set of assertions and one set of recorded outcomes.
 *
 * No Node dependencies: the browser suite bundles this too.
 */
export {createRevm, createRevmSync, Revm} from '../src/index.js';

/** The artifact, relative to `packages/`. */
export const WASM_FILE = 'revm-wasm/wasm/revm.wasm';
