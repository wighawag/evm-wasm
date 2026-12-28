import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The sources of the packages here, so an edit there is tested without a build. */
export const alias = {
	'evm-wasm-loader': at('../evm-wasm-loader/src/index.ts'),
	'evm2-wasm': at('../evm2-wasm/src/index.ts'),
};

export default defineConfig({
	resolve: {alias},
	test: {include: ['test/*.test.ts']},
});
