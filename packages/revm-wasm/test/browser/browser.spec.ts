import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {browserSuite} from './suite.js';

const here = dirname(fileURLToPath(import.meta.url));

browserSuite('revm', resolve(here, '..', 'engine.ts'));
