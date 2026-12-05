/**
 * SPIKE (spike/evm2): run the recorded corpus through BOTH the shipped revm
 * artifact and the evm2 artifact (`spikes/evm2/out/evm2.wasm`, same ABI), and
 * compare what a consumer can observe.
 *
 * Not a byte comparison: the evm2 outcome lists only accounts a transaction
 * touched, whereas revm also lists accounts it merely loaded. So the revm side
 * is normalised to touched accounts, and the final committed store of every
 * group is compared as well (which is what the node actually keeps).
 */
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

import {createRevmSync} from '../src/instance.js';
import {decodeOutcome} from '../src/outcome.js';
import {encodeRequest, Flags} from '../src/request.js';
import {buildStore, callToOptions, tohex} from './corpus.js';
import {FIXTURE_DIR, loadFixture} from './fixture-runner.js';

const EVM2_PATH =
	process.env.EVM2_WASM ?? join(FIXTURE_DIR, '..', '..', '..', 'spikes', 'evm2', 'out', 'evm2.wasm');

const FIXTURES = ['correctness', 'precompiles', 'bls', 'bench', 'logs', 'fees', 'commit', 'accesslist', 'typed'];

function view(blob: Uint8Array) {
	const o = decodeOutcome(blob);
	const accounts = (o.stateChanges ?? [])
		.filter((a) => a.touched)
		.map((a) => ({
			address: tohex(a.address),
			deleted: a.deleted,
			created: a.created,
			...(a.deleted
				? {}
				: {balance: a.balance.toString(), nonce: a.nonce.toString(), codeHash: tohex(a.codeHash)}),
			code: a.code ? tohex(a.code) : undefined,
			storage: a.storage.map((s) => `${tohex(s.slot)}=${tohex(s.value)}`).sort(),
		}))
		.sort((a, b) => a.address.localeCompare(b.address));
	return {
		status: o.status,
		gasUsed: o.gasUsed.toString(),
		gasRefunded: o.gasRefunded.toString(),
		returnData: o.status === 'success' || o.status === 'revert' ? tohex(o.returnData) : '',
		error: o.error !== undefined ? 'validation-error' : undefined,
		logs: (o.logs ?? []).map((l) => ({
			address: tohex(l.address),
			topics: l.topics.map(tohex),
			data: tohex(l.data),
		})),
		bloom: o.logsBloom ? tohex(o.logsBloom) : undefined,
		effectiveGasPrice: o.effectiveGasPrice.toString(),
		blobGasUsed: o.blobGasUsed.toString(),
		blobGasPrice: o.blobGasPrice.toString(),
		accounts,
	};
}

function dumpStore(store: ReturnType<typeof buildStore>) {
	const accounts = [...store.accounts.entries()]
		.map(([k, v]) => `${k}:${v.balance}:${v.nonce}:${tohex(v.codeHash)}`)
		.sort();
	const storage = [...store.storage.entries()]
		.flatMap(([k, m]) => [...m.entries()].map(([s, v]) => `${k}/${s}=${tohex(v)}`))
		.filter((e) => !/=0+$/.test(e))
		.sort();
	return {accounts, storage};
}

function run(wasm: Uint8Array, name: string) {
	const out: {name: string; view: ReturnType<typeof view>; raw: string}[] = [];
	const finals: ReturnType<typeof dumpStore>[] = [];
	for (const group of loadFixture(name)) {
		const state = buildStore(group);
		const chainId = BigInt(group.chain_id ?? 1);
		const evm = createRevmSync({wasm, state, spec: group.spec, chainId});
		for (const call of group.calls) {
			let flags = 0;
			if (call.create) flags |= Flags.CREATE;
			if (call.commit) flags |= Flags.COMMIT;
			if (call.check_nonce) flags |= Flags.CHECK_NONCE;
			const blob = evm.executeRaw(
				encodeRequest(callToOptions(group, call), {spec: group.spec, chainId, block: {}}, flags),
			);
			let v: ReturnType<typeof view>;
			try {
				v = view(blob);
			} catch (e) {
				v = {status: `DECODE-FAIL ${e}`} as never;
			}
			out.push({name: call.name, view: v, raw: tohex(blob).slice(0, 400)});
		}
		finals.push(dumpStore(state));
	}
	return {out, finals};
}

describe.skipIf(!existsSync(EVM2_PATH))('evm2 artifact vs shipped revm artifact', () => {
	// Read directly: REVM_WASM_PATH may point wasmBytes() at evm2 itself.
	const revm = new Uint8Array(readFileSync(join(FIXTURE_DIR, '..', 'wasm', 'revm.wasm')));
	const evm2 = new Uint8Array(readFileSync(EVM2_PATH));
	it('really is two different engines', () => {
		const info = (w: Uint8Array) => createRevmSync({wasm: w, state: buildStore({accounts: {}} as never)}).info.build;
		expect(info(evm2)).toMatch(/\+engine=evm2$/);
		expect(info(revm)).not.toMatch(/evm2/);
	});
	for (const name of FIXTURES) {
		it(name, () => {
			const a = run(revm, name);
			const b = run(evm2, name);
			const diffs: string[] = [];
			for (let i = 0; i < a.out.length; i++) {
				const x = a.out[i];
				const y = b.out[i];
				for (const k of Object.keys(x.view) as (keyof ReturnType<typeof view>)[]) {
					const xv = JSON.stringify(x.view[k]);
					const yv = JSON.stringify(y.view?.[k]);
					if (xv !== yv) diffs.push(`${x.name}.${k}: revm=${xv.slice(0, 300)} evm2=${(yv ?? '').slice(0, 300)}`);
				}
			}
			a.finals.forEach((f, i) => {
				const g = b.finals[i];
				if (JSON.stringify(f) !== JSON.stringify(g))
					diffs.push(`group ${i} final store: revm=${JSON.stringify(f).slice(0, 600)} evm2=${JSON.stringify(g).slice(0, 600)}`);
			});
			console.log(`${name}: ${a.out.length} calls compared, ${a.out.filter((c) => c.view.status === 'success').length} succeeded`);
			if (diffs.length) console.log(`--- ${name}: ${diffs.length} diffs\n` + diffs.join('\n'));
			expect(diffs).toEqual([]);
		});
	}
});
