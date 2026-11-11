/**
 * Environment commands beyond download and upload: "Compare Environment with Workspace",
 * "Compare All Environments with Workspace", "Create New Environment", "Add Environment Custom Library"
 * and "Delete Environment".
 * "Compare Environment with Workspace" fetches the environment live; "Compare All Environments
 * with Workspace" uses the environment cache (`src/workspace/environmentCache.ts`), which
 * "Refresh Workspace Information" fills, as "Compare All Notebooks with Workspace" does.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import { compareCachedEnvironments, compareOneEnvironment, type EnvironmentComparison } from '../environments/compare';
import {
  changedFiles,
  contentFiles,
  CUSTOM_LIBRARIES_FOLDER,
  type EnvironmentFile,
  isImportableModule,
  isTextPart,
  NEW_ENVIRONMENT_SPARK_COMPUTE,
  newCustomLibraryProblem,
  newCustomLibraryText,
  SPARK_COMPUTE_PART,
} from '../environments/definition';
import {
  checkEnvironmentName,
  type EnvironmentFiles,
  environmentFiles,
  environmentFilesFor,
  listLocalEnvironments,
  NEW_ENVIRONMENT_PROPERTIES_FILE,
  localEnvironments,
  readEnvironmentFiles,
} from '../environments/files';
import { cachedEnvironmentSources, readEnvironmentCache } from '../workspace/environmentCache';
import type { FabricClient } from '../fabric/client';
import { ENVIRONMENT_IN_USE } from '../items/delete';
import { deleteEnvironments } from '../environments/transfer';
import { environmentUses, refusalUsesText } from '../environments/uses';
import { summarizeNotebook } from '../notebooks/remote';
import { readNotebookCache } from '../workspace/notebookCache';
import { sameId } from '../items/cache';
import { propertiesText, readTextIfExists } from '../notebooks/files';
import { registerCommand, runAsCommand } from '../util/commands';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { folderNameProblem } from '../util/folderNames';
import { assertSafeWritePath, exists, projectRoot, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { withProgress } from '../util/progress';
import { findByName } from '../util/names';
import { defaultEnvironmentOf, describePropertyDifferences, localEnvironmentRefs, ONLY_LOCAL, type CompareStatus } from '../workspace/metadata';
import { type ResolvedWorkspace, type WorkspaceService, workspaceLabel } from '../workspace/service';
import type { Feature } from './feature';
import { type DeleteScope, deleteInWorkspaceOnly, deleteScopes } from './notebooks';
import { tabUri } from '../util/editors';
import { localNotebooks, PROPERTIES_BUTTON, refreshInformation, type RefreshOptions, remoteDocuments } from './workspaceTools';
import { ask, notify } from '../util/notify';
import { noteOutcome } from '../util/diagnostics';

export const environmentTools: Feature = {
  name: 'environmentTools',
  activate(context, { auth, fabric, workspace: selected, items, notebookSettings }) {
    const refresh = (options: RefreshOptions) => refreshInformation(auth, fabric, selected, items, notebookSettings, options);
    context.subscriptions.push(
      registerCommand(Commands.compareEnvironmentWithWorkspace, 'Compare Environment with Workspace', async (arg?: unknown) => {
        try {
          const root = requireProjectRoot('compare environments in');
          const files = await environmentFor(root, arg, 'Compare');
          if (!files) {
            return undefined;
          }
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const compared = await withProgress(`Comparing "${files.name}" with ${workspaceLabel(workspace)}…`, () => compareOneEnvironment(fabric, root, workspace, files.name));
          const { status, properties } = compared;
          const note = properties && describePropertyDifferences(properties);
          if (status === 'Same' && !note) {
            notify('info', `"${files.name}" is the same in src/Environments and ${workspaceLabel(workspace)}, description and folder included.`);
          } else if (status === ONLY_LOCAL) {
            notify('info', `"${files.name}" isn't in ${workspaceLabel(workspace)}. Upload it with Upload Environment.`);
          } else if (status === 'Not Fetched') {
            notify('warning', `"${files.name}" couldn't be fetched from ${workspaceLabel(workspace)}: ${compared.source?.error ?? 'unknown error'}`);
          } else {
            await openEnvironmentComparison(root, workspace, compared);
          }
          return status;
        } catch (err) {
          await reportError('Compare Environment with Workspace', err);
          return undefined;
        }
      }),

      registerCommand(Commands.compareAllEnvironmentsWithWorkspace, COMPARE_ALL, () => compareAll(selected, refresh)),

      registerCommand(Commands.newEnvironment, 'Create New Environment', async (name?: string) => {
        try {
          const root = requireProjectRoot('create environments in');
          const chosen =
            name ??
            (await vscode.window.showInputBox({
              title: 'Create New Environment',
              prompt: 'Name of the environment (its folder in src/Environments, and its name in Fabric when uploaded)',
              validateInput: async (value) => {
                const problem = value ? folderNameProblem(value) : 'is empty';
                if (problem) {
                  return `The name ${problem}.`;
                }
                return (await exists(environmentFiles(root, value).folder)) ? `src/Environments/${value} already exists.` : undefined;
              },
            }));
          if (!chosen) {
            return undefined;
          }
          return await createEnvironment(root, chosen);
        } catch (err) {
          await reportError('Create New Environment', err);
          return undefined;
        }
      }),

      registerCommand(Commands.addEnvironmentCustomLibrary, 'Add Environment Custom Library', async (arg?: unknown, file?: string) => {
        try {
          const root = requireProjectRoot('add custom libraries in');
          const files = await environmentFor(root, arg, 'Add a Custom Library to');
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

      registerCommand(Commands.deleteEnvironment, 'Delete Environment', async (arg?: unknown) => {
        try {
          // With no project folder open, only the workspace's environments can be deleted.
          const root = projectRoot();
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const remote = await withProgress('Loading environments…', () => fabric.listEnvironments(workspace.id));
          if (!root) {
            return noteFailure(
              await deleteInWorkspaceOnly(fabric, 'environment', workspace, remote, {
                title: 'Delete an Environment',
                effect: "Its settings and libraries are deleted with it. Fabric won't delete it while a notebook uses it or it is the workspace's default environment.",
              }),
            );
          }
          const files = await environmentFor(root, arg, 'Delete', remote.map((e) => e.displayName));
          if (!files) {
            return undefined;
          }
          const inFabric = findByName(remote, files.name);
          const scope = await confirmDelete(files, workspace, await exists(files.folder), !!inFabric);
          if (!scope) {
            return undefined;
          }
          return noteFailure(await deleteEnvironment(fabric, root, workspace, files, inFabric, scope));
        } catch (err) {
          await reportError('Delete Environment', err);
          return undefined;
        }
      }),
    );
  },
};

const COMPARE_ALL = 'Compare All Environments with Workspace';

/**
 * Compares `src/Environments` with the workspace's environments as last fetched (the environment
 * cache): no requests to Fabric. Without a cache, offers to refresh (Refresh Workspace
 * Information, without asking for its options), then compares. Returns the comparisons shown.
 */
async function compareAll(selected: WorkspaceService, refresh: (options: RefreshOptions) => Promise<unknown>): Promise<EnvironmentComparison[] | undefined> {
  try {
    const root = requireProjectRoot('compare environments in');
    const workspace = await selected.resolve();
    if (!workspace) {
      return undefined;
    }
    const refreshAndCompare = () =>
      // A notification's button: after this command has ended, so a command of its own.
      void runAsCommand(COMPARE_ALL, async () => {
        try {
          await refresh({ ask: false, open: false });
          if (await readEnvironmentCache(root, workspace.name)) {
            await compareAll(selected, refresh);
          }
        } catch (err) {
          await reportError(COMPARE_ALL, err);
        }
      });
    const cache = await readEnvironmentCache(root, workspace.name);
    if (!cache) {
      notify(
        'info',
        `No environments cached for ${workspaceLabel(workspace)} yet. ${COMPARE_ALL} uses the environments fetched by Refresh Workspace Information (with environment details).`,
        ['Refresh Now'],
        refreshAndCompare,
      );
      return undefined;
    }
    const comparisons = await compareCachedEnvironments(root, workspace.name, cachedEnvironmentSources(cache), await localEnvironments(root));
    if (!comparisons.length) {
      notify('info', `No environments in src/Environments or ${workspaceLabel(workspace)}.`);
      return comparisons;
    }
    showComparisons(root, workspace, comparisons, { asOf: cache.asOf, refresh: refreshAndCompare });
    return comparisons;
  } catch (err) {
    await reportError(COMPARE_ALL, err);
    return undefined;
  }
}

/**
 * The environment a command works on: the one `arg` (an Explorer or editor URI) or the active
 * editor is in, or one picked from `src/Environments` (and `remoteNames`, if given).
 */
async function environmentFor(root: vscode.Uri, arg: unknown, verb: string, remoteNames: readonly string[] = []): Promise<EnvironmentFiles | undefined> {
  const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
  const found = uri && environmentFilesFor(root, uri);
  if (found) {
    return found;
  }
  const local = (await listLocalEnvironments(root)).map((e) => e.name);
  const names = [...local, ...remoteNames.filter((r) => !local.some((l) => l.toLowerCase() === r.toLowerCase()))].sort((a, b) => a.localeCompare(b));
  if (!names.length) {
    notify('info', 'No environments in src/Environments' + (remoteNames.length ? '' : ' (download one first)') + '.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    names.map((name) => ({ label: name, description: local.includes(name) ? (remoteNames.length && !remoteNames.some((r) => r.toLowerCase() === name.toLowerCase()) ? 'local only' : '') : 'only in Fabric' })),
    { title: `${verb} an Environment` },
  );
  return picked && environmentFiles(root, picked.label);
}

const STATUS_ORDER: CompareStatus[] = ['Different', 'Only in Fabric', ONLY_LOCAL, 'Not Supported', 'Not Fetched', 'Same'];
const STATUS_ICONS: Record<CompareStatus, string> = {
  Different: '$(diff)',
  'Only in Fabric': '$(cloud)',
  [ONLY_LOCAL]: '$(file)',
  'Not Supported': '$(circle-slash)',
  'Not Fetched': '$(warning)',
  Same: '$(check)',
};

interface ComparisonItem extends vscode.QuickPickItem {
  comparison: EnvironmentComparison;
}

/**
 * Lists every environment's status, differences first; picking one opens its comparison. Stays
 * open while you look. `asOf` is when the cache it compared with was fetched; its refresh button runs `refresh`.
 */
function showComparisons(
  root: vscode.Uri,
  workspace: ResolvedWorkspace,
  comparisons: readonly EnvironmentComparison[],
  cached: { asOf?: string; refresh: () => void },
): void {
  const sorted = [...comparisons].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const items: ComparisonItem[] = sorted.map((comparison) => {
    const note = comparison.properties ? describePropertyDifferences(comparison.properties) : '';
    return {
      label: `${STATUS_ICONS[comparison.status]} ${comparison.name}`,
      description: `${comparison.status}${note ? ` · ${note}` : ''}${comparison.source?.error ? ` · ${comparison.source.error}` : ''}`,
      buttons: comparison.properties?.differences.length ? [PROPERTIES_BUTTON] : [],
      comparison,
    };
  });
  const counts = STATUS_ORDER.map((s) => [s, comparisons.filter((c) => c.status === s).length] as const).filter(([, n]) => n);
  const propertiesDiffer = comparisons.filter((c) => c.properties && describePropertyDifferences(c.properties)).length;
  const summary = counts.map(([s, n]) => `${n} ${s}`).join(', ') + (propertiesDiffer ? `; ${propertiesDiffer} with a different description or folder` : '');
  getLogger().info(`Compared src/Environments with ${workspaceLabel(workspace)}${cached.asOf ? ` as cached ${cached.asOf}` : ''}: ${summary}`);
  const picker = vscode.window.createQuickPick<ComparisonItem>();
  const asOf = cached.asOf ? ` (cached from Fabric as of ${new Date(cached.asOf).toLocaleString()})` : '';
  picker.title = `Fabric: Compare All Environments with ${workspaceLabel(workspace)}${asOf}`;
  picker.placeholder = `${summary}. Pick one to see its differences (Fabric on the left).`;
  const refreshButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('refresh'),
    tooltip: 'Refresh Workspace Information, then compare again',
  };
  picker.buttons = [refreshButton];
  picker.onDidTriggerButton((button) => {
    if (button === refreshButton) {
      picker.hide();
      cached.refresh();
    }
  });
  picker.items = items;
  picker.ignoreFocusOut = true;
  picker.matchOnDescription = true;
  picker.onDidAccept(() => {
    const [item] = picker.selectedItems;
    if (item) {
      void openEnvironmentComparison(root, workspace, item.comparison);
    }
  });
  picker.onDidTriggerItemButton(({ item }) => void openPropertiesComparison(root, workspace, item.comparison));
  picker.onDidHide(() => picker.dispose());
  picker.show();
}

/**
 * Opens an environment's comparison: for content that differs (or is only in Fabric), the file
 * picked from those that differ, Fabric's on the left (read-only); for a binary file, its sizes.
 * Only local: reveals its folder. The same content: its properties.
 */
export async function openEnvironmentComparison(root: vscode.Uri, workspace: ResolvedWorkspace, comparison: EnvironmentComparison): Promise<void> {
  try {
    const files = environmentFiles(root, comparison.name);
    if (comparison.status === ONLY_LOCAL || comparison.status === 'Not Fetched') {
      await vscode.commands.executeCommand('revealInExplorer', files.folder);
      return;
    }
    if (comparison.status === 'Same') {
      await openPropertiesComparison(root, workspace, comparison);
      return;
    }
    const fabric = comparison.source?.files ?? [];
    const local = comparison.status === 'Only in Fabric' ? [] : await readLocalContent(files);
    const paths = comparison.status === 'Only in Fabric' ? fabric.map((f) => f.path) : changedFiles(fabric, local);
    const picked =
      paths.length === 1
        ? paths[0]
        : (
            await vscode.window.showQuickPick(
              paths.map((path) => ({ label: path, description: describeFileChange(path, fabric, local) })),
              { title: `"${comparison.name}": files that differ from ${workspaceLabel(workspace)}` },
            )
          )?.label;
    if (!picked) {
      return;
    }
    await openFileComparison(workspace, files, picked, fabric, local);
  } catch (err) {
    await reportError(`Compare "${comparison.name}"`, err);
  }
}

async function readLocalContent(files: EnvironmentFiles): Promise<EnvironmentFile[]> {
  return contentFiles(await readEnvironmentFiles(files));
}

function describeFileChange(path: string, fabric: readonly EnvironmentFile[], local: readonly EnvironmentFile[]): string {
  const inFabric = fabric.some((f) => f.path === path);
  const isLocal = local.some((f) => f.path === path);
  return !isLocal ? 'only in Fabric' : !inFabric ? 'only local' : isTextPart(path) ? 'differs' : 'differs (binary)';
}

async function openFileComparison(
  workspace: ResolvedWorkspace,
  files: EnvironmentFiles,
  path: string,
  fabric: readonly EnvironmentFile[],
  local: readonly EnvironmentFile[],
): Promise<void> {
  const remote = fabric.find((f) => f.path === path);
  const mine = local.find((f) => f.path === path);
  if (!isTextPart(path)) {
    const size = (f: EnvironmentFile | undefined) => (f ? `${f.bytes.length} bytes` : 'none');
    notify('info', `${files.name}/${path} is a binary file: ${workspaceLabel(workspace)}'s is ${size(remote)}, yours is ${size(mine)}.`);
    return;
  }
  const text = (f: EnvironmentFile | undefined) => (f ? new TextDecoder().decode(f.bytes) : '');
  const left = remoteDocuments.set(workspace, `${files.name}/${path}`, path, text(remote));
  const right = mine ? vscode.Uri.joinPath(files.folder, ...path.split('/')) : remoteDocuments.set(workspace, `${files.name}/${path} (no local file)`, path, '');
  await vscode.commands.executeCommand('vscode.diff', left, right, `${files.name}/${path}: ${workspaceLabel(workspace)} ↔ src/Environments`, {
    preview: true,
    preserveFocus: true,
  });
}

/** Opens a diff of an environment's `<Name>.yaml`: as downloading would write it (left), and yours (right). */
export async function openPropertiesComparison(root: vscode.Uri, workspace: ResolvedWorkspace, comparison: EnvironmentComparison): Promise<void> {
  try {
    const properties = comparison.source?.properties;
    if (!properties) {
      notify('info', `"${comparison.name}" is the same in src/Environments and ${workspaceLabel(workspace)}.`);
      return;
    }
    const files = environmentFiles(root, comparison.name);
    const existing = await readTextIfExists(files.properties);
    const fabricText = propertiesText(files.properties, existing, properties, NEW_ENVIRONMENT_PROPERTIES_FILE) ?? '';
    const left = remoteDocuments.set(workspace, `${comparison.name} environment`, `${comparison.name}.yaml`, fabricText);
    const right = existing === undefined ? remoteDocuments.set(workspace, `${comparison.name} (no local file)`, `${comparison.name}.yaml`, '') : files.properties;
    await vscode.commands.executeCommand('vscode.diff', left, right, `${comparison.name}/${comparison.name}.yaml: ${workspaceLabel(workspace)} ↔ src/Environments`, {
      preview: true,
      preserveFocus: true,
    });
  } catch (err) {
    await reportError(`Compare "${comparison.name}" ${comparison.name}.yaml`, err);
  }
}

/** Creates `src/Environments/<Name>/Setting/Sparkcompute.yml` (see `NEW_ENVIRONMENT_SPARK_COMPUTE`) and opens it. Nothing changes in Fabric until it's uploaded. */
export async function createEnvironment(root: vscode.Uri, name: string): Promise<EnvironmentFiles> {
  checkEnvironmentName(name);
  const files = environmentFiles(root, name);
  if (await exists(files.folder)) {
    throw new ActionNeededError(`Environment "${name}" already exists: src/Environments/${name}.`);
  }
  const settings = vscode.Uri.joinPath(files.folder, ...SPARK_COMPUTE_PART.split('/'));
  await assertSafeWritePath(root, settings);
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(settings, '..'));
  await vscode.workspace.fs.writeFile(settings, new TextEncoder().encode(NEW_ENVIRONMENT_SPARK_COMPUTE));
  getLogger().info(`Created environment "${name}" in src/Environments`);
  await vscode.commands.executeCommand('vscode.open', settings);
  return files;
}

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

/** A delete Fabric refused ends the command as "could not proceed" in its Finished line. */
function noteFailure<T extends { failed?: string } | undefined>(result: T): T {
  if (result?.failed) {
    noteOutcome('Delete Environment', 'could not proceed');
  }
  return result;
}

async function confirmDelete(files: EnvironmentFiles, workspace: ResolvedWorkspace, local: boolean, remote: boolean): Promise<DeleteScope | undefined> {
  const scopes = deleteScopes(local, remote);
  if (!scopes.length) {
    notify('info', `Environment "${files.name}" isn't in src/Environments or ${workspaceLabel(workspace)}.`);
    return undefined;
  }
  const detail = [
    local
      ? `Local: deletes ${vscode.workspace.asRelativePath(files.folder)}/ (with everything in it), moved to the trash where possible. Source control can restore committed files.`
      : 'It has no local files.',
    remote
      ? `Workspace: deletes it in ${workspaceLabel(workspace)}, for everyone using the workspace, with its settings and libraries. Fabric won't delete it while a notebook uses it or it is the workspace's default environment. Fabric keeps it in the workspace's recycle bin only if it has one turned on.`
      : `It isn't in ${workspaceLabel(workspace)}.`,
  ].join('\n\n');
  return ask('warning', `Delete environment "${files.name}"?`, { modal: true, detail }, ...scopes);
}

/** Deletes an environment where `scope` says: in the workspace first (if Fabric refuses, the local files are left alone), then its local folder. */
export async function deleteEnvironment(
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  files: EnvironmentFiles,
  remote: { id: string; displayName: string } | undefined,
  scope: DeleteScope,
): Promise<{ failed?: string; knownUses?: string; deletedFolder?: vscode.Uri }> {
  if (scope !== 'Workspace Only') {
    const dirty = vscode.workspace.textDocuments.find((d) => d.isDirty && d.uri.toString().startsWith(`${files.folder.toString()}/`));
    if (dirty) {
      throw new ActionNeededError(`${vscode.workspace.asRelativePath(dirty.uri)} has unsaved changes. Save or revert it first.`);
    }
  }
  if (scope !== 'Local Only' && remote) {
    const result = await deleteEnvironments(fabric, workspace.id, [remote], { root, workspaceName: workspace.name });
    const failed = [...result.failed, ...result.skipped][0];
    if (failed) {
      const knownUses = failed.reason.includes(ENVIRONMENT_IN_USE) ? await knownUsesText(fabric, root, workspace, remote) : undefined;
      notify('warning', `Environment "${files.name}" wasn't deleted in ${workspaceLabel(workspace)}: ${failed.reason}${knownUses ? ` ${knownUses}` : ''}`);
      return { failed: failed.reason, ...(knownUses ? { knownUses } : {}) };
    }
  }
  const deletedFolder = scope !== 'Workspace Only' ? await deleteLocalEnvironment(root, files) : undefined;
  const where = scope === 'Both' ? `in ${workspaceLabel(workspace)} and locally` : scope === 'Local Only' ? 'locally' : `in ${workspaceLabel(workspace)}`;
  notify('info', `Deleted environment "${files.name}" ${where}.`);
  return { ...(deletedFolder ? { deletedFolder } : {}) };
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

/**
 * Deletes an environment's local folder (to the trash where possible), closing its editors
 * first. Refuses if a file in it has unsaved changes. Returns the folder, or `undefined` if it
 * didn't exist.
 */
export async function deleteLocalEnvironment(root: vscode.Uri, files: EnvironmentFiles): Promise<vscode.Uri | undefined> {
  if (!(await exists(files.folder))) {
    return undefined;
  }
  const dirty = vscode.workspace.textDocuments.find((d) => d.isDirty && d.uri.toString().startsWith(`${files.folder.toString()}/`));
  if (dirty) {
    throw new ActionNeededError(`${vscode.workspace.asRelativePath(dirty.uri)} has unsaved changes. Save or revert it first.`);
  }
  await closeEditorsIn(files.folder);
  await assertSafeWritePath(root, files.folder);
  try {
    await vscode.workspace.fs.delete(files.folder, { recursive: true, useTrash: true });
  } catch {
    if (await exists(files.folder)) {
      await vscode.workspace.fs.delete(files.folder, { recursive: true, useTrash: false });
    }
  }
  return files.folder;
}

/** Closes editors showing files in a folder about to be deleted (unsaved ones were refused before). */
async function closeEditorsIn(folder: vscode.Uri): Promise<void> {
  const prefix = `${folder.toString()}/`;
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => tabUri(t)?.toString().startsWith(prefix));
  if (tabs.length) {
    await vscode.window.tabGroups.close(tabs, true);
  }
}
