/**
 * The sources of a project, from the folders Hardhat or forge wrote. For Node only.
 */
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {filesOf, trustOf} from './match.js';
import {
	mergeSources,
	sourcesOfForge,
	sourcesOfHardhat,
	type ForgeArtifact,
	type SolcInput,
	type SolcOutput,
	type SoliditySources,
} from './sources.js';

export interface ProjectOptions {
	/** The project's folder. Defaults to the current one. */
	root?: string;
	/** Hardhat's artifacts, from the root. Defaults to `artifacts`. */
	artifacts?: string;
	/** forge's output, from the root. Defaults to `out`. */
	out?: string;
	/** forge's cache, from the root. Defaults to `cache`. */
	cache?: string;
	/**
	 * Which contracts are kept, by the path of their file. By default all but tests and
	 * scripts (`.t.sol`, `.s.sol`, `test/`, forge-std).
	 */
	isKept?: (path: string) => boolean;
}

const isNoTest = (path: string) =>
	!/\.[ts]\.sol$|(^|\/)(test|tests)\/|(^|\/)forge-std[@/]/.test(path);

function readJSON<T>(file: string): T | undefined {
	try {
		return JSON.parse(readFileSync(file, 'utf8')) as T;
	} catch {
		return undefined;
	}
}

function jsonFiles(folder: string): string[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder, {recursive: true, withFileTypes: true})
		.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
		.map((entry) => join(entry.parentPath, entry.name))
		.sort();
}

/** Only the contracts kept, and the texts of the files that are left. */
function keep(
	sources: SoliditySources,
	isKept: (path: string, name: string) => boolean,
): SoliditySources {
	return mergeSources([
		{
			...sources,
			compilations: sources.compilations
				.map((compilation) => {
					const contracts = compilation.contracts.filter((contract) =>
						isKept(contract.path, contract.name),
					);
					const used = new Set(
						contracts.flatMap(({path, deployed, creation}) => [
							...filesOf(deployed.sourceMap),
							...filesOf(creation?.sourceMap ?? ''),
							...Object.keys(compilation.files).filter(
								(id) => compilation.files[id][0] === path,
							),
						]),
					);
					return {
						...compilation,
						contracts,
						files: Object.fromEntries(
							Object.entries(compilation.files).map(([id, file]) => [
								id,
								// a source map may name it, and nothing kept is in it
								used.has(id) || isNoTest(file[0]) ? file : [file[0]],
							]),
						) as typeof compilation.files,
					};
				})
				.filter(({contracts}) => contracts.length > 0),
		},
	]);
}

/** What Hardhat compiled last, or `undefined` when it compiled nothing here. */
export function readHardhat(
	options: ProjectOptions = {},
): SoliditySources | undefined {
	const {root = '.', artifacts = 'artifacts', isKept = isNoTest} = options;
	const folder = resolve(root, artifacts);
	const infos = join(folder, 'build-info');
	if (!existsSync(infos)) return undefined;
	// Builds that are over stay in build-info. An artifact says which one it is of.
	const current = new Map<string, Set<string>>();
	for (const file of jsonFiles(folder)) {
		if (file.startsWith(infos + sep)) continue;
		const artifact = readJSON<{
			buildInfoId?: string;
			inputSourceName?: string;
			sourceName?: string;
			contractName?: string;
		}>(file);
		// Hardhat 2 says it in a file beside the artifact
		const debug = readJSON<{buildInfo?: string}>(
			file.replace(/\.json$/, '.dbg.json'),
		);
		const id =
			artifact?.buildInfoId ??
			(debug?.buildInfo && basename(debug.buildInfo, '.json'));
		if (!artifact?.contractName || !id) continue;
		const of = current.get(id) ?? new Set<string>();
		current.set(id, of);
		of.add(
			`${artifact.inputSourceName ?? artifact.sourceName}:${artifact.contractName}`,
		);
	}
	const found: SoliditySources[] = [];
	for (const [id, contracts] of current) {
		const info = readJSON<{
			solcVersion: string;
			compilerType?: string;
			input: SolcInput;
			output?: SolcOutput;
		}>(join(infos, `${id}.json`));
		const output = readJSON<{output: SolcOutput}>(
			join(infos, `${id}.output.json`),
		);
		if (!info || !(output ?? info.output)) continue;
		// What an artifact is of, and what it imports: a proxy from a package has none.
		const project = new Set([...contracts].map((name) => name));
		const isOfProject = (path: string) =>
			path.startsWith('project/') || !path.startsWith('npm/');
		const all = sourcesOfHardhat(info, output);
		const names = new Map<string, string>();
		for (const [path, named] of Object.entries(
			(output?.output ?? info.output!).contracts ?? {},
		))
			for (const name of Object.keys(named))
				names.set(`${shown(path)}:${name}`, `${path}:${name}`);
		found.push(
			keep(all, (path, name) => {
				const full = names.get(`${path}:${name}`) ?? `${path}:${name}`;
				return isKept(path) && (project.has(full) || !isOfProject(full));
			}),
		);
	}
	return found.length > 0 ? mergeSources(found) : undefined;
}

const shown = (path: string) =>
	path.replace(/^project\//, '').replace(/^npm\//, 'node_modules/');

/** What forge compiled, or `undefined` when there is no `out/` with a build in it. */
export function readForge(
	options: ProjectOptions = {},
): SoliditySources | undefined {
	const {root = '.', out = 'out', cache = 'cache', isKept = isNoTest} = options;
	const folder = resolve(root, out);
	const infos = join(folder, 'build-info');
	if (!existsSync(infos)) return undefined;
	// The numbers in a source map are those of one run, and `out/` holds the artifacts
	// of several. forge's cache says which run each is of.
	const runs = new Map<string, string>();
	type Entry = {path?: string; build_id?: string};
	const known = readJSON<{
		files?: Record<
			string,
			{artifacts?: Record<string, Record<string, Record<string, Entry>>>}
		>;
	}>(resolve(root, cache, 'solidity-files-cache.json'));
	for (const {artifacts} of Object.values(known?.files ?? {}))
		for (const versions of Object.values(artifacts ?? {}))
			for (const profiles of Object.values(versions))
				for (const {path, build_id} of Object.values(profiles))
					if (path && build_id) runs.set(resolve(folder, path), build_id);
	const all = jsonFiles(infos);
	const onlyRun = all.length === 1 ? basename(all[0], '.json') : undefined;
	const numbers = new Map<string, Record<string, string> | undefined>();
	const idsOf = (file: string) => {
		const run = runs.get(file) ?? onlyRun;
		if (!run) return undefined;
		if (!numbers.has(run))
			numbers.set(
				run,
				readJSON<{source_id_to_path?: Record<string, string>}>(
					join(infos, `${run}.json`),
				)?.source_id_to_path,
			);
		return numbers.get(run);
	};
	const artifacts = jsonFiles(folder)
		.filter((file) => !file.startsWith(infos + sep))
		.flatMap((file) => {
			const artifact = readJSON<ForgeArtifact>(file);
			return artifact ? [{file, artifact}] : [];
		});
	const showPath = (path: string) => {
		const inPackage = path.lastIndexOf('node_modules/');
		if (inPackage > 0) return path.slice(inPackage);
		return isAbsolute(path) ? relative(resolve(root), path) : path;
	};
	const sources = keep(
		sourcesOfForge(artifacts, idsOf, () => undefined, showPath),
		isKept,
	);
	return sources.compilations.length > 0 ? sources : undefined;
}

/** What Hardhat or forge compiled, whichever is there. */
export function readProject(options: ProjectOptions = {}): SoliditySources {
	const root = resolve(options.root ?? '.');
	const isForge = existsSync(join(root, 'foundry.toml'));
	const readers = isForge ? [readForge, readHardhat] : [readHardhat, readForge];
	for (const read of readers) {
		const sources = read(options);
		if (sources) return sources;
	}
	throw new Error(
		`nothing is compiled in ${root}: no artifacts/build-info of Hardhat, and no out/build-info of forge`,
	);
}

/** Changes when Hardhat or forge has compiled something else. */
export function stampOf(options: ProjectOptions = {}): string {
	const {
		root = '.',
		artifacts = 'artifacts',
		out = 'out',
		cache = 'cache',
	} = options;
	// the artifacts too: they say which build they are of, and are written after it
	return [artifacts, out, cache]
		.flatMap((folder) => jsonFiles(resolve(root, folder)))
		.map((file) => {
			// it may be gone since it was listed
			const {mtimeMs = 0, size = 0} =
				statSync(file, {throwIfNoEntry: false}) ?? {};
			return `${file} ${mtimeMs} ${size}`;
		})
		.join('\n');
}

/** What a debugger will not be able to show, and what to change. One line each. */
export function warningsOf(sources: SoliditySources): string[] {
	const warnings: string[] = [];
	const all = sources.compilations.flatMap((compilation) =>
		compilation.contracts.map((contract) => ({compilation, contract})),
	);
	const count = (some: typeof all) =>
		`${some.length} of ${all.length} contracts`;
	const hidden = all.filter(
		({compilation}) => trustOf(compilation).noVariables,
	);
	if (hidden.length > 0)
		warnings.push(
			`The variables of ${count(hidden)} cannot be shown: ${trustOf(hidden[0].compilation).noVariables}.`,
		);
	const noStorage = all.filter(({contract}) => contract.storage === undefined);
	if (noStorage.length > 0)
		warnings.push(
			`The state variables of ${count(noStorage)} cannot be shown: the build has no storage layout. Ask the compiler for it: \`settings: {outputSelection: {'*': {'*': ['storageLayout']}}}\` in Hardhat, \`extra_output = ["storageLayout"]\` in forge.`,
		);
	const noText = new Set(
		all.flatMap(({compilation: {files}, contract}) => {
			return [...filesOf(contract.deployed.sourceMap)].flatMap((id) => {
				const [path, text] = files[id] ?? [];
				return path !== undefined && text === undefined ? [path] : [];
			});
		}),
	);
	if (noText.size > 0)
		warnings.push(
			`The text of ${noText.size} files is not there, so they have no lines (${[...noText].slice(0, 3).join(', ')}). In forge, set \`use_literal_content = true\`.`,
		);
	return warnings;
}

export interface WriteOptions {
	/** Where: a folder of its own. */
	folder: string;
	/** Whether a production build may hold the sources. Not unless asked. */
	inProduction?: boolean;
}

/**
 * Writes `sources.json`, and a module that loads it: `sources` is a function in
 * development, and `undefined` in a production build, which then has none of it.
 */
export function writeSources(
	sources: SoliditySources,
	{folder, inProduction = false}: WriteOptions,
): void {
	mkdirSync(folder, {recursive: true});
	// A development server reloads the page when a file is written, the same or not.
	const write = (file: string, content: string) => {
		if (!existsSync(file) || readFileSync(file, 'utf8') !== content)
			writeFileSync(file, content);
	};
	write(join(folder, 'sources.json'), JSON.stringify(sources));
	const load = `() => import('./sources.json').then((file) => file.default)`;
	write(
		join(folder, 'index.js'),
		inProduction
			? `// Written by solidity-debug-sources --in-production: production builds hold the sources.
export const sources = ${load};
`
			: `// Written by solidity-debug-sources. A production build by Vite leaves the sources out,
// since it sets \`import.meta.env.DEV\`. With another bundler, look at what it writes.
export const sources = import.meta.env?.DEV
	? ${load}
	: undefined;
`,
	);
	write(
		join(folder, 'index.d.ts'),
		`import type {SoliditySources} from 'solidity-debug-wasm';
export declare const sources: (() => Promise<SoliditySources>) | undefined;
`,
	);
}
