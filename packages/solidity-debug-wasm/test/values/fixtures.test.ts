import {expect, it} from 'vitest';
import {makeFixtures} from '../fixtures/make.js';

/** `MAKE_FIXTURES=1 pnpm test:values fixtures` writes `test/fixtures/builds.json` again. */
it.runIf(process.env.MAKE_FIXTURES)('makes the fixtures', async () => {
	await makeFixtures();
	expect(true).toBe(true);
});
