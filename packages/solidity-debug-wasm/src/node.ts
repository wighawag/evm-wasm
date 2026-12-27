/**
 * A transaction as a node ran it: webevm in the page, a development node, or a node of
 * a live network that serves traces. Any `request` of EIP-1193 will do.
 */
import {digits, toBytes, type Hex} from './hex.js';
import {recordingOf, type StructLog, type TracedCall} from './recording.js';
import type {Recorded} from './session.js';

/**
 * `signal` is there for a `request` that can stop a download with it. EIP-1193 has no such
 * thing, so one that takes no notice of it will do.
 */
export type Request = (
	args: {method: string; params?: unknown[]},
	options?: {signal?: AbortSignal},
) => Promise<unknown>;

export interface NodeOptions {
	/**
	 * How many steps are asked for with their memory. The standard format repeats the
	 * whole memory at each step, a few kilobytes of it, so a longer transaction is
	 * asked for without, and what it keeps in memory is not shown. Not for webevm,
	 * whose own recording is small.
	 */
	stepsWithMemory?: number;
	/** Past this many steps it is refused. */
	mostSteps?: number;
	/**
	 * Stops it: nothing more is asked, and what is under way is not waited for. Until the
	 * trace is there: what a session asks later, to show storage, is not stopped by it.
	 */
	signal?: AbortSignal;
	/** The chain the transaction is on. A node of another one is refused. */
	chainId?: number;
}

/** Why a node could not show a transaction. */
export type TraceProblem =
	/** It has no trace methods, or they are off. */
	| 'no-traces'
	/** It answers, but keeps no steps. */
	| 'no-steps'
	/** More steps than can be held. */
	| 'too-large'
	/** It does not know this transaction, or it is not mined. */
	| 'not-found'
	/** It is a node of another chain. */
	| 'other-chain'
	| 'failed';

export class TraceError extends Error {
	override readonly name = 'TraceError';
	constructor(
		readonly problem: TraceProblem,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
	}
}

/** webevm's tracer that gives evm2-wasm's recording as it is. */
export const RECORDING_TRACER = 'webevmRecordingTracer';
/** evm2-wasm's `outcomeFormatVersion` whose recordings are read. */
const RECORDING_FORMAT = 7;

// Measured on a game's steps, in Chromium: 40,000 with their memory are 229 MB of text and
// take 557 MB of heap, 200,000 without are 192 MB and take 367. It is the memory of a
// phone that sets these, not the time: 4 seconds, with the processor slowed 4 times.
const WITH_MEMORY = 25_000;
const MOST_STEPS = 200_000;
/** A step costs at least a few units of gas, on average more: fewer than this is safe. */
const GAS_FOR_MEMORY = 500_000;

interface Transaction {
	from: Hex;
	to: Hex | null;
	value: Hex;
	input: Hex;
	blockNumber: Hex | null;
	transactionIndex?: Hex | null;
}
interface Steps {
	structLogs?: StructLog[];
	failed: boolean;
	returnValue?: string;
}

const messageOf = (error: unknown) =>
	String((error as {message?: unknown})?.message ?? error);

/** What a signal gives when it is aborted without a reason of its own. */
const isStop = (error: unknown) =>
	(error as {name?: unknown} | null)?.name === 'AbortError';

function problemOf(error: unknown): TraceError {
	if (error instanceof TraceError || isStop(error)) return error as TraceError;
	const message = messageOf(error);
	const {code} = (error ?? {}) as {code?: unknown};
	if (
		code === -32601 ||
		/method.*(not (found|supported|available|allowed)|does not exist)|unsupported method|not whitelisted|debugTrace/i.test(
			message,
		)
	)
		return new TraceError(
			'no-traces',
			`this node does not trace transactions: ${message}`,
			{cause: error},
		);
	if (/too large|too big|response size/i.test(message))
		return new TraceError(
			'too-large',
			`this transaction is too long to be shown: ${message}`,
			{cause: error},
		);
	return new TraceError(
		'failed',
		`the node could not trace this transaction: ${message}`,
		{cause: error},
	);
}

type Ask = <T>(method: string, ...params: unknown[]) => Promise<T>;

/** Asks, for as long as nobody stops it. */
function asking(request: Request, {signal}: NodeOptions): Ask {
	return <T>(method: string, ...params: unknown[]) => {
		signal?.throwIfAborted();
		const answer = request({method, params}, {signal}) as Promise<T>;
		return signal ? stoppable(answer, signal) : answer;
	};
}

/** Settles as `promise` does, or as soon as `signal` is aborted. */
export function stoppable<T>(promise: Promise<T>, signal: AbortSignal) {
	return new Promise<T>((resolve, reject) => {
		const stop = () => reject(signal.reason);
		if (signal.aborted) stop();
		signal.addEventListener('abort', stop, {once: true});
		promise
			.then(resolve, reject)
			.finally(() => signal.removeEventListener('abort', stop));
	});
}

async function checkChain(ask: Ask, {chainId}: NodeOptions) {
	if (chainId === undefined) return;
	const said = await ask<unknown>('eth_chainId');
	const found = typeof said === 'string' ? Number(said) : NaN;
	if (Number.isNaN(found))
		throw new TraceError(
			'failed',
			'this node does not say which chain it is of',
		);
	if (found !== chainId)
		throw new TraceError(
			'other-chain',
			`this node is of chain ${found}, and the transaction is on chain ${chainId}`,
		);
}

/** A mined transaction, by its hash. */
export async function fromNode(
	request: Request,
	hash: Hex,
	options: NodeOptions = {},
): Promise<Recorded> {
	const ask = asking(request, options);
	await checkChain(ask, options);
	const transaction = await ask<Transaction | null>(
		'eth_getTransactionByHash',
		hash,
	);
	if (!transaction?.blockNumber)
		throw new TraceError(
			'not-found',
			transaction
				? 'this transaction is not mined yet'
				: 'this node does not know this transaction',
		);
	const block = transaction.blockNumber;
	const number = BigInt(block);
	const before = `0x${(number - 1n).toString(16)}`;
	const {recording, notes} = await record(
		ask,
		(config) => ask('debug_traceTransaction', hash, config),
		transaction,
		async () => {
			const receipt = await ask<{contractAddress?: Hex | null} | null>(
				'eth_getTransactionReceipt',
				hash,
			);
			return receipt?.contractAddress ?? null;
		},
		options,
	);
	const once = remember();
	// what is asked from here on is not of the trace, and the signal was for that
	const later = asking(request, {});
	const storageAt = (address: Hex, slot: Hex, at: string) =>
		later<Hex>('eth_getStorageAt', address, slot, at).catch(() => undefined);
	return {
		recording,
		notes,
		codeOf: (address) => later<Hex>('eth_getCode', address, block),
		async storageBefore(address, slot, isWritten) {
			if (isWritten)
				return written(
					await once('prestate', () =>
						later<Prestate>('debug_traceTransaction', hash, PRESTATE),
					),
					address,
					slot,
				);
			// Not touched by this transaction. What it held is only sure when no other
			// transaction of the block can have changed it.
			const order = Number(transaction.transactionIndex ?? NaN);
			if (order === 0 && number > 0n) return storageAt(address, slot, before);
			const isLast = await once('last', async () => {
				const mined = await later<{transactions: unknown[]} | null>(
					'eth_getBlockByNumber',
					block,
					false,
				);
				return mined?.transactions.length === order + 1;
			});
			return isLast ? storageAt(address, slot, block) : undefined;
		},
	};
}

/** A call as a client sends it to be estimated. */
export interface CallRequest {
	from?: Hex;
	to?: Hex | null;
	data?: Hex;
	input?: Hex;
	value?: Hex;
	gas?: Hex;
	[other: string]: unknown;
}

/**
 * A call that was refused before it was sent, run again on the chain as it is now:
 * `latest`, or `pending` where the node has it.
 */
export async function fromCall(
	request: Request,
	call: CallRequest,
	block: string = 'latest',
	options: NodeOptions = {},
): Promise<Recorded> {
	const ask = asking(request, options);
	await checkChain(ask, options);
	// one block for all that is asked, however long it takes
	let at = block;
	if (block === 'latest') at = await ask<Hex>('eth_blockNumber');
	else if (block !== 'pending' && !block.startsWith('0x')) {
		const found = await ask<{number: Hex} | null>(
			'eth_getBlockByNumber',
			block,
			false,
		);
		if (!found) throw new TraceError('not-found', `there is no ${block} block`);
		at = found.number;
	}
	const trace = <T>(config: unknown) =>
		ask<T>('debug_traceCall', call, at, config);
	const {recording, notes} = await record(
		ask,
		trace,
		{
			from: call.from ?? `0x${'0'.repeat(40)}`,
			to: call.to ?? null,
			value: call.value ?? '0x0',
			input: call.input ?? call.data ?? '0x',
		},
		async () => null,
		options,
	);
	const once = remember();
	const later = asking(request, {});
	return {
		recording,
		notes: [
			...notes,
			'This is the call on the chain as it is now, which may have changed since it was refused.',
		],
		codeOf: (address) => later<Hex>('eth_getCode', address, at),
		async storageBefore(address, slot, isWritten) {
			if (!isWritten) return later<Hex>('eth_getStorageAt', address, slot, at);
			const prestate = await once('prestate', () =>
				later<Prestate>('debug_traceCall', call, at, PRESTATE),
			);
			return written(prestate, address, slot);
		},
	};
}

type Prestate = Record<string, {storage?: Record<string, Hex>} | undefined>;
const PRESTATE = {tracer: 'prestateTracer'};

/** What a slot held, by the tracer that says so. */
function written(prestate: Prestate, address: Hex, slot: Hex): Hex | undefined {
	const account = Object.entries(prestate).find(
		([key]) => key.toLowerCase() === address.toLowerCase(),
	)?.[1];
	const word = BigInt(slot);
	return Object.entries(account?.storage ?? {}).find(
		([key]) => BigInt(key) === word,
	)?.[1];
}

/** Asks each thing once, and again when it failed. */
function remember() {
	const known = new Map<string, Promise<unknown>>();
	return <T>(name: string, ask: () => Promise<T>): Promise<T> => {
		let answer = known.get(name) as Promise<T> | undefined;
		if (!answer) {
			answer = ask();
			known.set(name, answer);
			answer.catch(() => known.delete(name));
		}
		return answer;
	};
}

async function record(
	ask: <T>(method: string, ...params: unknown[]) => Promise<T>,
	trace: <T>(config: unknown) => Promise<T>,
	transaction: Omit<Transaction, 'blockNumber' | 'transactionIndex'>,
	createdBy: () => Promise<Hex | null>,
	options: NodeOptions,
): Promise<{recording: Uint8Array; notes: string[]}> {
	const {stepsWithMemory = WITH_MEMORY, mostSteps = MOST_STEPS} = options;
	// webevm-node says its name. In a page webevm has no name to give, and no other node
	// a page talks to directly does without one.
	const client = await ask<string>('web3_clientVersion').catch(() => '');
	options.signal?.throwIfAborted();
	if (!client || /^webevm/i.test(String(client))) {
		const answer = await trace<{events?: Uint8Array | Hex; format?: number}>({
			tracer: RECORDING_TRACER,
		}).catch((error) => {
			// an older webevm, or not webevm: it may serve the standard format
			options.signal?.throwIfAborted();
			if (!client || /not supported/.test(messageOf(error))) return undefined;
			throw problemOf(error);
		});
		if (answer?.events) {
			const {events, format} = answer;
			if (format !== RECORDING_FORMAT)
				throw new TraceError(
					'failed',
					`this webevm records in format ${format}, and this version of solidity-debug-wasm reads ${RECORDING_FORMAT}`,
				);
			const recording = typeof events === 'string' ? toBytes(events) : events;
			return {recording, notes: []};
		}
	}
	try {
		const calls = await trace<TracedCall & {gasUsed?: Hex}>({
			tracer: 'callTracer',
		}).catch((error) => {
			options.signal?.throwIfAborted();
			if (problemOf(error).problem === 'no-traces') throw error;
			return undefined;
		});
		// Not `limit` or `offset`: nodes read them in different ways, or not at all.
		const steps = (enableMemory: boolean) =>
			trace<Steps>({
				enableMemory,
				enableReturnData: true,
				// the steps say it already
				disableStorage: true,
			});
		const isSmall = calls?.gasUsed && Number(calls.gasUsed) < GAS_FOR_MEMORY;
		let answer = await steps(!!isSmall);
		const count = answer.structLogs?.length ?? 0;
		if (count > mostSteps)
			throw new TraceError(
				'too-large',
				`this transaction has ${count} steps, more than can be shown here (${mostSteps})`,
			);
		const notes: string[] = [];
		if (!isSmall && count > 0) {
			if (count <= stepsWithMemory) answer = await steps(true);
			else
				notes.push(
					`This transaction has ${count} steps, so its memory was left out: strings, arrays and structs in memory are not shown.`,
				);
		}
		const {structLogs = [], failed, returnValue} = answer;
		if (structLogs.length === 0 && (await hasRun(ask, transaction)))
			throw new TraceError(
				'no-steps',
				'this node kept no steps of this transaction. Start anvil with --steps-tracing.',
			);
		return {
			recording: recordingOf({
				...transaction,
				created: transaction.to === null ? await createdBy() : undefined,
				structLogs,
				failed,
				returnValue,
				calls,
			}),
			notes,
		};
	} catch (error) {
		// whatever the reason it was stopped with
		options.signal?.throwIfAborted();
		throw problemOf(error);
	}
}

/** Whether there was code to run at all. */
async function hasRun(
	ask: <T>(method: string, ...params: unknown[]) => Promise<T>,
	{to, input}: {to: Hex | null; input: Hex},
) {
	if (to === null) return digits(input) !== '';
	const code = await ask<Hex>('eth_getCode', to, 'latest').catch(() => '0x');
	return digits(code) !== '';
}
