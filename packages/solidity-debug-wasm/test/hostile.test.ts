/**
 * A trace comes from a node, and sources from a registry: neither is to be trusted. What is
 * damaged or made to do harm ends in an error, or in a session that answers, and soon.
 */
import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import type {Hex} from '../src/hex.js';
import {fromNode, type Request} from '../src/node.js';
import {openSession, type Recorded} from '../src/session.js';
import type {SoliditySources} from '../src/sources.js';
import {builds} from './fixtures/contracts.js';
import {wasm} from './rig.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const node = JSON.parse(
	readFileSync(new URL('fixtures/node-hardhat.json', import.meta.url), 'utf8'),
);
const {sources} = builds.plain;

function random(seed: number) {
	let state = seed >>> 0;
	return (below: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.floor((state / 2 ** 32) * below);
	};
}

const HARM: unknown[] = [
	null,
	undefined,
	-1,
	0,
	1e300,
	2 ** 53,
	NaN,
	'',
	'0x',
	'zz',
	`0x${'f'.repeat(64)}`,
	`0x${'f'.repeat(200)}`,
	[],
	{},
	'__proto__',
	'\u202e',
	true,
];

/** Changes something, somewhere in a value. */
function damage(value: any, pick: (below: number) => number): void {
	let at = value;
	for (let depth = 0; depth < 12; depth++) {
		const keys = Object.keys(at);
		if (keys.length === 0) return;
		const key = keys[pick(keys.length)];
		if (at[key] && typeof at[key] === 'object' && pick(6) > 0) {
			at = at[key];
			continue;
		}
		const kind = pick(4);
		if (kind === 0 && Array.isArray(at)) at.splice(Number(key), 1 + pick(3));
		else if (kind === 1 && Array.isArray(at))
			at.splice(Number(key), 0, at[key]);
		else at[key] = HARM[pick(HARM.length)];
		return;
	}
}

/** Opens it, and looks around. An error is an answer too. */
async function look(
	recorded: Recorded | Promise<Recorded>,
	of: SoliditySources = sources,
) {
	try {
		const session = await openSession(await recorded, {wasm, sources: of});
		try {
			for (const step of [
				session.failure?.step ?? 0,
				0,
				session.steps >> 1,
				session.steps,
			])
				await session.at(step).catch(expectError);
			for (const way of ['next', 'into', 'out', 'back'] as const)
				session.move(session.steps >> 1, way);
		} finally {
			session.close();
		}
		return 'opened';
	} catch (error) {
		return expectError(error);
	}
}
function expectError(error: unknown) {
	expect(error).toBeInstanceOf(Error);
	return 'refused';
}

const count = (all: string[], one: string) =>
	all.filter((each) => each === one).length;

async function each(times: number, run: (seed: number) => Promise<string>) {
	const all: string[] = [];
	for (let seed = 0; seed < times; seed++) {
		const started = performance.now();
		all.push(await run(seed));
		// soon, on a machine that is busy too
		expect([seed, performance.now() - started < 3000]).toEqual([seed, true]);
	}
	return all;
}

it('takes any answer of a node', {timeout: 120_000}, async () => {
	const all = await each(400, (seed) => {
		const pick = random(seed);
		const answers = structuredClone(node.answers);
		const traces = Object.keys(answers).filter((key) => /^debug_/.test(key));
		for (let i = 0; i <= pick(3); i++) {
			const key = pick(5) ? traces[pick(traces.length)] : undefined;
			damage(key ? answers[key] : answers, pick);
		}
		const request: Request = async ({method, params = []}) => {
			const answer = answers[`${method} ${JSON.stringify(params)}`];
			if (!answer) throw new Error('not captured');
			return answer.result;
		};
		return look(fromNode(request, node.failed as Hex));
	});
	// it did reach what comes after the first check
	expect(count(all, 'opened')).toBeGreaterThan(40);
	expect(count(all, 'refused')).toBeGreaterThan(40);
});

const recorded = () =>
	fromNode(
		async ({method, params = []}) =>
			node.answers[`${method} ${JSON.stringify(params)}`]?.result,
		node.failed as Hex,
	);

it('takes any recording', {timeout: 120_000}, async () => {
	const good = await recorded();
	const all = await each(600, (seed) => {
		const pick = random(seed);
		const recording = good.recording.slice(
			0,
			pick(3) ? undefined : pick(good.recording.length),
		);
		for (let i = 0; i <= pick(4); i++)
			recording[pick(recording.length)] = pick(3) ? pick(256) : 0xff;
		return look({...good, recording});
	});
	expect(count(all, 'opened')).toBeGreaterThan(20);
});

it('takes any sources', {timeout: 120_000}, async () => {
	const good = await recorded();
	const all = await each(300, (seed) => {
		const pick = random(seed);
		const changed = structuredClone(sources);
		for (let i = 0; i <= pick(3); i++) damage(changed, pick);
		return look(good, changed);
	});
	expect(count(all, 'opened')).toBeGreaterThan(30);
});

it('takes a source made to be slow', {timeout: 60_000}, async () => {
	const good = await recorded();
	for (const text of [
		'{'.repeat(300_000),
		'('.repeat(300_000),
		'contract A { function f() { '.repeat(10_000),
		'/*'.repeat(150_000),
		'"'.repeat(300_000),
		'uint256 a; '.repeat(30_000),
		`contract Vault { function _check(uint256 amount) internal pure { ${'uint256 a; '.repeat(3_000)} } }`,
		`contract Vault { ${'function f(uint256 a) internal { uint256 b = a; } '.repeat(4_000)} }`,
	]) {
		const started = performance.now();
		await look(good, {...sources, texts: sources.texts.map(() => text)});
		if (process.env.SHOW)
			console.log(text.slice(0, 40), Math.round(performance.now() - started));
		expect([
			text.slice(0, 40),
			Math.round((performance.now() - started) / 10_000),
		]).toEqual([text.slice(0, 40), 0]);
	}
});
