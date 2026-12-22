import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
	resolve: {
		alias: {
			// The one difference from revm-wasm's run of the shared suites.
			'engine-under-test': at('./test/engine.ts'),
			// The loader's source, so an edit there is tested without a build.
			'evm-wasm-loader': at('../evm-wasm-loader/src/index.ts'),
		},
	},
	test: {
		// `packages/`, so that the globs below can reach revm-wasm's suites.
		root: at('..'),
		include: [
			'evm2-wasm/test/*.test.ts',
			// Everything revm-wasm asserts about execution. Not its
			// `packaging.test.ts`, which is about its own tarball.
			'revm-wasm/test/{api,differential,isolation,record-calls,store}.test.ts',
		],
	},
});
