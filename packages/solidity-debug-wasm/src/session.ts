import {digits, type Hex} from './hex.js';
import {findContract, looksLike, trustOf} from './match.js';
import {stoppable} from './node.js';
import {compile, Instance, type WasmSource} from './module.js';
import {checkSources, type SoliditySources} from './sources.js';

/** A transaction that ran, or a call, from any source: see `fromNode`. */
export interface Recorded {
	/** The recording of evm2-wasm, or `recordingOf` the steps of a node. */
	recording: Uint8Array;
	/** The code an account had when it ran. `0x` when that is not known. */
	codeOf(address: Hex): Promise<Hex>;
	/**
	 * A word of storage as it was before the transaction, or `undefined` when that
	 * cannot be known for sure. `isWritten` when the transaction wrote it.
	 */
	storageBefore(
		address: Hex,
		slot: Hex,
		isWritten: boolean,
	): Promise<Hex | undefined>;
	/** What this source could not give, for a person to read. */
	notes?: readonly string[];
}

/** Code that ran, for which sources are looked for. */
export interface CodeThatRan {
	address?: Hex;
	/** For a creation, with what the constructor was given after it. */
	code: Hex;
	isCreation: boolean;
}

/** The sources of a project, or a function that finds those of the code that ran. */
export type FindSources =
	| SoliditySources
	| ((
			codes: readonly CodeThatRan[],
	  ) => SoliditySources | undefined | Promise<SoliditySources | undefined>);

export interface OpenOptions {
	/** `solidity-debug-wasm/solidity_debug.wasm`, in any form that can be loaded. */
	wasm: WasmSource;
	sources?: FindSources;
	/** Stops it. What it took is given back. */
	signal?: AbortSignal;
}

/** A place in a source file. Lines and columns start at 1. */
export interface Place {
	file: string;
	line: number;
	column: number;
	/** Which of the programs that ran it is in. */
	program: number;
}

/** Every text in it is from a contract or its compiler: not to be trusted as HTML. */
export type Variable = {name: string; type: string} & (
	| {
			value: string;
	  }
	| {
			/** An array, to be read by index: `read(step, 'list[3]')`. */ length: number;
	  }
	| {/** To be read by key: `read(step, 'balances[0x..]')`. */ isMapping: true}
	| {/** Why there is no value. */ unknown: string}
);

export interface Running {
	/** The step this function is at. */
	step: number;
	/** Whether another contract, or an account, called it. */
	isCall: boolean;
	address: Hex | null;
	/** `null` when its source is not known. */
	contract: string | null;
	function: string | null;
	place?: Place;
}

export interface View {
	step: number;
	op: string;
	pc: number;
	gas: number;
	place?: Place;
	/** The functions that are running, the innermost first. `at(its step)` has its variables. */
	path: Running[];
	/** Why this code has no source. Then nothing below is there. */
	noSource?: string;
	/** Why the line may be off. */
	approximate?: string;
	/** Parameters and locals of the function that runs. */
	variables?: Variable[];
	/** Why there are none. */
	noVariables?: string;
	/**
	 * State variables of the contract that runs, those of the contracts it is made of
	 * first. Two may have one name, when both are private.
	 */
	state?: Variable[];
	noState?: string;
}

export interface Failure {
	/** The step it failed at, in the innermost call that ended the transaction. */
	step: number;
	/** The contract that failed. `null` for one that was not created, when the node does not say. */
	address: Hex | null;
	/** What it reverted with, by name: `NotEnough(5, 0)`. */
	error?: string;
	/** Why it failed, when it does not say. */
	reason?: string;
	/** What it reverted with. */
	data: Hex;
}

/**
 * Where to go from a step: the next line in this function or its caller, the next line
 * anywhere, the end of this function; and the same three backwards.
 */
export type Way = 'next' | 'into' | 'out' | 'back' | 'backInto' | 'backOut';

interface Wanted {
	address: Hex;
	slot: Hex;
	isWritten: boolean;
}
interface CallMade {
	type: string;
	to: Hex | null;
	steps: number;
	codeAddress?: Hex;
	initCode?: Hex;
	deployed?: Hex;
}

export class Session {
	readonly #instance: Instance;
	readonly #recorded: Recorded;
	readonly #texts: ReadonlyMap<string, string>[];
	/** How many steps ran. */
	readonly steps: number;
	/** `undefined` when it did not fail. */
	readonly failure: Failure | undefined;
	/** What cannot be shown of this transaction, for a person to read. */
	readonly notes: readonly string[];

	/** @internal Use {@link openSession}. */
	constructor(
		instance: Instance,
		recorded: Recorded,
		summary: {steps: number; failure: Failure | null},
		texts: ReadonlyMap<string, string>[],
	) {
		this.#texts = texts;
		this.#instance = instance;
		this.#recorded = recorded;
		this.steps = summary.steps;
		this.failure = summary.failure ?? undefined;
		this.notes = recorded.notes ?? [];
	}

	/** What there is to see at a step. */
	at(step: number): Promise<View> {
		return this.#ask({at: step}) as Promise<View>;
	}

	/** The step a way leads to, or `undefined` at the end of the road. */
	move(from: number, how: Way): number | undefined {
		const {answer} = this.#once({move: {from, how}});
		return (answer as number | null) ?? undefined;
	}

	/** The value at a path, such as `pieces[5].owner`. Throws why it has none. */
	read(step: number, path: string): Promise<Variable> {
		return this.#ask({read: {at: step, path}}) as Promise<Variable>;
	}

	/** The whole source a place is in, when the build has it. */
	textOf({program, file}: Place): string | undefined {
		return this.#texts[program]?.get(file);
	}

	/** Bytes of memory the session takes. */
	get size(): number {
		return this.#instance.size;
	}

	/** Gives its memory back. Nothing can be asked after it. */
	close(): void {
		this.#instance.drop();
	}

	#once(question: unknown) {
		const input = new TextEncoder().encode(JSON.stringify(question));
		return this.#instance.call('ask', input) as {
			answer: unknown;
			wanted: Wanted[];
		};
	}

	/** Asks again until no word of storage is missing: a word may lead to others. */
	async #ask(question: unknown): Promise<unknown> {
		for (let round = 0; ; round++) {
			const result = this.#once(question);
			if (result.wanted.length === 0) return result.answer;
			const words = await Promise.all(
				result.wanted.map(async ({address, slot, isWritten}) => [
					address,
					slot,
					// a string can claim to be of any length
					(round < MOST_ROUNDS &&
						(await this.#recorded
							.storageBefore(address, slot, isWritten)
							.catch(() => undefined))) ||
						null,
				]),
			);
			this.#once({give: words});
		}
	}
}

/** Each asks for the next word of a value: enough for one of 32 kB. */
const MOST_ROUNDS = 1024;
const DELEGATION = 'ef0100';

/** Reads a recorded transaction, and finds the source of what it ran. */
export async function openSession(
	recorded: Recorded,
	options: OpenOptions,
): Promise<Session> {
	const {signal} = options;
	const within = <T>(promise: Promise<T>) =>
		signal ? stoppable(promise, signal) : promise;
	const instance = await Instance.create(await within(compile(options.wasm)));
	try {
		signal?.throwIfAborted();
		const {calls} = instance.call('load', recorded.recording) as {
			calls: CallMade[];
		};
		const made = new Map<string, Hex>();
		for (const {to, deployed} of calls)
			if (to && deployed) made.set(to.toLowerCase(), deployed);
		const codes = new Map<string, Promise<Hex>>();
		const codeAt = (address: Hex): Promise<Hex> => {
			const key = address.toLowerCase();
			let code = codes.get(key);
			if (!code) {
				code = (async () => {
					const found = await recorded.codeOf(address);
					if (digits(found) === '') return made.get(key) ?? '0x';
					// an account that lets another's code run as its own (EIP-7702)
					return digits(found).startsWith(DELEGATION) &&
						digits(found).length === 46
						? recorded.codeOf(`0x${digits(found).slice(6)}`)
						: found;
				})();
				codes.set(key, code);
			}
			return code;
		};
		const ran: (CodeThatRan | undefined)[] = await within(
			Promise.all(
				calls.map(async ({to, steps, codeAddress, initCode}) => {
					if (steps === 0) return undefined;
					if (initCode !== undefined)
						return {address: to ?? undefined, code: initCode, isCreation: true};
					return {
						address: codeAddress!,
						code: await codeAt(codeAddress!),
						isCreation: false,
					};
				}),
			),
		);
		const {sources: find} = options;
		const once = new Map<string, CodeThatRan>();
		for (const one of ran) if (one) once.set(one.code + one.isCreation, one);
		const sources =
			typeof find === 'function'
				? await within(
						Promise.resolve(
							find([...once.values()].filter(({code}) => code !== '0x')),
						),
					)
				: find;
		const described = describe(ran, sources && checkSources(sources));
		const opening = JSON.stringify(described);
		const summary = instance.call('open', new TextEncoder().encode(opening));
		return new Session(
			instance,
			recorded,
			summary as {steps: number; failure: Failure | null},
			described.programs.map(
				(program) =>
					new Map(
						program.sources.flatMap(([, path, text]) =>
							text === null ? [] : [[path, text] as const],
						),
					),
			),
		);
	} catch (error) {
		instance.drop();
		throw error;
	}
}

/** The programs that ran, each once, and which one each call ran. */
function describe(
	ran: readonly (CodeThatRan | undefined)[],
	sources: SoliditySources | undefined,
) {
	const programs: {
		sources: [id: number, path: string, text: string | null][];
		[other: string]: unknown;
	}[] = [];
	const known = new Map<string, number | string>();
	const calls = ran.map((one) => {
		if (!one) return 'it ran nothing';
		const key = one.code + one.isCreation;
		let found = known.get(key);
		if (found === undefined) known.set(key, (found = find(one)));
		return found;
	});
	function find({code, isCreation}: CodeThatRan): number | string {
		if (digits(code) === '') return 'its code is not known';
		if (!sources) return 'no sources were given';
		const match = findContract(sources, digits(code), isCreation);
		if (match === 'none') {
			const older = looksLike(sources, digits(code), isCreation);
			return older
				? `its code is not among the sources. It may be another version of ${older}, from before an edit or after it`
				: 'its source is not among those given';
		}
		if (match === 'several') return 'several contracts have this code';
		const {contract, compilation} = match;
		const {noVariables, approximate} = trustOf(compilation);
		return (
			programs.push({
				name: contract.name,
				isCreation,
				code: match.code.object,
				sourceMap: match.code.sourceMap,
				sources: Object.entries(compilation.files).map(([id, [path, text]]) => [
					Number(id),
					path,
					text === undefined ? null : sources.texts[text],
				]),
				noVariables,
				approximate,
				storage: contract.storage,
				errors: contract.errors,
				otherErrors: compilation.contracts.flatMap(({errors}) => errors ?? []),
				functions: contract.functions,
				catchesAll: contract.catchesAll,
			}) - 1
		);
	}
	return {programs, calls};
}
