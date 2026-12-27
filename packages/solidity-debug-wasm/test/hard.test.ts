/** Code whose variables are easy to get wrong. A value is right, or it is not shown. */
import {describe, expect, it} from 'vitest';
import type {Session} from '../src/session.js';
import {
	builds,
	callTo,
	creation,
	lineOf,
	type BuildName,
} from './fixtures/contracts.js';
import {shown, stepOn, using} from './fixtures/look.js';
import {Chain} from './rig.js';

describe.each(['plain', 'debug'] as BuildName[])('%s', (name) => {
	const build = builds[name];
	const run = (functionName: string, args: unknown[] = [], value = 0n) => {
		const chain = new Chain();
		const {created} = chain.run(null, creation(build, 'Hard'));
		return chain.run(created, callTo(build, 'Hard', functionName, args), value);
	};
	/** Each value that is shown must be this one. */
	const neverWrong = (
		variables: Record<string, unknown>,
		expected: Record<string, unknown>,
	) => {
		for (const [variable, value] of Object.entries(variables))
			if (typeof value === 'string' && variable in expected)
				expect([variable, value]).toEqual([variable, expected[variable]]);
	};
	const at = (session: Session, text: string) =>
		stepOn(session, lineOf('Hard.sol', `// ${text}`));

	it.each([
		['mappingPointer', [], 'mapping', {y: '3'}],
		['slice', ['0x0102030405'], 'slice', {x: '7', tail: '0x05'}],
		[
			'sliceReturned',
			['0x0102030405'],
			'cut',
			{x: '8', before: '5', tail: '0x05'},
		],
		[
			'sliceReturned',
			['0x0102030405'],
			'in cut',
			{x: '7', z: '8', tail: '0x05'},
		],
		['functionLocal', [], 'function local', {y: '3'}],
		['functionParameter', [], 'apply', {n: '4', k: '6', r: '0'}],
		['braces', [], 'braces', {open: '"{"', y: '3'}],
		['afterBraces', [4n], 'after braces', {q: '4', w: '5'}],
		[
			'payable_',
			[`0x${'be'.repeat(20)}`],
			'payable',
			{to: `0x${'be'.repeat(20)}`, other: `0x${'be'.repeat(20)}`},
		],
		['names', [], 'names', {from: '105', error: '71', y: '34'}],
		['ifFor', [7n], 'if for', {n: '7', i: '10', y: '35'}],
		['tryUnnamed', [true], 'try', {c: 'true', b: '902', y: '36'}],
		['tryUnnamed', [true], 'after try', {c: 'true', z: '38'}],
		['aroundTwice', [], 'around', {y: '39'}],
		['chance', [[1n, 2n, 3n]], 'chance', {length: '3'}],
		['led', [], 'led', {lead: '3', n: '4', r: '0'}],
		['words', [], 'words', {last: 'Result.error'}],
		['wrapped', [], 'wrapped', {id: '-7'}],
	] as const)('%s%s, at "%s"', async (functionName, args, text, expected) => {
		await using(run(functionName, [...args]), build, async (session) => {
			const {variables, noVariables} = await session.at(
				await at(session, text),
			);
			if (process.env.SHOW)
				console.log(name, functionName, text, shown(variables), noVariables);
			neverWrong(shown(variables), expected);
		});
	});

	it.each([
		['initializer', 'p', {first: '1', i: '4'}],
		['storageInitializer', 's', {i: '4'}],
	] as const)(
		'%s: a variable has no value before it is set',
		async (functionName, variable, others) => {
			await using(run(functionName, [4n]), build, async (session) => {
				const {step} = session.failure!;
				const {path} = await session.at(step);
				const view = await session.at(path.at(-1)!.step);
				const variables = shown(view.variables);
				if (process.env.SHOW) console.log(name, functionName, variables);
				expect(typeof variables[variable]).not.toBe('string');
				neverWrong(variables, others);
				expect(variables.i).toBe('4');
			});
		},
	);

	it('reads no comment and no string as code', async () => {
		await using(run('comments'), build, async (session) => {
			const {step} = session.failure!;
			const view = await session.at(step);
			expect(view.place?.line).toBe(lineOf('Hard.sol', '// comments'));
			expect(view.path.map((one) => one.function)).toEqual(['comments']);
			const sum = await session.at(await at(session, 'sum'));
			expect(shown(sum.variables)).toEqual({
				a: '600',
				b: '601',
				r: '0',
				c: '602',
			});
		});
	});

	it('calls things by their names, and reads keys in quotes', async () => {
		await using(run('words'), build, async (session) => {
			const step = await at(session, 'words');
			expect(shown((await session.at(step)).variables)).toEqual({
				last: 'Result.error',
			});
			expect(
				(await session.at(await at(session, 'from'))).path[0].function,
			).toBe('from');
			// SolDB takes no bracket in a key, and says so
			await expect(session.read(step, 'byName["a[b"]')).rejects.toThrow(
				/unclosed/,
			);
			expect(await session.read(step, 'byName["ab"]')).toMatchObject({
				value: '0',
			});
			expect(await session.read(step, 'scores[1][2]')).toMatchObject({
				value: '0',
			});
		});
	});

	it('takes no use of a type for a declaration', async () => {
		await using(run('mostOf', [0n]), build, async (session) => {
			const {variables} = await session.at(await at(session, 'most'));
			expect(shown(variables)).toEqual({
				a: '0',
				most: `0x${'f'.repeat(64)}`,
				small: '255',
				half: `0x7${'f'.repeat(63)}`,
			});
		});
	});

	it('reads names with a dollar in them, and gives them back', async () => {
		await using(run('take$', [5n]), build, async (session) => {
			expect(session.failure!.error).toBe('not one$');
			const view = await session.at(session.failure!.step);
			expect(view.place?.line).toBe(lineOf('Hard.sol', '// dollars'));
			expect(view.path[0].function).toBe('take$');
			expect(shown(view.variables)).toMatchObject({a$: '5', y: '6'});
			expect(Object.keys(shown(view.variables)).sort()).toEqual([
				'$',
				'a$',
				'y',
			]);
			expect(await session.read(view.step, 'a$')).toMatchObject({
				name: 'a$',
				value: '5',
			});
		});
	});

	it('opens where a failure is from, however long it took to hand it on', async () => {
		await using(run('handsOn'), build, async (session) => {
			const {place, path} = await session.at(session.failure!.step);
			expect(place?.line).toBe(lineOf('Hard.sol', '// deep'));
			expect(path.map((one) => one.function)).toEqual(['refuses', 'handsOn']);
		});
	});

	it('gives no type the meaning it has in another file', async () => {
		await using(run('wrapped'), build, async (session) => {
			const {variables} = await session.at(await at(session, 'wrapped'));
			expect(variables).toMatchObject([
				{
					name: 'id',
					unknown: expect.stringMatching(/two files declare a type Id/),
				},
			]);
		});
	});

	it('tells the arguments of one modifier from the others', async () => {
		await using(run('roles'), build, async (session) => {
			const view = await session.at(session.failure!.step);
			expect(shown(view.variables)).toEqual({
				role: {unknown: expect.stringMatching(/could not be confirmed/)},
			});
		});
	});

	it('does not read a state variable where a parameter has its name', async () => {
		await using(run('shadow', [5n]), build, async (session) => {
			const step = await at(session, 'shadow');
			expect(await session.read(step, 'total')).toMatchObject({value: '5'});
			expect(await session.read(step, 'list[1]')).toMatchObject({value: '200'});
		});
	});

	it('shows no wrong value at any step, in the middle of a line or not', async () => {
		const expected: Record<string, Record<string, string[]>> = {
			_left: {
				a: ['701'],
				b: ['702'],
				c: ['703'],
				r: ['0', '704'],
				s: ['0', '2106'],
			},
			leaves: {g: ['704'], h: ['2106'], i: ['0', '1', '2', '3'], k: ['990']},
			next: {i: ['0']},
		};
		for (const [name, args] of [
			['leaves', []],
			['next', [0n]],
		] as const)
			await using(run(name, [...args]), build, async (session) => {
				let count = 0;
				for (let step = 0; step < session.steps; step++) {
					const {variables, path} = await session.at(step);
					for (const [variable, value] of Object.entries(shown(variables)))
						if (typeof value === 'string') {
							count++;
							expect(expected[path[0].function!][variable]).toContain(value);
						}
				}
				expect(count).toBeGreaterThan(15);
			});
	});

	it('shows what was written after a call that was undone', async () => {
		await using(run('caught'), build, async (session) => {
			const {state} = await session.at(await at(session, 'after caught'));
			if (process.env.SHOW) console.log(name, state);
			neverWrong(shown(state), {total: '5'});
		});
	});

	it('gives no reason that is not the one', async () => {
		await using(run('pay', [], 2n), build, async (session) => {
			expect(session.failure!.reason).toBe('it reverted, and did not say why');
		});
		await using(run('noCode', [false]), build, async (session) => {
			expect(session.failure!.reason).toBe('it reverted, and did not say why');
		});
		await using(
			run('noAnswer', [`0x${'77'.repeat(20)}`, 5n]),
			build,
			async (session) => {
				expect(session.failure!.reason).toBe(
					'it reverted, and did not say why',
				);
			},
		);
		await using(run('braces', [], 2n), build, async (session) => {
			expect(session.failure!.reason).toMatch(
				/ETH was sent, and it takes none/,
			);
		});
	});

	it('reads no item past the end, however its index is written', async () => {
		await using(run('pay', [], 2n), build, async (session) => {
			const {step} = session.failure!;
			expect(await session.read(step, 'list[0x1]')).toMatchObject({
				value: '200',
			});
			for (const path of [
				'list[0x2]',
				'list[ 2 ]',
				'list[+2]',
				'list[002]',
				'list[0X2]',
			])
				await expect(session.read(step, path)).rejects.toThrow();
			await expect(session.read(step, 'total é')).rejects.toThrow();
			expect(await session.read(step, 'total')).toMatchObject({value: '9'});
		});
	});
});
