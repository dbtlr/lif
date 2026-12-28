#!/usr/bin/env bun
import { processHandle } from '@loomcli/core';

import { lif } from './application';
import { isolatedProgram } from './program';

const { program, undecoded } = processHandle();

// Loom does not check a program it is given, so what it found in its own is passed on. Without that,
// the hook could be installed with a path that does not exist.
await lif.run({ process: processHandle({ program: isolatedProgram(program), undecoded }) });
