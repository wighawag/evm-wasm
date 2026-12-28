/**
 * Random contracts that say what each of their variables holds.
 *
 * Between their statements stand probes: `Lib.say("x", abi.encode(x));`, one line for each
 * variable in scope. What such a line logs when it runs is what a debugger stopped on it
 * has to show.
 */

export interface Probe {
	/** What is asked: a variable, or a path into the state. */
	name: string;
	type: string;
	isState: boolean;
}

export interface Generated {
	source: string;
	/** By line. */
	probes: Map<number, Probe>;
	/** Names in scope at a line, as the compiler sees them. */
	scopes: Map<number, string[]>;
}

/** Types as `abi.encode` sees them. */
export const ABI_TYPES: Record<string, string> = {
	Phase: 'uint8',
	Price: 'uint128',
	Piece: '(uint64 square,bool alive,address owner,uint8 kind,uint8 phase)',
	Box: '(uint256 id,(uint64 square,bool alive,address owner,uint8 kind,uint8 phase) piece,uint256[] list,string tag)',
};

const VALUES = [
	'uint8',
	'uint64',
	'uint256',
	'uint256',
	'int8',
	'int64',
	'int256',
	'bool',
	'address',
	'bytes1',
	'bytes4',
	'bytes32',
	'Phase',
	'Price',
] as const;
const MEMORIES = [
	'string',
	'bytes',
	'uint256[]',
	'uint8[]',
	'uint16[3]',
	'Piece',
	'Box',
	'Piece[]',
] as const;

/** Of the file. Each is read from where it is declared, which a statement can start with. */
const CONSTANTS: Record<string, [name: string, value: string][]> = {
	uint256: [
		['SEVEN', '7'],
		['SUM', '3 * SEVEN + 100'],
	],
	uint8: [['SMALL', '3']],
	int64: [['BELOW', '-12']],
	address: [['SOMEBODY', 'address(uint160(4660))']],
	bytes32: [['HASH', 'keccak256("HASH")']],
	string: [['WORDS', '"a longer text than a word holds, as a constant"']],
};

interface Local {
	name: string;
	type: string;
	place: 'stack' | 'memory' | 'calldata' | 'storage';
	/** Not assigned to: a loop counter. */
	isFixed?: boolean;
	/** How deep the block it is declared in is. */
	level?: number;
}

interface Fn {
	name: string;
	params: Local[];
	returns: Local[];
	kind: 'internal' | 'external' | 'library' | 'externalLibrary';
}

export function generate(seed: number): Generated {
	let state = (seed * 2654435761) >>> 0 || 1;
	const random = () => {
		state ^= state << 13;
		state >>>= 0;
		state ^= state >>> 17;
		state ^= state << 5;
		state >>>= 0;
		return state / 2 ** 32;
	};
	const int = (below: number) => Math.floor(random() * below);
	const pick = <T>(from: readonly T[]): T => from[int(from.length)];
	const maybe = (chance: number) => random() < chance;

	const lines: string[] = [];
	const probes: Generated['probes'] = new Map();
	const scopes: Generated['scopes'] = new Map();
	const functions: Fn[] = [];
	let names = 0;
	let isPure = false;

	const put = (indent: number, text: string) =>
		void lines.push('    '.repeat(indent) + text);

	const literal = (type: string): string => {
		if (CONSTANTS[type] && maybe(0.25)) return pick(CONSTANTS[type])[0];
		const bits = /^(u?)int(\d+)$/.exec(type);
		if (bits) {
			const size = Number(bits[2]) - (bits[1] ? 0 : 1);
			const digits = 1 + int(Math.min(size / 4, 12));
			let value = 0n;
			for (let i = 0; i < digits; i++) value = value * 16n + BigInt(int(16));
			value &= (1n << BigInt(size)) - 1n;
			if (!bits[1] && maybe(0.4) && value > 0n) return `${type}(-${value})`;
			return `${type}(${value})`;
		}
		switch (type) {
			case 'bool':
				return maybe(0.5) ? 'true' : 'false';
			case 'address':
				return `address(uint160(${1 + int(2 ** 31)}))`;
			case 'Phase':
				return `Phase.${pick(['Idle', 'Commit', 'Reveal'])}`;
			case 'Price':
				return `Price.wrap(${int(2 ** 31)})`;
			case 'bytes32':
				return `keccak256("${int(1000)}")`;
			case 'bytes4':
				return `bytes4(0x${(1 + int(2 ** 31)).toString(16).padStart(8, '0')})`;
			case 'bytes1':
				return `bytes1(uint8(${int(256)}))`;
			case 'string':
				return maybe(0.3)
					? `"${'a longer text than a word holds '.repeat(1 + int(2))}${int(99)}"`
					: `"s${int(1000)}"`;
			case 'bytes':
				return `bytes("b${int(100000)}")`;
			case 'Piece':
				return `Piece(${literal('uint64')}, ${literal('bool')}, ${literal('address')}, ${literal('uint8')}, ${literal('Phase')})`;
			case 'Box':
				return `Box(${int(999)}, ${literal('Piece')}, new uint256[](${int(3)}), ${literal('string')})`;
			case 'uint16[3]':
				return `[uint16(${int(999)}), ${int(999)}, ${int(999)}]`;
			default:
				return `new ${type}(${int(4)})`;
		}
	};

	/** The name the last declared of its name has. */
	const visible = (scope: readonly Local[]) => {
		const byName = new Map<string, Local>();
		for (const local of scope) {
			byName.delete(local.name);
			byName.set(local.name, local);
		}
		return [...byName.values()];
	};

	const expression = (
		type: string,
		scope: readonly Local[],
		depth = 0,
	): string => {
		const same = visible(scope).filter(
			(local) =>
				local.type === type && (local.place === 'stack' || depth === 0),
		);
		if (same.length > 0 && maybe(depth > 1 ? 0.8 : 0.45))
			return pick(same).name;
		if (depth > 2 || maybe(0.25)) return literal(type);
		const e = (t: string) => expression(t, scope, depth + 1);
		if (/^u?int\d+$/.test(type)) {
			const others = visible(scope);
			const list = others.find(
				(l) => l.type === `${type}[]` && l.place !== 'storage',
			);
			if (list && maybe(0.4))
				return `(${list.name}.length > 1 ? ${list.name}[1] : ${e(type)})`;
			const piece = others.find((l) => l.type === 'Piece');
			if (type === 'uint64' && piece && maybe(0.5))
				return `${piece.name}.square`;
			if (type.startsWith('uint') && maybe(0.2))
				return `${type}(${e(pick(['uint8', 'uint64', 'uint256']))})`;
			const right = e(type);
			return pick([
				`type(${type}).max`,
				`type(${type}).min`,
				`(${e(type)} ^ ${right})`,
				`(${e(type)} & ${right})`,
				`(${e(type)} | ${right})`,
				`(${e(type)} >> ${1 + int(4)})`,
				`(${e(type)} << ${1 + int(4)})`,
				`(~${e(type)})`,
				`(${e('bool')} ? ${e(type)} : ${right})`,
			]);
		}
		if (type === 'bool')
			return pick([
				() => `(${e('uint256')} > ${e('uint256')})`,
				() => `(!${e('bool')})`,
				() => `(${e('bool')} && ${e('bool')})`,
				() => `(${e('bool')} || ${e('bool')})`,
				() => `(${e('address')} == ${e('address')})`,
			])();
		if (type === 'bytes32' && maybe(0.5))
			return `keccak256(abi.encode(${e('uint256')}))`;
		if (type === 'string' && maybe(0.3))
			return `string.concat(${e('string')}, "+")`;
		if (VALUES.includes(type as never) && maybe(0.3))
			return `(${e('bool')} ? ${e(type)} : ${e(type)})`;
		return literal(type);
	};

	const declared = ({type, place, name}: Local) =>
		`${type}${place === 'stack' ? '' : ` ${place}`} ${name}`;

	/** A new name, or now and then one that hides an outer variable. */
	const fresh = (scope: readonly Local[], level: number) => {
		const here = scope.filter((l) => l.level === level).map((l) => l.name);
		const outer = scope.filter(
			(l) => (l.level ?? 0) < level && !here.includes(l.name) && !l.isFixed,
		);
		return outer.length > 0 && maybe(0.12)
			? pick(outer).name
			: `${pick(['a', 'b', 'sum', 'left', 'key', 'who', 'it'])}${names++}`;
	};

	const probe = (indent: number, scope: readonly Local[], withState = true) => {
		const all = visible(scope);
		const say = (name: string, type: string, isState: boolean) => {
			const first = maybe(0.25)
				? `${pick(['SEVEN', 'SUM', 'type(uint256).max'])}, `
				: '';
			put(indent, `Lib.say(${first}"${name}", abi.encode(${name}));`);
			probes.set(lines.length, {name, type, isState});
			scopes.set(
				lines.length,
				all.map((local) => local.name),
			);
		};
		for (const {name, type} of all) say(name, type, false);
		if (withState && maybe(0.3)) {
			const [name, type] = pick([
				['total', 'uint256'],
				['small', 'uint64'],
				['signed', 'int64'],
				['phase', 'Phase'],
				['admin', 'address'],
				['title', 'string'],
				['raw', 'bytes'],
				['last', 'Piece'],
				['list', 'uint256[]'],
				['tight', 'uint8[]'],
				['pieces[5]', 'Piece'],
				['pieces[5].square', 'uint64'],
				['boxes[1].tag', 'string'],
				['grid[2][3]', 'uint256'],
			] as const);
			if (!all.some((local) => local.name === name.split(/[.[]/)[0]))
				say(name, type, true);
		}
	};

	/** Statements that touch the state are for functions of the contract alone. */
	const statement = (
		indent: number,
		scope: Local[],
		inner: number,
		inContract: boolean,
		slots: number,
	): void => {
		const has = (count: number) => scope.length + count <= slots;
		const assignable = visible(scope).filter(
			(l) => l.place === 'stack' && !l.isFixed,
		);
		const kinds: [number, () => void | false][] = [
			[
				5,
				() => {
					if (!has(1)) return false;
					const isMemory = maybe(0.35);
					const type = isMemory ? pick(MEMORIES) : pick(VALUES);
					const local: Local = {
						name: fresh(scope, inner),
						type,
						place: isMemory ? 'memory' : 'stack',
						level: inner,
					};
					const value = expression(type, scope);
					const isShadowing = scope.some((l) => l.name === local.name);
					put(
						indent,
						maybe(0.15)
							? `${declared(local)};`
							: `${declared(local)} = ${isShadowing ? literal(type) : value};`,
					);
					scope.push(local);
				},
			],
			[
				4,
				() => {
					if (assignable.length === 0) return false;
					const target = pick(assignable);
					put(indent, `${target.name} = ${expression(target.type, scope)};`);
				},
			],
			[
				2,
				() => {
					const target = assignable.find((l) => /^u?int\d+$/.test(l.type));
					if (!target) return false;
					put(indent, 'unchecked {');
					put(
						indent + 1,
						pick([
							`${target.name} += ${expression(target.type, scope)};`,
							`${target.name} = ${target.name} * 7 - ${expression(target.type, scope)};`,
							`${target.name}++;`,
						]),
					);
					if (maybe(0.5)) probe(indent + 1, scope, inContract);
					put(indent, '}');
				},
			],
			[
				2,
				() => {
					const target = assignable.find((l) => l.type === 'uint256');
					if (!target) return false;
					put(indent, 'assembly {');
					put(indent + 1, `let more := add(${target.name}, 5)`);
					put(indent + 1, `${target.name} := mul(more, 3)`);
					put(indent, '}');
				},
			],
			[
				1,
				() => {
					// what takes another number of slots than one, and moves those after it
					if (!inContract || inner > 2 || maybe(0.6)) return false;
					const name = `odd${indent}`;
					const xs = scope.some(
						(l) => l.name === 'xs' && l.place === 'calldata',
					);
					put(indent, '{');
					put(
						indent + 1,
						pick([
							`mapping(uint256 => Box) storage ${name} = boxes;`,
							`function(uint256) pure returns (uint256) ${name} = _same;`,
							...(xs ? [`uint256[] calldata ${name} = xs[0:];`] : []),
							// names and texts that are not what they look like
							'address from = msg.sender;',
							'uint256 error = 5;',
							'string memory braces = "}{ // ";',
							"/* } it's { */ uint256 fine = 1; // }",
						]),
					);
					const own = [...scope];
					const after: Local = {
						name: `after${indent}`,
						type: 'uint256',
						place: 'stack',
						level: inner + 1,
					};
					put(indent + 1, `${declared(after)} = ${literal('uint256')};`);
					own.push(after);
					probe(indent + 1, own, true);
					put(indent, '}');
				},
			],
			[
				3,
				() => {
					if (inner > 2) return false;
					put(indent, `if (${expression('bool', scope)}) {`);
					block(indent + 1, scope, inner + 1, inContract, slots);
					if (maybe(0.6)) {
						put(indent, '} else {');
						block(indent + 1, scope, inner + 1, inContract, slots);
					}
					put(indent, '}');
				},
			],
			[
				3,
				() => {
					if (inner > 1 || !has(2)) return false;
					const i: Local = {
						name: `i${names++}`,
						type: 'uint256',
						place: 'stack',
						isFixed: true,
						level: inner,
					};
					const turns = 1 + int(3);
					const kind = int(3);
					const within = [...scope, i];
					if (kind === 0) {
						put(
							indent,
							`for (uint256 ${i.name} = 0; ${i.name} < ${turns}; ${i.name}++) {`,
						);
						if (maybe(0.3))
							put(
								indent + 1,
								`if (${i.name} == 1) ${pick(['continue', 'break'])};`,
							);
						block(indent + 1, within, inner + 1, inContract, slots);
						put(indent, '}');
					} else {
						put(indent, `uint256 ${i.name} = 0;`);
						scope.push(i);
						put(indent, kind === 1 ? `while (${i.name} < ${turns}) {` : 'do {');
						block(indent + 1, scope, inner + 1, inContract, slots);
						put(indent + 1, `${i.name}++;`);
						put(indent, kind === 1 ? '}' : `} while (${i.name} < ${turns});`);
					}
				},
			],
			[
				4,
				() => {
					const known = functions.filter(
						(f) =>
							f.kind === 'internal' ||
							f.kind === 'library' ||
							(inContract && !isPure),
					);
					if (known.length === 0) return false;
					const f = pick(
						inContract ? known : known.filter((k) => k.kind === 'library'),
					);
					if (!f) return false;
					if (!inContract && f.kind !== 'library') return false;
					const args = f.params.map((p) =>
						p.place === 'storage'
							? pick(['last', 'pieces[5]'])
							: p.place === 'stack'
								? expression(p.type, scope, 1)
								: expression(p.type, scope),
					);
					const target =
						f.kind === 'external'
							? `this.${f.name}`
							: f.kind === 'internal'
								? f.name
								: f.kind === 'library'
									? `Lib.${f.name}`
									: `Far.${f.name}`;
					const call = `${target}(${args.join(', ')})`;
					if (f.kind === 'external' && has(1) && maybe(0.6)) {
						const back: Local[] = f.returns.map((r) => ({
							...r,
							name: `r${names++}`,
							level: inner + 1,
						}));
						put(
							indent,
							`try ${call}${back.length ? ` returns (${back.map(declared).join(', ')})` : ''} {`,
						);
						block(
							indent + 1,
							[...scope, ...back],
							inner + 1,
							inContract,
							slots + 1,
						);
						const why: Local = {
							name: `why${names++}`,
							type: 'string',
							place: 'memory',
							level: inner + 1,
						};
						put(indent, `} catch Error(string memory ${why.name}) {`);
						block(
							indent + 1,
							[...scope, why],
							inner + 1,
							inContract,
							slots + 1,
						);
						const raw: Local = {
							name: `raw${names++}`,
							type: 'bytes',
							place: 'memory',
							level: inner + 1,
						};
						put(indent, `} catch (bytes memory ${raw.name}) {`);
						block(
							indent + 1,
							[...scope, raw],
							inner + 1,
							inContract,
							slots + 1,
						);
						put(indent, '}');
						return;
					}
					if (f.returns.length === 0 || !has(f.returns.length)) {
						put(indent, `${call};`);
						return;
					}
					const back = f.returns.map((r) => ({
						...r,
						name: `r${names++}`,
						level: inner,
					}));
					if (back.length === 1) put(indent, `${declared(back[0])} = ${call};`);
					else if (maybe(0.25)) {
						put(indent, `(${declared(back[0])}, ) = ${call};`);
						back.length = 1;
					} else put(indent, `(${back.map(declared).join(', ')}) = ${call};`);
					scope.push(...back);
				},
			],
			[
				3,
				() => {
					if (!inContract || isPure) return false;
					const e = (t: string) => expression(t, scope);
					put(
						indent,
						pick([
							() => `total = ${e('uint256')};`,
							() => `small = ${e('uint64')};`,
							() => `signed = ${e('int64')};`,
							() => `phase = ${e('Phase')};`,
							() => `admin = ${e('address')};`,
							() => `title = ${e('string')};`,
							() => `raw = ${e('bytes')};`,
							() => `list.push(${e('uint256')});`,
							() => `tight.push(${e('uint8')});`,
							() => `last = ${e('Piece')};`,
							() => `pieces[5] = ${e('Piece')};`,
							() => `pieces[5].square = ${e('uint64')};`,
							() => `boxes[1].tag = ${e('string')};`,
							() => `grid[2][3] = ${e('uint256')};`,
							() => 'delete last;',
							() => 'if (list.length > 0) list.pop();',
						])(),
					);
				},
			],
			[
				2,
				() => {
					if (!inContract || isPure || !has(1)) return false;
					const local: Local = {
						name: `s${names++}`,
						type: 'Piece',
						place: 'storage',
						level: inner,
					};
					put(
						indent,
						`${declared(local)} = ${pick(['last', 'pieces[5]', 'pieces[9]'])};`,
					);
					scope.push(local);
				},
			],
			[
				2,
				() => {
					const target = visible(scope).find(
						(l) => l.type === 'Piece' && l.place !== 'calldata',
					);
					if (!target) return false;
					put(
						indent,
						pick([
							`${target.name}.square = ${expression('uint64', scope)};`,
							`${target.name}.alive = !${target.name}.alive;`,
							`${target.name}.kind = ${expression('uint8', scope)};`,
						]),
					);
				},
			],
			[
				1,
				() => {
					const target = visible(scope).find(
						(l) => l.place === 'memory' && /\[/.test(l.type),
					);
					if (!target || target.type === 'Piece[]') return false;
					const item = target.type.slice(0, target.type.indexOf('['));
					put(
						indent,
						`if (${target.name}.length > 1) ${target.name}[1] = ${expression(item, scope, 1)};`,
					);
				},
			],
			[
				1,
				() => {
					const some = assignable.filter((l) => l.type !== 'Price');
					if (some.length === 0) return false;
					put(indent, `delete ${pick(some).name};`);
				},
			],
			[
				1,
				() => {
					if (inner > 2) return false;
					put(indent, '{');
					block(indent + 1, scope, inner + 1, inContract, slots);
					put(indent, '}');
				},
			],
		];
		const total = kinds.reduce((sum, [weight]) => sum + weight, 0);
		for (let tries = 0; tries < 12; tries++) {
			let at = random() * total;
			const kind = kinds.find(([weight]) => (at -= weight) < 0)!;
			if (kind[1]() !== false) return;
		}
	};

	const block = (
		indent: number,
		outer: readonly Local[],
		inner: number,
		inContract: boolean,
		slots: number,
	) => {
		const scope = [...outer];
		const count = 1 + int(inner === 0 ? 5 : 3);
		for (let i = 0; i < count; i++) {
			statement(indent, scope, inner, inContract, slots);
			if (maybe(0.35)) probe(indent, scope, inContract);
		}
	};

	const parameter = (kind: Fn['kind']): Local => {
		const isOutside = kind === 'external' || kind === 'externalLibrary';
		const isMemory = maybe(0.35);
		return {
			name: `p${names++}`,
			type: isMemory ? pick(MEMORIES) : pick(VALUES),
			place: !isMemory
				? 'stack'
				: isOutside && maybe(0.6)
					? 'calldata'
					: 'memory',
		};
	};

	const fn = (indent: number, kind: Fn['kind']) => {
		const inContract = kind === 'internal' || kind === 'external';
		const f: Fn = {
			name: `f${names++}`,
			kind,
			params: Array.from({length: int(4)}, () => parameter(kind)),
			returns: Array.from({length: int(3)}, () => {
				const isMemory = maybe(0.3);
				return {
					name: `o${names++}`,
					type: isMemory ? pick(MEMORIES) : pick(VALUES),
					place: isMemory ? 'memory' : 'stack',
				} satisfies Local;
			}),
		};
		if (kind === 'externalLibrary' && maybe(0.5))
			f.params.unshift({name: `p${names++}`, type: 'Piece', place: 'storage'});
		const modifier =
			inContract && maybe(0.3)
				? pick([
						'',
						` only(${literal('uint8')})`,
						` only(${literal('uint256')}) logged`,
					])
				: '';
		const isVirtual = inContract && kind === 'internal' && maybe(0.2);
		put(
			indent,
			`function ${f.name}(${f.params.map(declared).join(', ')}) ${
				kind === 'internal' || kind === 'library' ? 'internal' : 'external'
			}${isVirtual ? ' virtual' : ''}${modifier}${
				f.returns.length
					? ` returns (${f.returns.map(declared).join(', ')})`
					: ''
			} {`,
		);
		const scope = [...f.params, ...f.returns];
		if (maybe(0.4)) probe(indent + 1, scope, inContract);
		const slots = 7;
		const count = 2 + int(5);
		for (let i = 0; i < count; i++) {
			statement(indent + 1, scope, 0, inContract, slots);
			if (maybe(0.4)) probe(indent + 1, scope, inContract);
		}
		if (kind === 'external' && maybe(0.15))
			put(
				indent + 1,
				`require(${expression('bool', scope)}, "no ${int(99)}");`,
			);
		if (f.returns.length > 0 && maybe(0.5)) {
			const values = f.returns.map((r) => expression(r.type, scope));
			put(
				indent + 1,
				`return ${values.length > 1 ? `(${values.join(', ')})` : values[0]};`,
			);
		}
		put(indent, '}');
		put(0, '');
		// a string literal cannot be given where calldata is due, but `this.f` copies
		functions.push(f);
	};

	put(0, '// SPDX-License-Identifier: MIT');
	put(0, 'pragma solidity >=0.8.20;');
	put(0, '');
	for (const [type, constants] of Object.entries(CONSTANTS))
		for (const [name, value] of constants)
			put(0, `${type} constant ${name} = ${value};`);
	put(0, '');
	put(0, 'enum Phase { Idle, Commit, Reveal }');
	put(0, 'type Price is uint128;');
	put(
		0,
		'struct Piece { uint64 square; bool alive; address owner; uint8 kind; Phase phase; }',
	);
	put(0, 'struct Box { uint256 id; Piece piece; uint256[] list; string tag; }');
	put(0, '');
	put(0, 'library Lib {');
	put(1, 'event V(string name, bytes value);');
	put(0, '');
	put(1, 'function say(string memory name, bytes memory value) internal {');
	put(2, 'emit V(name, value);');
	put(1, '}');
	put(0, '');
	put(1, '/// The same, for a line that starts with something else.');
	put(
		1,
		'function say(uint256, string memory name, bytes memory value) internal {',
	);
	put(2, 'emit V(name, value);');
	put(1, '}');
	put(0, '');
	isPure = true;
	for (let i = 0; i < 1 + int(2); i++) fn(1, 'library');
	put(0, '}');
	put(0, '');
	put(0, 'library Far {');
	fn(1, 'externalLibrary');
	put(0, '}');
	put(0, '');
	isPure = false;
	put(0, 'abstract contract Base {');
	for (const [name, type] of [
		['total', 'uint256'],
		['small', 'uint64'],
		['signed', 'int64'],
		['phase', 'Phase'],
		['admin', 'address'],
		['title', 'string'],
		['raw', 'bytes'],
		['last', 'Piece'],
		['list', 'uint256[]'],
		['tight', 'uint8[]'],
	])
		put(1, `${type} internal ${name};`);
	put(1, 'mapping(uint256 => Piece) internal pieces;');
	put(1, 'mapping(uint256 => Box) internal boxes;');
	put(1, 'mapping(uint256 => mapping(uint256 => uint256)) internal grid;');
	put(0, '');
	put(
		1,
		'function _same(uint256 it) internal pure returns (uint256) { return it; }',
	);
	put(1, '/// Not the function total(address who) { of a token.');
	put(1, 'function pair() external pure returns (uint256, uint256) {');
	put(2, 'return (7, 8);');
	put(1, '}');
	put(1, 'modifier only(uint256 limit) {');
	const limits: Local[] = [{name: 'limit', type: 'uint256', place: 'stack'}];
	put(2, 'uint256 twice = limit * 2;');
	limits.push({name: 'twice', type: 'uint256', place: 'stack'});
	probe(2, limits);
	put(2, '_;');
	if (maybe(0.7)) {
		put(2, 'twice += 1;');
		probe(2, limits);
	}
	put(1, '}');
	put(0, '');
	put(1, 'modifier logged() {');
	if (maybe(0.5)) {
		const own: Local[] = [];
		statement(2, own, 1, true, 2);
		probe(2, own);
	}
	put(2, '_;');
	put(1, '}');
	put(0, '');
	put(1, 'constructor(uint256 first, string memory name) {');
	const born: Local[] = [
		{name: 'first', type: 'uint256', place: 'stack'},
		{name: 'name', type: 'string', place: 'memory'},
	];
	if (maybe(0.5)) put(2, 'require(type(uint256).max > SEVEN);');
	put(2, 'total = first;');
	put(2, 'title = name;');
	for (let i = 0; i < 2; i++) {
		statement(2, born, 0, true, 6);
		probe(2, born);
	}
	put(1, '}');
	put(0, '');
	for (let i = 0; i < 1 + int(3); i++) fn(1, 'internal');
	put(0, '}');
	put(0, '');
	put(0, 'contract Main is Base {');
	put(1, 'uint256 internal immutable born;');
	put(0, '');
	put(
		1,
		'constructor(uint256 seed, string memory name) Base(seed ^ 5, name) {',
	);
	const made: Local[] = [
		{name: 'seed', type: 'uint256', place: 'stack'},
		{name: 'name', type: 'string', place: 'memory'},
	];
	if (maybe(0.5)) put(2, 'total = SUM;');
	put(2, 'born = seed;');
	statement(2, made, 0, true, 6);
	probe(2, made);
	put(1, '}');
	put(0, '');
	put(1, 'function undone(uint256 to) external {');
	put(2, 'total = to;');
	put(2, 'grid[2][3] = to;');
	put(2, 'revert("undone");');
	put(1, '}');
	put(0, '');
	for (let i = 0; i < 1 + int(3); i++) fn(1, 'internal');
	for (let i = 0; i < 1 + int(3); i++) fn(1, 'external');
	put(
		1,
		'function run(uint256 n, int64 delta, address who, uint256[] calldata xs, string calldata note) external returns (uint256 result) {',
	);
	const scope: Local[] = [
		{name: 'n', type: 'uint256', place: 'stack'},
		{name: 'delta', type: 'int64', place: 'stack'},
		{name: 'who', type: 'address', place: 'stack'},
		{name: 'xs', type: 'uint256[]', place: 'calldata'},
		{name: 'note', type: 'string', place: 'calldata'},
		{name: 'result', type: 'uint256', place: 'stack'},
	];
	probe(2, scope);
	for (let i = 0; i < 9; i++) {
		// calldata takes two slots of the sixteen that can be reached
		statement(2, scope, 0, true, 8);
		if (maybe(0.15)) {
			// the same write, undone and then kept
			const to = literal('uint256');
			put(2, `try this.undone(${to}) {} catch {}`);
			put(2, `Lib.say("total", abi.encode(total));`);
			probes.set(lines.length, {name: 'total', type: 'uint256', isState: true});
			scopes.set(
				lines.length,
				scope.map((l) => l.name),
			);
			put(2, `total = ${to};`);
			put(2, `Lib.say("total", abi.encode(total));`);
			probes.set(lines.length, {name: 'total', type: 'uint256', isState: true});
			scopes.set(
				lines.length,
				scope.map((l) => l.name),
			);
		}
		if (maybe(0.12)) {
			const second: Local = {name: 'second', type: 'uint256', place: 'stack'};
			const got: Local = {name: 'got', type: 'uint256', place: 'stack'};
			if (maybe(0.5)) put(2, 'if (n >= 0)');
			put(
				2,
				`try this.pair() returns (uint256${maybe(0.5) ? '' : ' first'}, uint256 second) {`,
			);
			put(3, 'uint256 got = second + 1;');
			probe(3, [...scope, second, got]);
			put(2, '} catch (bytes memory) {');
			put(3, 'result = 1;');
			put(2, '}');
		}
		if (maybe(0.45)) probe(2, scope);
	}
	put(1, '}');
	put(0, '}');
	return {source: `${lines.join('\n')}\n`, probes, scopes};
}
