import type {Address, Bytes32, RecordedFrame} from './types.js';

/**
 * What `recordTrace` records. Calls and creates always are, without their data.
 *
 * Everything else is off unless set. A long transaction has millions of steps, so
 * ask for a window of them, or for the jumps.
 */
export interface TraceOptions {
	/** The steps from the `from`th (counted from 0, default 0), `count` of them (default all). */
	steps?: {from?: number; count?: number};
	/** The stack before each of these steps. */
	stack?: boolean;
	/** The memory before each of these steps. */
	memory?: boolean;
	/** The return data buffer before each of these steps. */
	returnData?: boolean;
	/** Each SLOAD and SSTORE, from the first step to the last one of the window. Needs `steps`. */
	storage?: boolean;
	/** Every JUMP and JUMPI, with the number of its step. */
	jumps?: boolean;
	/** The input and the output of calls and creates. */
	data?: boolean;
	/** Logs and selfdestructs. */
	logs?: boolean;
	/**
	 * Only the transaction's own call or create, and its logs, and nothing of those it
	 * makes. Not with `steps` or `jumps`, whose frames would be unknown.
	 */
	topOnly?: boolean;
	/**
	 * The most bytes the recording may take, 32 MiB unless set. Past it the
	 * transaction still runs to its end, but the recording is given up:
	 * {@link RecordedTrace.truncated}. 512 MiB at most.
	 */
	maxBytes?: number;
}

/** A recording, to be read with {@link readTrace}. */
export interface RecordedTrace {
	/** How many steps ran, in the window or not. 0 when neither steps nor jumps were asked for. */
	steps: number;
	/** The recording passed `maxBytes`, and holds nothing. */
	truncated: boolean;
	/** The events, as docs/outcome-format.md describes them. */
	events: Uint8Array;
}

/** A call or a create that starts. An amount of gas over 2^53 is rounded, in all of these. */
export interface TraceEnter {
	kind: RecordedFrame['kind'];
	/** How many steps ran before it: the number of its own first one, if it has any. */
	step: number;
	from: Address;
	/** The account it runs as. For a create, the new contract's address. */
	to: Address;
	/** The address that was called: not `to` for DELEGATECALL and CALLCODE. */
	callTarget: Address;
	/** Where its code came from: `callTarget`, or what an EIP-7702 account delegates to. */
	codeAddress: Address;
	value: bigint;
	gasLimit: number;
	/** Empty unless `data` was asked for. */
	input: Uint8Array;
}

/** The end of the call or create that is running. */
export interface TraceExit {
	status: RecordedFrame['status'];
	/** How many steps had run. */
	step: number;
	gasUsed: number;
	/** The program counter of its last instruction. Absent when it ran none, or when steps and jumps were not asked for. */
	lastPc?: number;
	/** The engine's name for how it ended, as {@link RecordedFrame.stop}. */
	stop: string;
	/** Return data, revert data or deployed code. Empty unless `data` was asked for. */
	output: Uint8Array;
}

/**
 * One instruction, before it runs. The stack, the memory and the return data are
 * what CHANGED since the step before it in the same frame, and are whole at the
 * first step of a frame, or of the window in that frame.
 */
export interface TraceStep {
	opcode: number;
	pc: number;
	/** The gas left. */
	gas: number;
	/** The refund counter of the transaction. */
	refund: number;
	/** The first `kept` items are those of the step before, then come `items`, as `0x` quantities. */
	stack?: {kept: number; items: string[]};
	/** `data` is at `offset`. Anything else that is new, up to `length`, is zero. */
	memory?: {length: number; offset: number; data: Uint8Array};
	/** The whole buffer, when it is not the one of the step before. */
	returnData?: Uint8Array;
}

/**
 * What {@link readTrace} calls, in the order things happened. After a `step` comes
 * its `log`, `selfdestruct` or `storage` if it has one, then its `cost` or its `fault`.
 * A `jump` comes just BEFORE the step it is the number of. A step that calls or
 * creates has its cost first, then `enter` to `exit`, and could still have a `fault`.
 */
export interface TraceVisitor {
	enter?(frame: TraceEnter): void;
	exit?(frame: TraceExit): void;
	step?(step: TraceStep): void;
	/** What the step charged. For a call that includes the gas it hands over, for a create not. */
	cost?(gas: number): void;
	/** The step stopped its frame, for this reason. A REVERT is not a fault. */
	fault?(stop: string): void;
	/**
	 * A slot that was read or written, and what it holds after. It belongs to the
	 * `step` before it, unless that one's `cost` was given: then to one before the
	 * window.
	 */
	storage?(address: Address, slot: string, value: string): void;
	log?(address: Address, topics: Bytes32[], data: Uint8Array): void;
	selfdestruct?(contract: Address, target: Address, value: bigint): void;
	jump?(step: number, pc: number): void;
}

const KINDS: RecordedFrame['kind'][] = [
	'CALL',
	'DELEGATECALL',
	'CALLCODE',
	'CREATE',
	'CREATE2',
	'STATICCALL',
];
const STATUS: RecordedFrame['status'][] = ['success', 'revert', 'halt'];

const HEX = /* @__PURE__ */ Array.from({length: 256}, (_, i) =>
	i.toString(16).padStart(2, '0'),
);

/** Read a recording from its start to its end. */
export function readTrace(trace: RecordedTrace, visitor: TraceVisitor): void {
	const {events} = trace;
	const names = new Map<string, string>();
	const decoder = new TextDecoder();
	const malformed = () => new Error('evm-wasm-loader: malformed trace');
	let o = 0;
	const u8 = () => {
		if (o >= events.length) throw malformed();
		return events[o++];
	};
	const varint = () => {
		let value = 0;
		let scale = 1;
		for (;;) {
			const byte = u8();
			value += (byte & 0x7f) * scale;
			if (byte < 0x80) return value;
			scale *= 128;
		}
	};
	const take = (length: number) => {
		if (length > events.length - o) throw malformed();
		return events.subarray(o, (o += length));
	};
	const copy = (length: number) => take(length).slice();
	/** A word, as a `0x` quantity. */
	const word = () => {
		const length = u8();
		if (length > 32 || length > events.length - o) throw malformed();
		if (length === 0) return '0x0';
		let hex = `0x${events[o].toString(16)}`;
		for (let i = 1; i < length; i++) hex += HEX[events[o + i]];
		o += length;
		return hex;
	};
	/** Few of them, and many times each. */
	const name = () => {
		const text = decoder.decode(take(varint()));
		const known = names.get(text);
		if (known === undefined) names.set(text, text);
		return known ?? text;
	};
	let refund = 0;
	while (o < events.length) {
		const event = events[o++];
		switch (event) {
			case 1: {
				const kind = KINDS[u8()];
				if (kind === undefined) throw malformed();
				const frame = {
					kind,
					step: varint(),
					from: copy(20),
					to: copy(20),
					callTarget: copy(20),
					codeAddress: copy(20),
					value: BigInt(word()),
					gasLimit: varint(),
					input: copy(varint()),
				};
				visitor.enter?.(frame);
				break;
			}
			case 2: {
				const status = STATUS[u8()];
				if (status === undefined) throw malformed();
				const step = varint();
				const gasUsed = varint();
				const lastPc = varint();
				const frame = {
					status,
					step,
					gasUsed,
					...(lastPc > 0 && {lastPc: lastPc - 1}),
					stop: name(),
					output: copy(varint()),
				};
				visitor.exit?.(frame);
				break;
			}
			case 3: {
				const flags = u8();
				const step: TraceStep = {
					opcode: u8(),
					pc: varint(),
					gas: varint(),
					refund: flags & 1 ? (refund = varint()) : refund,
				};
				if (flags & 2) {
					const kept = varint();
					const items = new Array<string>(varint());
					for (let i = 0; i < items.length; i++) items[i] = word();
					step.stack = {kept, items};
				}
				if (flags & 4)
					step.memory = {
						length: varint(),
						offset: varint(),
						data: copy(varint()),
					};
				if (flags & 8) step.returnData = copy(varint());
				visitor.step?.(step);
				break;
			}
			case 4: {
				const gas = varint();
				visitor.cost?.(gas);
				break;
			}
			case 5: {
				const stop = name();
				visitor.fault?.(stop);
				break;
			}
			case 6: {
				const address = copy(20);
				const slot = word();
				const value = word();
				visitor.storage?.(address, slot, value);
				break;
			}
			case 7: {
				const address = copy(20);
				const topics: Bytes32[] = [];
				for (let n = u8(); n > 0; n--) topics.push(copy(32));
				const data = copy(varint());
				visitor.log?.(address, topics, data);
				break;
			}
			case 8: {
				const contract = copy(20);
				const target = copy(20);
				const value = BigInt(word());
				visitor.selfdestruct?.(contract, target, value);
				break;
			}
			case 9: {
				const step = varint();
				const pc = varint();
				visitor.jump?.(step, pc);
				break;
			}
			default:
				throw malformed();
		}
	}
}

const DEFAULT_MAX_BYTES = 32 << 20;
/** The recording is there twice while it grows, and while it is handed over, in the 4 GiB wasm can have. */
const LARGEST_MAX_BYTES = 1 << 29;

/** The trace request, 24 bytes: see docs/outcome-format.md. */
export function encodeTraceRequest(o: TraceOptions): Uint8Array {
	const {steps, maxBytes = DEFAULT_MAX_BYTES} = o;
	const from = steps?.from ?? 0;
	const count = steps?.count ?? Number.MAX_SAFE_INTEGER;
	for (const [name, value] of Object.entries({from, count, maxBytes}))
		if (!Number.isSafeInteger(value) || value < 0)
			throw new Error(
				`evm-wasm-loader: recordTrace: ${name} must be a whole number, got ${value}`,
			);
	if (o.topOnly && (steps || o.jumps))
		throw new Error(
			'evm-wasm-loader: recordTrace: topOnly does not go with steps or jumps',
		);
	const out = new Uint8Array(24);
	const view = new DataView(out.buffer);
	view.setUint32(
		0,
		(steps ? 1 : 0) |
			(o.stack ? 2 : 0) |
			(o.memory ? 4 : 0) |
			(o.storage ? 8 : 0) |
			(o.returnData ? 16 : 0) |
			(o.jumps ? 32 : 0) |
			(o.data ? 64 : 0) |
			(o.logs ? 128 : 0) |
			(o.topOnly ? 256 : 0),
		true,
	);
	view.setUint32(4, Math.min(maxBytes, LARGEST_MAX_BYTES), true);
	view.setBigUint64(8, BigInt(from), true);
	view.setBigUint64(16, BigInt(count), true);
	return out;
}
