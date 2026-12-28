/**
 * `solidity-debug-wasm`: a recorded transaction, step by step in its Solidity source,
 * with its variables. SolDB's crates (Walnut, MIT) in WebAssembly, over evm2-wasm's
 * recording or the steps of any node.
 *
 * UNOFFICIAL. Not affiliated with SolDB.
 */
export {openSession, Session} from './session.js';
export type {
	CodeThatRan,
	Failure,
	FindSources,
	OpenOptions,
	Place,
	Recorded,
	Running,
	Variable,
	View,
	Way,
} from './session.js';
export {compile, type WasmSource} from './module.js';
export {
	fromCall,
	fromNode,
	RECORDING_TRACER,
	TraceError,
	type CallRequest,
	type NodeOptions,
	type Request,
	type TraceProblem,
} from './node.js';
export {
	recordingOf,
	type StructLog,
	type TracedCall,
	type TracedTransaction,
} from './recording.js';
export type {Hex} from './hex.js';
export type {SoliditySources} from './sources.js';
