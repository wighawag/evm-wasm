import {readFileSync} from 'node:fs';
import {
	encodeDeployData,
	encodeFunctionData,
	type Abi,
	type ContractConstructorArgs,
} from 'viem';
import type {Hex} from '../../src/hex.js';
import type {SoliditySources} from '../../src/sources.js';

export type BuildName = 'plain' | 'debug' | 'optimized' | 'viaIR';
export interface Build {
	abis: Record<string, Abi>;
	sources: SoliditySources;
}
/** The contracts of this folder as solc 0.8.28 compiled them (see `make.ts`). */
export const builds: Record<BuildName, Build> = JSON.parse(
	readFileSync(new URL('builds.json', import.meta.url), 'utf8'),
);

const textOf = (file: string) =>
	readFileSync(new URL(file, import.meta.url), 'utf8');
/** The line that has a text, counted from 1. */
export function lineOf(
	file:
		'Failures.sol' | 'Variables.sol' | 'Hard.sol' | 'Shapes.sol' | 'Other.sol',
	text: string,
) {
	const lines = textOf(file).split('\n');
	const found = lines.flatMap((line, i) =>
		line.includes(text) ? [i + 1] : [],
	);
	if (found.length !== 1) throw new Error(`${found.length} lines have ${text}`);
	return found[0];
}

export function creation(
	build: Build,
	name: string,
	args: unknown[] = [],
): Hex {
	const contract = build.sources.compilations
		.flatMap(({contracts}) => contracts)
		.find((one) => one.name === name);
	return encodeDeployData({
		abi: build.abis[name],
		bytecode: `0x${contract!.creation!.object}`,
		args: args as ContractConstructorArgs,
	});
}

export const callTo = (
	build: Build,
	name: string,
	functionName: string,
	args: unknown[] = [],
): Hex => encodeFunctionData({abi: build.abis[name], functionName, args});
