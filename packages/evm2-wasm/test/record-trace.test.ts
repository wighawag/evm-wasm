import {
	KECCAK_EMPTY,
	MemoryStore,
	readTrace,
	Spec,
	type RecordedTrace,
	type TraceOptions,
	type TraceStep,
} from 'evm-wasm-loader';
import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

import {createEvmSync} from '../../evm-wasm-loader/src/index.js';
import {encodeTraceRequest} from '../../evm-wasm-loader/src/trace.js';
import {tohex, unhex} from '../../revm-wasm/test/fixture-runner.js';
import {createEvm2Sync} from '../src/index.js';

// The trace recorder (ADR 0010). webevm's tests compare what it says with geth.

const artifact = (path: string) =>
	new Uint8Array(readFileSync(new URL(path, import.meta.url)));
const EVM2 = artifact('../wasm/evm2.wasm');

const addr = (hex: string) => unhex(hex.padStart(40, '0'));
const CALLER = addr('ca11e2');
const MAIN = addr('4000');
const CHILD = addr('4001');
const LOOP = addr('4002');

/** Every way to write to memory or to move the stack about, and a slot written and read. */
const CHILD_CODE =
	'602a600055' + // SSTORE(0, 42)
	'60005450' + // SLOAD(0) POP
	'3660006000' + // CALLDATASIZE 0 0
	'37' + // CALLDATACOPY(0, 0, size)
	'60aa60216000a1' + // LOG1(0, 0x21, 0xaa)
	'6020600060005e' + // MCOPY(0, 0, 32)
	'60406000f3'; // RETURN(0, 64)
const MAIN_CODE =
	'6001600260036004' +
	'80' + // DUP1
	'82' + // DUP3
	'91' + // SWAP2
	'93' + // SWAP4
	'50505050' +
	'63deadbeef600452' + // MSTORE(4, ..)
	'60ff603f53' + // MSTORE8(63, 0xff)
	'600a6000606039' + // CODECOPY(0x60, 0, 10)
	// CALL(CHILD, in 0..36, out 0x20..0x50)
	`6030602060246000600073${tohex(CHILD)}61fffff1` +
	'3d60006101003e' + // RETURNDATACOPY(0x100, 0, size)
	`600a600060a073${tohex(CHILD)}3c` + // EXTCODECOPY(CHILD, 0xa0, 0, 10)
	`600060006004600073${tohex(CHILD)}61fffff4` + // DELEGATECALL(CHILD, in 0..4)
	'6103005150' + // MLOAD(0x300) POP: the memory grows, and nothing is written
	'60016000f3'; // RETURN(0, 1)
const LOOP_CODE = '5b600056'; // JUMPDEST PUSH1 0 JUMP, until the gas is gone

function world() {
	const state = new MemoryStore({});
	const put = (a: Uint8Array, code?: string) => {
		const codeHash = code ? unhex(tohex(a).padStart(64, '1')) : KECCAK_EMPTY;
		if (code) state.setCode(codeHash, unhex(code));
		state.setAccount(a, {balance: 10n ** 20n, nonce: 0n, codeHash});
	};
	put(CALLER);
	put(MAIN, MAIN_CODE);
	put(CHILD, CHILD_CODE);
	put(LOOP, LOOP_CODE);
	return createEvm2Sync({wasm: EVM2, state, spec: Spec.OSAKA});
}
const base = {from: CALLER, to: MAIN, gasLimit: 1_000_000n};

const record = (recordTrace: TraceOptions, options = {}): RecordedTrace =>
	world().call({...base, ...options, recordTrace}).recordedTrace!;

interface Seen {
	step: TraceStep;
	depth: number;
	stack: string[];
	memory: string;
	returnData: string;
	cost?: number;
	fault?: string;
	storage?: [string, string, string];
}

/** The steps, each with its whole stack and memory, rebuilt as a reader has to. */
function stepsOf(trace: RecordedTrace): Seen[] {
	const seen: Seen[] = [];
	const frames: {last?: Seen}[] = [];
	const last = () => frames.at(-1)!.last!;
	readTrace(trace, {
		enter: () => void frames.push({}),
		exit: () => void frames.pop(),
		step(step) {
			const frame = frames.at(-1)!;
			const before = frame.last;
			const memory = new Uint8Array(
				step.memory?.length ?? (before ? before.memory.length / 2 : 0),
			);
			if (before) memory.set(unhex(before.memory));
			if (step.memory) memory.set(step.memory.data, step.memory.offset);
			frame.last = {
				step,
				depth: frames.length,
				stack: step.stack
					? [
							...(before?.stack.slice(0, step.stack.kept) ?? []),
							...step.stack.items,
						]
					: [],
				memory: tohex(memory),
				returnData: step.returnData
					? tohex(step.returnData)
					: (before?.returnData ?? ''),
			};
			seen.push(frame.last);
		},
		cost: (gas) => void (last().cost = gas),
		fault: (stop) => void (last().fault = stop),
		storage(address, slot, value) {
			if (frames.at(-1)?.last?.cost === undefined && frames.at(-1)?.last)
				last().storage = [tohex(address), slot, value];
		},
	});
	return seen;
}

const everything = {
	steps: {},
	stack: true,
	memory: true,
	returnData: true,
	storage: true,
};

describe('recordTrace: the steps', () => {
	const all = stepsOf(record(everything));

	it('a window of one step has it whole, and the same as the steps before it built', () => {
		expect(all.length).toBeGreaterThan(80);
		expect(all.some((s) => s.depth === 2)).toBe(true);
		for (const [from, expected] of all.entries()) {
			const [alone, ...more] = stepsOf(
				record({...everything, steps: {from, count: 1}}),
			);
			expect(more).toEqual([]);
			expect(alone.step.pc).toBe(expected.step.pc);
			expect(alone).toEqual({
				...expected,
				step: {
					...expected.step,
					stack: {kept: 0, items: expected.stack},
					memory: alone.step.memory,
					returnData: alone.step.returnData,
				},
			});
		}
	});

	it('the gas adds up, but for what a call hands over', () => {
		for (const [i, {step, cost, depth}] of all.entries()) {
			const next = all[i + 1];
			if (next?.depth === depth) expect(step.gas - cost!).toBe(next.step.gas);
		}
	});

	it('a slot belongs to the SSTORE and the SLOAD that touched it', () => {
		const slots = all.filter((s) => s.storage);
		expect(slots.map((s) => [s.step.opcode, ...s.storage!.slice(1)])).toEqual([
			[0x55, '0x0', '0x2a'],
			[0x54, '0x0', '0x2a'],
			[0x55, '0x0', '0x2a'],
			[0x54, '0x0', '0x2a'],
		]);
		// the second time as a DELEGATECALL, in the storage of the caller
		expect(slots.map((s) => s.storage![0])).toEqual(
			[CHILD, CHILD, MAIN, MAIN].map(tohex),
		);
	});

	it('the slots touched before the window are told, for one that shows them all', () => {
		const slots: string[] = [];
		const from = all.length - 1;
		readTrace(record({...everything, steps: {from}}), {
			storage: (address, slot, value) =>
				void slots.push(`${tohex(address)} ${slot} ${value}`),
		});
		expect(slots).toHaveLength(4);
	});

	it('a step that halts has a fault and no cost', () => {
		const steps = stepsOf(record(everything, {to: LOOP, gasLimit: 21_100n}));
		expect(steps.at(-1)).toMatchObject({fault: 'OutOfGas'});
		expect(steps.at(-1)).not.toHaveProperty('cost');
		expect(steps.slice(0, -1).every((s) => s.fault === undefined)).toBe(true);
	});
});

describe('recordTrace: the rest', () => {
	it('jumps, with the numbers of their steps', () => {
		const jumps: number[][] = [];
		const trace = record({jumps: true}, {to: LOOP, gasLimit: 21_100n});
		readTrace(trace, {jump: (...jump) => void jumps.push(jump)});
		expect(jumps.slice(0, 3)).toEqual([
			[2, 3],
			[5, 3],
			[8, 3],
		]);
		expect(trace.steps).toBe(
			stepsOf(record({steps: {}}, {to: LOOP, gasLimit: 21_100n})).length,
		);
	});

	it('calls and creates, with their data only when it is asked for', () => {
		const calls = (options: TraceOptions) => {
			const list: unknown[] = [];
			readTrace(record(options), {
				enter: (f) => void list.push([f.kind, f.step, f.input.length]),
				exit: (f) => void list.push([f.status, f.stop, f.output.length]),
			});
			return list;
		};
		expect(calls({data: true})).toEqual([
			['CALL', 0, 0],
			['CALL', 0, 36],
			['success', 'Return', 64],
			['DELEGATECALL', 0, 4],
			['success', 'Return', 64],
			['success', 'Return', 1],
		]);
		const [, inner] = calls({jumps: true}) as [unknown, unknown[]];
		expect(inner[0]).toBe('CALL');
		expect(inner[1]).toBeGreaterThan(20);
		expect(inner[2]).toBe(0);
		const last: unknown[] = [];
		for (const options of [{jumps: true}, {}])
			readTrace(record(options), {exit: (f) => void last.push(f.lastPc)});
		const end = (code: string) => code.length / 2 - 1; // both end with RETURN
		const pcs = [CHILD_CODE, CHILD_CODE, MAIN_CODE].map(end);
		expect(last).toEqual([...pcs, undefined, undefined, undefined]);
	});

	it('logs, in the frame that emitted them', () => {
		const list: string[] = [];
		readTrace(record({logs: true}), {
			enter: () => void list.push('enter'),
			exit: () => void list.push('exit'),
			log: (address, topics, data) =>
				void list.push(
					`${tohex(address).slice(-4)} ${topics.length} ${data.length}`,
				),
		});
		expect(list).toEqual([
			'enter',
			'enter',
			'4001 1 33',
			'exit',
			'enter',
			'4000 1 33',
			'exit',
			'exit',
		]);
	});

	it('nothing of the calls inside, when only the first one is asked for', () => {
		const list: unknown[] = [];
		readTrace(record({topOnly: true, data: true, logs: true}), {
			enter: (f) => void list.push(tohex(f.to).slice(-4)),
			exit: (f) => void list.push([f.stop, f.output.length]),
			log: (address) => void list.push(tohex(address).slice(-4)),
		});
		expect(list).toEqual(['4000', ['Return', 1]]);
		expect(() => record({topOnly: true, jumps: true})).toThrow(/topOnly/);
	});

	it('changes nothing it records', () => {
		const {recordedTrace, ...with_} = world().call({
			...base,
			recordTrace: {...everything, jumps: true, data: true, logs: true},
		});
		expect(recordedTrace!.truncated).toBe(false);
		expect(with_).toEqual(world().call(base));
	});

	it('holds no more than it may, and the transaction still ends', () => {
		const {recordedTrace, ...with_} = world().call({
			...base,
			to: LOOP,
			recordTrace: {...everything, maxBytes: 10_000},
		});
		expect(recordedTrace).toMatchObject({truncated: true});
		expect(recordedTrace!.events).toHaveLength(0);
		expect(recordedTrace!.steps).toBeGreaterThan(200_000);
		expect(with_).toEqual(world().call({...base, to: LOOP}));
	});

	it('goes with the other recordings, and with a transaction refused before it runs', () => {
		const evm = world();
		const both = evm.call({
			...base,
			recordCallsTo: CHILD,
			recordFrames: true,
			recordTrace: {steps: {}},
		});
		expect(both.recordedCalls).toHaveLength(2);
		expect(both.recordedFrames).toHaveLength(3);
		expect(both.recordedTrace!.steps).toBeGreaterThan(80);
		const refused = evm.call({...base, gasLimit: 1n, recordTrace: {steps: {}}});
		expect(refused.status).toBe('validation-error');
		expect(refused.recordedTrace).toMatchObject({steps: 0, truncated: false});
	});

	it('a large return buffer costs no more at each step', () => {
		// identity(1 MiB), then a loop of 100,000 steps or so
		const code = '6000600062100000600060045afa505b600f56';
		const state = new MemoryStore({});
		const codeHash = unhex('22'.repeat(32));
		state.setCode(codeHash, unhex(code));
		state.setAccount(MAIN, {balance: 0n, nonce: 0n, codeHash});
		const evm = createEvm2Sync({wasm: EVM2, state, spec: Spec.OSAKA});
		const {recordedTrace} = evm.call({
			...base,
			gasLimit: 2_700_000n,
			recordTrace: {steps: {}, returnData: true},
		});
		const sizes: number[] = [];
		readTrace(recordedTrace!, {
			step: ({returnData}) => {
				if (returnData) sizes.push(returnData.length);
			},
		});
		expect(sizes).toEqual([1 << 20]);
		expect(recordedTrace!.steps).toBeGreaterThan(50_000);
	}, 3000);

	it('never asks the wasm for more than it can hold', () => {
		const asked = (maxBytes?: number) =>
			new DataView(encodeTraceRequest({maxBytes}).buffer).getUint32(4, true);
		expect([asked(), asked(1000), asked(2 ** 32)]).toEqual([
			32 << 20,
			1000,
			512 << 20,
		]);
	});

	it('counts no step for another recorder', () => {
		const {recordedTrace} = world().call({
			...base,
			recordFrames: true,
			recordTrace: {logs: true},
		});
		expect(recordedTrace!.steps).toBe(0);
		readTrace(recordedTrace!, {
			exit: (f) => expect(f).not.toHaveProperty('lastPc'),
		});
	});

	it('is refused by an artifact without it, and for a window that is none', () => {
		const revm = createEvmSync({
			wasm: artifact('../../revm-wasm/wasm/revm.wasm'),
		});
		expect(() => revm.call({...base, recordTrace: {}})).toThrow(
			/does not record traces.*evm2-wasm 0\.3\.0/s,
		);
		expect(() => record({steps: {from: -1}})).toThrow(/whole number/);
	});
});
