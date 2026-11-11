/**
 * Why Fabric Data Engineering's (FDE's) kernel can't run a notebook file, and what would fix it.
 *
 * FDE's Fabric kernels are Jupyter kernels, offered by the Jupyter extension on any Jupyter
 * notebook, but they run only notebooks in FDE's work folder. Selected on any other, such as a
 * notebook's `.fabric-supersat/Notebooks` `.ipynb`, the run never finishes, with no error. (The
 * `.py` gets no kernels: its notebook type isn't Jupyter's.)
 *
 * VS Code doesn't let an extension see or change another's kernel, but its `notebookKernel`
 * context key names the selected one, `ms-toolsai.jupyter/<kernel spec>`, as Fabric names those
 * kernels (seen with FDE 1.28):
 * - PySpark: `<hash>..synapse_pyspark./python3./.-m#synapsekernel.synapse_pyspark` (it runs
 *   FDE's Python module);
 * - Python: `<hash>..jupyter././.` (named `jupyter`, with nothing to run).
 *
 * package.json matches either, and so shows a warning button (and a Clear and Run All that
 * explains instead of running) when FDE's kernel is selected on such a file. Both explain with
 * `fdeKernelHelp`.
 */

import type * as vscode from 'vscode';
import { notebookFilesFor } from '../notebooks/files';
import type { FdeCopies } from './copies';
import { FDE_WORK_FOLDER_SETTING } from './layout';

/** What can be done about it, as buttons. */
export type FdeKernelFix = 'openCopy' | 'useFde' | 'upload';

export interface FdeKernelHelp {
  /** Whether FDE's kernel can run the file, as far as this extension knows. */
  readonly runnable: boolean;
  /** The message: what's wrong (or that nothing is). */
  readonly problem: string;
  /** More about it, and how to fix it. */
  readonly detail: string;
  readonly fixes: readonly FdeKernelFix[];
  /** The notebook's copy to run instead (for `openCopy`). */
  readonly copy?: vscode.Uri;
}

const SIGN_IN =
  'Sign in to Fabric Data Engineering before running a copy: without it, its kernel keeps spinning too. ' +
  'There\'s no need to select a workspace in it.';
const OTHER_KERNEL = 'To run this file where it is, select another kernel, such as a local Python one.';

/**
 * Why FDE's kernel can or can't run `uri`, a notebook file of the project in `root`;
 * `undefined` if it isn't one. `workFolder` is FDE's work folder setting, for the message.
 */
export function fdeKernelHelp(
  root: vscode.Uri,
  uri: vscode.Uri,
  copies: Pick<FdeCopies, 'enabled' | 'ipynbFor' | 'nameFor'>,
  workspaceName: string | undefined,
  workFolder: string | undefined,
): FdeKernelHelp | undefined {
  const match = notebookFilesFor(root, uri);
  if (!match) {
    return undefined;
  }
  const { name } = match.files;
  const on = copies.enabled(root);
  const relative = (u: vscode.Uri) => (u.path.startsWith(`${root.path}/`) ? u.path.slice(root.path.length + 1) : u.path);

  if (copies.nameFor(root, uri) !== undefined) {
    return on
      ? {
          runnable: true,
          problem: `This is the Fabric Data Engineering copy of "${name}", in its work folder, so its kernel can run it.`,
          detail: `${SIGN_IN} If it still keeps spinning, check that Fabric Data Engineering's kernel is one from its Fabric collection.`,
          fixes: [],
        }
      : {
          runnable: false,
          problem:
            `Fabric Data Engineering's kernel can't run this copy of "${name}": Fabric Data Engineering isn't using this project's ` +
            'work folder, so the run never finishes.',
          detail:
            `Its work folder (the ${FDE_WORK_FOLDER_SETTING} user setting) is ${workFolder ? `"${workFolder}"` : 'not set'}. ` +
            'It\'s one setting for every project on this computer, so "Stop Using Fabric Data Engineering", or using it in another ' +
            'project, changes it. Run "Use Fabric Data Engineering" to point it back at this project.\n\n' +
            OTHER_KERNEL,
          fixes: ['useFde'],
        };
  }

  const problem =
    `Fabric Data Engineering's kernel can't run ${relative(uri)}: it runs only notebooks in its work folder, ` +
    'so the run never finishes.';
  if (!on) {
    return {
      runnable: false,
      problem,
      detail:
        '"Use Fabric Data Engineering" copies this project\'s notebooks into its work folder, kept in sync with their .py. ' +
        `Then open the notebook's copy and run that.\n\n${OTHER_KERNEL}`,
      fixes: ['useFde'],
    };
  }
  const copy = copies.ipynbFor(root, name);
  if (copy) {
    return {
      runnable: false,
      problem,
      detail: `Run the notebook's copy instead, ${relative(copy)}, which is kept in sync with its .py. ${SIGN_IN}\n\n${OTHER_KERNEL}`,
      fixes: ['openCopy'],
      copy,
    };
  }
  const workspace = workspaceName ? `"${workspaceName}"` : 'the selected workspace';
  return {
    runnable: false,
    problem,
    detail:
      `"${name}" has no copy for ${workspace}. If it isn't in ${workspace} yet, upload it: that makes its copy. ` +
      `If it is, run "Use Fabric Data Engineering" again to copy it.\n\n${OTHER_KERNEL}`,
    fixes: ['upload', 'useFde'],
  };
}
