import { Application } from '@loomcli/core';
import { agentHooks } from '@loomcli/plugins/agent-hooks';
import { format } from '@loomcli/plugins/format';
import { help } from '@loomcli/plugins/help';
import { helpPage } from '@loomcli/plugins/help/views';
import { interaction } from '@loomcli/plugins/interaction';
import { selfUpdate } from '@loomcli/plugins/self-update';
import { version } from '@loomcli/plugins/version';

import Package from '../package.json';
import { add } from './add';
import { depend } from './depend';
import { direction } from './direction';
import { doctor } from './doctor';
import { edit } from './edit';
import { group } from './group';
import { guide } from './guide';
import { init } from './init';
import { list } from './list';
import { move } from './move';
import { next } from './next';
import { note } from './note';
import { order } from './order';
import { show } from './show';
import { tag } from './tag';
import { tags } from './tags';
import { tree } from './tree';
import { undepend } from './undepend';
import { untag } from './untag';

export const lif = new Application('lif', {
  description: 'A local task board that enforces project rules for coding agents.',
  plugins: [
    help(),
    format(),
    interaction(),
    // A resumed or forked session still holds the guide, so the hook does not run there.
    agentHooks({
      hooks: [
        { event: 'SessionStart', matcher: 'startup|clear|compact', run: ['guide', '--hook'] },
      ],
    }),
    // Update notices would have lif contact GitHub in the background.
    selfUpdate({ notices: false }),
    version(),
  ],
  version: Package.version,
})
  .command(init)
  .command(add)
  .command(show)
  .command(list)
  .command(next)
  .command(depend)
  .command(undepend)
  .command(order)
  .command(edit)
  .command(move)
  .command(note)
  .command(tag)
  .command(untag)
  .command(tags)
  .command(group)
  .command(tree)
  .command(direction)
  .command(guide)
  .command(doctor)
  .action(({ command, graph, out }) =>
    out.render({ command, graph, variant: 'extended' }, helpPage),
  );
