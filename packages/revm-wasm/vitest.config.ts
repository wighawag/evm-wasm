import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
	resolve: {
		alias: {
			// See test/engine.ts.
			'engine-under-test': at('./test/engine.ts'),
			// The loader's source, so an edit there is tested without a build.
			'evm-wasm-loader': at('../evm-wasm-loader/src/index.ts'),
		},
	},
	test: {
		// `test/browser` is Playwright's, not vitest's: it needs a real browser and
		// the harness's bundler. Without this exclusion vitest would pick the spec
		// up by its `.spec.ts` suffix and fail on an import it cannot resolve.
		exclude: ['**/node_modules/**', '**/dist/**', 'test/browser/**'],
	},
});
