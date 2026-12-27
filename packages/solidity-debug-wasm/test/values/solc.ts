/** Official builds of solc, downloaded once. */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {SolcInput, SolcOutput} from '../../src/sources.js';

const FOLDER =
	process.env.SOLC_FOLDER ?? join(tmpdir(), 'solidity-debug-wasm-solc');
const FROM = 'https://binaries.soliditylang.org/linux-amd64/';

interface Build {
	path: string;
	version: string;
	sha256: string;
}
let list:
	Promise<{releases: Record<string, string>; builds: Build[]}> | undefined;
const downloads = new Map<string, Promise<string>>();

export function solcPath(version: string): Promise<string> {
	let path = downloads.get(version);
	if (!path) downloads.set(version, (path = download(version)));
	return path;
}

async function download(version: string): Promise<string> {
	const path = join(FOLDER, `solc-${version}`);
	if (existsSync(path)) return path;
	mkdirSync(FOLDER, {recursive: true});
	list ??= fetch(`${FROM}list.json`).then((r) => r.json());
	const {releases, builds} = await list;
	const build = builds.find((b) => b.path === releases[version]);
	if (!build) throw new Error(`there is no solc ${version}`);
	const bytes = new Uint8Array(
		await (await fetch(FROM + build.path)).arrayBuffer(),
	);
	const hash = createHash('sha256').update(bytes).digest('hex');
	if (`0x${hash}` !== build.sha256)
		throw new Error(`solc ${version} is not what the list says`);
	writeFileSync(`${path}.part`, bytes);
	chmodSync(`${path}.part`, 0o755);
	renameSync(`${path}.part`, path);
	return path;
}

export interface SolcError {
	severity: string;
	formattedMessage: string;
}

export async function compile(
	version: string,
	sources: Record<string, string>,
	settings: SolcInput['settings'] = {},
): Promise<{
	version: string;
	input: SolcInput;
	output: SolcOutput & {errors?: SolcError[]};
}> {
	const path = await solcPath(version);
	const input: SolcInput = {
		sources: Object.fromEntries(
			Object.entries(sources).map(([name, content]) => [name, {content}]),
		),
		settings: {
			...settings,
			outputSelection: {
				'*': {
					'*': [
						'abi',
						'storageLayout',
						'evm.bytecode',
						'evm.deployedBytecode',
						'evm.methodIdentifiers',
					],
					'': ['ast'],
				},
			},
		} as SolcInput['settings'],
	};
	const text = await new Promise<string>((resolve, reject) => {
		const child = execFile(
			path,
			['--standard-json'],
			{maxBuffer: 1 << 30},
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
		child.stdin!.end(JSON.stringify({language: 'Solidity', ...input}));
	});
	return {version, input, output: JSON.parse(text)};
}

export const readSource = (url: URL) => readFileSync(url, 'utf8');
