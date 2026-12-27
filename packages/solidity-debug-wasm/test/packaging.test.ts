import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {openSession} from '../src/index.js';
import {builds, callTo, creation} from './fixtures/contracts.js';
import {Chain} from './rig.js';

const folder = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
const artifact = join(folder, 'wasm', 'solidity_debug.wasm');

describe('the published tarball', () => {
	it('includes the artifact, and exposes it', () => {
		expect(pkg.files).toContain('wasm/solidity_debug.wasm');
		expect(pkg.exports['./solidity_debug.wasm']).toBe(
			'./wasm/solidity_debug.wasm',
		);
	});

	it('credits SolDB with its licence, and says it is unofficial', () => {
		expect(existsSync(join(folder, 'LICENSE'))).toBe(true);
		expect(pkg.files).toContain('NOTICE');
		const notice = readFileSync(join(folder, 'NOTICE'), 'utf8');
		expect(notice).toContain('https://github.com/walnuthq/soldb');
		expect(notice).toContain('Permission is hereby granted, free of charge');
		expect(notice).toContain('Pinned version: 0.4.8');
		expect(pkg.description).toContain('UNOFFICIAL');
	});

	it('needs nothing at run time', () => {
		expect(pkg.dependencies).toBeUndefined();
	});

	it('loads from its wasm-url entry, through a Response as a browser would', async () => {
		const {wasmUrl} = await import('../src/wasm-url.js');
		expect(fileURLToPath(wasmUrl)).toBe(artifact);
		const chain = new Chain();
		const vault = chain.run(null, creation(builds.plain, 'Vault')).created;
		const {recorded} = chain.run(
			vault,
			callTo(builds.plain, 'Vault', 'take', [500n]),
		);
		const session = await openSession(recorded, {
			wasm: new Response(readFileSync(artifact), {
				headers: {'content-type': 'application/wasm'},
			}),
		});
		// the error names itself, with no source at all
		expect(session.failure!.error).toBe('Vault: too much');
		expect((await session.at(0)).noSource).toBe('no sources were given');
		session.close();
	});
});

describe('the artifact', () => {
	it('imports nothing', () => {
		const module = new WebAssembly.Module(readFileSync(artifact));
		expect(WebAssembly.Module.imports(module)).toEqual([]);
	});

	it('stays within its budget', () => {
		const gzipped = execFileSync('gzip', ['-9', '-c', artifact], {
			maxBuffer: 1 << 26,
		});
		// 228,938 bytes on 2026-12-27. A page loads it when a person asks to debug.
		expect(gzipped.length).toBeLessThan(232_000);
	});
});
