/**
 * "Refresh Items Cache": lists every workspace's items and folders from Fabric again, for
 * when the user knows they'll need the cache soon (see `items/itemsCache.ts`). Unlike the
 * automatic refreshes, it may ask to sign in, and always lists everything.
 */
import { Commands } from '../constants';
import { registerCommand } from '../util/commands';
import { reportError } from '../util/errors';
import { notify } from '../util/notify';
import { withProgress } from '../util/progress';
import type { Feature } from './feature';

const TITLE = 'Refresh Items Cache';

export const itemsCache: Feature = {
  name: 'itemsCache',
  activate(context, { items }) {
    context.subscriptions.push(
      registerCommand(Commands.refreshItemsCache, TITLE, async () => {
        try {
          const result = await withProgress('Listing the items in your workspaces…', () => items.refresh({ interactive: true, force: true }));
          if (!result) {
            return undefined;
          }
          const count = `${result.workspaces} ${result.workspaces === 1 ? 'workspace' : 'workspaces'}`;
          const skipped = result.skipped.length
            ? ` ${result.skipped.length} couldn't be listed (${result.skipped.map((s) => `"${s.workspace}"`).join(', ')}), so ${result.skipped.length === 1 ? 'it isn\'t' : 'they aren\'t'} cached; see the log for why.`
            : '';
          notify(result.skipped.length ? 'warning' : 'info', `Cached the items and folders of ${count}.${skipped}`);
          return result;
        } catch (err) {
          await reportError(TITLE, err);
          return undefined;
        }
      }),
    );
  },
};
