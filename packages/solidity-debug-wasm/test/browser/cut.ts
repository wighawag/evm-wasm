/** A failure of a game, traced by Hardhat's node, opened in a real browser. */
import type {
	CodeUnderTest,
	RunResult,
} from 'playwright-browser-harness/contract';
import {captureEnv} from 'playwright-browser-harness/contract';
import {fromNode, openSession} from '../../src/index.js';
import type {Hex} from '../../src/hex.js';
import type {SoliditySources} from '../../src/sources.js';
import built from '../fixtures/builds.json';
import node from '../fixtures/node-hardhat.json';

const answers = node.answers as Record<string, {result?: unknown}>;

const cut: CodeUnderTest = {
	async run(): Promise<RunResult> {
		const started = performance.now();
		const recorded = await fromNode(
			async ({method, params = []}) =>
				answers[`${method} ${JSON.stringify(params)}`].result,
			node.failed as Hex,
		);
		const session = await openSession(recorded, {
			// a relative URL, as an app would give it
			wasm: 'solidity_debug.wasm',
			sources: built.plain.sources as unknown as SoliditySources,
		});
		const view = await session.at(session.failure!.step);
		const ms = performance.now() - started;
		session.close();
		return {
			env: captureEnv(),
			timings: [{label: 'open', ms}],
			results: {
				error: session.failure!.error,
				line: view.place?.line,
				variables: view.variables,
				path: view.path.map((one) => one.function),
			},
			errors: [],
		} as unknown as RunResult;
	},
};
export default cut;
