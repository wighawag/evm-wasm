import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, describe, expect, it, vi} from 'vitest';
import {readDeployments, type RunSolc} from '../src/deployments.js';

const root = mkdtempSync(join(tmpdir(), 'solidity-debug-deployments-'));
afterAll(() => rmSync(root, {recursive: true}));

let count = 0;
/** The records of a network, and a cache of their own. */
function network(records: Record<string, unknown>) {
	const folder = join(root, `${count++}`);
	mkdirSync(join(folder, 'deployments'), {recursive: true});
	for (const [name, record] of Object.entries(records))
		writeFileSync(join(folder, 'deployments', name), JSON.stringify(record));
	return {folder: join(folder, 'deployments'), cache: join(folder, 'cache')};
}

const metadata = (name: string, more: object = {}) =>
	JSON.stringify({
		language: 'Solidity',
		compiler: {version: '0.8.28+commit.7893614a'},
		settings: {
			compilationTarget: {[`project/src/${name}.sol`]: name},
			evmVersion: 'cancun',
			optimizer: {enabled: true, runs: 200},
			libraries: {'src/Lib.sol:Lib': `0x${'11'.repeat(20)}`},
		},
		sources: {[`project/src/${name}.sol`]: {content: `contract ${name} {}`}},
		...more,
	});

/** Gives a contract the code `aa` and one that says its name. */
const solc = () =>
	vi.fn<RunSolc>(async (_, input) => {
		const {sources} = JSON.parse(input);
		const [path] = Object.keys(sources);
		const name = /(\w+)\.sol$/.exec(path)![1];
		const code = (object: string) => ({object, sourceMap: '0:1:0:-'});
		return JSON.stringify({
			sources: {[path]: {id: 0}},
			contracts: {
				[path]: {
					[name]: {
						abi: [],
						evm: {bytecode: code('aa'), deployedBytecode: code('bb')},
					},
					Other: {abi: [], evm: {deployedBytecode: code('cc')}},
				},
			},
		});
	});

describe('the records of what is deployed', () => {
	it('gives each contract, compiled as its metadata says', async () => {
		const run = solc();
		const {sources, skipped} = await readDeployments({
			...network({
				'.chain': {chainId: '1'},
				// a contract behind a proxy: its own record, and that of its address
				'Game.json': {metadata: metadata('Game'), bytecode: '0xAA'},
				'Game_Implementation.json': {
					metadata: metadata('Game'),
					bytecode: '0xAA',
				},
				'Game_Proxy.json': {metadata: metadata('Proxy'), bytecode: '0xaa'},
			}),
			solc: run,
		});
		expect(skipped).toEqual([]);
		expect(
			sources.compilations.flatMap(({contracts}) =>
				contracts.map(({path, name}) => `${path}:${name}`),
			),
		).toEqual(['src/Game.sol:Game', 'src/Proxy.sol:Proxy']);
		expect(sources.texts).toContain('contract Game {}');
		expect(run).toHaveBeenCalledTimes(2);
		const [version, input] = run.mock.calls[0];
		expect(version).toBe('0.8.28+commit.7893614a');
		const {settings} = JSON.parse(input);
		expect(settings).toMatchObject({
			evmVersion: 'cancun',
			optimizer: {enabled: true, runs: 200},
			libraries: {'src/Lib.sol': {Lib: `0x${'11'.repeat(20)}`}},
		});
		// solc refuses it
		expect(settings).not.toHaveProperty('compilationTarget');
	});

	it('compiles each once', async () => {
		const run = solc();
		const options = {
			...network({'Game.json': {metadata: metadata('Game'), bytecode: '0xaa'}}),
			solc: run,
		};
		const first = await readDeployments(options);
		expect(await readDeployments(options)).toEqual(first);
		expect(run).toHaveBeenCalledOnce();
	});

	it('leaves out what it cannot be sure of, and says why', async () => {
		const {sources, skipped} = await readDeployments({
			...network({
				'Bare.json': {bytecode: '0xaa'},
				'Changed.json': {metadata: metadata('Changed'), bytecode: '0xab'},
				'Hashed.json': {
					metadata: metadata('Hashed', {
						sources: {'project/src/Hashed.sol': {keccak256: '0x12'}},
					}),
				},
				'Vyper.json': {metadata: metadata('Vyper', {language: 'Vyper'})},
				'Fine.json': {metadata: metadata('Fine'), bytecode: '0xaa'},
			}),
			solc: solc(),
		});
		expect(sources.compilations).toHaveLength(1);
		expect(skipped).toMatchObject([
			{record: 'Bare', why: expect.stringContaining('no metadata')},
			{record: 'Changed', why: expect.stringContaining('not the code')},
			{record: 'Hashed', why: expect.stringContaining('useLiteralContent')},
			{record: 'Vyper', why: expect.stringContaining('Vyper')},
		]);
	});

	it('goes on without a contract whose solc cannot be had', async () => {
		const {sources, skipped} = await readDeployments({
			...network({'Game.json': {metadata: metadata('Game')}}),
			solc: async () => {
				throw new Error('no network');
			},
		});
		expect(sources.compilations).toEqual([]);
		expect(skipped).toEqual([{record: 'Game', why: 'no network'}]);
	});
});
