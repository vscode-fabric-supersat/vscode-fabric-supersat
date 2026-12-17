/**
 * Environment commands beyond download and upload: "Compare Environment with Workspace",
 * "Compare All Environments with Workspace", "Create New Environment", "Delete Environment" and
 * "Delete All Environments in Workspace" (shared with dataflows, see `partsTools.ts`), and
 * "Add Environment Custom Library", environments' own.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { EnvironmentComparison } from '../environments/compare';
import {
  CUSTOM_LIBRARIES_FOLDER,
  isImportableModule,
  NEW_ENVIRONMENT_SPARK_COMPUTE,
  newCustomLibraryProblem,
  newCustomLibraryText,
  SPARK_COMPUTE_PART,
} from '../environments/definition';
import type { EnvironmentFiles } from '../environments/files';
import type { FabricClient } from '../fabric/client';
import { ENVIRONMENT_IN_USE } from '../items/delete';
import { ENVIRONMENT_KIND } from '../environments/transfer';
import { environmentUses, refusalUsesText } from '../environments/uses';
import { summarizeNotebook } from '../notebooks/remote';
import { readNotebookCache } from '../workspace/notebookCache';
import { sameId } from '../items/cache';
import { registerCommand } from '../util/commands';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { assertSafeWritePath, exists, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { defaultEnvironmentOf, localEnvironmentRefs } from '../workspace/metadata';
import { type ResolvedWorkspace, workspaceLabel } from '../workspace/service';
import type { Feature } from './feature';
import type { DeleteScope } from './notebooks';
import { localNotebooks, refreshInformation, type RefreshOptions } from './workspaceTools';
import {
  createPartsItem,
  deleteLocalPartsItem,
  deletePartsItem,
  openPartsComparison,
  openPartsPropertiesComparison,
  partsItemFor,
  type PartsToolsOptions,
  registerPartsTools,
} from './partsTools';

/** What environments add to the shared compare, create and delete commands. */
const ENVIRONMENT_TOOLS: PartsToolsOptions = {
  newFiles: () => [{ path: SPARK_COMPUTE_PART, text: NEW_ENVIRONMENT_SPARK_COMPUTE }],
  deletedWith: 'settings and libraries',
  refusal: {
    one: "Fabric won't delete it while a notebook uses it or it is the workspace's default environment.",
    all: "Fabric won't delete one while a notebook uses it or it is the workspace's default environment: those are skipped, and the log says so.",
  },
  knownUses: (fabric, root, workspace, item, reason) => (reason.includes(ENVIRONMENT_IN_USE) ? knownUsesText(fabric, root, workspace, item) : Promise.resolve(undefined)),
};

export const environmentTools: Feature = {
  name: 'environmentTools',
  activate(context, { auth, fabric, workspace: selected, items, itemSettings }) {
    const refresh = (options: RefreshOptions) => refreshInformation(auth, fabric, selected, items, itemSettings, options);
    context.subscriptions.push(
      ...registerPartsTools(ENVIRONMENT_KIND, fabric, selected, refresh, ENVIRONMENT_TOOLS),

      registerCommand(Commands.addEnvironmentCustomLibrary, 'Add Environment Custom Library', async (arg?: unknown, file?: string) => {
        try {
          const root = requireProjectRoot('add custom libraries in');
          const files = await partsItemFor(ENVIRONMENT_KIND, root, arg, 'Add a Custom Library to');
          if (!files) {
            return undefined;
          }
          const existing = await customLibraryNames(files);
          const chosen =
            file ??
            (await vscode.window.showInputBox({
              title: `Add Custom Library to "${files.name}"`,
              prompt: `File name of the new Python module, in src/Environments/${files.name}/${CUSTOM_LIBRARIES_FOLDER}`,
              placeHolder: 'helper.py',
              ignoreFocusOut: true,
              validateInput: (value) => {
                const problem = value ? newCustomLibraryProblem(value) : 'is empty';
                if (problem) {
                  return `The file name ${problem}.`;
                }
                if (existing.has(value.toLowerCase())) {
                  return `${value} is already one of its custom libraries.`;
                }
                return isImportableModule(value)
                  ? undefined
                  : { message: `Python can't import "${value.replace(/\.py$/i, '')}": use only letters, digits and _, not starting with a digit.`, severity: vscode.InputBoxValidationSeverity.Warning };
              },
            }));
          if (!chosen) {
            return undefined;
          }
          return await addCustomLibrary(files, chosen);
        } catch (err) {
          await reportError('Add Environment Custom Library', err);
          return undefined;
        }
      }),

    );
  },
};

/** Opens an environment's comparison (see `openPartsComparison`). */
export const openEnvironmentComparison = (root: vscode.Uri, workspace: ResolvedWorkspace, comparison: EnvironmentComparison): Promise<void> =>
  openPartsComparison(ENVIRONMENT_KIND, root, workspace, comparison);

/** Opens a diff of an environment's `<Name>.yaml` (see `openPartsPropertiesComparison`). */
export const openPropertiesComparison = (root: vscode.Uri, workspace: ResolvedWorkspace, comparison: EnvironmentComparison): Promise<void> =>
  openPartsPropertiesComparison(ENVIRONMENT_KIND, root, workspace, comparison);

/** Creates `src/Environments/<Name>/Setting/Sparkcompute.yml` (see `NEW_ENVIRONMENT_SPARK_COMPUTE`) and opens it. Nothing changes in Fabric until it's uploaded. */
export const createEnvironment = (root: vscode.Uri, name: string): Promise<EnvironmentFiles> => createPartsItem(ENVIRONMENT_KIND, root, name, ENVIRONMENT_TOOLS);

/** Deletes an environment where `scope` says (see `deletePartsItem`); a refusal as in use names its known uses. */
export const deleteEnvironment = (
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  files: EnvironmentFiles,
  remote: { id: string; displayName: string } | undefined,
  scope: DeleteScope,
) => deletePartsItem(ENVIRONMENT_KIND, fabric, root, workspace, files, remote, scope, ENVIRONMENT_TOOLS);

/** Deletes an environment's local folder (see `deleteLocalPartsItem`). */
export const deleteLocalEnvironment = deleteLocalPartsItem;

/** The file names in an environment's `Libraries/CustomLibraries/`, lower case (a file system may ignore case). */
async function customLibraryNames(files: EnvironmentFiles): Promise<Set<string>> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(files.folder, ...CUSTOM_LIBRARIES_FOLDER.split('/')));
    return new Set(entries.map(([name]) => name.toLowerCase()));
  } catch {
    return new Set();
  }
}

/**
 * Creates `src/Environments/<Name>/Libraries/CustomLibraries/<file>`, a new Python module (see
 * `newCustomLibraryText`), and opens it. Nothing changes in Fabric until the environment is
 * uploaded, and notebooks can import it only once it's published.
 */
export async function addCustomLibrary(files: EnvironmentFiles, file: string): Promise<vscode.Uri> {
  const problem = newCustomLibraryProblem(file);
  if (problem) {
    throw new ActionNeededError(`The file name "${file}" ${problem}.`);
  }
  if (!(await exists(files.folder))) {
    throw new ActionNeededError(`Environment "${files.name}" isn't in src/Environments.`);
  }
  if ((await customLibraryNames(files)).has(file.toLowerCase())) {
    throw new ActionNeededError(`"${file}" is already a custom library of environment "${files.name}".`);
  }
  const library = vscode.Uri.joinPath(files.folder, ...CUSTOM_LIBRARIES_FOLDER.split('/'), file);
  await assertSafeWritePath(files.root, library);
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(library, '..'));
  await vscode.workspace.fs.writeFile(library, new TextEncoder().encode(newCustomLibraryText(file)));
  getLogger().info(`Added custom library ${file} to environment "${files.name}"`);
  await vscode.commands.executeCommand('vscode.open', library);
  return library;
}

/**
 * What is known to use an environment Fabric refused to delete as in use (`environmentUses`):
 * the workspace's notebooks as last cached by Refresh Workspace Information, the project's
 * notebooks' headers, and the workspace's default environment (its Spark settings: one request).
 * Never throws: what can't be read is said, or left out.
 */
async function knownUsesText(
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  environment: { id: string; displayName: string },
): Promise<string> {
  const log = getLogger();
  const failure = (what: string) => (err: unknown) => {
    log.warn(`Known uses of environment "${environment.displayName}": couldn't read ${what}`, err);
    return undefined;
  };
  const [cache, spark, local] = await Promise.all([
    readNotebookCache(root, workspace.name).catch(failure('the notebook cache')),
    fabric.getSparkSettings(workspace.id).catch(failure(`${workspaceLabel(workspace)}'s Spark settings`)),
    localNotebooks(root)
      .then((l) => localEnvironmentRefs(l, workspace.id))
      .catch(failure('src/Notebooks')),
  ]);
  const notebooks = (cache?.notebooks ?? []).flatMap((n) => {
    const found = n.gitPath && n.gitText !== undefined ? summarizeNotebook(n.gitPath, n.gitText).environment : undefined;
    return found ? [{ notebook: n.name, ...found }] : [];
  });
  const entries = environmentUses({
    workspace,
    environments: [{ id: environment.id, name: environment.displayName }],
    localEnvironments: [],
    notebooks,
    localNotebooks: local ?? [],
    defaultEnvironment: defaultEnvironmentOf(spark),
    cache: [],
  });
  return refusalUsesText({
    entry: entries.find((e) => e.id && sameId(e.id, environment.id)),
    workspace: workspace.name,
    notebooksCached: !!cache,
    notebooksAsOf: cache?.asOf,
    defaultUnknown: !spark,
  });
}
