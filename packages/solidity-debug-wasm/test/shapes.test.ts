/** What the comparison with real projects could not reach, or did not have. */
import {describe, expect, it} from 'vitest';
import {keccak256, toHex} from 'viem';
import {looksLike} from '../src/match.js';
import type {SoliditySources} from '../src/sources.js';
import {
	builds,
	callTo,
	creation,
	lineOf,
	type BuildName,
} from './fixtures/contracts.js';
import {shown, stepOn, using} from './fixtures/look.js';
import {Chain} from './rig.js';

const given = expect.stringMatching(/a modifier, or .* is not shown/);

describe.each(['plain', 'debug'] as BuildName[])('%s', (name) => {
	const build = builds[name];
	const create = (contract: string, args: unknown[] = []) =>
		new Chain().run(null, creation(build, contract, args));
	const run = (functionName: string, args: unknown[] = []) => {
		const chain = new Chain();
		const {created} = chain.run(null, creation(build, 'Shapes'));
		return chain.run(created, callTo(build, 'Shapes', functionName, args));
	};
	const at = (text: string) => lineOf('Shapes.sol', `// ${text}`);

	it('opens on the variable whose value failed, not on a function that returned', async () => {
		await using(create('Early'), build, async (session) => {
			const view = await session.at(session.failure!.step);
			expect(session.failure!.error).toMatch(/division/);
			expect(view.place?.line).toBe(at('ratio'));
			expect(view.path).toMatchObject([{contract: 'Early', function: null}]);
			expect(view.path[0].place?.line).toBe(at('ratio'));
			expect(view.variables).toBeUndefined();
		});
	});

	it('has no function that returned in the path of a constructor', async () => {
		await using(create('Token', [1n]), build, async (session) => {
			const view = await session.at(session.failure!.step);
			expect(view.place?.line).toBe(at('owned'));
			expect(view.path.map((one) => one.function)).not.toContain('who');
			expect(shown(view.variables)).toEqual({size: {unknown: given}});
		});
	});

	it('shows no fields of a pointer that points to nothing', async () => {
		await using(run('pick'), build, async (session) => {
			const none = await session.at(await stepOn(session, at('no bid')));
			expect(shown(none.variables)).toMatchObject({
				bid: {unknown: 'it points to nothing yet'},
				extra: '1',
			});
			const one = await session.at(await stepOn(session, at('a bid')));
			expect(shown(one.variables).bid).toBe('{ price: 9, size: 1 }');
		});
	});

	it('shows the variables of a statement that starts with a constant', async () => {
		await using(run('put', [160n]), build, async (session) => {
			const view = await session.at(session.failure!.step);
			expect(view.place?.line).toBe(at('constant first'));
			expect(shown(view.variables)).toEqual({amount: '160', next: '660'});
		});
	});

	it('says that what a modifier was given is not shown', async () => {
		await using(run('guarded'), build, async (session) => {
			const {step} = session.failure!;
			const view = await session.at(step);
			expect(view.place?.line).toBe(at('role'));
			expect(shown(view.variables)).toEqual({role: {unknown: given}});
			await expect(session.read(step, 'role')).rejects.toThrow(/is not shown/);
		});
	});

	it('is not off by one where the first statement starts with a constant', async () => {
		await using(create('Constants', [9n]), build, async (session) => {
			const first = await session.at(await stepOn(session, at('many alone')));
			expect(['9', undefined]).toContain(shown(first.variables).many);
			let step = 0;
			for (const i of ['1', '2', '3']) {
				step = await stepOn(session, at('the largest'), step + 1);
				const {variables} = await session.at(step);
				const seen = shown(variables).i;
				if (typeof seen === 'string') expect(seen).toBe(i);
			}
		});
	});

	it('shows the variables of a fallback', async () => {
		const chain = new Chain();
		const {created} = chain.run(null, creation(build, 'Router'));
		await using(chain.run(created, '0x11223344'), build, async (session) => {
			const view = await session.at(await stepOn(session, at('no route')));
			expect(shown(view.variables)).toEqual({
				at: expect.stringMatching(/^0x[0-9a-f]{64}$/),
				to: `0x${'00'.repeat(20)}`,
			});
		});
	});

	it('opens at the error of a contract, which is the one it had caught before', async () => {
		await using(run('again'), build, async (session) => {
			expect(session.failure!.error).toMatch(/Closed/);
			const view = await session.at(session.failure!.step);
			expect(view.place?.line).toBe(at('its own'));
		});
	});

	// Hard.sol declares a `Way` too, which is not this one
	it('takes no type it does not know for an address', async () => {
		await using(run('other'), build, async (session) => {
			const view = await session.at(
				await stepOn(session, at('under another name')),
			);
			expect(shown(view.variables)).toMatchObject({
				way: {unknown: expect.stringMatching(/declared was not found/)},
				y: '7',
			});
		});
	});

	it('reads the items of an array in storage that a function was given', async () => {
		await using(run('bidding'), build, async (session) => {
			const step = await stepOn(session, at('first'));
			expect(await session.read(step, 'all[0]')).toMatchObject({
				value: '{ price: 21, size: 2 }',
			});
			await expect(session.read(step, 'all[1]')).rejects.toThrow(/1 items/);
		});
	});

	it('names an error that only a library raises, in assembly', async () => {
		expect(keccak256(toHex('ParsingFailed()')).slice(0, 10)).toBe('0x10182796');
		await using(run('parse'), build, async (session) => {
			expect(session.failure!.error).toMatch(/^ParsingFailed/);
		});
	});

	it('writes a text in calldata as one in memory', async () => {
		await using(run('say', ['{"a":1}']), build, async (session) => {
			const view = await session.at(await stepOn(session, at('what')));
			expect(shown(view.variables).what).toBe('"{\\"a\\":1}"');
		});
	});
});

describe('a contract that is not among the sources', () => {
	const ERC20 = '18160ddd 70a08231 a9059cbb dd62ed3e 095ea7b3 23b872dd'.split(
		' ',
	);
	const code = (selectors: string[]) =>
		selectors.map((one) => `8063${one}14610000`).join('');
	const having = (name: string, selectors: string[]) =>
		({
			compilations: [
				{
					contracts: [
						{
							name,
							functions: Object.fromEntries(selectors.map((s) => [s, ''])),
						},
					],
				},
			],
		}) as unknown as SoliditySources;
	const own = ['11111111', '22222222', '33333333'];

	it('is no other version of a token for being one', () => {
		expect(
			looksLike(having('MyToken', ERC20), code(ERC20), false),
		).toBeUndefined();
		expect(
			looksLike(having('MyToken', ERC20), code([...ERC20, ...own]), false),
		).toBeUndefined();
	});

	it('may be one of a contract it has nearly all the functions of', () => {
		const sources = having('Game', [...ERC20, ...own]);
		expect(looksLike(sources, code([...own, '44444444']), false)).toBe('Game');
		expect(
			looksLike(sources, code([own[0], '55555555']), false),
		).toBeUndefined();
	});
});
