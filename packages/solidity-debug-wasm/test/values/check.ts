/** Runs a contract that logs its variables, and compares them with what is shown. */
import {
	decodeAbiParameters,
	encodeDeployData,
	encodeFunctionData,
	parseAbiParameters,
	type Abi,
} from 'viem';
import {digits, type Hex} from '../../src/hex.js';
import {
	mergeSources,
	sourcesOfSolc,
	type CompilerSettings,
} from '../../src/sources.js';
import type {Session, Variable} from '../../src/session.js';
import {Chain, open, type Log, type Ran} from '../rig.js';
import {ABI_TYPES, type Generated, type Probe} from './generate.js';
import {compile} from './solc.js';

export interface Mismatch {
	at: string;
	name: string;
	type: string;
	shown?: string;
	is: string;
}
export interface Result {
	/** Why there is nothing to compare: the compiler refused the contract. */
	refused?: string;
	right: number;
	wrong: Mismatch[];
	/** Variables said not to be known. */
	unknown: Mismatch[];
	/** Shown where the compiler knows no such variable. */
	ghosts: Mismatch[];
	lines: number;
	steps: number;
}

const PHASES = ['Idle', 'Commit', 'Reveal'];

/** A value as SolDB writes it. */
function shownAs(type: string, value: unknown): string {
	const array = /^(.*)\[\d*\]$/.exec(type);
	if (array)
		return `[${(value as unknown[]).map((v) => shownAs(array[1], v)).join(', ')}]`;
	switch (type) {
		case 'string':
			return JSON.stringify(value);
		case 'bytes':
		case 'address':
		case 'bytes1':
		case 'bytes4':
		case 'bytes32':
			return String(value).toLowerCase();
		case 'Phase':
			return `Phase.${PHASES[value as number]}`;
		case 'Piece': {
			const p = value as Record<string, unknown>;
			return `{ square: ${p.square}, alive: ${p.alive}, owner: ${String(p.owner).toLowerCase()}, kind: ${p.kind}, phase: Phase.${PHASES[p.phase as number]} }`;
		}
		case 'Box': {
			const b = value as Record<string, unknown>;
			return `{ id: ${b.id}, piece: ${shownAs('Piece', b.piece)}, list: ${shownAs('uint256[]', b.list)}, tag: ${JSON.stringify(b.tag)} }`;
		}
		default:
			return String(value);
	}
}

function decoded(type: string, data: Hex): string {
	const suffix = /(\[\d*\])?$/.exec(type)![0];
	const base = type.slice(0, type.length - suffix.length);
	const abi = `${ABI_TYPES[base] ?? base}${suffix} it`;
	const [value] = decodeAbiParameters(parseAbiParameters(abi), data);
	return shownAs(type, value);
}

/** SolDB writes a number over 128 bits in hexadecimal. */
function isEqual(type: string, shown: string, is: string): boolean {
	if (shown === is) return true;
	if (/^(string|bytes\d*|address)$/.test(type)) return false;
	const numbers = (text: string) =>
		text.replace(/\b0x[0-9a-f]{33,64}\b/g, (hex) => String(BigInt(hex)));
	return numbers(shown) === numbers(is);
}

interface Said {
	step: number;
	name: string;
	value: Hex;
}
const said = (logs: readonly Log[]): Said[] =>
	logs.map(({step, data}) => {
		const [name, value] = decodeAbiParameters(
			parseAbiParameters('string name, bytes value'),
			data,
		);
		return {step, name, value};
	});

/** Variables of the generator that are there to be in the way, and are not logged. */
const UNPROBED = ['from', 'error', 'braces', 'fine', 'first', 'odd'];

async function compare(
	ran: Ran,
	session: Session,
	generated: Generated,
	result: Result,
) {
	const all = said(ran.logs);
	let next = 0;
	let step: number | undefined = 0;
	result.steps += session.steps;
	while (step !== undefined) {
		const view = await session.at(step);
		const line = view.place?.line;
		const probe: Probe | undefined =
			view.place?.file === 'Main.sol' ? generated.probes.get(line!) : undefined;
		while (next < all.length && all[next].step < step) next++;
		result.lines++;
		const log = all[next];
		const after = session.move(step, 'into');
		// before the call that logs it, and not back from it
		const isBefore =
			probe !== undefined &&
			after !== undefined &&
			(await session.at(after)).path[0]?.function === 'say' &&
			view.path[0]?.function !== 'say';
		if (probe && isBefore && log?.name === probe.name) {
			const at = `${view.path[0]?.function}:${line} step ${step}`;
			const is = decoded(probe.type, log.value);
			let shown: Variable | undefined;
			if (probe.isState)
				shown = await session.read(step, probe.name).catch((error) => ({
					name: probe.name,
					type: probe.type,
					unknown: String(error.message),
				}));
			else shown = view.variables?.filter((v) => v.name === probe.name).at(-1);
			const found = {at, name: probe.name, type: probe.type, is};
			if (!shown)
				result.unknown.push({
					...found,
					shown: view.noVariables ?? 'not in the list',
				});
			else if ('unknown' in shown)
				result.unknown.push({...found, shown: shown.unknown});
			else if ('length' in shown) {
				const items: string[] = [];
				for (let i = 0; i < shown.length; i++) {
					const item = await session.read(step, `${probe.name}[${i}]`);
					items.push('value' in item ? item.value : JSON.stringify(item));
				}
				const whole = `[${items.join(', ')}]`;
				if (isEqual(probe.type, whole, is)) result.right++;
				else result.wrong.push({...found, shown: whole});
			} else if ('isMapping' in shown)
				result.wrong.push({...found, shown: 'a mapping'});
			else if (isEqual(probe.type, shown.value, is)) result.right++;
			else result.wrong.push({...found, shown: shown.value});
			const scope = generated.scopes.get(line!)!;
			for (const v of view.variables ?? [])
				if (
					!scope.includes(v.name) &&
					!UNPROBED.includes(v.name.replace(/\d+$/, ''))
				)
					result.ghosts.push({
						at,
						name: v.name,
						type: v.type,
						is: 'not in scope',
						shown: JSON.stringify(v),
					});
		}
		step = after;
	}
}

/** Puts the address of a library where its code is used. */
const link = (object: string, places: number[], address: Hex) => {
	let linked = digits(object);
	for (const start of places)
		linked =
			linked.slice(0, start * 2) +
			digits(address) +
			linked.slice(start * 2 + 40);
	return `0x${linked}` as Hex;
};

const placesIn = (code: {
	linkReferences?: Record<string, Record<string, {start: number}[]>>;
}) =>
	Object.values(code.linkReferences ?? {}).flatMap((file) =>
		Object.values(file)
			.flat()
			.map(({start}) => start),
	);

export async function check(
	generated: Generated,
	version: string,
	settings: CompilerSettings,
	isProxied = false,
): Promise<Result> {
	const result: Result = {
		right: 0,
		wrong: [],
		unknown: [],
		ghosts: [],
		lines: 0,
		steps: 0,
	};
	const compiled = await compile(
		version,
		{'Main.sol': generated.source, 'Proxy.sol': PROXY},
		settings,
	);
	const refused = compiled.output.errors?.find((e) => e.severity === 'error');
	if (refused) return {...result, refused: refused.formattedMessage};
	const contracts = compiled.output.contracts!['Main.sol'];
	const sources = mergeSources([sourcesOfSolc(compiled)]);
	const chain = new Chain();
	const far = chain.run(
		null,
		`0x${contracts.Far.evm!.bytecode!.object}`,
	).created;
	const {evm, abi} = contracts.Main;
	const inspect = async (ran: Ran) => {
		const session = await open(ran, sources);
		try {
			await compare(ran, session, generated, result);
		} finally {
			session.close();
		}
	};
	let target: Hex;
	// Over the size a chain takes, the code is put in place, and no constructor runs.
	const isLarge =
		evm!.deployedBytecode!.object!.length / 2 > 24_576 ||
		evm!.bytecode!.object!.length / 2 > 49_152 - 200;
	if (isLarge) {
		target = `0x${'c0'.repeat(20)}`;
		chain.place(
			target,
			link(
				evm!.deployedBytecode!.object!,
				placesIn(evm!.deployedBytecode!),
				far,
			),
		);
	} else {
		const made = chain.run(
			null,
			encodeDeployData({
				abi: abi as Abi,
				bytecode: link(evm!.bytecode!.object!, placesIn(evm!.bytecode!), far),
				args: [77n, 'a name'],
			}),
		);
		if (made.status !== 'success')
			throw new Error(`the contract could not be created: ${made.status}`);
		await inspect(made);
		target = made.created;
	}
	if (isProxied)
		target = chain.run(
			null,
			`0x${compiled.output.contracts!['Proxy.sol'].Proxy.evm!.bytecode!.object}${digits(target).padStart(64, '0')}`,
		).created;
	for (const args of [
		[42n, -6n, `0x${'be'.repeat(20)}`, [1n, 2n, 3n], 'a note'],
		[0n, 99n, `0x${'0'.repeat(40)}`, [], ''],
	])
		await inspect(
			chain.run(
				target,
				encodeFunctionData({abi: abi as Abi, functionName: 'run', args}),
				0n,
				// enough to go far, and a run without end is cut
				4_000_000n,
			),
		);
	return result;
}

const PROXY = `// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20;

contract Proxy {
    bytes32 private constant SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    constructor(address to) {
        assembly { sstore(SLOT, to) }
    }

    fallback() external payable {
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), sload(SLOT), 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
`;
