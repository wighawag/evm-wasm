/**
 * Whether a variable shown is right. Not part of `pnpm test`: it downloads solc.
 *
 *   pnpm test:values                   what CI runs
 *   SEEDS=5000-9000 pnpm test:values   more of it
 */
import {writeFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import type {CompilerSettings} from '../../src/sources.js';
import {check, type Mismatch, type Result} from './check.js';
import {generate} from './generate.js';

const VERSIONS = (
	process.env.VERSIONS ?? '0.8.20,0.8.24,0.8.28,0.8.33,0.8.39,0.9.0'
).split(',');
/** The builds whose variables are shown: see `trustOf`. */
const SETTINGS: Record<string, CompilerSettings> = {
	'no optimizer': {},
	debug: {
		optimizer: {
			enabled: true,
			runs: 200,
			details: {cse: false, deduplicate: false, inliner: false},
		},
	},
	'debug, with the inliner': {
		optimizer: {
			enabled: true,
			runs: 1,
			details: {cse: false, deduplicate: false},
		},
	},
};
const [FIRST, LAST] = (process.env.SEEDS ?? '1-60').split('-').map(Number);
const AT_ONCE = 8;

describe.each(Object.entries(SETTINGS))('%s', (name, settings) => {
	it('shows what the contract says', {timeout: 3_600_000}, async () => {
		const total = {right: 0, refused: 0, contracts: 0, unknown: 0, steps: 0};
		const wrong: (Mismatch & {seed: number; version: string})[] = [];
		const ghosts: typeof wrong = [];
		const unknown = new Map<string, number>();
		let seed = FIRST;
		const work = async () => {
			while (seed <= LAST) {
				const mine = seed++;
				const version = VERSIONS[mine % VERSIONS.length];
				let result: Result;
				const started = performance.now();
				try {
					result = await check(
						generate(mine),
						version,
						settings,
						// not in step with the versions
						Math.floor(mine / VERSIONS.length) % 3 === 0,
					);
				} catch (error) {
					throw new Error(
						`seed ${mine}, solc ${version}: ${(error as Error).message}`,
						{cause: error},
					);
				}
				if (process.env.SHOW_TIME)
					console.log(
						mine,
						Math.round(performance.now() - started),
						'ms',
						result.steps,
						'steps',
						result.lines,
						'lines',
						result.refused?.slice(0, 60) ?? '',
					);
				if (result.refused) {
					total.refused++;
					if (process.env.SHOW_REFUSED)
						console.log(mine, version, result.refused);
					continue;
				}
				total.contracts++;
				total.right += result.right;
				total.steps += result.steps;
				for (const one of result.wrong)
					wrong.push({seed: mine, version, ...one});
				for (const one of result.ghosts)
					ghosts.push({seed: mine, version, ...one});
				for (const one of result.unknown) {
					total.unknown++;
					const why = `${one.shown} (${one.type})`.replace(
						/0x[0-9a-f]+/g,
						'0x..',
					);
					unknown.set(why, (unknown.get(why) ?? 0) + 1);
				}
			}
		};
		await Promise.all(Array.from({length: AT_ONCE}, work));
		console.log(name, total, 'wrong', wrong.length, 'ghosts', ghosts.length);
		if (process.env.REPORT)
			writeFileSync(
				`${process.env.REPORT}-${name.replace(/\W+/g, '-')}.json`,
				JSON.stringify(
					{
						total,
						wrong,
						ghosts,
						unknown: [...unknown].sort((a, b) => b[1] - a[1]),
					},
					null,
					1,
				),
			);
		expect(wrong.slice(0, 5)).toEqual([]);
		expect(ghosts.slice(0, 5)).toEqual([]);
		expect(total.right).toBeGreaterThan(total.contracts * 20);
		// what is not shown is not wrong, and is no use either
		expect(total.unknown / (total.right + total.unknown)).toBeLessThan(0.15);
		expect(total.refused).toBe(0);
	});
});
