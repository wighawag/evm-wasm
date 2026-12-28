import {describe, expect, it} from 'vitest';
import {mergeSources} from '../src/sources.js';
import {
	builds,
	callTo,
	creation,
	lineOf,
	type Build,
	type BuildName,
} from './fixtures/contracts.js';
import {shown, stepOn, using} from './fixtures/look.js';
import {Chain, open, SENDER} from './rig.js';

/** The contracts of `Failures.sol`, with `Game` behind a proxy. */
function game(build: Build) {
	const chain = new Chain();
	const vault = chain.run(null, creation(build, 'Vault')).created;
	const direct = chain.run(null, creation(build, 'Game', [vault])).created;
	const proxy = chain.run(null, creation(build, 'Proxy', [direct])).created;
	return {
		vault,
		play: (name: string, args: unknown[] = []) =>
			chain.run(proxy, callTo(build, 'Game', name, args), 0n, 1_000_000n),
	};
}

describe.each(['plain', 'debug', 'optimized'] as BuildName[])(
	'a failure, from a build with settings: %s',
	(name) => {
		const build = builds[name];

		it.each([
			['nestedRequire', [1000n], 'Vault: too much', '"Vault: too much"'],
			['customError', [3n], 'NotEnough', 'if (balances[msg.sender] < amount)'],
			['silent', [], undefined, 'require(ok)'],
			['caught', [], undefined, 'require(plays == 7)'],
			['create', [], 'Broken: not zero', '"Broken: not zero"'],
		] as const)(
			'%s: names it, and opens on its line',
			async (move, args, error, line) => {
				const {play} = game(build);
				await using(play(move, [...args]), build, async (session) => {
					const {failure} = session;
					if (error?.startsWith('NotEnough'))
						expect(failure!.error).toMatch(
							/^NotEnough\(0x[0-9a-f]{40}, 3, 0\)$/i,
						);
					else expect(failure!.error).toBe(error);
					if (!error) expect(failure!.reason).toBeTruthy();
					const view = await session.at(failure!.step);
					const wanted = lineOf('Failures.sol', line);
					// `revert NotEnough(..)` is the line after its condition
					expect([wanted, wanted + 1]).toContain(view.place?.line);
					expect(view.place?.file).toBe('src/Failures.sol');
					expect(session.textOf(view.place!)).toContain('contract Vault {');
				});
			},
		);

		it('names a panic, and what the caller was doing', async () => {
			const {play} = game(build);
			await using(play('panic', [4n]), build, async (session) => {
				expect(session.failure!.error).toMatch(/Panic|out of bounds|0x32/);
				const {place, path} = await session.at(session.failure!.step);
				expect(place?.line).toBe(lineOf('Failures.sol', 'return items[i]'));
				expect(
					path.filter(({isCall}) => isCall).map((f) => f.contract),
				).toEqual(['Vault', 'Game', 'Proxy']);
			});
		});

		it('says why a call with no code, or no answer, failed', async () => {
			const {play, vault} = game(build);
			await using(
				play('noContract', [`0x${'99'.repeat(20)}`]),
				build,
				async (session) => {
					expect(session.failure!.reason).toMatch(/no (code|contract)/i);
					const {place} = await session.at(session.failure!.step);
					expect(place?.line).toBe(
						lineOf('Failures.sol', 'IMissing(target).poke()'),
					);
				},
			);
			await using(play('wrongSelector'), build, async (session) => {
				expect(session.failure!.address).toBe(vault);
				// another contract of the build has a fallback function, and this has none
				expect(session.failure!.reason).toMatch(
					/^it has no function with the selector 0x[0-9a-f]{8}/,
				);
			});
		});

		it('says when the gas ran out', async () => {
			const {play} = game(build);
			await using(play('outOfGas'), build, async (session) => {
				expect(session.failure!.reason).toMatch(/gas/);
				expect((await session.at(session.failure!.step)).path[0].contract).toBe(
					'Vault',
				);
			});
		});

		it('has no failure when there was none', async () => {
			const {play} = game(build);
			await using(play('fine'), build, async (session) => {
				expect(session.failure).toBeUndefined();
				expect(session.steps).toBeGreaterThan(50);
			});
		});
	},
);

const OWNER = `0x${'be'.repeat(20)}` as const;
const run = (build: Build, args: unknown[]) => {
	const chain = new Chain();
	const made = chain.run(null, creation(build, 'Store', [41n]));
	return {
		made,
		ran: chain.run(made.created, callTo(build, 'Store', 'run', args)),
	};
};
const ARGS = [42n, -6n, OWNER, [1n, 2n, 3n], 'a note'];

describe.each(['plain', 'debug'] as BuildName[])(
	'variables, from a build with settings: %s',
	(name) => {
		const build = builds[name];
		const at = (text: string) => lineOf('Variables.sol', text);

		it('shows parameters, locals and state at a line', async () => {
			await using(run(build, ARGS).ran, build, async (session) => {
				const view = await session.at(await stepOn(session, at('// run 5')));
				expect(shown(view.variables)).toMatchObject({
					n: '42',
					delta: '-6',
					who: OWNER,
					note: '"a note"',
					sum: '6',
					// 200 + 100 in 8 bits
					low: '44',
					distance: '100',
					far: 'true',
				});
				expect(shown(view.state)).toMatchObject({
					total: '12',
					small: '11',
					phase: 'Phase.Reveal',
					admin: SENDER,
					title: '"hello"',
					pieces: 'a mapping',
					list: {length: 2},
				});
				expect(await session.read(view.step, 'list[1]')).toMatchObject({
					value: '200',
				});
				expect(await session.read(view.step, 'pieces[5].square')).toMatchObject(
					{
						value: '42',
					},
				);
				expect(await session.read(view.step, 'pieces[6].alive')).toMatchObject({
					value: 'false',
				});
			});
		});

		it('shows the functions that run, each with its own variables', async () => {
			await using(run(build, ARGS).ran, build, async (session) => {
				const view = await session.at(await stepOn(session, at('// walk 4')));
				expect(shown(view.variables)).toMatchObject({
					dx: '-6',
					dy: '4',
					ax: '6',
					ay: '4',
					sum: '10',
					inner: '100',
				});
				expect(view.path.map((one) => one.function)).toEqual(['_walk', 'run']);
				const caller = await session.at(view.path[1].step);
				expect(caller.place?.line).toBe(at('// run 3'));
				expect(shown(caller.variables)).toMatchObject({n: '42', low: '44'});
			});
		});

		it('shows a modifier, and a pointer to storage', async () => {
			await using(run(build, ARGS).ran, build, async (session) => {
				const inModifier = await session.at(
					await stepOn(session, at('// only 2')),
				);
				expect(shown(inModifier.variables)).toMatchObject({
					limit: {unknown: expect.stringMatching(/is not shown/)},
					doubled: '84',
				});
				const marked = await session.at(await stepOn(session, at('// mark 2')));
				expect(shown(marked.variables)).toMatchObject({
					before: '77',
					square: '42',
					next: 'Phase.Reveal',
				});
			});
		});

		it('shows a constructor', async () => {
			await using(run(build, ARGS).made, build, async (session) => {
				const view = await session.at(
					await stepOn(session, at('// constructor')),
				);
				expect(shown(view.variables)).toMatchObject({start: '41', seed: '42'});
			});
		});

		it('goes to the next line and back, over a call and into it', async () => {
			await using(run(build, ARGS).ran, build, async (session) => {
				const line = async (step: number | undefined) =>
					(await session.at(step!)).place?.line;
				const start = await stepOn(session, at('// run 3'));
				const next = session.move(start, 'next');
				expect(await line(next)).toBe(at('// run 3') + 1);
				expect(await line(session.move(next!, 'back'))).toBe(at('// run 3'));
				const inside = await stepOn(session, at('// walk 1'), start);
				expect(await line(session.move(inside, 'out'))).toBe(at('// run 3'));
				expect(session.move(0, 'back')).toBeUndefined();
				// from the middle of a line, to another line
				const {step} = session.failure!;
				const failed = await line(step);
				expect(await line(session.move(step, 'back'))).toBe(failed! - 1);
			});
		});
	},
);

describe('what cannot be known is not guessed', () => {
	it.each(['optimized', 'viaIR'] as BuildName[])(
		'has no variables with %s, and says why',
		async (name) => {
			const build = builds[name];
			await using(run(build, ARGS).ran, build, async (session) => {
				const view = await session.at(session.failure!.step);
				expect(session.failure!.error).toMatch(/^Bad\(/);
				expect(view.variables).toBeUndefined();
				expect(view.noVariables).toMatch(/optimizer|IR/);
				// storage is where the layout says, whatever the optimizer did
				expect(shown(view.state)).toMatchObject({small: '11'});
			});
		},
	);

	it('says that a contract has no source, and shows the ones that have', async () => {
		const build = builds.plain;
		const {compilations, texts, ...rest} = build.sources;
		const known = mergeSources([
			{
				...rest,
				texts,
				compilations: compilations.map((one) => ({
					...one,
					contracts: one.contracts.filter((c) => c.name !== 'Vault'),
				})),
			},
		]);
		const {play} = game(build);
		await using(
			play('nestedRequire', [1000n]),
			{sources: known},
			async (session) => {
				const view = await session.at(session.failure!.step);
				expect(view.noSource).toBeTruthy();
				expect(view.place).toBeUndefined();
				expect(view.variables).toBeUndefined();
				expect(view.path.at(-1)?.contract).toBe('Proxy');
				const caller = await session.at(
					view.path.find((one) => one.contract === 'Game')!.step,
				);
				expect(caller.place?.line).toBe(
					lineOf('Failures.sol', 'vault.take(amount)'),
				);
			},
		);
	});

	it('says when the sources look older than the contract', async () => {
		const build = builds.plain;
		const {ran} = run(build, ARGS);
		// the same contract, compiled with other settings
		const {sources} = builds.debug;
		await using(ran, {sources}, async (session) => {
			const view = await session.at(session.failure!.step);
			expect(view.noSource).toMatch(/may be another version of Store/);
			expect(view.place).toBeUndefined();
		});
	});

	it('shows no storage it could not read', async () => {
		const {ran} = run(builds.plain, ARGS);
		const blind = {
			...ran,
			recorded: {...ran.recorded, storageBefore: async () => undefined},
		};
		await using(blind, builds.plain, async (session) => {
			const state = shown((await session.at(session.failure!.step)).state);
			expect(state.title).toHaveProperty('unknown');
			// written by the transaction, so it is known
			expect(state.total).toBe('12');
		});
	});

	it('reads nothing at a path that is not there', async () => {
		await using(run(builds.plain, ARGS).ran, builds.plain, async (session) => {
			const {step} = session.failure!;
			for (const path of ['nothing', 'pieces', 'list[2]', 'pieces[', 'a.b.c'])
				await session.read(step, path).then(
					(answer) => expect(answer).not.toHaveProperty('value'),
					(error) => expect(error).toBeInstanceOf(Error),
				);
		});
	});

	it('refuses a recording that is not one', async () => {
		const {ran} = run(builds.plain, ARGS);
		for (const recording of [
			new Uint8Array(),
			new Uint8Array([255, 1, 2, 3]),
			ran.recorded.recording.subarray(0, 500),
		])
			await expect(
				open({...ran, recorded: {...ran.recorded, recording}}),
			).rejects.toThrow();
	});

	it('answers nothing once closed', async () => {
		const session = await open(
			run(builds.plain, ARGS).ran,
			builds.plain.sources,
		);
		session.close();
		await expect(session.at(0)).rejects.toThrow(/closed/);
	});
});
