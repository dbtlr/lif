import { Application } from '@loomcli/core';
import { format } from '@loomcli/plugins/format';
import { help } from '@loomcli/plugins/help';

export const lif = new Application('lif', {
  description: 'A lightweight local task management tool built for agents.',
  plugins: [help(), format()],
}).action(({ out }) => out.print('lif has no commands yet.'));
