import {expect, test} from '@playwright/test';
import {mountHarness} from 'playwright-browser-harness';
import {fileURLToPath} from 'node:url';
import {lineOf} from '../fixtures/contracts.js';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

test('opens a failure on its line, in a real browser', async ({page}, {
	project,
}) => {
	const harness = await mountHarness(page, {
		cut: at('cut.ts'),
		coi: false,
		assets: [at('../../wasm/solidity_debug.wasm')],
	});
	const {results, errors, timings} = await harness.run({
		phase: 'once',
		params: {},
	});
	await harness.dispose();
	console.log(
		`[${project.name}] ${timings.map((t) => `${t.label} ${t.ms.toFixed(0)} ms`)}`,
	);
	expect(errors).toEqual([]);
	expect(results).toMatchObject({
		error: 'Vault: too much',
		line: lineOf('Failures.sol', '"Vault: too much"'),
		variables: [{name: 'amount', type: 'uint256', value: '1000'}],
		path: ['_check', 'take', 'nestedRequire', 'fallback'],
	});
});
