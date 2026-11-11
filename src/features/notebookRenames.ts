/**
 * Renames the items cache saw (`ItemsCache.onDidRename`): a lakehouse, environment or workspace
 * listed again with the same ID and a new name, or a workspace whose label changed because
 * another with the same name came or went (`Sales` and `Sales (3f2a9c1e)`).
 *
 * Each local notebook whose `.py` header has such an item gets the `<Name>.yaml` entries that
 * named it updated (only those: `renameReferenceNames`), and, for a renamed default lakehouse,
 * the header's `default_lakehouse_name` (and so its `.ipynb`). One warning says what changed.
 * A notebook with unsaved changes, or whose `<Name>.yaml` has a YAML error, is left as it is
 * and listed: its names then don't match its header, which uploads and Sync Workspace report
 * (`resolveNameMismatches`). A rename the cache didn't see (e.g. the item wasn't cached
 * before) is left to that check too.
 *
 * Each notebook is changed in its queue (`notebookQueue`, see `notebooks/notebookQueue.ts`), so
 * it never changes a notebook a check or a save is half way through. The refresh waits for the
 * notebooks it can (the warning then comes before it ends); one whose queue is busy with work
 * that isn't waiting on the cache is changed after that work, without holding the refresh up,
 * and gets a warning of its own.
 */
import * as vscode from 'vscode';
import { findItemById, sameId } from '../items/cache';
import type { CacheRenamed } from '../items/itemsCache';
import {
  findNotebookContent,
  isNotebookContent,
  listLocalNotebooks,
  type NotebookFiles,
  readTextIfExists,
  renameReferenceNames,
  writeNotebookPy,
} from '../notebooks/files';
import { setDefaultLakehouseName } from '../notebooks/lakehouses';
import { headerIds, type ReferenceName } from '../notebooks/referenceNames';
import { ActionNeededError } from '../util/errorFix';
import { getLogger } from '../util/logger';
import { notify } from '../util/notify';
import { notebookQueue } from './notebookQueue';
import { openDocument } from './notebookSync';

/** What a rename changed in one notebook. */
interface NotebookRenamed {
  names: { from: ReferenceName; to: ReferenceName }[];
  /** The header's `default_lakehouse_name` was updated: the lakehouse's old and new name. */
  header?: { from: string; to: string };
}

/** Applies what the cache saw renamed to the notebooks in `root`, and says what changed. */
export async function applyCacheRenames(root: vscode.Uri, renamed: CacheRenamed, show: typeof notify = notify): Promise<void> {
  const now: Promise<Outcome>[] = [];
  const later: Promise<Outcome>[] = [];
  for (const files of await listLocalNotebooks(root)) {
    const run = notebookQueue.forRename(files.name, 'a rename in Fabric', () => outcome(files, renamed));
    if ('now' in run) {
      now.push(run.now);
    } else {
      later.push(run.later);
    }
  }
  report(await Promise.all(now), show);
  if (later.length) {
    void Promise.all(later).then((outcomes) => report(outcomes, show));
  }
}

/** What a rename did to one notebook: `result`, or why it was skipped (`reason`). */
interface Outcome {
  files: NotebookFiles;
  result?: NotebookRenamed;
  reason?: string;
}

async function outcome(files: NotebookFiles, renamed: CacheRenamed): Promise<Outcome> {
  try {
    return { files, result: await renameInNotebook(files, renamed) };
  } catch (err) {
    return { files, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Logs what renames did and shows one warning for them, if they changed or skipped anything. */
function report(outcomes: readonly Outcome[], show: typeof notify): void {
  const log = getLogger();
  const descriptions = new Set<string>();
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const { files, result, reason } of outcomes) {
    if (reason !== undefined) {
      log.warn(`Notebook "${files.name}": names not updated after a rename in Fabric: ${reason}`);
      skipped.push(`"${files.name}" (${reason})`);
      continue;
    }
    if (!result || (!result.names.length && !result.header)) {
      continue;
    }
    const lines = result.names.map(({ from, to }) => `${describe(from)} is now ${describe(to)}`);
    lines.forEach((line) => descriptions.add(line));
    const { header } = result;
    if (header) {
      lines.push(`the header's default lakehouse name is now "${header.to}"`);
      // Said once: by the .yaml entry that names it, if there is one.
      if (!result.names.some((n) => n.to.name === header.to)) {
        descriptions.add(`lakehouse "${header.from}" is now "${header.to}"`);
      }
    }
    log.info(`Notebook "${files.name}", after a rename in Fabric: ${lines.join('; ')}`);
    updated.push(result.header ? `${files.name}.yaml and ${files.name}.py` : `${files.name}.yaml`);
  }
  if (!updated.length && !skipped.length) {
    return;
  }
  const parts: string[] = [];
  if (updated.length) {
    parts.push(`Renamed in Fabric: ${[...descriptions].join('; ')}. Updated ${updated.join(', ')}.`);
  }
  if (skipped.length) {
    parts.push(
      `Not updated after a rename in Fabric: ${skipped.join('; ')}. Their names no longer match their .py header: Upload and Sync Workspace offer to fix them.`,
    );
  }
  show('warning', parts.join(' '));
}

/**
 * Updates one notebook's names (and default lakehouse name) for `renamed`, if its header has an
 * item that was renamed or is in a workspace whose label changed. `undefined`: not affected, or
 * not a notebook the extension changes. Throws, changing nothing, if a file has unsaved changes
 * or the `.yaml` has a YAML error.
 */
async function renameInNotebook(files: NotebookFiles, renamed: CacheRenamed): Promise<NotebookRenamed | undefined> {
  if ((await findNotebookContent(files))?.extension !== 'py') {
    return undefined;
  }
  const py = await readTextIfExists(files.py);
  if (py === undefined || !isNotebookContent('py', py)) {
    return undefined;
  }
  const ids = headerIds(py);
  const affected = (id: string) =>
    renamed.items.some((i) => sameId(i.id, id)) ||
    renamed.workspaces.some((w) => {
      const found = findItemById(renamed.before, id);
      return found && sameId(found.workspace.id, w.id);
    });
  if (![...ids.defaultLakehouse, ...ids.otherLakehouses, ...ids.environment].some(affected)) {
    return undefined;
  }
  const dirty = [files.py, files.ipynb, files.properties].find((uri) => openDocument(uri)?.isDirty);
  if (dirty) {
    throw new ActionNeededError(`${vscode.workspace.asRelativePath(dirty)} has unsaved changes`);
  }
  const renamedDefault = ids.defaultLakehouse[0] && renamed.items.find((i) => i.type === 'Lakehouse' && sameId(i.id, ids.defaultLakehouse[0]));
  const nextPy = renamedDefault ? setDefaultLakehouseName(py, renamedDefault.to) : py;
  // The .yaml first: one with a YAML error throws before the .py is changed.
  const names = await renameReferenceNames(files, py, renamed.before, renamed.after);
  if (nextPy !== py) {
    await writeNotebookPy(files, nextPy);
  }
  return { names, header: nextPy !== py && renamedDefault ? { from: renamedDefault.from, to: renamedDefault.to } : undefined };
}

function describe(ref: ReferenceName): string {
  return `"${ref.name}" (${ref.workspace})`;
}
