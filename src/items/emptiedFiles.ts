/**
 * An item's `<Name>.yaml` that sets nothing any more (no keys) is deleted: a missing file
 * reads the same. One with comments of the user's own isn't deleted without asking: it is
 * written as it is, noted here (`noteEmptiedFile`), and once no command is running (so a bulk
 * command asks once, at its end) one notification asks whether to delete them.
 */
import * as vscode from 'vscode';
import { afterCommands } from '../util/commands';
import { getLogger } from '../util/logger';
import { notify } from '../util/notify';
import { isEmptyYaml } from '../util/yamlFile';

export const DELETE = 'Delete';
export const DELETE_ALL = 'Delete All';
export const KEEP = 'Keep';

/** Files waiting to be asked about, by URI. */
const pending = new Map<string, vscode.Uri>();
let scheduled = false;
let show: typeof notify = notify;

/** For tests: how the question is shown (pass nothing to restore `notify`). */
export function setEmptiedFilesNotify(next?: typeof notify): void {
  show = next ?? notify;
}

/** Notes an emptied file with comments of the user's own, to ask about once no command is running. */
export function noteEmptiedFile(uri: vscode.Uri): void {
  pending.set(uri.toString(), uri);
  getLogger().info(`${vscode.workspace.asRelativePath(uri)} sets nothing now, but has comments of your own: asking whether to delete it`);
  if (!scheduled) {
    scheduled = true;
    afterCommands(askNow);
  }
}

function askNow(): void {
  scheduled = false;
  const uris = [...pending.values()];
  pending.clear();
  if (!uris.length) {
    return;
  }
  const names = uris.map((uri) => vscode.workspace.asRelativePath(uri));
  const message =
    uris.length === 1
      ? `${names[0]} sets nothing now (a missing file reads the same), but has comments of your own. Delete it?`
      : `${uris.length} files set nothing now (a missing file reads the same), but have comments of your own: ${names.join(', ')}. Delete them?`;
  show('info', message, [uris.length === 1 ? DELETE : DELETE_ALL, KEEP], async (choice) => {
    if (choice === KEEP) {
      getLogger().info(`Kept ${names.join(', ')}`);
      return;
    }
    await deleteIfStillEmpty(uris);
  });
}

/** Deletes each file that still sets nothing and has no unsaved changes; says which weren't. */
async function deleteIfStillEmpty(uris: readonly vscode.Uri[]): Promise<void> {
  const kept: string[] = [];
  for (const uri of uris) {
    const name = vscode.workspace.asRelativePath(uri);
    try {
      const dirty = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())?.isDirty;
      const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      if (dirty || !isEmptyYaml(uri, text)) {
        kept.push(`${name} (${dirty ? 'it has unsaved changes' : 'it sets something again'})`);
        continue;
      }
      await vscode.workspace.fs.delete(uri);
      getLogger().info(`Deleted ${name}: it set nothing`);
    } catch (err) {
      if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
        continue;
      }
      kept.push(`${name} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  if (kept.length) {
    show('warning', `Not deleted: ${kept.join('; ')}.`, []);
  }
}
