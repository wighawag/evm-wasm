import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {browserSuite} from '../../../revm-wasm/test/browser/suite.js';

const here = dirname(fileURLToPath(import.meta.url));

browserSuite('evm2', resolve(here, '..', 'engine.ts'));
