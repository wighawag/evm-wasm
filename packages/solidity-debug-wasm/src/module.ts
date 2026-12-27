/** The wasm module: bytes in, JSON out. One instance holds one transaction. */

/** Where the `.wasm` is: its bytes, a URL, a response, or a compiled module. */
export type WasmSource =
	| Uint8Array
	| ArrayBuffer
	| WebAssembly.Module
	| URL
	| string
	| Response
	| Promise<Response>;

interface Exports {
	memory: WebAssembly.Memory;
	solidity_debug_abi_version(): number;
	solidity_debug_input(length: number): number;
	solidity_debug_output(): number;
	solidity_debug_load(): number;
	solidity_debug_open(): number;
	solidity_debug_ask(): number;
}

const ABI_VERSION = 1;

export async function compile(source: WasmSource): Promise<WebAssembly.Module> {
	if (source instanceof WebAssembly.Module) return source;
	if (source instanceof Uint8Array || source instanceof ArrayBuffer)
		return WebAssembly.compile(source as BufferSource);
	const response = await (source instanceof URL || typeof source === 'string'
		? fetch(source)
		: source);
	if (!response.ok)
		throw new Error(
			`solidity-debug-wasm: its .wasm could not be loaded (HTTP ${response.status})`,
		);
	return WebAssembly.compile(await response.arrayBuffer());
}

export class Instance {
	#exports: Exports | undefined;

	private constructor(exports: Exports) {
		this.#exports = exports;
	}

	static async create(module: WebAssembly.Module): Promise<Instance> {
		const {exports} = await WebAssembly.instantiate(module, {});
		const e = exports as unknown as Exports;
		const version = e.solidity_debug_abi_version?.();
		if (version !== ABI_VERSION)
			throw new Error(
				`solidity-debug-wasm: this .wasm is not the one of this version of the package (interface ${version ?? 'unknown'}, not ${ABI_VERSION})`,
			);
		return new Instance(e);
	}

	/** Throws what the module says is wrong. */
	call(what: 'load' | 'open' | 'ask', input: Uint8Array): unknown {
		const e = this.#exports;
		if (!e) throw new Error('solidity-debug-wasm: the session is closed');
		let answer: {error?: string};
		try {
			const at = e.solidity_debug_input(input.length);
			new Uint8Array(e.memory.buffer, at >>> 0, input.length).set(input);
			const length = e[`solidity_debug_${what}`]() >>> 0;
			const bytes = new Uint8Array(
				e.memory.buffer,
				e.solidity_debug_output() >>> 0,
				length,
			);
			answer = JSON.parse(new TextDecoder().decode(bytes));
		} catch (error) {
			// a trap leaves the instance in no known state
			this.#exports = undefined;
			throw new Error(
				`solidity-debug-wasm: it stopped while reading the transaction, which may be too large for it (${(error as Error).message})`,
				{cause: error},
			);
		}
		if (answer?.error !== undefined)
			throw new Error(`solidity-debug-wasm: ${answer.error}`);
		return answer;
	}

	/** Bytes of memory it takes. */
	get size(): number {
		return this.#exports?.memory.buffer.byteLength ?? 0;
	}

	/** Its memory goes with it: wasm memory never gets smaller. */
	drop() {
		this.#exports = undefined;
	}
}
