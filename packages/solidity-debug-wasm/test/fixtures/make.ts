/**
 * Compiles the contracts of the tests, so that `pnpm test` needs no compiler:
 *
 *   MAKE_FIXTURES=1 pnpm test:values fixtures
 */
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {sourcesOfSolc, type CompilerSettings} from '../../src/sources.js';
import {compile} from '../values/solc.js';

const VERSION = '0.8.28';
const debug = {
	enabled: true,
	runs: 200,
	details: {cse: false, deduplicate: false, inliner: false},
};
const BUILDS: Record<string, CompilerSettings> = {
	plain: {evmVersion: 'cancun'},
	debug: {evmVersion: 'cancun', optimizer: debug},
	optimized: {evmVersion: 'cancun', optimizer: {enabled: true, runs: 200}},
	viaIR: {
		evmVersion: 'cancun',
		viaIR: true,
		optimizer: {enabled: true, runs: 200},
	},
};

export async function makeFixtures() {
	const at = (name: string) => fileURLToPath(new URL(name, import.meta.url));
	const all: Record<string, unknown> = {};
	for (const [name, settings] of Object.entries(BUILDS)) {
		const compiled = await compile(
			VERSION,
			Object.fromEntries(
				[
					'Failures.sol',
					'Variables.sol',
					'Hard.sol',
					'Other.sol',
					'Shapes.sol',
				].map((file) => [`src/${file}`, readFileSync(at(file), 'utf8')]),
			),
			settings,
		);
		const failed = compiled.output.errors?.filter(
			(e) => e.severity === 'error',
		);
		if (failed?.length) throw new Error(failed[0].formattedMessage);
		const abis: Record<string, unknown> = {};
		for (const contracts of Object.values(compiled.output.contracts!))
			for (const [contract, {abi}] of Object.entries(contracts))
				abis[contract] = abi;
		all[name] = {abis, sources: sourcesOfSolc(compiled)};
	}
	writeFileSync(at('builds.json'), JSON.stringify(all));
}
