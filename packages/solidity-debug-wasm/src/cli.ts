#!/usr/bin/env node
/** `solidity-debug-sources`: writes what a debugger needs of a project's build. */
import {statSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {readDeployments} from './deployments.js';
import {
	readForge,
	readHardhat,
	readProject,
	stampOf,
	warningsOf,
	writeSources,
} from './files.js';
import {mergeSources, type SoliditySources} from './sources.js';

const HELP = `solidity-debug-sources [options]

Writes the sources and the source maps of a project that Hardhat or forge compiled,
for a debugger to load: sources.json, and a module that loads it in development.

  --root <folder>       the project (default: the current folder)
  --artifacts <folder>  Hardhat's artifacts (default: artifacts)
  --out <folder>        forge's output (default: out)
  --cache <folder>      forge's cache (default: cache)
  --from <tool>         hardhat or forge (default: the one that is there)
  --deployments <folder>
                        the contracts of a network, from the records of rocketh or
                        hardhat-deploy (deployments/sepolia), in place of the project's
  -o, --output <folder> where to write (default: generated/solidity-debug)
  -w, --watch           write them again each time something is compiled
  --in-production       let production builds hold the sources too, for anyone to read
  -h, --help            this
`;

try {
	const {values} = parseArgs({
		options: {
			root: {type: 'string'},
			artifacts: {type: 'string'},
			out: {type: 'string'},
			cache: {type: 'string'},
			from: {type: 'string'},
			deployments: {type: 'string', multiple: true},
			output: {type: 'string', short: 'o'},
			'in-production': {type: 'boolean'},
			watch: {type: 'boolean', short: 'w'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(HELP);
	} else {
		const {root = '.', artifacts, out, cache, from} = values;
		const options = {root, artifacts, out, cache};
		const readers = {hardhat: readHardhat, forge: readForge};
		if (from !== undefined && !Object.hasOwn(readers, from))
			throw new Error(`--from is hardhat or forge, not ${from}`);
		const folder = values.output ?? join(root, 'generated', 'solidity-debug');
		if (values.watch && values.deployments)
			throw new Error('--watch is for a project, not for --deployments');
		const deployed = async () => {
			const found: SoliditySources[] = [];
			for (const folder of values.deployments ?? []) {
				const {sources, skipped} = await readDeployments({folder});
				found.push(sources);
				for (const {record, why} of skipped)
					console.warn(`warning: ${join(folder, record)}: ${why}`);
			}
			return mergeSources(found);
		};
		const project = () => {
			const sources = from
				? readers[from as keyof typeof readers](options)
				: readProject(options);
			if (!sources) throw new Error(`${from} compiled nothing in ${root}`);
			return sources;
		};
		const write = (sources: SoliditySources) => {
			writeSources(sources, {folder, inProduction: values['in-production']});
			const contracts = sources.compilations.reduce(
				(sum, {contracts: {length}}) => sum + length,
				0,
			);
			const size = statSync(join(folder, 'sources.json')).size;
			console.log(
				`${folder}: ${contracts} contracts, ${(size / 1e6).toFixed(1)} MB`,
			);
			for (const warning of warningsOf(sources))
				console.warn(`warning: ${warning}`);
		};
		if (values.watch) {
			let written: string | undefined;
			let seen: string | undefined;
			let said: string | undefined;
			const look = () => {
				const stamp = stampOf(options);
				// twice the same: the compiler is done writing
				if (stamp !== written && stamp === seen) {
					try {
						write(project());
						written = stamp;
						said = undefined;
					} catch (error) {
						// a build that is half written, or none yet: looked at again
						if (said === (error as Error).message) return;
						said = (error as Error).message;
						console.error(
							`solidity-debug-sources: ${(error as Error).message}`,
						);
					}
				}
				seen = stamp;
			};
			look();
			look();
			setInterval(look, 500);
		} else {
			write(values.deployments ? await deployed() : project());
		}
	}
} catch (error) {
	console.error(`solidity-debug-sources: ${(error as Error).message}`);
	process.exitCode = 1;
}
