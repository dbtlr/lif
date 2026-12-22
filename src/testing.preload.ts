// Loaded before every test file, as `bunfig.toml` names it. A hook registered in a module that
// test files import reaches only the first file that imports it, because Bun loads a module once
// per run.
import { afterEach } from 'bun:test';

import { removeTemporaryDirectories } from './testing';

afterEach(removeTemporaryDirectories);
