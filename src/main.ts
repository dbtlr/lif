#!/usr/bin/env bun
import { processHandle } from '@loomcli/core';

import { lif } from './application';

// The words that start lif again, which the session-start hook is installed with. Bun reads
// `bunfig.toml`, `.env`, and `tsconfig.json` from the working directory before lif runs, so without
// these flags the hook would run the code of whichever project a session opens in. A compiled lif is
// one word.
const [runtime = '', ...script] = processHandle().program;
const program =
  script.length === 0
    ? [runtime]
    : [runtime, '--no-env-file', '--config=/dev/null', '--tsconfig-override=/dev/null', ...script];

await lif.run({ process: processHandle({ program }) });
