/**
 * The steps a node answers `debug_traceTransaction` with, as the recording evm2-wasm
 * writes (docs/outcome-format.md, "The trace section"): the one form the module reads.
 *
 * The standard format repeats the stack and the memory at each step. A recording holds
 * what changed, and is a hundred times smaller.
 */
import {digits, toBytes, type Hex} from './hex.js';

/** One entry of `structLogs`. */
export interface StructLog {
	pc: number;
	op: string;
	gas: number;
	gasCost?: number;
	depth: number;
	stack?: readonly string[] | null;
	memory?: readonly string[] | null;
	returnData?: string | null;
	error?: unknown;
}

/** The answer of `callTracer`, as far as it is read. */
export interface TracedCall {
	type: string;
	from?: Hex;
	to?: Hex;
	value?: Hex;
	input?: Hex;
	output?: Hex;
	error?: string;
	calls?: TracedCall[];
}

export interface TracedTransaction {
	structLogs: readonly StructLog[];
	failed: boolean;
	returnValue?: string;
	from: Hex;
	/** `null` for a transaction that creates a contract. */
	to: Hex | null;
	/** The contract it creates. */
	created?: Hex | null;
	value: Hex;
	input: Hex;
	/** What `callTracer` says of it. Fills in what the steps do not hold. */
	calls?: TracedCall;
}

const KINDS: readonly string[] = [
	'CALL',
	'DELEGATECALL',
	'CALLCODE',
	'CREATE',
	'CREATE2',
	'STATICCALL',
];

/** Opcodes by the names nodes give them. */
const OPCODES: ReadonlyMap<string, number> = /* @__PURE__ */ (() => {
	const all = new Map<string, number>();
	const from = (first: number, names: string) =>
		names.split(' ').forEach((name, i) => name && all.set(name, first + i));
	from(0x00, 'STOP ADD MUL SUB DIV SDIV MOD SMOD ADDMOD MULMOD EXP SIGNEXTEND');
	from(0x10, 'LT GT SLT SGT EQ ISZERO AND OR XOR NOT BYTE SHL SHR SAR CLZ');
	from(0x20, 'KECCAK256');
	all.set('SHA3', 0x20);
	from(
		0x30,
		'ADDRESS BALANCE ORIGIN CALLER CALLVALUE CALLDATALOAD CALLDATASIZE CALLDATACOPY CODESIZE CODECOPY GASPRICE EXTCODESIZE EXTCODECOPY RETURNDATASIZE RETURNDATACOPY EXTCODEHASH',
	);
	from(
		0x40,
		'BLOCKHASH COINBASE TIMESTAMP NUMBER PREVRANDAO GASLIMIT CHAINID SELFBALANCE BASEFEE BLOBHASH BLOBBASEFEE SLOTNUM',
	);
	all.set('DIFFICULTY', 0x44);
	all.set('RANDOM', 0x44);
	from(
		0x50,
		'POP MLOAD MSTORE MSTORE8 SLOAD SSTORE JUMP JUMPI PC MSIZE GAS JUMPDEST TLOAD TSTORE MCOPY PUSH0',
	);
	for (let i = 1; i <= 32; i++) all.set(`PUSH${i}`, 0x5f + i);
	for (let i = 1; i <= 16; i++) {
		all.set(`DUP${i}`, 0x7f + i);
		all.set(`SWAP${i}`, 0x8f + i);
	}
	from(0xa0, 'LOG0 LOG1 LOG2 LOG3 LOG4');
	from(0xe6, 'DUPN SWAPN EXCHANGE');
	from(0xf0, 'CREATE CALL CALLCODE RETURN DELEGATECALL CREATE2');
	all.set('STATICCALL', 0xfa);
	all.set('REVERT', 0xfd);
	all.set('INVALID', 0xfe);
	all.set('SELFDESTRUCT', 0xff);
	all.set('SUICIDE', 0xff);
	return all;
})();

/** evm2's name for how a call stopped, from what nodes write. */
function stopOf(error: string): string {
	const text = error.replace(/^Some\((.*)\)$/, '$1');
	const known: [RegExp, string][] = [
		[/out of gas|OutOfGas|OOG|gas uint64/i, 'OutOfGas'],
		[/opcode.*INVALID|InvalidFE/i, 'InvalidFEOpcode'],
		[
			/invalid opcode|not defined|OpcodeNotFound|NotActivated/i,
			'OpcodeNotFound',
		],
		[/jump/i, 'InvalidJump'],
		[/underflow/i, 'StackUnderflow'],
		[/overflow|stack limit/i, 'StackOverflow'],
		[/write protection|static/i, 'StateChangeDuringStaticCall'],
		[/return ?data|OutOfOffset/i, 'OutOfOffset'],
		[/balance|OutOfFunds/i, 'OutOfFunds'],
		[/depth|TooDeep/i, 'CallTooDeep'],
		[/collision/i, 'CreateCollision'],
	];
	return known.find(([like]) => like.test(text))?.[1] ?? text;
}

/** How a call ends when nothing is wrong. */
const ENDS = new Set(['STOP', 'RETURN', 'SELFDESTRUCT', 'SUICIDE']);
/** Some nodes give a REVERT an error, which is one when its gas ran out. */
const isRevert = ({op, error}: StructLog) =>
	op === 'REVERT' && !(error && stopOf(String(error)) === 'OutOfGas');
/** Why a step ended its call, when the node does not say. */
const reasonOf = ({op, gas, gasCost = 0}: StructLog) =>
	op === 'INVALID' ? 'InvalidFEOpcode' : gasCost > gas ? 'OutOfGas' : 'Unknown';

class Writer {
	#bytes = new Uint8Array(1 << 16);
	#length = 0;
	#room(more: number) {
		if (this.#length + more <= this.#bytes.length) return;
		const bigger = new Uint8Array(
			Math.max(this.#bytes.length * 2, this.#length + more),
		);
		bigger.set(this.#bytes.subarray(0, this.#length));
		this.#bytes = bigger;
	}
	u8(value: number) {
		this.#room(1);
		this.#bytes[this.#length++] = value;
	}
	number(value: number) {
		let rest = value;
		while (rest >= 0x80) {
			this.u8((rest % 128) | 0x80);
			rest = Math.floor(rest / 128);
		}
		this.u8(rest);
	}
	raw(bytes: Uint8Array) {
		this.#room(bytes.length);
		this.#bytes.set(bytes, this.#length);
		this.#length += bytes.length;
	}
	bytes(bytes: Uint8Array) {
		this.number(bytes.length);
		this.raw(bytes);
	}
	address(hex: string) {
		this.raw(toBytes(digits(hex).slice(-40).padStart(40, '0')));
	}
	/** A word without its leading zeros. */
	word(hex: string) {
		let text = digits(hex).replace(/^0+/, '');
		if (text.length > 64) throw new Error(`${hex.slice(0, 80)} is not a word`);
		if (text.length % 2) text = `0${text}`;
		this.u8(text.length / 2);
		this.raw(toBytes(text));
	}
	text(text: string) {
		this.bytes(new TextEncoder().encode(text));
	}
	finish() {
		return this.#bytes.slice(0, this.#length);
	}
}

interface Running {
	/** The step it is at. */
	last?: StructLog;
	stack: readonly string[];
	memory: readonly string[];
	returned: string;
	/** The account it runs as, which a DELEGATECALL keeps. */
	account: string;
	call?: TracedCall;
	isCreation: boolean;
}

const NO_WORDS: readonly string[] = [];
const sized = (word: string | undefined) => {
	const value = Number(
		BigInt(word === undefined ? 0 : `0x${digits(word) || '0'}`),
	);
	return Number.isSafeInteger(value) ? value : 0;
};
/** Bytes of a memory given in words, zero past its end. */
function slice(memory: readonly string[], offset: number, length: number) {
	const out = new Uint8Array(Math.min(length, 1 << 26));
	const first = Math.floor(offset / 32);
	for (let w = first; w < memory.length && w * 32 < offset + length; w++) {
		const bytes = toBytes(memory[w]);
		for (let i = 0; i < bytes.length; i++) {
			const at = w * 32 + i - offset;
			if (at >= 0 && at < out.length) out[at] = bytes[i];
		}
	}
	return out;
}

/** What a call was given, from the memory of its caller. */
function given(log: StructLog, offset: string, length: string) {
	if (sized(length) > 0 && !log.memory?.length)
		throw new Error(
			"what a call was given is not known: the steps have no memory, and the node's list of calls does not match them",
		);
	return slice(log.memory ?? NO_WORDS, sized(offset), sized(length));
}

/** The calls of `callTracer` in the order they started. */
function inOrder(call: TracedCall): TracedCall[] {
	return [
		call,
		...(call.calls ?? [])
			.filter(({type}) => KINDS.includes(type))
			.flatMap(inOrder),
	];
}

/** The calls the steps make, by the number of the step that makes them. */
function callsOf(logs: readonly StructLog[], root: TracedCall | undefined) {
	const byStep = new Map<number, TracedCall>();
	if (!root) return byStep;
	const [, ...listed] = inOrder(root);
	let next = 0;
	for (let i = 0; i < logs.length; i++) {
		const log = logs[i];
		const isStarted = !log.error || (logs[i + 1]?.depth ?? 0) > log.depth;
		if (!KINDS.includes(log.op) || !isStarted) continue;
		const call = listed[next++];
		const to = log.op.startsWith('CREATE')
			? undefined
			: digits(log.stack?.at(-2) ?? '')
					.slice(-40)
					.padStart(40, '0');
		// two lists that do not agree say nothing
		if (
			call?.type !== log.op ||
			(to !== undefined && digits(call.to ?? '') !== to)
		)
			return new Map<number, TracedCall>();
		byStep.set(i, call);
	}
	return next === listed.length ? byStep : new Map<number, TracedCall>();
}

export function recordingOf(transaction: TracedTransaction): Uint8Array {
	const {structLogs: logs, calls} = transaction;
	const out = new Writer();
	const running: Running[] = [];
	const listed = callsOf(logs, calls);

	const enter = (
		kind: string,
		frame: {
			from: string;
			to: string;
			target: string;
			value: string;
			gas: number;
			input: Uint8Array;
		},
		step: number,
		call: TracedCall | undefined,
	) => {
		out.u8(1);
		out.u8(KINDS.indexOf(kind));
		out.number(step);
		out.address(frame.from);
		out.address(frame.to);
		out.address(frame.target);
		out.address(frame.target);
		out.word(frame.value);
		out.number(frame.gas);
		out.bytes(frame.input);
		running.push({
			stack: NO_WORDS,
			memory: NO_WORDS,
			returned: '',
			account: frame.to,
			call,
			isCreation: kind.startsWith('CREATE'),
		});
	};
	const exit = (
		status: 0 | 1 | 2,
		stop: string,
		output: Uint8Array,
		step: number,
	) => {
		running.pop();
		out.u8(2);
		out.u8(status);
		out.number(step);
		out.number(0);
		out.number(0);
		out.text(stop);
		out.bytes(output);
	};

	/** Ends the call that is running. `returned` is what its caller then has. */
	const leave = (
		step: number,
		isSuccess: boolean,
		returned: string | undefined,
	) => {
		const {last, memory, call, isCreation} = running[running.length - 1];
		const halts = last?.op === 'RETURN' || last?.op === 'REVERT';
		const output = () => {
			const size = halts ? sized(last.stack?.at(-2)) : 0;
			const said = call?.output && toBytes(call.output);
			// Besu says that a call that reverted gave nothing, whatever it gave
			const isLeftOut = said?.length === 0 && size > 0;
			if (said && !(isLeftOut && last?.memory?.length)) return said;
			if (halts && last.memory)
				return slice(memory, sized(last.stack?.at(-1)), size);
			// a creation that worked gives its caller no data
			return isCreation && isSuccess
				? new Uint8Array()
				: toBytes(returned ?? '');
		};
		if (isSuccess)
			return exit(0, last?.op === 'RETURN' ? 'Return' : 'Stop', output(), step);
		if (last && isRevert(last)) return exit(1, 'Revert', output(), step);
		const stop = last
			? stopOf(String(last.error ?? call?.error ?? reasonOf(last)))
			: 'Refused';
		exit(2, stop, new Uint8Array(), step);
	};

	const {from, to, created, value, input, returnValue} = transaction;
	const root: TracedCall = {
		...calls,
		type: to === null ? 'CREATE' : 'CALL',
		// the node says it apart from the steps
		...((digits(returnValue ?? '') ||
			(returnValue !== undefined && !calls?.output)) && {
			output: `0x${digits(returnValue ?? '')}` as Hex,
		}),
	};
	const target = to ?? created ?? calls?.to ?? '0x';
	enter(
		root.type,
		{
			from,
			to: target,
			target,
			value,
			gas: logs[0]?.gas ?? 0,
			input: toBytes(input),
		},
		0,
		root,
	);

	for (let i = 0; i < logs.length; i++) {
		const log = logs[i];
		const frame = running[running.length - 1];
		if (log.depth !== running.length)
			throw new Error(
				`step ${i} of the trace is at depth ${log.depth}, where ${running.length} was due`,
			);
		const stack = log.stack ?? NO_WORDS;
		let kept = 0;
		while (
			kept < stack.length &&
			kept < frame.stack.length &&
			stack[kept] === frame.stack[kept]
		)
			kept++;
		const memory = log.memory ?? NO_WORDS;
		let first = 0;
		let end = memory.length;
		if (memory !== frame.memory) {
			const before = frame.memory;
			while (first < memory.length && memory[first] === before[first]) first++;
			while (
				end > first &&
				(end > before.length
					? /^(0x)?0*$/.test(memory[end - 1])
					: memory[end - 1] === before[end - 1])
			)
				end--;
		}
		const isMemoryNew =
			memory.length !== frame.memory.length ||
			(memory !== frame.memory && first < end);
		const returned = digits(log.returnData ?? '');
		const isReturnedNew = returned !== frame.returned;
		out.u8(3);
		out.u8(2 | (isMemoryNew ? 4 : 0) | (isReturnedNew ? 8 : 0));
		out.u8(
			OPCODES.get(log.op) ?? Number(/0x([0-9a-f]+)/i.exec(log.op)?.[0] ?? 0xfe),
		);
		out.number(log.pc);
		out.number(log.gas);
		out.number(kept);
		out.number(stack.length - kept);
		for (let k = kept; k < stack.length; k++) out.word(stack[k]);
		if (isMemoryNew) {
			out.number(memory.length * 32);
			out.number(first * 32);
			out.bytes(slice(memory, first * 32, Math.max(0, end - first) * 32));
		}
		if (isReturnedNew) out.bytes(toBytes(returned));
		Object.assign(frame, {last: log, stack, memory, returned});

		const next = logs[i + 1];
		// a node may name a REVERT an error, or a call that did start: those are none
		const isFault =
			!!log.error &&
			!isRevert(log) &&
			!(KINDS.includes(log.op) && next && next.depth > log.depth);
		if (isFault) {
			out.u8(5);
			out.text(stopOf(String(log.error)));
		} else {
			if (
				(log.op === 'SLOAD' && next?.depth === log.depth) ||
				(log.op === 'SSTORE' && stack.length >= 2)
			) {
				out.u8(6);
				out.address(frame.account);
				out.word(stack.at(-1) ?? '0x0');
				out.word(
					(log.op === 'SLOAD' ? next.stack?.at(-1) : stack.at(-2)) ?? '0x0',
				);
			}
			out.u8(4);
			out.number(log.gasCost ?? 0);
		}

		if (KINDS.includes(log.op) && !isFault) {
			const call = listed.get(i);
			const top = (n: number) => stack.at(-1 - n) ?? '0x0';
			const steps = i + 1;
			if (log.op.startsWith('CREATE')) {
				// its caller gets the address, or zero
				let after: StructLog | undefined = next;
				for (let k = steps; after && after.depth > log.depth; k++)
					after = logs[k + 1];
				const address = after?.stack?.at(-1);
				const made = digits(address ?? '0').replace(/^0+/, '')
					? address!
					: (call?.to ?? '0x');
				enter(
					log.op,
					{
						from: frame.account,
						to: made,
						target: made,
						value: top(0),
						gas: 0,
						input: call?.input
							? toBytes(call.input)
							: given(log, top(1), top(2)),
					},
					steps,
					call,
				);
			} else {
				const hasValue = log.op === 'CALL' || log.op === 'CALLCODE';
				const at = hasValue ? 3 : 2;
				const isDelegated = log.op === 'DELEGATECALL' || log.op === 'CALLCODE';
				enter(
					log.op,
					{
						from: frame.account,
						to: isDelegated ? frame.account : top(1),
						target: top(1),
						value: hasValue ? top(2) : '0x0',
						gas: 0,
						input: call?.input
							? toBytes(call.input)
							: given(log, top(at), top(at + 1)),
					},
					steps,
					call,
				);
			}
		}

		// what ends before the next step
		const depth = next?.depth ?? 0;
		while (running.length > depth) {
			if (running.length === 1) {
				leave(i + 1, !transaction.failed, returnValue);
				break;
			}
			if (depth === running.length - 1) {
				const isSuccess =
					digits(next.stack?.at(-1) ?? '0').replace(/^0+/, '') !== '';
				leave(i + 1, isSuccess, next.returnData ?? undefined);
			} else {
				// its caller ends with it, without a step of its own in between
				const {last} = running[running.length - 1];
				leave(i + 1, !!last && !last.error && ENDS.has(last.op), undefined);
			}
		}
	}
	if (logs.length === 0) leave(0, !transaction.failed, returnValue);
	return out.finish();
}
