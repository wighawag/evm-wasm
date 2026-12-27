/**
 * What the compiler said of a project, in one format for every tool: the sources, and
 * for each contract its code, its source map and where its state variables are.
 *
 * Nothing here reads a file or needs Node, so a page can make one too. Reading a
 * project's folders is `solidity-debug-wasm/files`.
 */
import {digits, type Hex} from './hex.js';

export const SOURCES_FORMAT = 'solidity-debug-sources';
export const SOURCES_VERSION = 1;

export interface SoliditySources {
	format: typeof SOURCES_FORMAT;
	version: typeof SOURCES_VERSION;
	/** The text of each file, once: compilations share most of theirs. */
	texts: string[];
	compilations: Compilation[];
}

/** One run of the compiler. */
export interface Compilation {
	/** `solc`, or the name of another compiler, whose variables are not shown. */
	compiler: string;
	/** As `0.8.28`, or longer. */
	version: string;
	settings: CompilerSettings;
	/** By the number source maps use: the path, and which of `texts` it is. */
	files: Record<string, [path: string, text?: number]>;
	contracts: CompiledContract[];
}

export interface CompilerSettings {
	optimizer?: {
		enabled?: boolean;
		runs?: number;
		details?: Record<string, unknown>;
	};
	viaIR?: boolean;
	evmVersion?: string;
}

export interface CompiledContract {
	name: string;
	path: string;
	/** The code a deployed contract has. */
	deployed: CompiledCode;
	/** The code that creates it. */
	creation?: CompiledCode;
	/** solc's storage layout. */
	storage?: unknown;
	/** The errors of its ABI. */
	errors?: unknown[];
	/** Signature by selector, without `0x`. */
	functions?: Record<string, string>;
	/** Whether it has a `receive` or a `fallback` function. */
	catchesAll?: boolean;
}

export interface CompiledCode {
	/** Hex digits, without `0x`. */
	object: string;
	sourceMap: string;
	/** Where immutables and the addresses of libraries go, in bytes. */
	variable?: [start: number, length: number][];
}

// ---------- making one ----------

interface Position {
	start: number;
	length: number;
}
interface SolcCode {
	object?: string;
	sourceMap?: string;
	linkReferences?: Record<string, Record<string, Position[]>>;
	immutableReferences?: Record<string, Position[]>;
}
interface SolcContract {
	abi?: unknown[];
	storageLayout?: unknown;
	evm?: {
		bytecode?: SolcCode;
		deployedBytecode?: SolcCode;
		methodIdentifiers?: Record<string, string>;
	};
}

/** solc's standard JSON input, as far as it is read. */
export interface SolcInput {
	sources: Record<string, {content?: string}>;
	settings?: CompilerSettings;
}
/** solc's standard JSON output, as far as it is read. */
export interface SolcOutput {
	sources?: Record<string, {id: number}>;
	contracts?: Record<string, Record<string, SolcContract>>;
}

/** The path as a page shows it. */
type ShowPath = (path: string) => string;

function codeOf(code: SolcCode | undefined): CompiledCode | undefined {
	if (!code?.object || !code.sourceMap) return undefined;
	const places = [
		...Object.values(code.linkReferences ?? {}).flatMap((file) =>
			Object.values(file).flat(),
		),
		...Object.values(code.immutableReferences ?? {}).flat(),
	];
	return {
		object: digits(code.object),
		sourceMap: code.sourceMap,
		...(places.length > 0 && {
			variable: places.map(({start, length}): [number, number] => [
				start,
				length,
			]),
		}),
	};
}

/** `undefined` for what has no code: an interface, an abstract contract. */
function contractOf(
	name: string,
	path: string,
	contract: SolcContract,
): CompiledContract | undefined {
	const {evm, abi, storageLayout} = contract;
	const deployed = codeOf(evm?.deployedBytecode);
	if (!deployed) return undefined;
	const creation = codeOf(evm?.bytecode);
	const errors = (abi ?? []).filter(
		(entry) => (entry as {type?: string}).type === 'error',
	);
	const functions = Object.entries(evm?.methodIdentifiers ?? {});
	return {
		name,
		path,
		deployed,
		...(creation && {creation}),
		...(storageLayout != null && {storage: storageLayout}),
		...(errors.length > 0 && {errors}),
		...(abi && {
			catchesAll: abi.some((entry) =>
				['receive', 'fallback'].includes((entry as {type?: string}).type ?? ''),
			),
		}),
		...(evm?.methodIdentifiers && {
			functions: Object.fromEntries(functions.map(([s, id]) => [id, s])),
		}),
	};
}

const settingsOf = (settings: CompilerSettings = {}): CompilerSettings => ({
	...(settings.optimizer && {optimizer: settings.optimizer}),
	...(settings.viaIR !== undefined && {viaIR: settings.viaIR}),
	...(settings.evmVersion && {evmVersion: settings.evmVersion}),
});

export const emptySources = (): SoliditySources => ({
	format: SOURCES_FORMAT,
	version: SOURCES_VERSION,
	texts: [],
	compilations: [],
});

/** One run of solc, from its standard JSON input and output. */
export function sourcesOfSolc(
	compiled: {version: string; input: SolcInput; output: SolcOutput},
	showPath: ShowPath = (path) => path,
	compiler = 'solc',
): SoliditySources {
	const {version, input, output} = compiled;
	const texts: string[] = [];
	const files: Compilation['files'] = {};
	for (const [path, {id}] of Object.entries(output.sources ?? {})) {
		const text = input.sources[path]?.content;
		files[id] =
			text === undefined
				? [showPath(path)]
				: [showPath(path), texts.push(text) - 1];
	}
	const contracts = Object.entries(output.contracts ?? {}).flatMap(
		([path, named]) =>
			Object.entries(named).flatMap(
				([name, contract]) => contractOf(name, showPath(path), contract) ?? [],
			),
	);
	return {
		...emptySources(),
		texts,
		compilations: [
			{
				compiler,
				version,
				settings: settingsOf(input.settings),
				files,
				contracts,
			},
		],
	};
}

/** Hardhat 3 names files `project/src/A.sol` and `npm/pkg@1.0.0/B.sol`. */
export const hardhatPath: ShowPath = (path) =>
	path.startsWith('project/')
		? path.slice('project/'.length)
		: path.startsWith('npm/')
			? `node_modules/${path.slice('npm/'.length)}`
			: path;

/**
 * One build info of Hardhat. Hardhat 3 writes two files, `<id>.json` and
 * `<id>.output.json`; Hardhat 2 puts the output in the first.
 */
export function sourcesOfHardhat(
	buildInfo: {
		solcVersion: string;
		compilerType?: string;
		input: SolcInput;
		output?: SolcOutput;
	},
	outputFile?: {output: SolcOutput},
): SoliditySources {
	const output = outputFile?.output ?? buildInfo.output;
	if (!output)
		throw new Error(
			'this build info of Hardhat has no output: give its .output.json file too',
		);
	return sourcesOfSolc(
		{version: buildInfo.solcVersion, input: buildInfo.input, output},
		hardhatPath,
		buildInfo.compilerType ?? 'solc',
	);
}

/** An artifact of forge, `out/<file>.sol/<name>.json`, as far as it is read. */
export interface ForgeArtifact {
	abi?: unknown[];
	bytecode?: SolcCode;
	deployedBytecode?: SolcCode;
	methodIdentifiers?: Record<string, string>;
	storageLayout?: unknown;
	rawMetadata?: string;
	metadata?: unknown;
}

interface Metadata {
	compiler?: {version?: string};
	settings?: CompilerSettings & {compilationTarget?: Record<string, string>};
	sources?: Record<string, {content?: string}>;
}

/**
 * Artifacts of forge. `idsOf` gives the numbers source maps use for an artifact, the
 * `source_id_to_path` of its build info. A text comes from the metadata
 * (`use_literal_content = true`), or from `readText`.
 */
export function sourcesOfForge(
	artifacts: Iterable<{file: string; artifact: ForgeArtifact}>,
	idsOf: (file: string) => Record<string, string> | undefined,
	readText: (path: string) => string | undefined = () => undefined,
	showPath: ShowPath = (path) => path,
): SoliditySources {
	const groups = new Map<string, Compilation>();
	const texts: string[] = [];
	const textNumbers = new Map<string, number>();
	const known = new Map<string, string | undefined>();
	for (const {file, artifact} of artifacts) {
		if (!artifact.deployedBytecode?.sourceMap) continue;
		const metadata = (
			artifact.rawMetadata
				? JSON.parse(artifact.rawMetadata)
				: typeof artifact.metadata === 'string'
					? JSON.parse(artifact.metadata)
					: artifact.metadata
		) as Metadata | undefined;
		const target = Object.entries(
			metadata?.settings?.compilationTarget ?? {},
		)[0];
		const ids = idsOf(file);
		if (!metadata || !target || !ids) continue;
		const [path, name] = target;
		const contract = contractOf(name, showPath(path), {
			abi: artifact.abi,
			storageLayout: artifact.storageLayout,
			evm: {
				bytecode: artifact.bytecode,
				deployedBytecode: artifact.deployedBytecode,
				methodIdentifiers: artifact.methodIdentifiers,
			},
		});
		if (!contract) continue;
		const settings = settingsOf(metadata.settings);
		const version = metadata.compiler?.version ?? 'unknown';
		const key = JSON.stringify([version, settings, ids]);
		let group = groups.get(key);
		if (!group) {
			group = {compiler: 'solc', version, settings, files: {}, contracts: []};
			for (const [id, p] of Object.entries(ids))
				group.files[id] = [showPath(p)];
			groups.set(key, group);
		}
		for (const [id, p] of Object.entries(ids)) {
			if (group.files[id].length > 1) continue;
			const inMetadata = metadata.sources?.[p]?.content;
			if (inMetadata === undefined && !known.has(p)) known.set(p, readText(p));
			const text = inMetadata ?? known.get(p);
			if (text === undefined) continue;
			let number = textNumbers.get(text);
			if (number === undefined)
				textNumbers.set(text, (number = texts.push(text) - 1));
			group.files[id] = [showPath(p), number];
		}
		group.contracts.push(contract);
	}
	return {...emptySources(), texts, compilations: [...groups.values()]};
}

/** What Sourcify answers to `/server/v2/contract/<chain>/<address>?fields=all`. */
export interface SourcifyContract {
	abi?: unknown[];
	storageLayout?: unknown;
	sources?: Record<string, {content: string}>;
	sourceIds?: Record<string, {id: number}>;
	compilation?: {
		compiler?: string;
		compilerVersion?: string;
		compilerSettings?: CompilerSettings;
		name?: string;
		fullyQualifiedName?: string;
	};
	creationBytecode?: {
		recompiledBytecode?: Hex;
		sourceMap?: string;
		linkReferences?: SolcCode['linkReferences'];
	};
	runtimeBytecode?: {
		recompiledBytecode?: Hex;
		sourceMap?: string;
		linkReferences?: SolcCode['linkReferences'];
		immutableReferences?: SolcCode['immutableReferences'];
	};
	signatures?: {
		function?: {signature: string; signatureHash4: Hex}[];
	};
}

/** A contract of Sourcify's public registry. */
export function sourcesOfSourcify(answer: SourcifyContract): SoliditySources {
	const {compilation: c, runtimeBytecode, creationBytecode} = answer;
	const qualified = c?.fullyQualifiedName ?? '';
	const path = qualified.slice(0, qualified.lastIndexOf(':'));
	const name = c?.name ?? qualified.slice(qualified.lastIndexOf(':') + 1);
	const code = (from: typeof runtimeBytecode): SolcCode => ({
		...from,
		object: from?.recompiledBytecode,
	});
	return sourcesOfSolc(
		{
			version: c?.compilerVersion ?? 'unknown',
			input: {sources: answer.sources ?? {}, settings: c?.compilerSettings},
			output: {
				sources: answer.sourceIds ?? {},
				contracts: {
					[path]: {
						[name]: {
							abi: answer.abi,
							storageLayout: answer.storageLayout,
							evm: {
								bytecode: code(creationBytecode),
								deployedBytecode: code(runtimeBytecode),
								// none given is not the same as none there
								...(answer.signatures?.function && {
									methodIdentifiers: Object.fromEntries(
										answer.signatures.function.map((f) => [
											f.signature,
											digits(f.signatureHash4),
										]),
									),
								}),
							},
						},
					},
				},
			},
		},
		undefined,
		c?.compiler ?? 'solc',
	);
}

/** Several as one, each text and each compilation once. */
export function mergeSources(
	all: Iterable<SoliditySources | undefined>,
): SoliditySources {
	const merged = emptySources();
	const numbers = new Map<string, number>();
	const seen = new Set<string>();
	for (const one of all) {
		if (!one) continue;
		checkSources(one);
		for (const compilation of one.compilations) {
			const files: Compilation['files'] = {};
			for (const [id, [path, text]] of Object.entries(compilation.files)) {
				if (text === undefined) {
					files[id] = [path];
					continue;
				}
				const content = one.texts[text];
				let number = numbers.get(content);
				if (number === undefined)
					numbers.set(content, (number = merged.texts.push(content) - 1));
				files[id] = [path, number];
			}
			const copy = {...compilation, files};
			const key = JSON.stringify(copy);
			if (seen.has(key)) continue;
			seen.add(key);
			merged.compilations.push(copy);
		}
	}
	return merged;
}

/** Refuses what is not this format, or a later one, by saying so. */
export function checkSources(sources: SoliditySources): SoliditySources {
	const {format, version} = (sources ?? {}) as Partial<SoliditySources>;
	if (format !== SOURCES_FORMAT)
		throw new Error(
			`this is not a sources file: its format is ${JSON.stringify(format)}, not ${SOURCES_FORMAT}`,
		);
	if (version !== SOURCES_VERSION)
		throw new Error(
			`this sources file has version ${JSON.stringify(version)}, and only ${SOURCES_VERSION} is read here: make it again with this version of solidity-debug-wasm`,
		);
	return sources;
}
