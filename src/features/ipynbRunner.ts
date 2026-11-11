/**
 * Running a notebook's `.py`. VS Code's kernels (the Jupyter extension's, and through it Fabric
 * Data Engineering's) are offered only to Jupyter notebooks, so the `.py`, of this extension's
 * own notebook type, has none. This registers one kernel for it, "Run in the Notebook's
 * .ipynb", which hands each run to the notebook's `.ipynb` in use (a Fabric Data Engineering
 * copy while that's on):
 *
 * 1. A `.py` with unsaved changes is saved first, if the user agrees: the `.ipynb` is
 *    generated from the saved `.py`. Declining runs nothing.
 * 2. The `.ipynb` is brought up to date with the `.py` (keeping the outputs of unchanged cells).
 * 3. It opens in place of the `.py`, like "Switch Between .py and .ipynb".
 * 4. Once its cells match the `.py`'s, the same cells (by position) run there, with the
 *    `.ipynb`'s own kernel (VS Code asks for one if none is selected).
 *
 * Nothing runs in the `.py` itself: its file can't keep outputs. An `.ipynb` with unsaved
 * changes isn't updated: if only its outputs changed (e.g. cells were run), its cells are
 * still the `.py`'s and the run goes ahead; if its cells changed, or they don't match the
 * `.py`'s for any other reason, it's opened but nothing runs, and a warning says why.
 */

import * as vscode from 'vscode';
import { ipynbLocationsSettled, notebookFilesFor, syncNotebookFiles } from '../notebooks/files';
import { FABRIC_NOTEBOOK_TYPE } from '../notebooks/serializer';
import { openInPlaceOf } from '../util/editors';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { projectRoot } from '../util/localState';
import { toLf } from '../util/text';
import { openDocument, saveForCommand } from './notebookSync';
import { ask } from '../util/notify';

export const RUN_IN_IPYNB_CONTROLLER_ID = 'fabric-supersat.runInIpynb';
const RUN_TITLE = 'Run in the Notebook\'s .ipynb';
const SAVE_AND_RUN = 'Save and Run';

/** How long to wait for an open `.ipynb` to reload what the sync wrote. */
const RELOAD_TIMEOUT_MS = 5000;
const RELOAD_POLL_MS = 50;

export interface RunInIpynbOptions {
  /** Clears the `.ipynb`'s outputs before running (Clear and Run All). */
  clearFirst?: boolean;
  /** Whether to save a `.py` with unsaved changes; by default, asks. */
  confirmSave?: (py: vscode.Uri) => Promise<boolean>;
  /** Runs cells of the `.ipynb`, open in the active editor; by default, VS Code's `notebook.cell.execute`. */
  execute?: (ipynb: vscode.Uri, ranges: readonly vscode.NotebookRange[]) => Thenable<unknown>;
}

/**
 * Registers the `.py`'s kernel, "Run in the Notebook's .ipynb", and makes it the preferred one
 * for each `.py`. `root` is the project folder (by default, the open one); `id` is for tests.
 */
export function registerIpynbRunner(root: () => vscode.Uri | undefined = projectRoot, id = RUN_IN_IPYNB_CONTROLLER_ID): vscode.Disposable {
  const controller = vscode.notebooks.createNotebookController(id, FABRIC_NOTEBOOK_TYPE, RUN_TITLE);
  controller.description = 'Fabric Supersat';
  controller.detail = 'Opens the notebook\'s .ipynb in place of the .py and runs the cells there, with its kernel';
  controller.executeHandler = async (cells, notebook) => {
    try {
      const at = root();
      if (!at) {
        throw new ActionNeededError('Open the project folder first.');
      }
      await runInIpynb(at, notebook, cells.map((c) => c.index));
    } catch (err) {
      await reportError(RUN_TITLE, err);
    }
  };
  const prefer = (notebook: vscode.NotebookDocument) => {
    if (notebook.notebookType === FABRIC_NOTEBOOK_TYPE) {
      controller.updateNotebookAffinity(notebook, vscode.NotebookControllerAffinity.Preferred);
    }
  };
  vscode.workspace.notebookDocuments.forEach(prefer);
  return vscode.Disposable.from(controller, vscode.workspace.onDidOpenNotebookDocument(prefer));
}

/**
 * Runs cells of a notebook's `.py` (`'all'`, or their indexes) in its `.ipynb`, as the file
 * comment describes. Returns the `.ipynb` they ran in, or `undefined` if saving was declined.
 */
export async function runInIpynb(
  root: vscode.Uri,
  py: vscode.NotebookDocument,
  cells: readonly number[] | 'all',
  options: RunInIpynbOptions = {},
): Promise<vscode.Uri | undefined> {
  // Which .ipynb is in use (e.g. a Fabric Data Engineering copy just made) is settled first.
  await ipynbLocationsSettled();
  const match = notebookFilesFor(root, py.uri);
  if (!match || match.kind !== 'py') {
    throw new ActionNeededError('Open a notebook\'s .py from src/Notebooks first.');
  }
  const { files } = match;
  const pyName = vscode.workspace.asRelativePath(files.py);
  const ipynbName = vscode.workspace.asRelativePath(files.ipynb);
  if (py.isDirty) {
    const confirm = options.confirmSave ?? confirmSave;
    if (!(await confirm(files.py))) {
      return undefined;
    }
    if (!(await saveForCommand(py))) {
      throw new ActionNeededError(`${pyName} couldn't be saved, so nothing was run.`);
    }
  }
  // The .py's cells as saved, read before its editor is closed.
  const expected = py.getCells().map((c) => ({ kind: c.kind, text: comparable(c.document.getText()) }));
  const open = openDocument(files.ipynb);
  if (open?.isDirty) {
    // Unsaved outputs alone (after running cells) are fine: its cells are still the .py's.
    if (!('notebookType' in open) || !sameCells(open, expected)) {
      await openInPlaceOf(files.py, files.ipynb);
      throw new ActionNeededError(
        `${ipynbName} has unsaved changes to its cells, so it wasn't updated from ${pyName} and nothing was run. ` +
          'It\'s open now: save it (which updates the .py) or revert it, then run again.',
      );
    }
  } else {
    await syncNotebookFiles(files, 'py');
  }
  await openInPlaceOf(files.py, files.ipynb);
  const editor = vscode.window.activeNotebookEditor;
  if (editor?.notebook.uri.toString() !== files.ipynb.toString()) {
    throw new ActionNeededError(`${ipynbName} didn't open in the notebook editor, so nothing was run.`);
  }
  if (!(await cellsMatch(editor.notebook, expected))) {
    throw new ActionNeededError(
      `${ipynbName}'s cells don't match ${pyName}'s, so nothing was run. It's open now: check it, then run again.`,
    );
  }
  if (options.clearFirst) {
    await vscode.commands.executeCommand('notebook.clearAllCellsOutputs');
  }
  const ranges = cells === 'all' ? [new vscode.NotebookRange(0, editor.notebook.cellCount)] : toRanges(cells);
  if (ranges.length) {
    editor.selection = new vscode.NotebookRange(ranges[0].start, ranges[0].start + 1);
    editor.revealRange(editor.selection, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
  }
  const execute =
    options.execute ??
    ((ipynb: vscode.Uri, rs: readonly vscode.NotebookRange[]) =>
      vscode.commands.executeCommand('notebook.cell.execute', { ranges: rs.map((r) => ({ start: r.start, end: r.end })), document: ipynb }));
  await execute(files.ipynb, ranges);
  return files.ipynb;
}

async function confirmSave(py: vscode.Uri): Promise<boolean> {
  const choice = await ask('warning',
    `Save ${vscode.workspace.asRelativePath(py)} to run it?`,
    {
      modal: true,
      detail:
        'A notebook\'s .py has no kernels, so its cells run in the notebook\'s .ipynb, which is updated from the saved .py. ' +
        'The .ipynb opens in place of the .py, and the cells run there.',
    },
    SAVE_AND_RUN,
  );
  return choice === SAVE_AND_RUN;
}

type ExpectedCells = readonly { kind: vscode.NotebookCellKind; text: string }[];

/** Whether the `.ipynb`'s cells are the `.py`'s: the same kinds and text, in order. */
function sameCells(ipynb: vscode.NotebookDocument, expected: ExpectedCells): boolean {
  return (
    ipynb.cellCount === expected.length &&
    ipynb.getCells().every((cell, i) => cell.kind === expected[i].kind && comparable(cell.document.getText()) === expected[i].text)
  );
}

/** `sameCells`, waiting a little for an open `.ipynb` to reload what the sync wrote. */
async function cellsMatch(ipynb: vscode.NotebookDocument, expected: ExpectedCells): Promise<boolean> {
  for (let waited = 0; !sameCells(ipynb, expected); waited += RELOAD_POLL_MS) {
    if (waited >= RELOAD_TIMEOUT_MS) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, RELOAD_POLL_MS));
  }
  return true;
}

/** Cell text compared as the `.ipynb` conversion compares it: LF line endings, no trailing newlines. */
function comparable(text: string): string {
  return toLf(text).replace(/\n+$/, '');
}

/** Cell indexes as ranges of consecutive cells, in order. */
export function toRanges(indexes: readonly number[]): vscode.NotebookRange[] {
  const sorted = [...new Set(indexes)].sort((a, b) => a - b);
  const ranges: vscode.NotebookRange[] = [];
  for (const i of sorted) {
    const last = ranges.at(-1);
    if (last && last.end === i) {
      ranges[ranges.length - 1] = last.with({ end: i + 1 });
    } else {
      ranges.push(new vscode.NotebookRange(i, i + 1));
    }
  }
  return ranges;
}
