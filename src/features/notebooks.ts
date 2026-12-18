import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { FabricClient, Notebook } from '../fabric/client';
import { BULK_CONCURRENCY } from '../fabric/requestLimiter';
import { type ResolvedWorkspace, workspaceLabel } from '../workspace/service';
import type { ReferenceComparer } from '../workspace/metadata';
import {
  checkNotebookName,
  createNotebookFiles,
  deleteNotebookFiles,
  findNotebookContent,
  hasLocalCopy,
  listLocalNotebooks,
  type NewNotebookType,
  type NotebookFileKind,
  type NotebookFiles,
  notebookFiles,
  notebookFilesFor,
  notebookContentUris,
  notebookForUri,
  sourceOnlyFileFor,
  copyFolders,
  notebookFolders,
  NOTEBOOKS_DIR,
  SOURCE_DIR,
  ipynbLocationsSettled,
  readNotebookDescription,
  syncNotebookFiles,
} from '../notebooks/files';
import { type ListItems, type ReferenceMapper, referenceMapperFor, type ReferenceSettings, uploadChangesReferences } from '../notebooks/references';
import type { ItemsCache } from '../items/itemsCache';
import { FABRIC_NOTEBOOK_TYPE, FabricNotebookSerializer } from '../notebooks/serializer';
import { folderLabel } from '../notebooks/folders';
import {
  type BulkOptions,
  type BulkResult,
  changesDescription,
  hasItemReferences,
  type NotebookContent,
  type PlannedUpload,
  deleteNotebooks,
  downloadNotebook,
  downloadNotebooks,
  movesNotebook,
  type Placement,
  planUploads,
  runUploads,
  type UploadConfirmation,
  uploadNotebook,
} from '../notebooks/transfer';
import { finishDownload } from '../util/downloads';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { ask, notify } from '../util/notify';
import { changedSinceSync, readSyncState } from '../workspace/state';
import { ensureLocalStateDir, exists, localStateDir, projectRoot, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { deleteItems } from '../items/delete';
import { ITEM_KINDS, type ItemKind } from '../items/kinds';
import { findByName } from '../util/names';
import { withProgress } from '../util/progress';
import type { Feature } from './feature';
import { type NamesServices, resolveNameMismatches } from './notebookNames';
import { openDocument, saveForCommand, saveNotebook } from './notebookSync';
import { registerCommand } from '../util/commands';
import { openInPlaceOf, tabUri } from '../util/editors';
import { registerIpynbRunner, runInIpynb } from './ipynbRunner';
import { noteOutcome } from '../util/diagnostics';
import { isInFolder, pathBelow } from '../util/uris';

/**
 * Notebooks as local files, identified by name:
 *
 * - "Download Notebook": pick a notebook in the selected workspace to download it to
 *   `src/Notebooks/<Name>/<Name>.py` and `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb`.
 * - "Download All Notebooks" / "Upload All Notebooks": the same for every notebook.
 * - "Delete All Notebooks in Workspace": deletes every notebook in the selected workspace
 *   (in Fabric only; local files stay), after a modal and typing the workspace name.
 * - "Delete Notebook": deletes one notebook locally, in the selected workspace, or both, as chosen.
 * - "Create New Fabric Notebook": creates both files for a new notebook and opens it.
 * - Either file opens in the notebook editor; keeping the two in sync is `notebookSync.ts`.
 * - "Save and Upload Notebook" (notebook toolbar): saves, then uploads to the selected
 *   workspace, replacing the notebook with the same name or creating it.
 * - "Clear and Run All" (notebook toolbar): clears every cell's outputs, then runs all cells.
 * - "Switch Between .py and .ipynb" (notebook toolbar): opens the notebook's other file in
 *   place of the one open.
 * - The `.py`'s one kernel, "Run in the Notebook's .ipynb" (see `ipynbRunner.ts`).
 */
export const notebooks: Feature = {
  name: 'notebooks',
  activate(context, { fabric, workspace: selected, itemSettings, items: itemsCache }) {
    const names: NamesServices = { cache: itemsCache, itemSettings, ownWorkspaceId: () => selected.selectedId };
    context.subscriptions.push(
      vscode.workspace.registerNotebookSerializer(FABRIC_NOTEBOOK_TYPE, new FabricNotebookSerializer(), {
        transientOutputs: true,
      }),
      registerIpynbRunner(),

      registerCommand(Commands.downloadNotebook, 'Download Notebook', async (arg?: unknown) => {
        try {
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const items = await withProgress('Loading notebooks…', () => fabric.listNotebooks(workspace.id));
          getLogger().info(`Workspace ${workspaceLabel(workspace)} (${workspace.id}): ${items.length} notebook(s)`);
          // The notebook open in the editor (or the one given) is offered first.
          const root = projectRoot();
          const current = root && openNotebookToDownload(root, arg instanceof vscode.Uri ? arg : activeUri(), items);
          let picked: Notebook | undefined;
          if (current?.remote) {
            const choice = await confirmDownloadCurrent(current.files, workspaceLabel(workspace));
            if (!choice) {
              return undefined;
            }
            picked = choice === DOWNLOAD ? current.remote : undefined;
          }
          const confirmed = !!picked;
          picked ??= await pickNotebook(
            items,
            workspaceLabel(workspace),
            current && !current.remote ? `"${current.files.name}" isn't in ${workspaceLabel(workspace)}. Select a notebook to download` : undefined,
          );
          if (!picked) {
            return undefined;
          }
          const target = requireProjectRoot('download notebooks into');
          checkNoUnsavedChanges(notebookFiles(target, picked.displayName));
          const notebook = picked;
          const files = await withProgress(`Downloading "${notebook.displayName}"…`, () =>
            downloadNotebook(fabric, target, workspace.id, notebook, confirmed ? async () => true : confirmReplace, {
              workspaceName: workspace.name,
              names: itemsCache,
            }),
          );
          if (files) {
            await itemSettings.createFile();
            const message = `Downloaded notebook "${files.name}" from ${workspaceLabel(workspace)}.`;
            getLogger().info(message);
            // The file that was open stays the one shown; otherwise the .ipynb (which can run cells).
            // A notebook kept for source control only has just its source file.
            // While Fabric Data Engineering is used, its copy (made after the download is recorded) is the .ipynb.
            const content = await findNotebookContent(files);
            await ipynbLocationsSettled();
            const ipynb = notebookFiles(target, files.name).ipynb;
            const open = content && content.extension !== 'py' ? content.uri : confirmed && current?.kind === 'py' ? files.py : ipynb;
            await finishDownload(message, 'Open Notebook', () => vscode.commands.executeCommand('vscode.open', open));
          }
          return files;
        } catch (err) {
          await reportError('Download Notebook', err);
          return undefined;
        }
      }),

      registerCommand(Commands.downloadAllNotebooks, 'Download All Notebooks', async () => {
        try {
          const root = requireProjectRoot('download notebooks into');
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          itemsCache.refreshInBackground('Download All Notebooks');
          const items = await withProgress('Loading notebooks…', () => fabric.listNotebooks(workspace.id));
          if (!items.length) {
            notify('info', `No notebooks in "${workspaceLabel(workspace)}".`);
            return undefined;
          }
          items.sort((a, b) => a.displayName.localeCompare(b.displayName));
          const hasCopy = await Promise.all(items.map((item) => hasLocalCopy(notebookFiles(root, item.displayName))));
          const existing = items.filter((_, i) => hasCopy[i]).map((item) => item.displayName);
          let replaceExisting = false;
          if (existing.length) {
            const choice = await ask('warning',
              `Download ${items.length} notebooks from ${workspaceLabel(workspace)}?`,
              {
                modal: true,
                detail:
                  `${existing.length} already have local copies: ${nameList(existing)}.\n\n` +
                  'Replacing them loses changes you haven\'t uploaded.',
              },
              'Replace Existing',
              'Skip Existing',
            );
            if (!choice) {
              return undefined;
            }
            replaceExisting = choice === 'Replace Existing';
          }
          // Before the loop, so creating .fabric-supersat is asked about once.
          await ensureLocalStateDir(localStateDir(root));
          await itemSettings.createFile();
          const result = await withBulkProgress(`Downloading notebooks from ${workspaceLabel(workspace)}`, (options) =>
            downloadNotebooks(fabric, root, workspace.id, items, replaceExisting, {
              ...options,
              workspaceName: workspace.name,
              names: itemsCache,
            }),
          );
          reportBulk('Downloaded', 'from', workspace, result);
          return result;
        } catch (err) {
          await reportError('Download All Notebooks', err);
          return undefined;
        }
      }),

      registerCommand(Commands.uploadAllNotebooks, 'Upload All Notebooks', async () => {
        try {
          const root = requireProjectRoot('upload notebooks from');
          const local = await listLocalNotebooks(root);
          if (!local.length) {
            notify('info', 'No notebooks in src/Notebooks to upload.');
            return undefined;
          }
          // Before saving, so creating .fabric-supersat is asked about once.
          await ensureLocalStateDir(localStateDir(root));
          await itemSettings.createFile();
          const settings = await itemSettings.readNotebooks();
          // Upload what's on screen: save open notebooks first (which also syncs their other file).
          const ready: NotebookFiles[] = [];
          const notSaved: { name: string; reason: string }[] = [];
          for (const files of local) {
            try {
              await saveNotebook(files);
              ready.push(files);
            } catch (err) {
              notSaved.push({ name: files.name, reason: err instanceof Error ? err.message : String(err) });
            }
          }
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const refreshed = itemsCache.refreshInBackground('Upload All Notebooks');
          // Before planning, so the IDs it plans to change are the header's after any fix.
          if (!(await resolveNameMismatches(ready, names, 'upload'))) {
            return undefined;
          }
          const references = referenceMapper(itemsCache, workspace, settings, refreshed);
          const plan = await withProgress('Checking notebooks…', () => planUploads(fabric, workspace.id, ready, references));
          const skipped = [...notSaved, ...plan.skipped];
          if (!plan.uploads.length) {
            reportBulk('Uploaded', 'to', workspace, { done: [], skipped, failed: [], cancelled: false });
            return undefined;
          }
          const overwrite = plan.uploads.filter((u) => u.existing).map((u) => u.files.name);
          const create = plan.uploads.filter((u) => !u.existing).map((u) => inFolder(u.files.name, u.placement));
          const move = plan.uploads.filter((u) => movesNotebook(u.placement)).map((u) => `${u.files.name}" to "${u.placement?.to || '/'}`);
          const clear = plan.uploads.filter((u) => changesDescription(u) && !u.description).map((u) => u.files.name);
          const unchangedIds = uploadChangesReferences(settings)
            ? plan.uploads.filter((u) => u.content.sourceOnly && hasItemReferences(u.content)).map((u) => u.files.name)
            : [];
          // Notebooks changed locally since they were last downloaded from or uploaded to this
          // workspace, or in another folder or with another description than <Name>.yaml says.
          const state = await readSyncState(root, workspace.name);
          const changed: PlannedUpload[] = [];
          for (const upload of plan.uploads) {
            if (movesNotebook(upload.placement) || changesDescription(upload) || (await changedSinceSync(state, upload.files.name, upload.content.text))) {
              changed.push(upload);
            }
          }
          const all = `Upload All (${plan.uploads.length})`;
          const onlyChanged = `Upload Changed (${changed.length})`;
          const offerChanged = changed.length > 0 && changed.length < plan.uploads.length;
          const choice = await ask('warning',
            `Upload ${plan.uploads.length} notebooks to ${workspaceLabel(workspace)}?`,
            {
              modal: true,
              detail: [
                overwrite.length ? `Overwrite ${overwrite.length}: ${nameList(overwrite)}.` : '',
                create.length ? `Create ${create.length}: ${nameList(create)}.` : '',
                move.length ? `Move ${move.length} to the folder in their <Name>.yaml file ("/" is the workspace root): ${nameList(move)}.` : '',
                clear.length ? `Clear the description in Fabric of ${clear.length}, as their <Name>.yaml file sets none: ${nameList(clear)}.` : '',
                skipped.length ? `Skip ${skipped.length} that can't be uploaded: ${nameList(skipped.map((s) => s.name))}.` : '',
                offerChanged
                  ? `Changed here since last downloaded from or uploaded to ${workspaceLabel(workspace)}: ${nameList(changed.map((u) => u.files.name))}. ` +
                    'Upload Changed doesn\'t see changes made in Fabric since; Upload All overwrites them.'
                  : '',
                uploadChangesReferences(settings) ? REFERENCES_NOTE : '',
                unchangedIds.length ? `${SOURCE_ONLY_IDS_NOTE} ${nameList(unchangedIds)}.` : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
            ...(offerChanged ? [onlyChanged, all] : ['Upload']),
          );
          if (!choice) {
            return undefined;
          }
          const uploads = choice === onlyChanged ? changed : plan.uploads;
          if (choice === onlyChanged) {
            skipped.push(
              ...plan.uploads.filter((u) => !changed.includes(u)).map((u) => ({ name: u.files.name, reason: 'unchanged since last synced' })),
            );
          }
          const writeReferences = await askWriteReferences(
            workspaceLabel(workspace),
            uploads.filter((u) => u.idChanges?.length).map((u) => u.files.name),
          );
          if (writeReferences === undefined) {
            return undefined;
          }
          const result = await withBulkProgress(`Uploading notebooks to ${workspaceLabel(workspace)}`, (options) =>
            runUploads(fabric, workspace.id, uploads, { ...options, references, writeReferences, workspaceName: workspace.name, names: itemsCache }),
          );
          result.skipped.push(...skipped);
          reportBulk('Uploaded', 'to', workspace, result);
          reportKeptReferences(references, workspace);
          return result;
        } catch (err) {
          await reportError('Upload All Notebooks', err);
          return undefined;
        }
      }),

      registerCommand(Commands.deleteAllNotebooks, 'Delete All Notebooks in Workspace', async () => {
        try {
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const items = await withProgress('Loading notebooks…', () => fabric.listNotebooks(workspace.id));
          if (!items.length) {
            notify('info', `No notebooks in "${workspaceLabel(workspace)}".`);
            return undefined;
          }
          items.sort((a, b) => a.displayName.localeCompare(b.displayName));
          if (!(await confirmDeleteAll(workspace, 'notebook', items.map((n) => n.displayName), 'Delete All Notebooks in Workspace'))) {
            return undefined;
          }
          const result = await withBulkProgress(`Deleting notebooks from ${workspaceLabel(workspace)}`, (options) =>
            deleteNotebooks(fabric, workspace.id, items, { ...options, root: projectRoot(), workspaceName: workspace.name }),
          );
          reportBulk('Deleted', 'from', workspace, result);
          return result;
        } catch (err) {
          await reportError('Delete All Notebooks in Workspace', err);
          return undefined;
        }
      }),

      registerCommand(Commands.deleteNotebook, 'Delete Notebook', async (arg?: unknown) => {
        try {
          // With no project folder open, only the workspace's notebooks can be deleted.
          const root = projectRoot();
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const remoteNotebooks = await withProgress('Loading notebooks…', () => fabric.listNotebooks(workspace.id));
          if (!root) {
            const result = await deleteInWorkspaceOnly(fabric, 'notebook', workspace, remoteNotebooks, { title: 'Fabric: Delete Notebook' });
            if (result?.failed) {
              noteOutcome('Delete Notebook', 'could not proceed');
            }
            return result && { ...result, deletedFolders: [] };
          }
          const uri = arg instanceof vscode.Uri ? arg : activeUri();
          const name = (uri && notebookNameFor(root, uri)) ?? (await pickNotebookToDelete(root, remoteNotebooks, workspace));
          if (!name) {
            return undefined;
          }
          const files = notebookFiles(root, name);
          const local = (await hasLocalCopy(files)) || (await exists(notebookFolders(files)[0]));
          const remote = findByName(remoteNotebooks, name);
          const scope = await confirmDeleteNotebook(files, workspace, local, remote);
          if (!scope) {
            return undefined;
          }
          if (scope !== 'Workspace Only') {
            await closeNotebookEditors(files);
          }
          const result = await deleteNotebook(fabric, files, workspace, remote, scope);
          if (result.failed) {
            const message = `Couldn't delete notebook "${name}" in ${workspaceLabel(workspace)}: ${result.failed}${scope === 'Both' ? ' Its local files weren\'t deleted.' : ''}`;
            notify('warning', message);
            noteOutcome('Delete Notebook', 'could not proceed');
          } else {
            const where = scope === 'Both' ? `locally and in ${workspaceLabel(workspace)}` : scope === 'Local Only' ? 'locally' : `in ${workspaceLabel(workspace)}`;
            notify('info', `Deleted notebook "${name}" ${where}.`);
          }
          return result;
        } catch (err) {
          await reportError('Delete Notebook', err);
          return undefined;
        }
      }),

      registerCommand(Commands.newNotebook, 'Create New Fabric Notebook', async (name?: string, type?: NewNotebookType) => {
        try {
          const root = requireProjectRoot('create notebooks in');
          type ??= await pickNotebookType();
          if (!type) {
            return undefined;
          }
          name ??= await vscode.window.showInputBox({
            title: `Fabric: Create New Fabric Notebook (${NOTEBOOK_TYPES[type].label})`,
            prompt: 'Notebook name. It is also the folder and file name, and the name used in Fabric on upload.',
            placeHolder: 'e.g. Load Sales',
            validateInput: async (value) => {
              try {
                checkNotebookName(value);
              } catch (err) {
                return err instanceof Error ? err.message.replace(/ Rename it in Fabric\.$/, '') : String(err);
              }
              const files = notebookFiles(root, value);
              return (await findNotebookContent(files)) || (await exists(files.ipynb))
                ? `A notebook named "${value}" already exists in this project.`
                : undefined;
            },
          });
          if (!name) {
            return undefined;
          }
          const files = notebookFiles(root, name);
          // Read first, so an invalid src/fabric-supersat.yaml stops the command before anything is written.
          const pythonVersion = type === 'python' ? await itemSettings.readPythonVersion() : undefined;
          await createNotebookFiles(files, type, pythonVersion);
          await itemSettings.createFile();
          const label = pythonVersion ? `${NOTEBOOK_TYPES[type].label} ${pythonVersion}` : NOTEBOOK_TYPES[type].label;
          getLogger().info(`Created ${label} notebook "${name}": ${vscode.workspace.asRelativePath(files.py)}`);
          await vscode.commands.executeCommand('vscode.open', files.py);
          return files;
        } catch (err) {
          await reportError('Create New Fabric Notebook', err);
          return undefined;
        }
      }),

      registerCommand(Commands.switchNotebookFile, 'Switch Between .py and .ipynb', async (arg?: unknown) => {
        try {
          return await switchNotebookFile(requireProjectRoot('switch notebook files in'), arg instanceof vscode.Uri ? arg : activeUri());
        } catch (err) {
          await reportError('Switch Between .py and .ipynb', err);
          return undefined;
        }
      }),

      registerCommand(Commands.clearAndRunAll, 'Clear and Run All', async (arg?: unknown) => {
        try {
          await clearAndRunAll(arg instanceof vscode.Uri ? arg : vscode.window.activeNotebookEditor?.notebook.uri);
        } catch (err) {
          await reportError('Clear and Run All', err);
        }
      }),

      registerCommand(Commands.uploadNotebook, 'Save and Upload Notebook', async (arg?: unknown) => {
        try {
          return await saveAndUpload(arg instanceof vscode.Uri ? arg : activeUri());
        } catch (err) {
          await reportError('Save and Upload Notebook', err);
          return undefined;
        }
      }),

    );

    async function saveAndUpload(uri: vscode.Uri | undefined): Promise<string | undefined> {
      const root = requireProjectRoot('upload notebooks from');
      const match = uri && notebookFilesFor(root, uri);
      // A notebook kept for source control only: its one file, saved first, is uploaded as it is.
      const sourceOnly = uri && !match ? sourceOnlyFileFor(root, uri) : undefined;
      if (!match && !sourceOnly) {
        throw new ActionNeededError('Open a notebook from src/Notebooks or .fabric-supersat/Notebooks first.');
      }
      const files = (match ?? sourceOnly)!.files;
      if (match) {
        const { kind } = match;
        const other = kind === 'py' ? files.ipynb : files.py;
        if (openDocument(other)?.isDirty) {
          throw new ActionNeededError(`${vscode.workspace.asRelativePath(other)} has unsaved changes. Save or revert it first.`);
        }
      }
      const doc = openDocument(match ? (match.kind === 'py' ? files.py : files.ipynb) : files.sources[sourceOnly!.extension]);
      if (doc?.isDirty && !(await saveForCommand(doc))) {
        return undefined;
      }
      await itemSettings.createFile();
      const settings = await itemSettings.readNotebooks();
      if (match) {
        await syncNotebookFiles(files, match.kind);
      }

      const workspace = await selected.resolve();
      if (!workspace) {
        return undefined;
      }
      if (match && !(await resolveNameMismatches([files], names, 'upload'))) {
        return undefined;
      }
      const references = referenceMapper(itemsCache, workspace, settings);
      const result = await withProgress(`Uploading "${files.name}"…`, () =>
        uploadNotebook(
          fabric,
          files,
          workspace.id,
          (existing, placement, idChanges, content) =>
            confirmUpload(files, existing, placement, workspaceLabel(workspace), uploadChangesReferences(settings), idChanges, content),
          { references, workspaceName: workspace.name, names: itemsCache },
        ),
      );
      if (result) {
        notify('info', `${result === 'created' ? 'Created' : 'Updated'} notebook "${files.name}" in ${workspaceLabel(workspace)}.`);
        reportKeptReferences(references, workspace);
      }
      return result;
    }
  },
};

export const REFERENCES_NOTE =
  "Lakehouse and environment IDs are pointed at the workspace's items of the same name in what is uploaded " +
  '(see notebooks.upload in src/fabric-supersat.yaml).';

/** For an upload's confirmation: notebooks kept for source control only are sent as they are, IDs included. */
export const SOURCE_ONLY_IDS_NOTE =
  'Notebooks kept for source control only (Spark SQL, T-SQL, Scala, SparkR) are uploaded as they are: their lakehouse, environment and warehouse IDs aren\'t changed. Check them for';

export const WRITE_REFERENCES_LABEL = 'Write the changed lakehouse and environment IDs to the local files';

/**
 * Asks, as an unticked checkbox, whether to write the lakehouse and environment IDs that
 * uploading the `changing` notebooks changes to their local files: `false` (the default)
 * uploads the changed IDs only. Not asked (`false`) if `changing` is empty; `undefined` if
 * dismissed (cancels the upload).
 */
export async function askWriteReferences(workspaceName: string, changing: readonly string[]): Promise<boolean | undefined> {
  if (!changing.length) {
    return false;
  }
  const picked = await vscode.window.showQuickPick(
    [{ label: WRITE_REFERENCES_LABEL, detail: `Changes ${nameList(changing)}. Unticked, only the uploaded copies get the new IDs.`, picked: false }],
    {
      title: `Fabric: Upload to ${workspaceName}`,
      placeHolder: `${changing.length} notebook${changing.length === 1 ? "'s" : "s'"} IDs will point at ${workspaceName}'s items. Tick to write them locally too, then press Enter.`,
      canPickMany: true,
      ignoreFocusOut: true,
    },
  );
  return picked === undefined ? undefined : picked.length > 0;
}


/**
 * Lists a workspace's items of a type from the items cache, for pointing references at an
 * upload's target workspace. The target is listed as the cache has it once `refreshed` (the
 * command's own refresh of every workspace) has ended; without it, or if that failed, or after
 * `refresh`, the target alone is listed again first.
 */
export function targetListing(cache: ItemsCache, workspace: ResolvedWorkspace, refreshed?: Promise<boolean>): { list: ListItems; refresh: () => void } {
  const listTarget = () => cache.refreshWorkspace(workspace.id).catch((err: unknown) => {
    getLogger().debug(`Items cache: couldn't list workspace ${workspaceLabel(workspace)} for uploading: ${err instanceof Error ? err.message : String(err)}`);
  });
  let ready: Promise<unknown> | undefined;
  const list: ListItems = async (workspaceId, type) => {
    if (workspaceId.toLowerCase() === workspace.id.toLowerCase()) {
      ready ??= refreshed ? refreshed.then((ok) => (ok ? undefined : listTarget())) : listTarget();
      await ready;
    }
    const entry = await cache.workspace(workspaceId);
    if (!entry) {
      throw new ActionNeededError(`Workspace ${workspaceId} isn't in the items cache.`);
    }
    return entry.items.filter((i) => i.type === type);
  };
  return {
    list,
    refresh: () => {
      ready = listTarget();
    },
  };
}

/**
 * Points references at the workspace's items on upload, as the `notebooks.upload.*` settings
 * say, from the items cache (see `targetListing`).
 */
export function referenceMapper(
  cache: ItemsCache,
  workspace: ResolvedWorkspace,
  settings: ReferenceSettings,
  refreshed?: Promise<boolean>,
): ReferenceMapper | undefined {
  const { list, refresh } = targetListing(cache, workspace, refreshed);
  return referenceMapperFor(list, workspace.id, settings, { lookup: cache, onRefresh: refresh });
}

/**
 * Compares notebooks with `workspace` by what an upload would send too (see `compareWithLocal`):
 * the upload's `referenceMapper`, as `refreshed` leaves the cache, and the cache to name IDs.
 */
export function referenceComparer(
  cache: ItemsCache,
  workspace: ResolvedWorkspace,
  settings: ReferenceSettings,
  refreshed?: Promise<boolean>,
): ReferenceComparer {
  return { mapper: referenceMapper(cache, workspace, settings, refreshed), lookup: cache, workspaceId: workspace.id };
}

/** Warns when uploaded notebooks still point at lakehouses or environments outside the workspace. */
export function reportKeptReferences(references: ReferenceMapper | undefined, workspace: ResolvedWorkspace): void {
  if (!references?.kept.length) {
    return;
  }
  const count = references.kept.length;
  notify(
    'warning',
    `${count} lakehouse or environment reference${count === 1 ? '' : 's'} couldn't be matched to an item in ` +
      `${workspaceLabel(workspace)} and ${count === 1 ? 'was' : 'were'} uploaded unchanged.`,
    ['Show Log'],
    () => getLogger().show(),
  );
}

/** Runs a bulk operation with a cancellable progress notification counting notebooks. */
export function withBulkProgress(title: string, run: (options: BulkOptions) => Promise<BulkResult>): Thenable<BulkResult> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Fabric: ${title}`, cancellable: true },
    (progress, token) =>
      run({
        isCancelled: () => token.isCancellationRequested,
        onProgress: (name, done, total) => progress.report({ message: `${done}/${total} done (${name})`, increment: 100 / total }),
        // More notebooks than request slots, as most of each one's time is waiting on Fabric: the client's limiter decides how many requests actually run.
        concurrency: BULK_CONCURRENCY,
      }),
  );
}

/** Logs a bulk result notebook by notebook and shows a summary, with the log a click away if anything was left out. */
function reportBulk(verb: string, preposition: string, workspace: ResolvedWorkspace, result: BulkResult): void {
  const log = getLogger();
  result.done.forEach((name) => log.info(`${verb} notebook "${name}" ${preposition} ${workspaceLabel(workspace)}`));
  result.skipped.forEach(({ name, reason }) => log.warn(`Skipped notebook "${name}": ${reason}`));
  result.failed.forEach(({ name, reason }) => log.error(`Notebook "${name}" failed: ${reason}`));
  const parts = [
    `${verb} ${result.done.length} notebook${result.done.length === 1 ? '' : 's'} ${preposition} ${workspaceLabel(workspace)}.`,
    result.skipped.length ? `${result.skipped.length} skipped.` : '',
    result.failed.length ? `${result.failed.length} failed.` : '',
    result.cancelled ? 'Cancelled before the rest.' : '',
  ].filter(Boolean);
  if (!result.skipped.length && !result.failed.length && !result.cancelled) {
    notify('info', parts.join(' '));
    return;
  }
  notify('warning', parts.join(' '), ['Show Log'], () => log.show());
}

export type DeleteScope = 'Local Only' | 'Workspace Only' | 'Both';

/** The delete choices that apply: local only if it has local files, workspace only if it's in the workspace. */
export function deleteScopes(local: boolean, remote: boolean): DeleteScope[] {
  return local && remote ? ['Both', 'Local Only', 'Workspace Only'] : local ? ['Local Only'] : remote ? ['Workspace Only'] : [];
}

/**
 * Delete Notebook and Delete Environment with no project folder open: there are no local
 * files, so it picks one of the workspace's items of `kind`, asks to delete it there, and
 * deletes it (recorded in the history only if a `.fabric-supersat` folder exists, which it
 * can't without a folder). Returns `undefined` if cancelled, or `failed` with Fabric's reason.
 */
export async function deleteInWorkspaceOnly(
  client: FabricClient,
  kind: ItemKind,
  workspace: ResolvedWorkspace,
  items: readonly { id: string; displayName: string }[],
  options: { title: string; effect?: string },
): Promise<{ failed?: string } | undefined> {
  const { label, plural } = ITEM_KINDS[kind];
  if (!items.length) {
    notify('info', `No ${plural} in ${workspaceLabel(workspace)}.`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    [...items].sort((a, b) => a.displayName.localeCompare(b.displayName)).map((item) => ({ label: item.displayName, item })),
    { title: options.title, placeHolder: `Pick a ${label} in ${workspaceLabel(workspace)} to delete (no project folder is open, so only the workspace's copy)` },
  );
  if (!picked) {
    return undefined;
  }
  const name = picked.item.displayName;
  const detail =
    `Workspace: deletes it in ${workspaceLabel(workspace)}, for everyone using the workspace.${options.effect ? ` ${options.effect}` : ''} ` +
    'Fabric keeps it in the workspace\'s recycle bin only if it has one turned on.\n\nNo project folder is open, so no local files are deleted.';
  const scope: DeleteScope = 'Workspace Only';
  if ((await ask('warning', `Delete ${label} "${name}"?`, { modal: true, detail }, scope)) !== scope) {
    return undefined;
  }
  const result = await deleteItems(client, workspace.id, kind, [picked.item], { workspaceName: workspace.name });
  // A refusal the user can see to (e.g. 403) counts as skipped, not failed: either way it wasn't deleted.
  const failed = [...result.failed, ...result.skipped][0];
  if (failed || !result.done.length) {
    const reason = failed?.reason ?? 'Not deleted.';
    notify('warning', `Couldn't delete ${label} "${name}" in ${workspaceLabel(workspace)}: ${reason}`);
    return { failed: reason };
  }
  notify('info', `Deleted ${label} "${name}" in ${workspaceLabel(workspace)}.`);
  return {};
}

/**
 * Deletes a notebook as `scope` says. The workspace's copy goes first (recorded in the
 * history, and forgotten in the sync state and notebook cache); if Fabric refuses, the
 * local files are left alone and `failed` says why. Local files are moved to the trash where
 * possible, with the notebook's Fabric Data Engineering copies.
 */
export async function deleteNotebook(
  client: FabricClient,
  files: NotebookFiles,
  workspace: { id: string; name: string },
  remote: Pick<Notebook, 'id' | 'displayName'> | undefined,
  scope: DeleteScope,
): Promise<{ failed?: string; deletedFolders: vscode.Uri[] }> {
  // Checked before anything is deleted, so "Both" doesn't stop halfway.
  if (scope !== 'Workspace Only') {
    checkNoUnsavedChanges(files);
  }
  if (scope !== 'Local Only') {
    if (!remote) {
      throw new ActionNeededError(`Notebook "${files.name}" isn't in ${workspaceLabel(workspace)}.`);
    }
    const result = await deleteNotebooks(client, workspace.id, [remote], { root: files.root, workspaceName: workspace.name });
    // A refusal the user can see to (e.g. 403) counts as skipped, not failed: either way it wasn't deleted.
    if (!result.done.length) {
      return { failed: result.failed[0]?.reason ?? result.skipped[0]?.reason ?? 'Not deleted.', deletedFolders: [] };
    }
  }
  if (scope === 'Workspace Only') {
    return { deletedFolders: [] };
  }
  // Deleting it in the workspace removes its Fabric Data Engineering copy in the background,
  // copying the copy's .ipynb back to `.fabric-supersat/Notebooks` (to keep outputs). Wait for
  // that, so it doesn't re-create the folder after the local files are deleted.
  await ipynbLocationsSettled();
  return { deletedFolders: await deleteNotebookFiles(files) };
}

/** Throws if any of a notebook's files has unsaved changes (before they're replaced or deleted). */
export function checkNoUnsavedChanges(files: NotebookFiles): void {
  for (const uri of [...notebookContentUris(files), files.ipynb, files.localIpynb, files.properties]) {
    if (openDocument(uri)?.isDirty) {
      throw new ActionNeededError(`${vscode.workspace.asRelativePath(uri)} has unsaved changes. Save or revert it first.`);
    }
  }
}

/**
 * The notebook "Download Notebook" offers first: the one `uri` (the file open in the editor)
 * belongs to, if it's one of a notebook's files, with the workspace's notebook of that name
 * (`remote`, undefined if the workspace has none).
 */
export function openNotebookToDownload(
  root: vscode.Uri,
  uri: vscode.Uri | undefined,
  items: readonly Notebook[],
): { files: NotebookFiles; kind?: NotebookFileKind; remote: Notebook | undefined } | undefined {
  const match = uri && (notebookFilesFor(root, uri) ?? sourceOnlyFileFor(root, uri));
  return match && { files: match.files, ...('kind' in match ? { kind: match.kind } : {}), remote: findByName(items, match.files.name) };
}

const DOWNLOAD = 'Download';
const SELECT_ANOTHER = 'Select Another Notebook…';

/** Asks before downloading the open notebook over its local files, or to pick another one. */
async function confirmDownloadCurrent(files: NotebookFiles, workspaceName: string): Promise<string | undefined> {
  return ask('warning',
    `Download notebook "${files.name}" from ${workspaceName}?`,
    {
      modal: true,
      detail: `${await localFilesLabel(files)} will be replaced with the notebook from Fabric. Changes you haven't uploaded will be lost.`,
    },
    DOWNLOAD,
    SELECT_ANOTHER,
  );
}

/**
 * A notebook's local content files for a message, e.g. `src/Notebooks/Load/Load.py and
 * .fabric-supersat/Notebooks/Load/Load.ipynb`: those it has (its `.py` and `.ipynb` if none).
 */
async function localFilesLabel(files: NotebookFiles): Promise<string> {
  const content = await findNotebookContent(files);
  const uris = content ? [content.uri, ...content.others] : [files.py];
  if (!content || content.extension === 'py' || (await exists(files.ipynb))) {
    uris.push(files.ipynb);
  }
  const paths = uris.map((u) => vscode.workspace.asRelativePath(u));
  return paths.length === 1 ? paths[0] : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
}

/** The notebook a file or folder belongs to: any of its files, or its `src/Notebooks/<Name>` folder. */
function notebookNameFor(root: vscode.Uri, uri: vscode.Uri): string | undefined {
  const match = notebookForUri(root, uri);
  if (match) {
    return match.name;
  }
  const rest = pathBelow(vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR), uri);
  return rest && !rest.includes('/') ? rest : undefined;
}

/** Picks a notebook to delete from the local ones and the workspace's, saying where each is. */
async function pickNotebookToDelete(root: vscode.Uri, remoteNotebooks: readonly Notebook[], workspace: ResolvedWorkspace): Promise<string | undefined> {
  const localNames = (await listLocalNotebooks(root)).map((f) => f.name);
  const names = new Map<string, { local: boolean; remote: boolean }>();
  localNames.forEach((n) => names.set(n.toLowerCase(), { local: true, remote: false }));
  const display = new Map(localNames.map((n) => [n.toLowerCase(), n]));
  for (const n of remoteNotebooks) {
    const key = n.displayName.toLowerCase();
    names.set(key, { local: names.get(key)?.local ?? false, remote: true });
    if (!display.has(key)) {
      display.set(key, n.displayName);
    }
  }
  if (!names.size) {
    notify('info', `No notebooks in src/Notebooks or ${workspaceLabel(workspace)}.`);
    return undefined;
  }
  const items = [...names].map(([key, where]) => ({
    label: display.get(key)!,
    description: where.local && where.remote ? `local and in ${workspaceLabel(workspace)}` : where.local ? 'local only' : `in ${workspaceLabel(workspace)} only`,
  }));
  items.sort((a, b) => a.label.localeCompare(b.label));
  const picked = await vscode.window.showQuickPick(items, { title: 'Fabric: Delete Notebook', placeHolder: 'Pick a notebook to delete', matchOnDescription: true });
  return picked?.label;
}

/** Asks where to delete a notebook, offering only the choices that apply. */
async function confirmDeleteNotebook(
  files: NotebookFiles,
  workspace: ResolvedWorkspace,
  local: boolean,
  remote: Notebook | undefined,
): Promise<DeleteScope | undefined> {
  const scopes = deleteScopes(local, !!remote);
  if (!scopes.length) {
    notify('info', `Notebook "${files.name}" isn't in src/Notebooks or ${workspaceLabel(workspace)}.`);
    return undefined;
  }
  const [source, localDir] = notebookFolders(files);
  const copies = copyFolders(files).length;
  const detail = [
    local
      ? `Local: deletes ${vscode.workspace.asRelativePath(source)}/ (with everything in it) and ${vscode.workspace.asRelativePath(localDir)}/` +
        (copies ? `, and its ${copies === 1 ? 'copy' : `${copies} copies`} in Fabric Data Engineering's work folder` : '') +
        ', moved to the trash where possible. Source control can restore committed files.'
      : `It has no local files.`,
    remote
      ? `Workspace: deletes it in ${workspaceLabel(workspace)}, for everyone using the workspace. Fabric keeps it in the workspace's recycle bin only if it has one turned on.`
      : `It isn't in ${workspaceLabel(workspace)}.`,
  ].join('\n\n');
  return ask('warning', `Delete notebook "${files.name}"?`, { modal: true, detail }, ...scopes);
}

/** Closes editors showing a notebook's files (they are about to be deleted). Unsaved ones are left for `deleteNotebook` to refuse. */
export async function closeNotebookEditors(files: NotebookFiles): Promise<void> {
  const folders = [...notebookFolders(files), ...copyFolders(files)];
  const tabs = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter((t) => {
      const uri = tabUri(t);
      return uri && !openDocument(uri)?.isDirty && folders.some((f) => isInFolder(f, uri));
    });
  if (tabs.length) {
    await vscode.window.tabGroups.close(tabs, true);
  }
}

/**
 * Asks twice before deleting every item of a kind in a workspace: a modal listing them, then
 * typing the workspace's name (its label, if another workspace has the name), so a slip of the keyboard can't delete them. `command` is the
 * command's title, `note` any more the modal should say (e.g. what Fabric refuses to delete).
 */
export async function confirmDeleteAll(
  workspace: ResolvedWorkspace,
  kind: ItemKind,
  names: readonly string[],
  command: string,
  note = '',
): Promise<boolean> {
  const count = `${names.length} ${kind}${names.length === 1 ? '' : 's'}`;
  const button = `Delete ${count}`;
  const choice = await ask('warning',
    `Delete all ${count} in ${workspaceLabel(workspace)}?`,
    {
      modal: true,
      detail:
        `${nameList(names)}.\n\n` +
        'They are deleted in Fabric, for everyone using the workspace. Fabric keeps them in the workspace\'s ' +
        'recycle bin only if it has one turned on. Your local files aren\'t changed, so you can upload them again.' +
        (note ? `\n\n${note}` : ''),
    },
    button,
  );
  return choice === button && (await typeWorkspaceName(workspace, command, `delete its ${count}`));
}

/**
 * Asks the user to type the workspace's name (its label, if another workspace has the name), as
 * the second confirmation of a delete in Fabric; `purpose` ends the prompt ("delete its 3
 * notebooks"). True only if it was typed exactly.
 */
export async function typeWorkspaceName(workspace: ResolvedWorkspace, command: string, purpose: string): Promise<boolean> {
  // Another workspace with this name (e.g. "My workspace") is told apart by its label, which is what must be typed.
  const shown = workspaceLabel(workspace);
  const what = workspace.label ? 'the workspace name with the start of its ID' : 'the workspace name';
  const typed = await vscode.window.showInputBox({
    title: `Fabric: ${command} (${shown})`,
    prompt: `Type ${what}, ${shown}, to ${purpose}.`,
    placeHolder: shown,
    ignoreFocusOut: true,
    validateInput: (value) => (value === shown ? undefined : `Type ${what} exactly, or press Escape to cancel.`),
  });
  return typed === shown;
}

/** A new notebook's name for a list, with the folder it's created in (if not the workspace root). */
function inFolder(name: string, placement: Placement | undefined): string {
  return placement?.to ? `${name}" in "${placement.to}` : name;
}

/** Names for a dialog: all of them, or the first few and a count. */
export function nameList(names: readonly string[], max = 12): string {
  const shown = names.slice(0, max).map((n) => `"${n}"`);
  return names.length > max ? `${shown.join(', ')} and ${names.length - max} more` : shown.join(', ');
}

/** The notebook types offered by "Create New Fabric Notebook": those using Fabric's .py format. */
const NOTEBOOK_TYPES: Readonly<Record<NewNotebookType, { label: string; description: string }>> = {
  pyspark: { label: 'PySpark', description: 'Python on Spark, Fabric’s default' },
  python: { label: 'Python', description: 'Python without Spark, lighter and quicker to start' },
};

async function pickNotebookType(): Promise<NewNotebookType | undefined> {
  const picked = await vscode.window.showQuickPick(
    (Object.keys(NOTEBOOK_TYPES) as NewNotebookType[]).map((type) => ({
      label: NOTEBOOK_TYPES[type].label,
      description: NOTEBOOK_TYPES[type].description,
      type,
    })),
    {
      title: 'Fabric: Create New Fabric Notebook',
      placeHolder: 'Notebook type (Spark SQL, T-SQL, Scala and SparkR notebooks can only be downloaded and uploaded, not created)',
    },
  );
  return picked?.type;
}

async function pickNotebook(items: Notebook[], workspaceName: string, placeHolder = 'Select a notebook to download'): Promise<Notebook | undefined> {
  if (items.length === 0) {
    notify('info', `No notebooks in "${workspaceName}".`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    items
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((nb) => ({ label: nb.displayName, description: nb.description, nb })),
    {
      title: `Fabric: Notebooks in ${workspaceName} (${items.length})`,
      placeHolder,
      matchOnDescription: true,
    },
  );
  return picked?.nb;
}

async function confirmReplace(files: NotebookFiles): Promise<boolean> {
  const choice = await ask('warning',
    `Replace your local copy of "${files.name}"?`,
    {
      modal: true,
      detail: `${await localFilesLabel(files)} will be replaced with the notebook from Fabric. Changes you haven't uploaded will be lost.`,
    },
    'Replace',
  );
  return choice === 'Replace';
}

async function confirmUpload(
  files: NotebookFiles,
  existing: Notebook | undefined,
  placement: Placement | undefined,
  workspaceName: string,
  changesReferences: boolean,
  idChanges: readonly string[],
  content?: NotebookContent,
): Promise<UploadConfirmation> {
  const action = existing ? 'Overwrite' : 'Create';
  const actionAndWrite = `${action} and Write IDs Locally`;
  const folderNote = movesNotebook(placement)
    ? `It will be moved from ${folderLabel(placement.from)} to ${folderLabel(placement.to)}, as its ${files.name}.yaml says.`
    : !existing && placement?.to
      ? `It will be created in ${folderLabel(placement.to)} (and any of its folders that don't exist yet), as its ${files.name}.yaml says.`
      : '';
  const descriptionNote = describeDescriptionChange(files.name, existing ? (existing.description ?? '') : undefined, await readNotebookDescription(files));
  const choice = await ask('warning',
    existing
      ? `Overwrite notebook "${files.name}" in ${workspaceName}?`
      : `Create notebook "${files.name}" in ${workspaceName}?`,
    {
      modal: true,
      detail: [
        existing
          ? `The notebook in Fabric will be replaced with ${vscode.workspace.asRelativePath(content?.sourceOnly ? sourceFile(files, content) : files.py)}.`
          : `There is no notebook named "${files.name}" in ${workspaceName} yet.`,
        content?.sourceOnly
          ? `It's a ${content.sourceOnly} notebook, kept for source control only: it's uploaded exactly as its file is` +
            (changesReferences && hasItemReferences(content) ? ', with its lakehouse, environment and warehouse IDs unchanged.' : '.')
          : '',
        folderNote,
        descriptionNote,
        idChanges.length
          ? `Lakehouse and environment IDs will point at ${workspaceName}'s items of the same name in the uploaded copy:\n` +
            idChanges.map((c) => `• ${c}`).join('\n') +
            `\n\n${action} leaves the local files as they are; ${actionAndWrite} writes the new IDs to them too.`
          : changesReferences
            ? REFERENCES_NOTE
            : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    action,
    ...(idChanges.length ? [actionAndWrite] : []),
  );
  return choice === actionAndWrite ? 'writeReferences' : choice === action;
}

/** The local file a source-only notebook's content was read from (`<Name>.sql`, `.scala` or `.r`). */
function sourceFile(files: NotebookFiles, content: NotebookContent): vscode.Uri {
  const extension = content.part.split('.').pop()!.toLowerCase() as keyof NotebookFiles['sources'];
  return files.sources[extension] ?? files.py;
}

/**
 * For an upload's confirmation: how it changes an existing item's description in Fabric
 * (`existing`; `undefined` for a new item) to `description` from `<Name>.yaml`, or `''` if it doesn't.
 */
export function describeDescriptionChange(name: string, existing: string | undefined, description: string): string {
  if (existing === undefined || existing === description) {
    return '';
  }
  return description
    ? `Its description in Fabric will be changed to the one in its ${name}.yaml.`
    : `Its description in Fabric will be cleared, as its ${name}.yaml sets none.`;
}

/**
 * Opens a notebook's other file (`.py` ↔ `.ipynb`) where the open one is, and closes the
 * open one unless it has unsaved changes. A missing other file is generated from this one
 * first (as saving would). Returns the file opened.
 */
export async function switchNotebookFile(root: vscode.Uri, uri: vscode.Uri | undefined): Promise<vscode.Uri> {
  const match = uri && notebookFilesFor(root, uri);
  if (!match) {
    throw new ActionNeededError('Open a notebook from src/Notebooks or .fabric-supersat/Notebooks first.');
  }
  const { files, kind } = match;
  const current = kind === 'py' ? files.py : files.ipynb;
  const other = kind === 'py' ? files.ipynb : files.py;
  if (!(await exists(other))) {
    if (!(await exists(current))) {
      throw new ActionNeededError(`Save ${vscode.workspace.asRelativePath(current)} first, so its ${kind === 'py' ? '.ipynb' : '.py'} can be created.`);
    }
    await syncNotebookFiles(files, kind);
  }
  if (await openInPlaceOf(current, other)) {
    notify('info',
      `${vscode.workspace.asRelativePath(current)} has unsaved changes, so it stays open. Save it to update ${vscode.workspace.asRelativePath(other)}.`,
    );
  }
  return other;
}

/**
 * Clears every cell's outputs, then runs all cells, in a notebook open in the notebook editor
 * (brought to the front first, since VS Code's commands for both act on the active editor).
 * Runs with the notebook's selected kernel, asking for one if none is selected. A notebook's
 * `.py` has no kernels, so for it this happens in its `.ipynb` instead (see `runInIpynb`), in
 * the project `root` (by default, the open one).
 */
export async function clearAndRunAll(uri: vscode.Uri | undefined, root?: vscode.Uri): Promise<void> {
  const notebook = uri && vscode.workspace.notebookDocuments.find((d) => d.uri.toString() === uri.toString());
  if (!notebook) {
    throw new ActionNeededError('Open a notebook in the notebook editor first.');
  }
  if (notebook.notebookType === FABRIC_NOTEBOOK_TYPE) {
    await runInIpynb(root ?? requireProjectRoot('run notebooks in'), notebook, 'all', { clearFirst: true });
    return;
  }
  await vscode.window.showNotebookDocument(notebook);
  await vscode.commands.executeCommand('notebook.clearAllCellsOutputs');
  await vscode.commands.executeCommand('notebook.execute');
}

function activeUri(): vscode.Uri | undefined {
  return vscode.window.activeNotebookEditor?.notebook.uri ?? vscode.window.activeTextEditor?.document.uri;
}
