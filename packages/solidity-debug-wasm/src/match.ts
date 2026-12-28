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
 * Functions that contracts of anybody have: those of ERC20, with its permit, ERC165, 721,
 * 1155 and 4626, and of an owner. Having them in common says nothing.
 */
const COMMON = new Set(
	(
		'06fdde03 95d89b41 313ce567 18160ddd 70a08231 a9059cbb dd62ed3e 095ea7b3 23b872dd ' +
		'd505accf 7ecebe00 3644e515 84b0196e 01ffc9a7 6352211e 42842e0e b88d4fde 081812fc ' +
		'a22cb465 e985e9c5 c87b56dd 2f745c59 4f6ccce7 00fdd58e 4e1273f4 f242432a 2eb2c2d6 ' +
		'0e89341c 38d52e0f 01e1d114 c6e6f592 07a2d13a 402d267d ef8b30f7 6e553f65 c63d75b6 ' +
		'b3d7f6b9 94bf804d ce96cb77 0a28a477 b460af94 d905777e 4cdad506 ba087652 8da5cb5b ' +
		'f2fde38b 715018a6'
	).split(' '),
);

/**
 * The contract that code may be another version of: most of the functions either has are
 * in both. For words, and never to show its source.
 */
export function looksLike(
	sources: SoliditySources,
	ran: string,
	isCreation: boolean,
): string | undefined {
	if (isCreation) return undefined;
	// `PUSH4 selector EQ`, as the start of a contract compares them
	const has = new Set(
		[...ran.matchAll(/63([0-9a-f]{8})14/g)]
			.map(([, selector]) => selector)
			.filter((selector) => !COMMON.has(selector)),
	);
	let found: {name: string; share: number} | undefined;
	for (const {contracts} of sources.compilations)
		for (const {name, functions} of contracts) {
			const own = Object.keys(functions ?? {}).filter(
				(one) => !COMMON.has(one),
			);
			const shared = own.filter((selector) => has.has(selector)).length;
			const share = shared / (own.length + has.size - shared);
			if (shared >= 2 && share >= 0.6 && share > (found?.share ?? 0))
				found = {name, share};
		}
	return found?.name;
}

/**
 * What a source map says of each instruction: the place, with the file itself and not the
 * number a build gave it, and the kind of its jump. A build that has other files too, such
 * as the tests, numbers them in another way.
 *
 * Where the compiler wrote the code itself there is no file, and no place is shown. Its
 * text has numbers of the build in it, so places in it differ for no reason.
 */
function saidBy({compilation, code}: Match): string {
	const files = new Map<string, string>();
	for (const [id, file] of Object.entries(compilation.files))
		files.set(id, JSON.stringify(file));
	const now = ['', '', '', '', ''];
	return code.sourceMap
		.split(';')
		.map((entry) => {
			// what is left out is as it was before
			entry.split(':').forEach((field, index) => {
				if (field) now[index] = field;
			});
			const [start, length, id, jump] = now;
			const file = files.get(id);
			return file ? `${start}:${length}:${file}:${jump}` : jump;
		})
		.join(';');
}

/** Two builds may hold one contract twice. */
function saysTheSame(a: Match, b: Match): boolean {
	return (
		a.contract.name === b.contract.name &&
		a.contract.path === b.contract.path &&
		saidBy(a) === saidBy(b)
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
