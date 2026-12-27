/** Which contract a piece of code is, and what can be said of its variables. */
import type {
	Compilation,
	CompiledCode,
	CompiledContract,
	SoliditySources,
} from './sources.js';

export interface Match {
	contract: CompiledContract;
	compilation: Compilation;
	code: CompiledCode;
}

const ZEROS = '0'.repeat(40);

/** The places of `code` that a deployment fills in, in bytes. */
function placesOf({object, variable = []}: CompiledCode, isCreation: boolean) {
	// A deployed library starts by comparing its own address, which solc leaves zero.
	const isLibrary =
		!isCreation && object.startsWith(`73${ZEROS}30146080604052`);
	return isLibrary ? [...variable, [1, 20] as const] : variable;
}

/** `ran` is `code`, but for what a deployment fills in, and what follows creation code. */
function isSame(code: CompiledCode, ran: string, isCreation: boolean) {
	const {object} = code;
	if (isCreation ? ran.length < object.length : ran.length !== object.length)
		return false;
	let at = 0;
	const places = placesOf(code, isCreation)
		.map(([start, length]) => [start * 2, (start + length) * 2])
		.sort(([a], [b]) => a - b);
	for (const [start, end] of places) {
		if (start > at && object.slice(at, start) !== ran.slice(at, start))
			return false;
		at = Math.max(at, end);
	}
	return object.slice(at) === ran.slice(at, object.length);
}

/**
 * The contract whose code `ran` is, in hex digits. Its metadata counts too: with it,
 * the same code is the same sources. Without it two contracts may have the same code,
 * and then neither is given.
 */
export function findContract(
	sources: SoliditySources,
	ran: string,
	isCreation: boolean,
): Match | 'none' | 'several' {
	let found: Match | undefined;
	if (ran.length === 0) return 'none';
	for (const compilation of sources.compilations)
		for (const contract of compilation.contracts) {
			const code = isCreation ? contract.creation : contract.deployed;
			if (!code || code.object.length === 0 || !isSame(code, ran, isCreation))
				continue;
			const match = {contract, compilation, code};
			if (!found) found = match;
			else if (!saysTheSame(found, match)) return 'several';
		}
	return found ?? 'none';
}

/** The numbers of the files a source map names. */
export function filesOf(sourceMap: string): Set<string> {
	const files = new Set<string>();
	for (const entry of sourceMap.split(';')) {
		const file = entry.split(':')[2];
		if (file && file !== '-1') files.add(file);
	}
	return files;
}

/** The versions of solc whose variables the value test has checked. */
const CHECKED = /^0\.(8\.([2-9]\d|\d{3,})|9\.\d+)(\D|$)/;

/**
 * The contract that code seems to be another version of: one whose functions are nearly
 * all in it. For words, and never to show its source.
 */
export function looksLike(
	sources: SoliditySources,
	ran: string,
	isCreation: boolean,
): string | undefined {
	if (isCreation) return undefined;
	let found: {name: string; count: number} | undefined;
	for (const {contracts} of sources.compilations)
		for (const {name, functions} of contracts) {
			const selectors = Object.keys(functions ?? {});
			// `PUSH4 selector`, as the start of a contract compares them
			const count = selectors.filter((one) => ran.includes(`63${one}`)).length;
			if (
				count >= 3 &&
				count >= 0.75 * selectors.length &&
				count > (found?.count ?? 0)
			)
				found = {name, count};
		}
	return found?.name;
}

/** Two builds may hold one contract twice. */
function saysTheSame(a: Match, b: Match): boolean {
	// only the files its code is from: another build may have others too
	const files = ({compilation, code}: Match) =>
		JSON.stringify(
			[...filesOf(code.sourceMap)].map((id) => compilation.files[id]),
		);
	return (
		a.contract.name === b.contract.name &&
		a.contract.path === b.contract.path &&
		a.code.sourceMap === b.code.sourceMap &&
		files(a) === files(b)
	);
}

export interface Trust {
	/** Why no variable can be shown. */
	noVariables?: string;
	/** Why a line may be off. */
	approximate?: string;
}

/**
 * What the settings of the compiler allow. Values are read off the stack where solc's
 * own code generator puts them, and two passes of its optimizer move them: `cse`, and
 * `deduplicate`, which gives two functions one piece of code.
 */
export function trustOf({compiler, version, settings}: Compilation): Trust {
	if (compiler !== 'solc')
		return {
			noVariables: `${compiler} does not say where it keeps variables`,
			approximate: `it was compiled with ${compiler}`,
		};
	if (settings.viaIR)
		return {
			noVariables:
				'it was compiled with viaIR, which does not say where it keeps variables',
			approximate: 'it was compiled with viaIR, which moves code',
		};
	const {enabled = false, details} = settings.optimizer ?? {};
	const moves = (pass: string) => (details?.[pass] ?? enabled) !== false;
	if (moves('cse') || moves('deduplicate'))
		return {
			noVariables:
				'the optimizer moved them (build without it, or without its cse and deduplicate passes)',
			approximate: 'the optimizer shares and moves code',
		};
	if (!CHECKED.test(version))
		return {
			noVariables: `where solc ${version} keeps variables was not checked (0.8.20 to 0.9 were)`,
		};
	return {};
}
