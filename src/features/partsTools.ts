/**
 * Commands shared by the parts-as-files kinds (environments, dataflows) beyond download and
 * upload: "Compare <Kind> with Workspace" (fetches the item live), "Compare All <Kinds> with
 * Workspace" (uses the kind's compare cache, which "Refresh Workspace Information" fills, as
 * "Compare All Notebooks with Workspace" does), "Create New <Kind>", "Delete <Kind>" and
 * "Delete All <Kinds> in Workspace". Every text comes from the kind's labels and `PartsToolsOptions`.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { FabricClient } from '../fabric/client';
import { type ItemKindInfo, ITEM_KINDS } from '../items/kinds';
import { compareCachedPartsItems, compareOnePartsItem, type PartsComparison } from '../items/parts/compare';
import { changedFiles, contentFiles, type ItemFile, isTextPart } from '../items/parts/definition';
import { listLocalPartsItems, localPartsItems, type PartsItemFiles, partsItemFiles, partsItemFilesFor, checkPartsItemName, readItemFiles } from '../items/parts/files';
import { deletePartsItems, type PartsKind, type UploadTransform } from '../items/parts/transfer';
import { propertiesText, readTextIfExists } from '../notebooks/files';
import { registerCommand, runAsCommand } from '../util/commands';
import { noteOutcome } from '../util/diagnostics';
import { tabUri } from '../util/editors';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { folderNameProblem } from '../util/folderNames';
import { assertSafeWritePath, exists, projectRoot, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { findByName } from '../util/names';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { isInFolder } from '../util/uris';
import { type CompareStatus, describePropertyDifferences, ONLY_LOCAL } from '../workspace/metadata';
import { type ResolvedWorkspace, type WorkspaceService, workspaceLabel } from '../workspace/service';
import { confirmDeleteAll, type DeleteScope, deleteInWorkspaceOnly, deleteScopes, withBulkProgress } from './notebooks';
import { reportPartsBulk } from './partsItems';
import { PROPERTIES_BUTTON, type RefreshOptions, remoteDocuments } from './workspaceTools';

/** What a kind adds to its compare, create and delete commands. */
export interface PartsToolsOptions {
  /** A new item's files, by path below its folder: "Create New <Kind>" writes them and opens the first. */
  newFiles(name: string): { path: string; text: string }[];
  /** What is deleted with it in Fabric: "with its <deletedWith>". */
  readonly deletedWith: string;
  /** When Fabric refuses to delete one ("Fabric won't delete it while …"), for the confirmations. */
  readonly refusal?: { one: string; all: string };
  /**
   * What an upload to `workspace` would send, for comparing (e.g. dataflows' references pointed
   * at its items, previewed): items are compared by it (see `compareSent`).
   */
  compareTransform?(workspace: ResolvedWorkspace, refreshed?: Promise<boolean>): Promise<UploadTransform | undefined>;
  /** After Fabric refused to delete one: what is known to use it, to add to the warning. */
  knownUses?(fabric: FabricClient, root: vscode.Uri, workspace: { id: string; name: string }, item: { id: string; displayName: string }, reason: string): Promise<string | undefined>;
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const infoOf = (kind: PartsKind): ItemKindInfo => ITEM_KINDS[kind.spec.kind];
/** "a Dataflow", "an Environment". */
const aLabel = (info: ItemKindInfo) => `${/^[aeiou]/i.test(info.label) ? 'an' : 'a'} ${capitalized(info.label)}`;

/** A command ID of the kind's, e.g. `compare<Kind>WithWorkspace`, from `Commands`. */
function commandId(name: string): string {
  const id = (Commands as Readonly<Record<string, string>>)[name];
  if (!id) {
    throw new Error(`No command ${name} in Commands.`);
  }
  return id;
}

/** Registers the kind's compare, create, delete and delete all commands. */
export function registerPartsTools(
  kind: PartsKind,
  fabric: FabricClient,
  selected: WorkspaceService,
  refresh: (options: RefreshOptions) => Promise<unknown>,
  options: PartsToolsOptions,
): vscode.Disposable[] {
  const info = infoOf(kind);
  const One = capitalized(info.label);
  const All = capitalized(info.plural);
  const folder = `src/${info.sourceDir}`;
  const compareTitle = `Compare ${One} with Workspace`;
  const compareAllTitle = `Compare All ${All} with Workspace`;
  const newTitle = `Create New ${One}`;
  const deleteTitle = `Delete ${One}`;
  const deleteAllTitle = `Delete All ${All} in Workspace`;
  const effect = `Its ${options.deletedWith} are deleted with it.${options.refusal ? ` ${options.refusal.one}` : ''}`;
  return [
    registerCommand(commandId(`compare${One}WithWorkspace`), compareTitle, async (arg?: unknown) => {
      try {
        const root = requireProjectRoot(`compare ${info.plural} in`);
        const files = await partsItemFor(kind, root, arg, 'Compare');
        if (!files) {
          return undefined;
        }
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        const sent = await options.compareTransform?.(workspace);
        const compared = await withProgress(`Comparing "${files.name}" with ${workspaceLabel(workspace)}…`, () => compareOnePartsItem(kind, fabric, root, workspace, files.name, sent));
        const { status, properties } = compared;
        const note = properties && describePropertyDifferences(properties);
        if (status === 'Same' && !note) {
          notify('info', `"${files.name}" is the same in ${folder} and ${workspaceLabel(workspace)}, description and folder included${compared.note ? ` (${compared.note})` : ''}.`);
        } else if (status === ONLY_LOCAL) {
          notify('info', `"${files.name}" isn't in ${workspaceLabel(workspace)}. Upload it with Upload ${One}.`);
        } else if (status === 'Not Fetched') {
          notify('warning', `"${files.name}" couldn't be fetched from ${workspaceLabel(workspace)}: ${compared.source?.error ?? 'unknown error'}`);
        } else {
          await openPartsComparison(kind, root, workspace, compared);
        }
        return status;
      } catch (err) {
        await reportError(compareTitle, err);
        return undefined;
      }
    }),

    registerCommand(commandId(`compareAll${All}WithWorkspace`), compareAllTitle, () => compareAll(kind, selected, refresh, options)),

    registerCommand(commandId(`new${One}`), newTitle, async (name?: string) => {
      try {
        const root = requireProjectRoot(`create ${info.plural} in`);
        const chosen =
          name ??
          (await vscode.window.showInputBox({
            title: newTitle,
            prompt: `Name of the ${info.label} (its folder in ${folder}, and its name in Fabric when uploaded)`,
            validateInput: async (value) => {
              const problem = value ? folderNameProblem(value) : 'is empty';
              if (problem) {
                return `The name ${problem}.`;
              }
              return (await exists(partsItemFiles(info.kind, root, value).folder)) ? `${folder}/${value} already exists.` : undefined;
            },
          }));
        if (!chosen) {
          return undefined;
        }
        return await createPartsItem(kind, root, chosen, options);
      } catch (err) {
        await reportError(newTitle, err);
        return undefined;
      }
    }),

    registerCommand(commandId(`delete${One}`), deleteTitle, async (arg?: unknown) => {
      try {
        // With no project folder open, only the workspace's items can be deleted.
        const root = projectRoot();
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        const remote = await withProgress(`Loading ${info.plural}…`, () => fabric.listItemsOfKind(workspace.id, info.kind));
        if (!root) {
          return noteFailure(deleteTitle, await deleteInWorkspaceOnly(fabric, info.kind, workspace, remote, { title: `Delete ${aLabel(info)}`, effect }));
        }
        const files = await partsItemFor(kind, root, arg, 'Delete', remote.map((e) => e.displayName));
        if (!files) {
          return undefined;
        }
        const inFabric = findByName(remote, files.name);
        const scope = await confirmDelete(info, files, workspace, await exists(files.folder), !!inFabric, options);
        if (!scope) {
          return undefined;
        }
        return noteFailure(deleteTitle, await deletePartsItem(kind, fabric, root, workspace, files, inFabric, scope, options));
      } catch (err) {
        await reportError(deleteTitle, err);
        return undefined;
      }
    }),

    registerCommand(commandId(`deleteAll${All}`), deleteAllTitle, async () => {
      try {
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        const items = await withProgress(`Loading ${info.plural}…`, () => fabric.listItemsOfKind(workspace.id, info.kind));
        if (!items.length) {
          notify('info', `No ${info.plural} in "${workspaceLabel(workspace)}".`);
          return undefined;
        }
        items.sort((a, b) => a.displayName.localeCompare(b.displayName));
        const confirmed = await confirmDeleteAll(
          workspace,
          info.kind,
          items.map((e) => e.displayName),
          deleteAllTitle,
          `Their ${options.deletedWith} are deleted with them.${options.refusal ? ` ${options.refusal.all}` : ''}`,
        );
        if (!confirmed) {
          return undefined;
        }
        const result = await withBulkProgress(`Deleting ${info.plural} from ${workspaceLabel(workspace)}`, (bulk) =>
          deletePartsItems(kind, fabric, workspace.id, items, { ...bulk, root: projectRoot(), workspaceName: workspace.name }),
        );
        reportPartsBulk(info, workspace, result, 'Deleted', 'from');
        return result;
      } catch (err) {
        await reportError(deleteAllTitle, err);
        return undefined;
      }
    }),
  ];
}

/**
 * Compares `src/<Folder>` with the workspace's items as last fetched (the kind's compare cache):
 * no requests to Fabric. Without a cache, offers to refresh (Refresh Workspace Information,
 * without asking for its options), then compares. Returns the comparisons shown.
 */
async function compareAll(
  kind: PartsKind,
  selected: WorkspaceService,
  refresh: (options: RefreshOptions) => Promise<unknown>,
  options: Pick<PartsToolsOptions, 'compareTransform'>,
): Promise<PartsComparison[] | undefined> {
  const info = infoOf(kind);
  const title = `Compare All ${capitalized(info.plural)} with Workspace`;
  try {
    const root = requireProjectRoot(`compare ${info.plural} in`);
    const workspace = await selected.resolve();
    if (!workspace) {
      return undefined;
    }
    const refreshAndCompare = () =>
      // A notification's button: after this command has ended, so a command of its own.
      void runAsCommand(title, async () => {
        try {
          await refresh({ ask: false, open: false });
          if (await kind.cache.read(root, workspace.name)) {
            await compareAll(kind, selected, refresh, options);
          }
        } catch (err) {
          await reportError(title, err);
        }
      });
    const cache = await kind.cache.read(root, workspace.name);
    if (!cache) {
      notify(
        'info',
        `No ${info.plural} cached for ${workspaceLabel(workspace)} yet. ${title} uses the ${info.plural} fetched by Refresh Workspace Information (with ${info.label} details).`,
        ['Refresh Now'],
        refreshAndCompare,
      );
      return undefined;
    }
    const sent = await options.compareTransform?.(workspace);
    const comparisons = await compareCachedPartsItems(kind, root, workspace.name, kind.cache.sources(cache), await localPartsItems(kind.spec, root), sent);
    if (!comparisons.length) {
      notify('info', `No ${info.plural} in src/${info.sourceDir} or ${workspaceLabel(workspace)}.`);
      return comparisons;
    }
    showComparisons(kind, root, workspace, comparisons, { asOf: cache.asOf, refresh: refreshAndCompare });
    return comparisons;
  } catch (err) {
    await reportError(title, err);
    return undefined;
  }
}

/**
 * The item a command works on: the one `arg` (an Explorer or editor URI) or the active editor
 * is in, or one picked from `src/<Folder>` (and `remoteNames`, if given).
 */
export async function partsItemFor(kind: PartsKind, root: vscode.Uri, arg: unknown, verb: string, remoteNames: readonly string[] = []): Promise<PartsItemFiles | undefined> {
  const info = infoOf(kind);
  const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
  const found = uri && partsItemFilesFor(info.kind, root, uri);
  if (found) {
    return found;
  }
  const local = (await listLocalPartsItems(info.kind, root)).map((e) => e.name);
  const names = [...local, ...remoteNames.filter((r) => !local.some((l) => l.toLowerCase() === r.toLowerCase()))].sort((a, b) => a.localeCompare(b));
  if (!names.length) {
    notify('info', `No ${info.plural} in src/${info.sourceDir}` + (remoteNames.length ? '' : ' (download one first)') + '.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    names.map((name) => ({ label: name, description: local.includes(name) ? (remoteNames.length && !remoteNames.some((r) => r.toLowerCase() === name.toLowerCase()) ? 'local only' : '') : 'only in Fabric' })),
    { title: `${verb} ${aLabel(info)}` },
  );
  return picked && partsItemFiles(info.kind, root, picked.label);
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
  comparison: PartsComparison;
}

/**
 * Lists every item's status, differences first; picking one opens its comparison. Stays open
 * while you look. `asOf` is when the cache it compared with was fetched; its refresh button runs `refresh`.
 */
function showComparisons(
  kind: PartsKind,
  root: vscode.Uri,
  workspace: ResolvedWorkspace,
  comparisons: readonly PartsComparison[],
  cached: { asOf?: string; refresh: () => void },
): void {
  const info = infoOf(kind);
  const sorted = [...comparisons].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const items: ComparisonItem[] = sorted.map((comparison) => {
    const note = comparison.properties ? describePropertyDifferences(comparison.properties) : '';
    return {
      label: `${STATUS_ICONS[comparison.status]} ${comparison.name}`,
      description: `${comparison.status}${comparison.note ? ` (${comparison.note})` : ''}${note ? ` · ${note}` : ''}${comparison.source?.error ? ` · ${comparison.source.error}` : ''}`,
      buttons: comparison.properties?.differences.length ? [PROPERTIES_BUTTON] : [],
      comparison,
    };
  });
  const counts = STATUS_ORDER.map((s) => [s, comparisons.filter((c) => c.status === s).length] as const).filter(([, n]) => n);
  const propertiesDiffer = comparisons.filter((c) => c.properties && describePropertyDifferences(c.properties)).length;
  const summary = counts.map(([s, n]) => `${n} ${s}`).join(', ') + (propertiesDiffer ? `; ${propertiesDiffer} with a different description or folder` : '');
  getLogger().info(`Compared src/${info.sourceDir} with ${workspaceLabel(workspace)}${cached.asOf ? ` as cached ${cached.asOf}` : ''}: ${summary}`);
  const picker = vscode.window.createQuickPick<ComparisonItem>();
  const asOf = cached.asOf ? ` (cached from Fabric as of ${new Date(cached.asOf).toLocaleString()})` : '';
  picker.title = `Fabric: Compare All ${capitalized(info.plural)} with ${workspaceLabel(workspace)}${asOf}`;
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
      void openPartsComparison(kind, root, workspace, item.comparison);
    }
  });
  picker.onDidTriggerItemButton(({ item }) => void openPartsPropertiesComparison(kind, root, workspace, item.comparison));
  picker.onDidHide(() => picker.dispose());
  picker.show();
}

/**
 * Opens an item's comparison: for content that differs (or is only in Fabric), the file
 * picked from those that differ, Fabric's on the left (read-only); for a binary file, its sizes.
 * Only local: reveals its folder. The same content: its properties.
 */
export async function openPartsComparison(kind: PartsKind, root: vscode.Uri, workspace: ResolvedWorkspace, comparison: PartsComparison): Promise<void> {
  try {
    const files = partsItemFiles(kind.spec.kind, root, comparison.name);
    if (comparison.status === ONLY_LOCAL || comparison.status === 'Not Fetched') {
      await vscode.commands.executeCommand('revealInExplorer', files.folder);
      return;
    }
    if (comparison.status === 'Same') {
      await openPartsPropertiesComparison(kind, root, workspace, comparison);
      return;
    }
    const fabric = comparison.source?.files ?? [];
    const local = comparison.status === 'Only in Fabric' ? [] : contentFiles(kind.spec, await readItemFiles(files));
    const paths = comparison.status === 'Only in Fabric' ? fabric.map((f) => f.path) : changedFiles(kind.spec, fabric, local);
    const picked =
      paths.length === 1
        ? paths[0]
        : (
            await vscode.window.showQuickPick(
              paths.map((path) => ({ label: path, description: describeFileChange(kind, path, fabric, local) })),
              { title: `"${comparison.name}": files that differ from ${workspaceLabel(workspace)}` },
            )
          )?.label;
    if (!picked) {
      return;
    }
    await openFileComparison(kind, workspace, files, picked, fabric, local);
  } catch (err) {
    await reportError(`Compare "${comparison.name}"`, err);
  }
}

function describeFileChange(kind: PartsKind, path: string, fabric: readonly ItemFile[], local: readonly ItemFile[]): string {
  const inFabric = fabric.some((f) => f.path === path);
  const isLocal = local.some((f) => f.path === path);
  return !isLocal ? 'only in Fabric' : !inFabric ? 'only local' : isTextPart(kind.spec, path) ? 'differs' : 'differs (binary)';
}

async function openFileComparison(
  kind: PartsKind,
  workspace: ResolvedWorkspace,
  files: PartsItemFiles,
  path: string,
  fabric: readonly ItemFile[],
  local: readonly ItemFile[],
): Promise<void> {
  const remote = fabric.find((f) => f.path === path);
  const mine = local.find((f) => f.path === path);
  if (!isTextPart(kind.spec, path)) {
    const size = (f: ItemFile | undefined) => (f ? `${f.bytes.length} bytes` : 'none');
    notify('info', `${files.name}/${path} is a binary file: ${workspaceLabel(workspace)}'s is ${size(remote)}, yours is ${size(mine)}.`);
    return;
  }
  const text = (f: ItemFile | undefined) => (f ? new TextDecoder().decode(f.bytes) : '');
  const left = remoteDocuments.set(workspace, `${files.name}/${path}`, path, text(remote));
  const right = mine ? vscode.Uri.joinPath(files.folder, ...path.split('/')) : remoteDocuments.set(workspace, `${files.name}/${path} (no local file)`, path, '');
  await vscode.commands.executeCommand('vscode.diff', left, right, `${files.name}/${path}: ${workspaceLabel(workspace)} ↔ src/${infoOf(kind).sourceDir}`, {
    preview: true,
    preserveFocus: true,
  });
}

/** Opens a diff of an item's `<Name>.yaml`: as downloading would write it (left), and yours (right). */
export async function openPartsPropertiesComparison(kind: PartsKind, root: vscode.Uri, workspace: ResolvedWorkspace, comparison: PartsComparison): Promise<void> {
  const info = infoOf(kind);
  try {
    const properties = comparison.source?.properties;
    if (!properties) {
      notify('info', `"${comparison.name}" is the same in src/${info.sourceDir} and ${workspaceLabel(workspace)}.`);
      return;
    }
    const files = partsItemFiles(info.kind, root, comparison.name);
    const existing = await readTextIfExists(files.properties);
    const fabricText = propertiesText(files.properties, existing, properties, kind.newPropertiesFile) ?? '';
    const left = remoteDocuments.set(workspace, `${comparison.name} ${info.label}`, `${comparison.name}.yaml`, fabricText);
    const right = existing === undefined ? remoteDocuments.set(workspace, `${comparison.name} (no local file)`, `${comparison.name}.yaml`, '') : files.properties;
    await vscode.commands.executeCommand('vscode.diff', left, right, `${comparison.name}/${comparison.name}.yaml: ${workspaceLabel(workspace)} ↔ src/${info.sourceDir}`, {
      preview: true,
      preserveFocus: true,
    });
  } catch (err) {
    await reportError(`Compare "${comparison.name}" ${comparison.name}.yaml`, err);
  }
}

/** Creates a new item's files in `src/<Folder>/<Name>/` (see `PartsToolsOptions.newFiles`) and opens the first. Nothing changes in Fabric until it's uploaded. */
export async function createPartsItem(kind: PartsKind, root: vscode.Uri, name: string, options: Pick<PartsToolsOptions, 'newFiles'>): Promise<PartsItemFiles> {
  const info = infoOf(kind);
  checkPartsItemName(info.kind, name);
  const files = partsItemFiles(info.kind, root, name);
  if (await exists(files.folder)) {
    throw new ActionNeededError(`${capitalized(info.label)} "${name}" already exists: src/${info.sourceDir}/${name}.`);
  }
  const written: vscode.Uri[] = [];
  for (const { path, text } of options.newFiles(name)) {
    const uri = vscode.Uri.joinPath(files.folder, ...path.split('/'));
    await assertSafeWritePath(root, uri);
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    written.push(uri);
  }
  getLogger().info(`Created ${info.label} "${name}" in src/${info.sourceDir}`);
  if (written[0]) {
    await vscode.commands.executeCommand('vscode.open', written[0]);
  }
  return files;
}

/** A delete Fabric refused ends the command as "could not proceed" in its Finished line. */
function noteFailure<T extends { failed?: string } | undefined>(title: string, result: T): T {
  if (result?.failed) {
    noteOutcome(title, 'could not proceed');
  }
  return result;
}

async function confirmDelete(
  info: ItemKindInfo,
  files: PartsItemFiles,
  workspace: ResolvedWorkspace,
  local: boolean,
  remote: boolean,
  options: PartsToolsOptions,
): Promise<DeleteScope | undefined> {
  const scopes = deleteScopes(local, remote);
  if (!scopes.length) {
    notify('info', `${capitalized(info.label)} "${files.name}" isn't in src/${info.sourceDir} or ${workspaceLabel(workspace)}.`);
    return undefined;
  }
  const detail = [
    local
      ? `Local: deletes ${vscode.workspace.asRelativePath(files.folder)}/ (with everything in it), moved to the trash where possible. Source control can restore committed files.`
      : 'It has no local files.',
    remote
      ? `Workspace: deletes it in ${workspaceLabel(workspace)}, for everyone using the workspace, with its ${options.deletedWith}.${options.refusal ? ` ${options.refusal.one}` : ''} Fabric keeps it in the workspace's recycle bin only if it has one turned on.`
      : `It isn't in ${workspaceLabel(workspace)}.`,
  ].join('\n\n');
  return ask('warning', `Delete ${info.label} "${files.name}"?`, { modal: true, detail }, ...scopes);
}

/** Deletes an item where `scope` says: in the workspace first (if Fabric refuses, the local files are left alone), then its local folder. */
export async function deletePartsItem(
  kind: PartsKind,
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  files: PartsItemFiles,
  remote: { id: string; displayName: string } | undefined,
  scope: DeleteScope,
  options: Pick<PartsToolsOptions, 'knownUses'> = {},
): Promise<{ failed?: string; knownUses?: string; deletedFolder?: vscode.Uri }> {
  const info = infoOf(kind);
  if (scope !== 'Workspace Only') {
    const dirty = vscode.workspace.textDocuments.find((d) => d.isDirty && isInFolder(files.folder, d.uri));
    if (dirty) {
      throw new ActionNeededError(`${vscode.workspace.asRelativePath(dirty.uri)} has unsaved changes. Save or revert it first.`);
    }
  }
  if (scope !== 'Local Only' && remote) {
    const result = await deletePartsItems(kind, fabric, workspace.id, [remote], { root, workspaceName: workspace.name });
    const failed = [...result.failed, ...result.skipped][0];
    if (failed) {
      const knownUses = await options.knownUses?.(fabric, root, workspace, remote, failed.reason);
      notify('warning', `${capitalized(info.label)} "${files.name}" wasn't deleted in ${workspaceLabel(workspace)}: ${failed.reason}${knownUses ? ` ${knownUses}` : ''}`);
      return { failed: failed.reason, ...(knownUses ? { knownUses } : {}) };
    }
  }
  const deletedFolder = scope !== 'Workspace Only' ? await deleteLocalPartsItem(root, files) : undefined;
  const where = scope === 'Both' ? `in ${workspaceLabel(workspace)} and locally` : scope === 'Local Only' ? 'locally' : `in ${workspaceLabel(workspace)}`;
  notify('info', `Deleted ${info.label} "${files.name}" ${where}.`);
  return { ...(deletedFolder ? { deletedFolder } : {}) };
}

/**
 * Deletes an item's local folder (to the trash where possible), closing its editors first.
 * Refuses if a file in it has unsaved changes. Returns the folder, or `undefined` if it didn't exist.
 */
export async function deleteLocalPartsItem(root: vscode.Uri, files: PartsItemFiles): Promise<vscode.Uri | undefined> {
  if (!(await exists(files.folder))) {
    return undefined;
  }
  const dirty = vscode.workspace.textDocuments.find((d) => d.isDirty && isInFolder(files.folder, d.uri));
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
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => isInFolder(folder, tabUri(t)));
  if (tabs.length) {
    await vscode.window.tabGroups.close(tabs, true);
  }
}
