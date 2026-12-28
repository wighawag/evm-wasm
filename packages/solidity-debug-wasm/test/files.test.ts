import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {build} from 'vite';
import {afterAll, describe, expect, it} from 'vitest';
import {
	readForge,
	readHardhat,
	readProject,
	stampOf,
	warningsOf,
	writeSources,
} from '../src/files.js';
import {findContract} from '../src/match.js';
import {
	mergeSources,
	type CompilerSettings,
	type SoliditySources,
} from '../src/sources.js';

const made: string[] = [];
afterAll(() => made.forEach((folder) => rmSync(folder, {recursive: true})));
function project(files: Record<string, unknown>) {
	const root = mkdtempSync(join(tmpdir(), 'solidity-debug-'));
	made.push(root);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), {recursive: true});
		writeFileSync(
			join(root, path),
			typeof content === 'string' ? content : JSON.stringify(content),
		);
	}
	return root;
}

const code = (object: string, sourceMap = '0:1:0:-') => ({object, sourceMap});
const contract = (object: string) => ({
	abi: [],
	evm: {
		bytecode: code(`aa${object}`),
		deployedBytecode: code(object),
		methodIdentifiers: {},
	},
	storageLayout: {storage: [], types: {}},
});
const names = ({compilations}: SoliditySources) =>
	compilations.flatMap(({contracts}) =>
		contracts.map(({path, name}) => `${path}:${name}`),
	);

describe('Hardhat 3', () => {
	const info = (id: string, object: string) => ({
		[`artifacts/build-info/${id}.json`]: {
			solcVersion: '0.8.28',
			input: {
				settings: {},
				sources: {
					'project/src/Game.sol': {content: `contract Game { /* ${id} */ }`},
					'project/src/Game.t.sol': {content: 'contract GameTest {}'},
					'npm/lib@1.0.0/Lib.sol': {content: 'contract Base {}'},
				},
			},
		},
		[`artifacts/build-info/${id}.output.json`]: {
			output: {
				sources: {
					'project/src/Game.sol': {id: 0},
					'project/src/Game.t.sol': {id: 1},
					'npm/lib@1.0.0/Lib.sol': {id: 2},
				},
				contracts: {
					'project/src/Game.sol': {Game: contract(object)},
					'project/src/Game.t.sol': {GameTest: contract('99')},
					'npm/lib@1.0.0/Lib.sol': {Base: contract('77')},
				},
			},
		},
	});
	const artifact = (id: string) => ({
		contractName: 'Game',
		sourceName: 'src/Game.sol',
		inputSourceName: 'project/src/Game.sol',
		buildInfoId: id,
	});

	it('reads the build its artifacts are of, without tests', () => {
		const root = project({
			...info('old', '6001'),
			...info('new', '6002'),
			'artifacts/src/Game.sol/Game.json': artifact('new'),
		});
		const sources = readHardhat({root})!;
		expect(names(sources)).toContain('src/Game.sol:Game');
		expect(names(sources).join()).not.toMatch(/GameTest/);
		expect(sources.texts.join()).toContain('/* new */');
		expect(sources.texts.join()).not.toMatch(/old|GameTest/);
		expect(findContract(sources, '6002', false)).toHaveProperty('contract');
		expect(findContract(sources, '6001', false)).toBe('none');
		expect(readProject({root})).toEqual(sources);
	});

	it('takes a contract that two builds hold for one, whatever number they give its file', () => {
		// one with the tests, which come first, and one without
		const build = (
			id: number,
			map: string,
			text = 'contract A {}',
		): SoliditySources => ({
			format: 'solidity-debug-sources',
			version: 1,
			texts: [text],
			compilations: [
				{
					compiler: 'solc',
					version: '0.8.28',
					settings: {},
					files: {
						...(id > 0 && {0: ['test/A.t.sol'] as [string]}),
						[id]: ['src/A.sol', 0],
					},
					contracts: [
						{
							path: 'src/A.sol',
							name: 'A',
							abi: [],
							deployed: {object: '6001', sourceMap: map},
						},
					],
				},
			],
		});
		const found = (...builds: SoliditySources[]) =>
			findContract(mergeSources(builds), '6001', false);
		// what the compiler wrote itself has the number after the last, and other places
		const [one, other] = [
			'0:9:1:-:0;5:1;;0:0:2;1:1:-1',
			'0:9:0:-:0;5:1;;7:3:1;1:1:-1',
		];
		expect(found(build(1, one), build(0, other))).toHaveProperty('contract');
		expect(found(build(1, one), build(0, other, 'contract B {}'))).toBe(
			'several',
		);
		expect(found(build(1, one), build(0, other.replace(';5:1', ';6:1')))).toBe(
			'several',
		);
	});

	it('is nothing without a build', () => {
		expect(readHardhat({root: project({})})).toBeUndefined();
		expect(() => readProject({root: project({})})).toThrow(
			/nothing is compiled/,
		);
	});
});

describe('forge', () => {
	const artifact = (
		path: string,
		name: string,
		object: string,
		id: number,
	) => ({
		abi: [],
		bytecode: code(`0xaa${object}`),
		deployedBytecode: code(`0x${object}`),
		methodIdentifiers: {},
		storageLayout: {storage: [], types: {}},
		metadata: {
			compiler: {version: '0.8.28+commit.7893614a'},
			settings: {
				compilationTarget: {[path]: name},
				optimizer: {enabled: false},
			},
			sources: {[path]: {content: `contract ${name} {}`}},
		},
		id,
	});
	const cached = (path: string, out: string, build_id: string) => ({
		[path]: {
			artifacts: {A: {'0.8.28': {default: {path: out, build_id}}}},
		},
	});

	it('reads artifacts of several runs, each with its own numbers', () => {
		const root = project({
			'foundry.toml': '',
			'out/A.sol/A.json': artifact('src/A.sol', 'A', '6001', 0),
			'out/B.sol/B.json': artifact('src/B.sol', 'B', '6002', 0),
			'out/A.t.sol/ATest.json': artifact('test/A.t.sol', 'ATest', '6003', 1),
			'out/build-info/one.json': {
				source_id_to_path: {0: 'src/A.sol', 1: 'test/A.t.sol'},
			},
			'out/build-info/two.json': {source_id_to_path: {0: 'src/B.sol'}},
			'cache/solidity-files-cache.json': {
				files: {
					...cached('src/A.sol', 'A.sol/A.json', 'one'),
					...cached('src/B.sol', 'B.sol/B.json', 'two'),
					...cached('test/A.t.sol', 'A.t.sol/ATest.json', 'one'),
				},
			},
		});
		const sources = readForge({root})!;
		expect(names(sources).sort()).toEqual(['src/A.sol:A', 'src/B.sol:B']);
		for (const {files, contracts} of sources.compilations)
			expect(files[0][0]).toBe(contracts[0].path);
		expect(readProject({root})).toEqual(sources);
	});
});

const sources = (
	settings: CompilerSettings,
	storage?: unknown,
): SoliditySources =>
	({
		format: 'solidity-debug-sources',
		version: 1,
		texts: ['contract SECRET_SOURCE {}'],
		compilations: [
			{
				compiler: 'solc',
				version: '0.8.28',
				settings,
				files: {0: ['src/A.sol', 0]},
				contracts: [
					{
						name: 'A',
						path: 'src/A.sol',
						deployed: {object: '60', sourceMap: '0:1:0:-'},
						storage,
					},
				],
			},
		],
	}) as unknown as SoliditySources;

describe('a project that is compiled again', () => {
	it('has another stamp, and is not written when nothing changed', () => {
		const file = 'artifacts/build-info/a.json';
		const root = project({[file]: {a: 1}});
		const before = stampOf({root});
		expect(stampOf({root})).toBe(before);
		writeFileSync(join(root, file), '{"a": 22}');
		expect(stampOf({root})).not.toBe(before);
		// what says which build it is of, and is written after it
		const between = stampOf({root});
		mkdirSync(join(root, 'artifacts/src'), {recursive: true});
		writeFileSync(join(root, 'artifacts/src/A.json'), '{}');
		expect(stampOf({root})).not.toBe(between);
		const folder = join(root, 'generated');
		writeSources(sources({}), {folder});
		const written = statSync(join(folder, 'sources.json'));
		writeSources(sources({}), {folder});
		expect(statSync(join(folder, 'sources.json')).mtimeMs).toBe(
			written.mtimeMs,
		);
	});
});

describe('warnings', () => {
	it('has none for a build that shows all', () => {
		expect(warningsOf(sources({}, {storage: [], types: {}}))).toEqual([]);
	});
	it('says what will not be shown, and what to change', () => {
		const said = warningsOf(sources({optimizer: {enabled: true}}));
		expect(said).toHaveLength(2);
		expect(said[0]).toMatch(/variables of 1 of 1 contracts.*optimizer/);
		expect(said[1]).toMatch(/storageLayout/);
	});
});

/** An app that loads the sources, as Vite builds it. */
async function bundle(folder: string, mode: 'development' | 'production') {
	const root = join(folder, '..');
	writeFileSync(
		join(root, 'app.js'),
		`import {sources} from './generated/index.js'; globalThis.found = sources;`,
	);
	// Vite takes DEV from NODE_ENV, which vitest sets to `test`
	const before = process.env.NODE_ENV;
	process.env.NODE_ENV = mode;
	try {
		const built = await build({
			root,
			mode,
			logLevel: 'silent',
			configFile: false,
			build: {write: false, rollupOptions: {input: join(root, 'app.js')}},
		});
		return [built]
			.flat()
			.flatMap((one) => ('output' in one ? one.output : []))
			.map((file) => (file.type === 'chunk' ? file.code : String(file.source)))
			.join('\n');
	} finally {
		process.env.NODE_ENV = before;
	}
}

describe('what an app loads', () => {
	it('is there in development, and never in a production build', async () => {
		const folder = join(project({}), 'generated');
		writeSources(sources({}), {folder});
		expect(await bundle(folder, 'development')).toContain('SECRET_SOURCE');
		const production = await bundle(folder, 'production');
		expect(production).not.toContain('SECRET_SOURCE');
		expect(production).not.toContain('solidity-debug-sources');
	});

	it('is in a production build when the app says so', async () => {
		const folder = join(project({}), 'generated');
		writeSources(sources({}), {folder, inProduction: true});
		expect(await bundle(folder, 'production')).toContain('SECRET_SOURCE');
		expect(readFileSync(join(folder, 'index.js'), 'utf8')).toMatch(
			/production builds hold/,
		);
	});
});
