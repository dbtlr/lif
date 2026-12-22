import { Application } from '@loomcli/core';
import { format } from '@loomcli/plugins/format';
import { help } from '@loomcli/plugins/help';
import { helpPage } from '@loomcli/plugins/help/views';
import { interaction } from '@loomcli/plugins/interaction';

import { init } from './init';

export const lif = new Application('lif', {
  description: 'A lightweight local task management tool built for agents.',
  plugins: [help(), format(), interaction()],
})
  .command(init)
  .action(({ command, graph, out }) =>
    out.render({ command, graph, variant: 'extended' }, helpPage),
  );
