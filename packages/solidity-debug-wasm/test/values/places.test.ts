/** What is shown in `places.ts` is what the contract has, or nothing is. */
import {encodeDeployData} from 'viem';
import {describe, expect, it} from 'vitest';
import {
	mergeSources,
	sourcesOfSolc,
	type CompilerSettings,
} from '../../src/sources.js';
import {Chain, open} from '../rig.js';
import {CASES, type Case} from './places.js';
import {compile} from './solc.js';

const VERSIONS = (process.env.VERSIONS ?? '0.8.20,0.8.28,0.9.0').split(',');
const optimized = (inliner: boolean): CompilerSettings => ({
	optimizer: {
		enabled: true,
		runs: 200,
		details: {cse: false, deduplicate: false, inliner},
	},
});
const SETTINGS: Record<string, CompilerSettings> = {
	'no optimizer': {},
	debug: optimized(false),
	'debug, with the inliner': optimized(true),
};

async function wrongIn(
	{source, given = [], calls = ['0xaabbccdd'], value = 0n}: Case,
	version: string,
	settings: CompilerSettings,
) {
	const compiled = await compile(version, {'M.sol': source}, settings);
	const refused = compiled.output.errors?.find((e) => e.severity === 'error');
	// 0.9 has no virtual modifiers
	if (refused) return {refused: refused.formattedMessage, wrong: [], right: 0};
	const {abi, evm} = compiled.output.contracts!['M.sol'].T;
	const sources = mergeSources([sourcesOfSolc(compiled)]);
	const chain = new Chain();
	const bytecode = `0x${evm!.bytecode!.object}` as const;
	const made = chain.run(null, encodeDeployData({abi, bytecode, args: given}));
	const wrong: string[] = [];
	let right = 0;
	const lines = source.split('\n');
	for (const ran of [
		made,
		...calls.map((data) => chain.run(made.created, data, value)),
	]) {
		const session = await open(ran, sources);
		try {
			let step: number | undefined = 0;
			for (; step !== undefined; step = session.move(step, 'into')) {
				const {place, variables = []} = await session.at(step);
				const line = place?.line ?? 0;
				const said = /\/\/ @(\S+)/.exec(lines[line - 1] ?? '')?.[1];
				for (const pair of said?.split(',') ?? []) {
					const [name, is] = pair.split('=');
					const listed = variables.filter((one) => one.name === name).at(-1);
					const read = await session.read(step, name).catch(() => undefined);
					for (const one of [listed, read]) {
						if (!one || !('value' in one)) continue;
						if (is.split('|').includes(one.value)) right++;
						else wrong.push(`line ${line}: ${name} is ${is}, not ${one.value}`);
					}
				}
			}
		} finally {
			session.close();
		}
	}
	return {wrong, right};
}

describe.each(Object.entries(SETTINGS))('%s', (_, settings) => {
	it.each(Object.keys(CASES))('%s', {timeout: 60_000}, async (name) => {
		for (const version of VERSIONS) {
			const {wrong, refused} = await wrongIn(CASES[name], version, settings);
			if (refused) expect(refused).toMatch(/virtual/);
			expect(wrong).toEqual([]);
		}
	});
});

it('shows what it can', async () => {
	let right = 0;
	for (const one of Object.values(CASES))
		right += (await wrongIn(one, '0.8.28', {})).right;
	// what is not shown is not wrong, and is no use either
	expect(right).toBeGreaterThan(200);
}, 60_000);
