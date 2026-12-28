import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {
	fromCall,
	fromNode,
	RECORDING_TRACER,
	type Request,
} from '../src/node.js';
import {toHex, type Hex} from '../src/hex.js';
import {openSession} from '../src/session.js';
import {builds, callTo, creation, lineOf} from './fixtures/contracts.js';
import {Chain, SENDER, wasm} from './rig.js';

interface Answer {
	result?: unknown;
	error?: {message: string; code?: number};
}
interface Captured {
	/** A call through `Proxy` and `Game` that `Vault` refuses. */
	failed: Hex;
	/** The creation of `Broken`, refused by its constructor. */
	broken: Hex;
	vault: Hex;
	answers: Record<string, Answer>;
}
/** What nodes answered, on 2026-12-27: Hardhat 3.25, and anvil 1.7.1. */
const captured = (name: string): Captured =>
	JSON.parse(
		readFileSync(
			new URL(`fixtures/node-${name}.json`, import.meta.url),
			'utf8',
		),
	);
const replay =
	({answers}: Captured): Request =>
	async ({method, params = []}) => {
		const answer = answers[`${method} ${JSON.stringify(params)}`];
		if (!answer) throw new Error(`not captured: ${method}`);
		if (answer.error)
			throw Object.assign(new Error(answer.error.message), answer.error);
		return answer.result;
	};
const {sources} = builds.plain;

describe.each(['hardhat', 'anvil'])('the standard traces of %s', (name) => {
	const node = captured(name);

	it('shows a failure through a proxy, with variables', async () => {
		const session = await openSession(
			await fromNode(replay(node), node.failed),
			{
				wasm,
				sources,
			},
		);
		expect(session.notes).toEqual([]);
		expect(session.failure).toMatchObject({
			error: 'Vault: too much',
			address: node.vault,
		});
		const view = await session.at(session.failure!.step);
		expect(view.place?.line).toBe(lineOf('Failures.sol', '"Vault: too much"'));
		expect(view.variables).toMatchObject([{name: 'amount', value: '1000'}]);
		expect(view.path.map((one) => `${one.contract}.${one.function}`)).toEqual([
			'Vault._check',
			'Vault.take',
			'Game.nestedRequire',
			'Proxy.fallback',
		]);
		const game = await session.at(view.path[2].step);
		expect(game.state).toMatchObject([{name: 'plays', value: '1'}]);
		session.close();
	});

	it('shows a constructor that failed', async () => {
		const session = await openSession(
			await fromNode(replay(node), node.broken),
			{
				wasm,
				sources,
			},
		);
		expect(session.failure!.error).toBe('Broken: not zero');
		const view = await session.at(session.failure!.step);
		expect(view.path).toMatchObject([{contract: 'Broken'}]);
		expect(view.variables).toMatchObject([{name: 'value', value: '3'}]);
		session.close();
	});

	it('leaves the memory of a long transaction out, and says so', async () => {
		const asked: unknown[] = [];
		const request: Request = async (call) => {
			if (call.method !== 'debug_traceTransaction') return replay(node)(call);
			const [hash, config] = call.params as [Hex, {tracer?: string}];
			if (config.tracer)
				return {...((await replay(node)(call)) as object), gasUsed: '0xf4240'};
			asked.push(config);
			return replay(node)({
				...call,
				params: [hash, {...config, enableMemory: true}],
			});
		};
		const {notes} = await fromNode(request, node.failed, {stepsWithMemory: 10});
		expect(asked).toMatchObject([{enableMemory: false}]);
		expect(notes[0]).toMatch(/memory was left out/);
		await expect(
			fromNode(request, node.failed, {mostSteps: 10}),
		).rejects.toMatchObject({problem: 'too-large'});
	});
});

describe('a node that cannot show it', () => {
	const {failed, answers} = captured('hardhat');
	const refusing =
		(refusal: {code?: number; message: string}): Request =>
		async (call) => {
			if (call.method.startsWith('debug_'))
				throw Object.assign(new Error(refusal.message), refusal);
			return replay({answers} as Captured)(call);
		};

	it('says that anvil needs --steps-tracing', async () => {
		const node = captured('anvil-default');
		await expect(fromNode(replay(node), node.failed)).rejects.toMatchObject({
			problem: 'no-steps',
			message: expect.stringContaining('--steps-tracing'),
		});
	});

	it.each([
		[{code: -32601, message: 'Method not found'}, 'no-traces'],
		[
			{
				code: -32601,
				message:
					'the method debug_traceTransaction does not exist/is not available',
			},
			'no-traces',
		],
		[{message: 'response size exceeded'}, 'too-large'],
		[{message: 'missing trie node'}, 'failed'],
	])('tells %j apart', async (refusal, problem) => {
		await expect(fromNode(refusing(refusal), failed)).rejects.toMatchObject({
			name: 'TraceError',
			problem,
		});
	});

	it('says that a transaction is not known, or not mined', async () => {
		await expect(fromNode(async () => null, failed)).rejects.toMatchObject({
			problem: 'not-found',
			message: expect.stringContaining('does not know'),
		});
		await expect(
			fromNode(async () => ({blockNumber: null}), failed),
		).rejects.toMatchObject({message: expect.stringContaining('not mined')});
	});
});

describe('what a node leaves out', () => {
	const node = captured('hardhat');
	/** The same answers, with something of the trace changed. */
	const changing =
		(change: (answer: any, config: any) => unknown): Request =>
		async (call) => {
			if (call.method !== 'debug_traceTransaction') return replay(node)(call);
			const [hash, config] = call.params as [Hex, {tracer?: string}];
			// only the answer with memory was captured
			const asked = config.tracer ? config : {...config, enableMemory: true};
			const answer = await replay(node)({...call, params: [hash, asked]});
			return change(structuredClone(answer), config);
		};
	const openedWith = async (change: (answer: any, config: any) => unknown) =>
		openSession(await fromNode(changing(change), node.failed), {wasm, sources});

	// as Besu 26.12 does: `returnValue` is `0x` for what reverted, and no step has its
	// `returnData`
	const likeBesu = (answer: any) => {
		if (!answer.structLogs) return answer;
		answer.returnValue = '0x';
		for (const step of answer.structLogs) delete step.returnData;
		return answer;
	};
	const without = (call: any): any => {
		delete call.output;
		call.calls?.forEach(without);
		return call;
	};
	it.each([
		['from its list of calls', (answer: any) => answer],
		[
			'from the memory of the step that reverted',
			(answer: any) => (answer.structLogs ? answer : without(answer)),
		],
	])('finds why it reverted %s', async (_, change) => {
		const session = await openedWith((answer) => change(likeBesu(answer)));
		expect(session.failure).toMatchObject({
			error: 'Vault: too much',
			address: node.vault,
		});
		session.close();
	});

	it('takes a REVERT that has an error for what it is', async () => {
		const session = await openedWith((answer) => {
			for (const log of answer.structLogs ?? [])
				if (log.op === 'REVERT') log.error = 'execution reverted';
			return answer;
		});
		expect(session.failure!.error).toBe('Vault: too much');
		session.close();
	});

	it('does not guess why a call stopped', async () => {
		const session = await openedWith((answer, {tracer}) => {
			if (tracer) return {type: 'CALL'};
			// it ends in the middle, and nothing says why
			answer.structLogs = answer.structLogs.slice(0, 60);
			answer.returnValue = '';
			return answer;
		});
		expect(session.failure!.reason).toMatch(/does not say why/);
		session.close();
	});

	it('refuses to make up what a call was given', async () => {
		await expect(
			openedWith((answer, {tracer}) => {
				if (tracer) return {type: 'CALL', calls: []};
				for (const log of answer.structLogs) delete log.memory;
				return answer;
			}),
		).rejects.toThrow(/what a call was given is not known/);
	});

	it('knows what a slot held only where no other transaction could change it', async () => {
		const held = async (index: number, count: number) => {
			const request: Request = async (call) => {
				if (call.method === 'eth_getTransactionByHash')
					return {
						...((await replay(node)(call)) as object),
						transactionIndex: `0x${index.toString(16)}`,
					};
				if (call.method === 'eth_getBlockByNumber')
					return {transactions: Array(count).fill('0x')};
				if (call.method === 'eth_getStorageAt') return call.params![2];
				return replay(node)(call);
			};
			const {blockNumber} = (await replay(node)({
				method: 'eth_getTransactionByHash',
				params: [node.failed],
			})) as {blockNumber: Hex};
			const {storageBefore} = await fromNode(request, node.failed);
			const at = await storageBefore(node.vault, '0x5', false);
			return at && Number(at) - Number(blockNumber);
		};
		expect(await held(0, 3)).toBe(-1);
		expect(await held(2, 3)).toBe(0);
		expect(await held(1, 3)).toBeUndefined();
	});
});

describe('what the caller can ask', () => {
	const node = captured('hardhat');

	it('refuses a node of another chain, by its name', async () => {
		const request: Request = async (call) =>
			call.method === 'eth_chainId' ? '0x7a69' : replay(node)(call);
		await expect(
			fromNode(request, node.failed, {chainId: 1}),
		).rejects.toMatchObject({
			problem: 'other-chain',
			message: expect.stringMatching(/chain 31337.*chain 1$/),
		});
		await fromNode(request, node.failed, {chainId: 31337});
	});

	it('stops at once, and asks nothing more', async () => {
		for (const last of [
			'eth_getTransactionByHash',
			'web3_clientVersion',
			'debug_traceTransaction',
		]) {
			const stopping = new AbortController();
			const asked: string[] = [];
			const given: unknown[] = [];
			const request: Request = async (call, options) => {
				asked.push(call.method);
				given.push(options?.signal);
				if (call.method !== last) return replay(node)(call);
				stopping.abort();
				// an answer that never comes
				return new Promise(() => {});
			};
			await expect(
				fromNode(request, node.failed, {signal: stopping.signal}),
			).rejects.toMatchObject({name: 'AbortError'});
			expect(asked.at(-1)).toBe(last);
			expect(given.at(-1)).toBe(stopping.signal);
		}
	});

	it('gives the reason it was stopped with, and shows storage after that', async () => {
		const why = new Error('the page was closed');
		const stopping = new AbortController();
		const hangs: Request = async (call) => {
			if (call.method !== 'debug_traceTransaction') return replay(node)(call);
			stopping.abort(why);
			return new Promise(() => {});
		};
		await expect(
			fromNode(hangs, node.failed, {signal: stopping.signal}),
		).rejects.toBe(why);
		const ending = new AbortController();
		const {codeOf} = await fromNode(replay(node), node.failed, {
			signal: ending.signal,
		});
		ending.abort();
		expect(await codeOf(node.vault)).toMatch(/^0x60/);
	});

	it('stops while a session opens', async () => {
		const recorded = await fromNode(replay(node), node.failed);
		const stopping = new AbortController();
		const opening = openSession(recorded, {
			wasm,
			sources: () => new Promise(() => {}),
			signal: stopping.signal,
		});
		setTimeout(() => stopping.abort(), 10);
		await expect(opening).rejects.toMatchObject({name: 'AbortError'});
	});
});

describe('webevm', () => {
	it.each(['bytes', 'hex'])(
		'reads its recording as it is, as %s',
		async (form) => {
			const chain = new Chain();
			const vault = chain.run(null, creation(builds.plain, 'Vault')).created;
			const data = callTo(builds.plain, 'Vault', 'take', [500n]);
			const {recorded} = chain.run(vault, data);
			const asked: string[] = [];
			const request: Request = async ({method, params = []}) => {
				asked.push(method);
				if (method === 'web3_clientVersion') {
					// webevm in a page does not know this method
					if (form === 'bytes') throw new Error('not supported');
					return 'webevm-node/0.7.0';
				}
				if (method === 'eth_getCode') return recorded.codeOf(params[0] as Hex);
				if (method === 'eth_blockNumber') return '0x3';
				if (method !== 'debug_traceCall') throw new Error(`asked ${method}`);
				expect(params[2]).toEqual({tracer: RECORDING_TRACER});
				const {recording} = recorded;
				return {
					format: 7,
					events: form === 'hex' ? toHex(recording) : recording,
				};
			};
			const session = await openSession(
				await fromCall(request, {from: SENDER, to: vault, data}),
				{wasm, sources},
			);
			expect(session.failure!.error).toBe('Vault: too much');
			expect(session.notes[0]).toMatch(/as it is now/);
			expect(
				asked.filter((method) => method.startsWith('debug_')),
			).toHaveLength(1);
			session.close();
		},
	);
});
