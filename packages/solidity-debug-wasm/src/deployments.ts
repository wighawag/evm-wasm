/**
 * The sources of contracts that are deployed, from the records rocketh and hardhat-deploy
 * keep of them. For Node only.
 *
 * A record holds the metadata solc wrote for the contract, which has its settings and,
 * when asked for, the text of its sources. It has no source map, so each is compiled
 * again, by the very solc it names. What comes out is the contract that is deployed,
 * whatever the project has become since, and proxies that came compiled in a package are
 * among them.
 */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {digits} from './hex.js';
import {
	mergeSources,
	sourcesOfSolc,
	type CompilerSettings,
	type SolcInput,
	type SolcOutput,
	type SoliditySources,
} from './sources.js';

/** Runs one version of solc, such as `0.8.28+commit.7893614a`, on its standard JSON. */
export type RunSolc = (version: string, input: string) => Promise<string>;

export interface DeploymentsOptions {
	/** Where rocketh writes the records of one network: `deployments/sepolia`. */
	folder: string;
	/** Defaults to the official build of that version, downloaded once and checked. */
	solc?: RunSolc;
	/** Where downloads and what was compiled are kept. Defaults to one in the home. */
	cache?: string;
}

export interface DeployedSources {
	sources: SoliditySources;
	/** The records that gave none, and why. */
	skipped: {record: string; why: string}[];
}

interface Metadata {
	language: string;
	compiler: {version: string};
	settings: CompilerSettings & {
		compilationTarget: Record<string, string>;
		libraries?: Record<string, string>;
	};
	sources: Record<string, {content?: string}>;
}

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

function write(file: string, content: string | Uint8Array) {
	// whole or not at all: another process may read it
	const part = `${file}.${process.pid}.part`;
	writeFileSync(part, content);
	renameSync(part, file);
}

const FROM = 'https://binaries.soliditylang.org/bin/';

/** The JavaScript build, which is the same on every system. */
async function download(version: string, folder: string): Promise<string> {
	const file = join(folder, `soljson-v${version}.js`);
	if (existsSync(file)) return file;
	const get = async (path: string) => {
		const response = await fetch(FROM + path);
		if (!response.ok)
			throw new Error(`${FROM}${path} answered ${response.status}`);
		return response;
	};
	const {builds} = (await (await get('list.json')).json()) as {
		builds: {path: string; longVersion: string; sha256: string}[];
	};
	const build = builds.find(({longVersion}) => longVersion === version);
	if (!build) throw new Error(`there is no official build of solc ${version}`);
	const bytes = new Uint8Array(await (await get(build.path)).arrayBuffer());
	const hash = createHash('sha256').update(bytes).digest('hex');
	if (`0x${hash}` !== build.sha256)
		throw new Error(`solc ${version} is not what the list of builds says`);
	write(file, bytes);
	return file;
}

// In a process of its own: it takes hundreds of megabytes, and gives none back.
const RUN = `
const solc = require(process.argv[1]);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (part) => (input += part));
process.stdin.on('end', () => {
	const compile = solc.cwrap('solidity_compile', 'string', ['string', 'number', 'number']);
	process.stdout.write(compile(input, 0, 0));
});`;

const officialSolc =
	(folder: string): RunSolc =>
	async (version, input) => {
		const file = await download(version, folder);
		return new Promise((resolve, reject) => {
			const child = execFile(
				process.execPath,
				['-e', RUN, file],
				{maxBuffer: 1 << 30},
				(error, output) => (error ? reject(error) : resolve(output)),
			);
			child.stdin!.on('error', reject);
			child.stdin!.end(input);
		});
	};

const shown = (path: string) =>
	path.replace(/^project\//, '').replace(/^npm\//, 'node_modules/');

/** All of it, with the hash of the sources solc puts at its end. */
const isSameCode = (one: string, other: string) =>
	digits(one).toLowerCase() === digits(other).toLowerCase();

async function compile(
	metadata: Metadata,
	bytecode: string | undefined,
	solc: RunSolc,
): Promise<SoliditySources> {
	const {language, compiler, sources, settings} = metadata;
	if (language !== 'Solidity') throw new Error(`it is written in ${language}`);
	const {compilationTarget, libraries, ...others} = settings;
	const [[path, name]] = Object.entries(compilationTarget);
	const lacking = Object.keys(sources).filter(
		(file) => sources[file].content === undefined,
	);
	if (lacking.length > 0)
		throw new Error(
			`its metadata does not have the text of ${lacking[0]}. Compile with \`metadata: {useLiteralContent: true}\``,
		);
	// the metadata has them in one list, and solc takes them by file
	const linked: Record<string, Record<string, string>> = {};
	for (const [library, address] of Object.entries(libraries ?? {})) {
		const at = library.lastIndexOf(':');
		(linked[library.slice(0, Math.max(at, 0))] ??= {})[library.slice(at + 1)] =
			address;
	}
	const input = {
		language,
		sources: Object.fromEntries(
			Object.entries(sources).map(([file, {content}]) => [file, {content}]),
		),
		settings: {
			...others,
			libraries: linked,
			outputSelection: {
				[path]: {
					[name]: [
						'abi',
						'storageLayout',
						'evm.bytecode',
						'evm.deployedBytecode',
						'evm.methodIdentifiers',
					],
				},
				'*': {'': ['ast']},
			},
		},
	};
	const output = JSON.parse(
		await solc(compiler.version, JSON.stringify(input)),
	) as SolcOutput & {errors?: {severity: string; formattedMessage: string}[]};
	const contract = output.contracts?.[path]?.[name];
	if (!contract)
		throw new Error(
			output.errors?.find(({severity}) => severity === 'error')
				?.formattedMessage ?? 'solc gave nothing',
		);
	if (bytecode && !isSameCode(contract.evm?.bytecode?.object ?? '', bytecode))
		throw new Error('compiled again, it is not the code that was deployed');
	return sourcesOfSolc(
		{
			version: compiler.version,
			input: input as unknown as SolcInput,
			output: {...output, contracts: {[path]: {[name]: contract}}},
		},
		shown,
	);
}

/** The sources of the contracts that are deployed on a network. */
export async function readDeployments(
	options: DeploymentsOptions,
): Promise<DeployedSources> {
	const {folder} = options;
	const cache =
		options.cache ??
		join(
			process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'),
			'solidity-debug-wasm',
		);
	mkdirSync(cache, {recursive: true});
	const solc = options.solc ?? officialSolc(cache);
	const skipped: DeployedSources['skipped'] = [];
	// A contract behind a proxy is in two records: its own, and that of its address.
	const all = new Map<string, {record: string; bytecode?: string}>();
	for (const file of readdirSync(folder).sort()) {
		if (!file.endsWith('.json') || file.startsWith('.')) continue;
		const record = file.slice(0, -5);
		const {metadata, bytecode} = JSON.parse(
			readFileSync(join(folder, file), 'utf8'),
		) as {metadata?: string | object; bytecode?: string};
		if (!metadata) {
			skipped.push({record, why: 'its record has no metadata'});
			continue;
		}
		const text =
			typeof metadata === 'string' ? metadata : JSON.stringify(metadata);
		if (!all.has(text)) all.set(text, {record, bytecode});
	}
	const found: SoliditySources[] = [];
	for (const [text, {record, bytecode}] of all) {
		try {
			const key = createHash('sha256')
				.update(`1\n${text}\n${bytecode ?? ''}`)
				.digest('hex');
			const kept = join(cache, `${key}.json`);
			if (existsSync(kept)) {
				found.push(JSON.parse(readFileSync(kept, 'utf8')));
				continue;
			}
			const sources = await compile(JSON.parse(text), bytecode, solc);
			write(kept, JSON.stringify(sources));
			found.push(sources);
		} catch (error) {
			skipped.push({record, why: messageOf(error)});
		}
	}
	return {sources: mergeSources(found), skipped};
}
