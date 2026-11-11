import { getConfig } from './config';
import { type Notify, notify } from './notify';

/**
 * Ends a command that downloaded one item. With `downloads.openWhenDone` on (the default),
 * runs `open` (opening it says it's done, so no message is shown); with it off, shows
 * `message` with a `button` that runs `open` instead. `ui` replaces the real calls in tests.
 */
export async function finishDownload(
  message: string,
  button: string,
  open: () => Thenable<unknown>,
  ui: { notify: Notify; openWhenDone?: boolean } = { notify },
): Promise<void> {
  if (ui.openWhenDone ?? getConfig().downloads.openWhenDone) {
    await open();
  } else {
    ui.notify('info', message, [button], open);
  }
}
