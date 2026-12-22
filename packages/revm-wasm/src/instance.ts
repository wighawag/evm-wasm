import {
	createEvmOf,
	createEvmOfSync,
	Evm,
	type ArtifactInfo,
	type CreateOptions as LoaderCreateOptions,
	type RawExports,
	type RequestDefaults,
	type StateStore,
} from 'evm-wasm-loader';

/** What the artifact says about itself, for a bug report to quote verbatim. */
export interface BuildInfo extends ArtifactInfo {
	/** revm's crate version, for example `42.0.1`. */
	revm: string;
	/** The exact revm git revision this artifact was built from. */
	revmRev: string;
}

/** `createRevm`'s options. The engine is not one of them: it is revm. */
export type CreateOptions = Omit<LoaderCreateOptions, 'expectEngine'>;

/** `evm-wasm-loader`'s `Evm`, with revm's version under the names it has always had here. */
export class Revm extends Evm {
	declare readonly info: BuildInfo;
	/** revm's crate version. The same value as `engineVersion`. */
	readonly revmVersion: string;
	/** The exact revm revision the artifact was built from. The same value as `engineRevision`. */
	readonly revmRevision: string;

	constructor(
		exports: RawExports,
		defaults: RequestDefaults,
		store?: StateStore,
	) {
		super(exports, defaults, store, 'revm');
		this.revmVersion = this.info.revm;
		this.revmRevision = this.info.revmRev;
	}
}

/**
 * Create an EVM instance.
 *
 * ```ts
 * const evm = await createRevm({wasm: new URL('revm.wasm', import.meta.url), state: myStore});
 * const out = evm.call({to: addr, data, gasLimit: 100_000n});
 * ```
 *
 * Another engine's artifact is refused by name: `revmVersion` would be a lie.
 */
export async function createRevm(options: CreateOptions): Promise<Revm> {
	return createEvmOf(Revm, {...options, expectEngine: 'revm'});
}

/**
 * Create an EVM instance without awaiting, when the wasm is already bytes or an
 * already-compiled module. Useful in Node, in a worker, and in tests.
 */
export function createRevmSync(
	options: CreateOptions & {
		wasm: Uint8Array | ArrayBuffer | WebAssembly.Module;
	},
): Revm {
	return createEvmOfSync(Revm, {...options, expectEngine: 'revm'});
}
