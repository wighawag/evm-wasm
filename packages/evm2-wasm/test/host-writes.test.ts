/**
 * The recorded outcomes prove what evm2 REPORTS. This proves what it WRITES: the
 * corpus runs through both artifacts, each over its own store, and the stores
 * must end up the same. The two engines commit through different code
 * (`crates/core` and `crates-evm2`), and a host only ever keeps the writes.
 */
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createEvmSync, encodeRequest, Flags} from 'evm-wasm-loader';
import {describe, expect, it} from 'vitest';

import {buildStore, callToOptions} from '../../revm-wasm/test/corpus.js';
import {
	FIXTURE_DIR,
	loadFixture,
	tohex,
} from '../../revm-wasm/test/fixture-runner.js';

const packages = join(FIXTURE_DIR, '..', '..');
const artifact = (engine: string) =>
	new WebAssembly.Module(
		readFileSync(join(packages, `${engine}-wasm`, 'wasm', `${engine}.wasm`)),
	);
const revm = artifact('revm');
const evm2 = artifact('evm2');

function finalStores(wasm: WebAssembly.Module, fixture: string) {
	return loadFixture(fixture).map((group) => {
		const state = buildStore(group);
		const chainId = BigInt(group.chain_id ?? 1);
		const evm = createEvmSync({wasm, state, spec: group.spec, chainId});
		for (const call of group.calls) {
			let flags = 0;
			if (call.create) flags |= Flags.CREATE;
			if (call.commit) flags |= Flags.COMMIT;
			if (call.check_nonce) flags |= Flags.CHECK_NONCE;
			evm.executeRaw(
				encodeRequest(
					callToOptions(group, call),
					{spec: group.spec, chainId, block: {}},
					flags,
				),
			);
		}
		return {
			accounts: [...state.accounts]
				.map(([k, a]) => [k, a.balance, a.nonce, tohex(a.codeHash)])
				.sort(),
			storage: [...state.storage]
				.flatMap(([k, slots]) =>
					[...slots].map(([s, v]) => `${k}/${s}=${tohex(v)}`),
				)
				.sort(),
		};
	});
}

describe('evm2 leaves the host in the state revm leaves it in', () => {
	const fixtures = readdirSync(join(FIXTURE_DIR, 'expected')).map((f) =>
		f.replace(/\.json$/, ''),
	);
	for (const fixture of fixtures) {
		it(fixture, () => {
			expect(finalStores(evm2, fixture)).toEqual(finalStores(revm, fixture));
		});
	}

	it('and the corpus does write', () => {
		const before = loadFixture('commit').map(
			(g) => buildStore(g).accounts.size,
		);
		const after = finalStores(evm2, 'commit').map((s) => s.accounts.length);
		expect(after).not.toEqual(before);
	});
});
