/**
 * What the loader adds on its own: telling engines apart. Everything else it
 * does (encoding, decoding, state, isolation) is covered per engine by the suite
 * in `packages/revm-wasm/test`, which `evm2-wasm` runs too.
 *
 * The artifacts are read from the sibling packages by path. Depending on those
 * packages would be a cycle.
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

import {createEvm, createEvmSync} from '../src/index.js';

const artifact = (engine: string): Uint8Array<ArrayBuffer> =>
	new Uint8Array(
		readFileSync(
			fileURLToPath(
				new URL(`../../${engine}-wasm/wasm/${engine}.wasm`, import.meta.url),
			),
		),
	);
const ENGINES = ['revm', 'evm2'] as const;

describe('the engine is what the artifact says it is', () => {
	for (const engine of ENGINES) {
		it(`${engine}: name, version and revision`, () => {
			const evm = createEvmSync({wasm: artifact(engine)});
			expect(evm.engine).toBe(engine);
			expect(evm.engineVersion).toMatch(/^\d+\.\d+\.\d+$/);
			expect(evm.engineRevision).toMatch(/^[0-9a-f]{40}$/);
		});
	}

	it('evm2 does not report itself in the revm fields', () => {
		const {info} = createEvmSync({wasm: artifact('evm2')});
		expect(info.revm).toBeUndefined();
		expect(info.revmRev).toBeUndefined();
	});
});

describe('expectEngine', () => {
	for (const engine of ENGINES) {
		const other = engine === 'revm' ? 'evm2' : 'revm';

		it(`accepts ${engine} when ${engine} is expected`, async () => {
			const evm = await createEvm({
				wasm: artifact(engine),
				expectEngine: engine,
			});
			expect(evm.engine).toBe(engine);
		});

		it(`refuses ${other} when ${engine} is expected, naming both`, async () => {
			const options = {wasm: artifact(other), expectEngine: engine};
			const message = new RegExp(
				`^${engine}-wasm: this artifact is ${other} .*, not ${engine}`,
			);
			expect(() => createEvmSync(options)).toThrow(message);
			await expect(createEvm(options)).rejects.toThrow(message);
		});
	}
});

describe('errors name the package the user installed', () => {
	for (const engine of ENGINES) {
		it(engine, () => {
			const evm = createEvmSync({wasm: artifact(engine)});
			expect(() => evm.transact({returnState: false})).toThrow(
				new RegExp(`^${engine}-wasm: returnState:false`),
			);
		});
	}
});
