/** Runs contracts on evm2-wasm, and opens what ran. */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {
	createEvm2Sync,
	MemoryStore,
	readTrace,
	type Evm,
	type SpecName,
} from 'evm2-wasm';
import {digits, toBytes, toHex, type Hex} from '../src/hex.js';
import {openSession, type Recorded, type Session} from '../src/session.js';
import type {FindSources} from '../src/session.js';

const read = (path: string) =>
	readFileSync(fileURLToPath(new URL(path, import.meta.url)));
const compiled = (path: string) =>
	new WebAssembly.Module(new Uint8Array(read(path)));
export const wasm = compiled('../wasm/solidity_debug.wasm');
const evm2 = compiled('../../evm2-wasm/wasm/evm2.wasm');

export const SENDER: Hex = `0x${'5e'.repeat(20)}`;

export interface Log {
	/** The step that emitted it. */
	step: number;
	topics: Hex[];
	data: Hex;
}

export interface Ran {
	status: string;
	/** The contract it created. */
	created: Hex;
	output: Hex;
	recorded: Recorded;
	/** Those of calls that failed too. */
	logs: Log[];
}

export class Chain {
	readonly store = new MemoryStore();
	readonly evm: Evm;
	#nonce = 0n;

	constructor(spec: SpecName = 'OSAKA') {
		this.store.setAccount(toBytes(SENDER), {
			balance: 10n ** 24n,
			nonce: 0n,
			codeHash: toBytes(
				'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470',
			),
		});
		this.evm = createEvm2Sync({wasm: evm2, state: this.store, spec});
	}

	/** Gives an account code, whatever its size. */
	place(address: Hex, code: Hex) {
		// any name will do for its hash
		const codeHash = toBytes(digits(address).padStart(64, '1'));
		this.store.setCode(codeHash, toBytes(code));
		this.store.setAccount(toBytes(address), {balance: 0n, nonce: 1n, codeHash});
	}

	/** `null` creates a contract. */
	run(to: Hex | null, data: Hex, value = 0n, gasLimit = 16_000_000n): Ran {
		const before = this.#state();
		const options = {
			from: toBytes(SENDER),
			data: toBytes(data),
			value,
			gasLimit,
			nonce: this.#nonce++,
			recordTrace: {
				steps: {},
				stack: true,
				memory: true,
				storage: true,
				returnData: true,
				data: true,
				logs: true,
				maxBytes: 256 << 20,
			},
		};
		const outcome = to
			? this.evm.transact({...options, to: toBytes(to)})
			: this.evm.create({...options, commit: true});
		const {recordedTrace} = outcome;
		if (!recordedTrace || recordedTrace.truncated || outcome.error)
			throw new Error(`it did not run: ${outcome.error ?? 'no recording'}`);
		const after = this.#state();
		let created: Hex | undefined;
		let step = -1;
		const logs: Log[] = [];
		readTrace(recordedTrace, {
			enter: (frame) => void (created ??= toHex(frame.to)),
			step: () => void step++,
			log: (_, topics, bytes) =>
				void logs.push({step, topics: topics.map(toHex), data: toHex(bytes)}),
		});
		return {
			status: outcome.status,
			created: created!,
			output: toHex(outcome.returnData),
			logs,
			recorded: {
				recording: recordedTrace.events,
				codeOf: async (address) => after.code(address),
				storageBefore: async (address, slot) => before.word(address, slot),
			},
		};
	}

	/** The state as it is now, to be read later. */
	#state() {
		const copy = new MemoryStore();
		for (const [k, v] of this.store.accounts) copy.accounts.set(k, v);
		for (const [k, v] of this.store.code) copy.code.set(k, v);
		for (const [k, v] of this.store.storage) copy.storage.set(k, new Map(v));
		return {
			code(address: Hex): Hex {
				const account = copy.getAccount(toBytes(address));
				return toHex(
					(account && copy.getCode(account.codeHash)) ?? new Uint8Array(),
				);
			},
			word(address: Hex, slot: Hex): Hex {
				const key = toBytes(digits(slot).padStart(64, '0'));
				return toHex(
					copy.getStorage(toBytes(address), key) ?? new Uint8Array(32),
				);
			},
		};
	}
}

export const open = (
	{recorded}: Ran,
	sources?: FindSources,
): Promise<Session> => openSession(recorded, {wasm, sources});
