/**
 * Environment commands: "Download Environment" and "Download All Environments" write each
 * environment's definition into `src/Environments/<Name>/`; "Upload Environment" and
 * "Upload All Environments" send it back (to Fabric's saved state); "Publish Environment"
 * publishes the saved state, and watches it (see `src/environments/`); "Delete All
 * Environments in Workspace" deletes every one in Fabric, as its notebook counterpart does.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import {
  ENVIRONMENTS_DIR,
  type EnvironmentFiles,
  environmentFiles,
  environmentFilesFor,
  listLocalEnvironments,
  NEW_ENVIRONMENT_PROPERTIES_FILE,
} from '../environments/files';
import { deleteIfEmptied, SOURCE_DIR } from '../notebooks/files';
import { publishEnvironment } from '../environments/publish';
import {
  deleteEnvironments,
  downloadEnvironment,
  downloadEnvironments,
  type EnvironmentInfo,
  type PlannedEnvironmentUpload,
  planEnvironmentUploads,
  uploadEnvironment,
  uploadEnvironments,
} from '../environments/transfer';
import type { FabricClient } from '../fabric/client';
import { folderLabel } from '../notebooks/folders';
import { ActionNeededError } from '../util/errorFix';
import { itemChangedSinceSync, readSyncState } from '../workspace/state';
import type { BulkResult } from '../items/bulk';
import { registerCommand, runAsCommand } from '../util/commands';
import { recordHistory } from '../util/diagnostics';
import { finishDownload } from '../util/downloads';
import { reportError } from '../util/errors';
import { type AutosaveOptions, isAutosaveWhileEditing, trackEditing } from '../util/autosave';
import { exists, projectRoot, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { type ResolvedWorkspace, workspaceLabel } from '../workspace/service';
import type { Feature } from './feature';
import { confirmDeleteAll, describeDescriptionChange, nameList, withBulkProgress } from './notebooks';

/**
 * After an environment's `<Name>.yaml` (`src/Environments/<Name>/<Name>.yaml` in `root`) is
 * saved in the editor, deletes it if it sets nothing now, or asks if it has comments of the
 * user's own (`deleteIfEmptied`). After an autosave while it's being edited, only once the user
 * is done with it (`util/autosave.ts`).
 */
export function watchEnvironmentFileSaves(root: () => vscode.Uri | undefined, options: AutosaveOptions = {}): vscode.Disposable {
  const quietSave = options.quietSave ?? isAutosaveWhileEditing;
  /** Files whose save is quiet (set before the save, read after it). */
  const quiet = new Set<string>();
  const ownFile = (uri: vscode.Uri) => {
    const folder = root();
    if (!folder || uri.scheme !== folder.scheme || uri.authority !== folder.authority) {
      return undefined;
    }
    const prefix = `${vscode.Uri.joinPath(folder, SOURCE_DIR, ENVIRONMENTS_DIR).path}/`;
    const [name, file, ...rest] = uri.path.startsWith(prefix) ? uri.path.slice(prefix.length).split('/') : [];
    return name && !rest.length && file === `${name}.yaml` ? { folder, file } : undefined;
  };
  const check = (uri: vscode.Uri) => {
    const own = ownFile(uri);
    if (own) {
      deleteIfEmptied(own.folder, uri, NEW_ENVIRONMENT_PROPERTIES_FILE).catch((err: unknown) =>
        getLogger().warn(`${own.file} not deleted: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
  };
  const editing = trackEditing(check, options);
  const disposables = [
    editing,
    vscode.workspace.onWillSaveTextDocument((event) => {
      if (ownFile(event.document.uri) && quietSave(event)) {
        quiet.add(event.document.uri.toString());
      }
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!ownFile(document.uri)) {
        return;
      }
      if (quiet.delete(document.uri.toString())) {
        editing.wait(document.uri);
      } else {
        editing.done(document.uri);
        check(document.uri);
      }
    }),
  ];
  return { dispose: () => disposables.forEach((d) => d.dispose()) };
}

export const environments: Feature = {
  name: 'environments',
  activate(context, { fabric, workspace: selected, items: itemsCache }) {
    context.subscriptions.push(
      watchEnvironmentFileSaves(projectRoot),
      registerCommand(Commands.downloadEnvironment, 'Download Environment', async () => {
        try {
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const items = await withProgress('Loading environments…', () => fabric.listEnvironments(workspace.id));
          const picked = await pickEnvironment(items, workspaceLabel(workspace));
          if (!picked) {
            return undefined;
          }
          const root = requireProjectRoot('download environments into');
          const files = await withProgress(`Downloading "${picked.displayName}"…`, () =>
            downloadEnvironment(fabric, root, workspace.id, picked, confirmReplace, { workspaceName: workspace.name }),
          );
          if (files) {
            const message = `Downloaded environment "${files.name}" from ${workspaceLabel(workspace)}.`;
            getLogger().info(message);
            await finishDownload(message, 'Show in Explorer', () => vscode.commands.executeCommand('revealInExplorer', files.folder));
          }
          return files;
        } catch (err) {
          await reportError('Download Environment', err);
          return undefined;
        }
      }),

      registerCommand(Commands.downloadAllEnvironments, 'Download All Environments', async () => {
        try {
          const root = requireProjectRoot('download environments into');
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          itemsCache.refreshInBackground('Download All Environments');
          const items = await withProgress('Loading environments…', () => fabric.listEnvironments(workspace.id));
          if (!items.length) {
            notify('info', `No environments in "${workspaceLabel(workspace)}".`);
            return undefined;
          }
          items.sort((a, b) => a.displayName.localeCompare(b.displayName));
          const hasCopy = await Promise.all(items.map((item) => exists(environmentFiles(root, item.displayName).folder)));
          const existing = items.filter((_, i) => hasCopy[i]).map((item) => item.displayName);
          let replaceExisting = false;
          if (existing.length) {
            const choice = await ask('warning',
              `Download ${items.length} environments from ${workspaceLabel(workspace)}?`,
              {
                modal: true,
                detail: `${existing.length} already have local copies: ${nameList(existing)}.\n\nReplacing them loses local changes.`,
              },
              'Replace Existing',
              'Skip Existing',
            );
            if (!choice) {
              return undefined;
            }
            replaceExisting = choice === 'Replace Existing';
          }
          const result = await withBulkProgress(`Downloading environments from ${workspaceLabel(workspace)}`, (options) =>
            downloadEnvironments(fabric, root, workspace.id, items, replaceExisting, { ...options, workspaceName: workspace.name }),
          );
          reportBulk(workspace, result);
          return result;
        } catch (err) {
          await reportError('Download All Environments', err);
          return undefined;
        }
      }),

      registerCommand(Commands.uploadEnvironment, 'Upload Environment', async (arg?: unknown) => {
        try {
          const root = requireProjectRoot('upload environments from');
          const files = await environmentToUpload(root, arg);
          if (!files) {
            return undefined;
          }
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          await saveEnvironmentFiles([files]);
          const plan = await withProgress('Checking the workspace…', () => planEnvironmentUploads(fabric, workspace.id, [files]));
          if (plan.skipped.length) {
            throw new ActionNeededError(plan.skipped[0].reason);
          }
          const [upload] = plan.uploads;
          if (!(await confirmUpload(upload, workspaceLabel(workspace)))) {
            return undefined;
          }
          const { result, id } = await withProgress(`Uploading "${files.name}"…`, () =>
            uploadEnvironment(fabric, workspace.id, upload, { workspaceName: workspace.name }),
          );
          getLogger().info(`Uploaded environment "${files.name}" to ${workspaceLabel(workspace)} (${result})`);
          offerToPublish(fabric, workspace, id ? [{ id, name: files.name }] : [], `${result === 'created' ? 'Created' : 'Uploaded'} environment "${files.name}" in ${workspaceLabel(workspace)}.`);
          return result;
        } catch (err) {
          await reportError('Upload Environment', err);
          return undefined;
        }
      }),

      registerCommand(Commands.uploadAllEnvironments, 'Upload All Environments', async () => {
        try {
          const root = requireProjectRoot('upload environments from');
          const local = await listLocalEnvironments(root);
          if (!local.length) {
            notify('info', 'No environments in src/Environments. Download one first.');
            return undefined;
          }
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          itemsCache.refreshInBackground('Upload All Environments');
          await saveEnvironmentFiles(local);
          const plan = await withProgress('Checking the workspace…', () => planEnvironmentUploads(fabric, workspace.id, local));
          if (!plan.uploads.length) {
            throw new ActionNeededError(`No environments can be uploaded: ${plan.skipped.map((s) => `"${s.name}": ${s.reason}`).join(' ')}`);
          }
          const state = await readSyncState(root, workspace.name);
          const changed = plan.uploads.filter((u) => changesInFabric(u) || itemChangedSinceSync(state, 'environment', u.files.name, u.hash));
          const overwrite = plan.uploads.filter((u) => u.existing).map((u) => u.files.name);
          const create = plan.uploads.filter((u) => !u.existing).map((u) => u.files.name);
          const all = `Upload All (${plan.uploads.length})`;
          const onlyChanged = `Upload Changed (${changed.length})`;
          const offerChanged = changed.length > 0 && changed.length < plan.uploads.length;
          const warnings = plan.uploads.filter((u) => u.warning).map((u) => `"${u.files.name}": ${u.warning}`);
          const choice = await ask('warning',
            `Upload ${plan.uploads.length} environments to ${workspaceLabel(workspace)}?`,
            {
              modal: true,
              detail: [
                overwrite.length ? `Overwrite ${overwrite.length}: ${nameList(overwrite)}.` : '',
                create.length ? `Create ${create.length}: ${nameList(create)}.` : '',
                plan.uploads.some((u) => u.moves)
                  ? `Move to the folder in their .yaml file ("/" is the workspace root): ${nameList(plan.uploads.filter((u) => u.moves).map((u) => u.files.name))}.`
                  : '',
                plan.uploads.some((u) => u.existing && !u.description && u.existing.description)
                  ? `Clear the description in Fabric, as their .yaml file sets none: ${nameList(plan.uploads.filter((u) => u.existing && !u.description && u.existing.description).map((u) => u.files.name))}.`
                  : '',
                plan.skipped.length ? `Skip ${plan.skipped.length} that can't be uploaded: ${nameList(plan.skipped.map((s) => s.name))}.` : '',
                offerChanged ? `Changed here since last downloaded from or uploaded to ${workspaceLabel(workspace)}: ${nameList(changed.map((u) => u.files.name))}.` : '',
                ...warnings,
                SAVED_NOT_PUBLISHED,
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
            all,
            ...(offerChanged ? [onlyChanged] : []),
          );
          if (!choice) {
            return undefined;
          }
          const uploads = choice === onlyChanged ? changed : plan.uploads;
          let ids = new Map<string, string>();
          const result = await withBulkProgress(`Uploading environments to ${workspaceLabel(workspace)}`, async (options) => {
            const uploaded = await uploadEnvironments(fabric, workspace.id, uploads, { ...options, workspaceName: workspace.name });
            ids = uploaded.ids;
            return uploaded;
          });
          plan.skipped.forEach(({ name, reason }) => result.skipped.push({ name, reason }));
          reportBulk(workspace, result, 'Uploaded', 'to');
          const uploaded = [...ids].map(([name, id]) => ({ name, id }));
          if (uploaded.length) {
            offerToPublish(fabric, workspace, uploaded, `Uploaded ${uploaded.length} environment${uploaded.length === 1 ? '' : 's'} to ${workspaceLabel(workspace)}.`);
          }
          return result;
        } catch (err) {
          await reportError('Upload All Environments', err);
          return undefined;
        }
      }),

      registerCommand(Commands.deleteAllEnvironments, 'Delete All Environments in Workspace', async () => {
        try {
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const items = await withProgress('Loading environments…', () => fabric.listEnvironments(workspace.id));
          if (!items.length) {
            notify('info', `No environments in "${workspaceLabel(workspace)}".`);
            return undefined;
          }
          items.sort((a, b) => a.displayName.localeCompare(b.displayName));
          const confirmed = await confirmDeleteAll(
            workspace,
            'environment',
            items.map((e) => e.displayName),
            'Delete All Environments in Workspace',
            "Their settings and libraries are deleted with them. Fabric won't delete one while a notebook uses it or it is the workspace's default environment: those are skipped, and the log says so.",
          );
          if (!confirmed) {
            return undefined;
          }
          const result = await withBulkProgress(`Deleting environments from ${workspaceLabel(workspace)}`, (options) =>
            deleteEnvironments(fabric, workspace.id, items, { ...options, root: projectRoot(), workspaceName: workspace.name }),
          );
          reportBulk(workspace, result, 'Deleted', 'from');
          return result;
        } catch (err) {
          await reportError('Delete All Environments in Workspace', err);
          return undefined;
        }
      }),

      registerCommand(Commands.publishEnvironment, 'Publish Environment', async () => {
        try {
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const items = await withProgress('Loading environments…', () => fabric.listEnvironments(workspace.id));
          const picked = await pickEnvironment(items, workspaceLabel(workspace), 'Publish');
          if (!picked) {
            return undefined;
          }
          const choice = await ask('warning',
            `Publish environment "${picked.displayName}" in ${workspaceLabel(workspace)}?`,
            {
              modal: true,
              detail:
                'Its saved changes take effect for every notebook that uses it, for everyone using the workspace. ' +
                'Publishing can take many minutes; you can stop watching it, and it goes on in Fabric.',
            },
            'Publish',
          );
          if (choice !== 'Publish') {
            return undefined;
          }
          return await publishAndReport(fabric, workspace, [{ id: picked.id, name: picked.displayName }]);
        } catch (err) {
          await reportError('Publish Environment', err);
          return undefined;
        }
      }),
    );
  },
};

const SAVED_NOT_PUBLISHED =
  'Uploading saves the changes in Fabric, as editing an environment there does: they take effect for notebooks once the environment is published (offered after uploading).';

/** The environment to upload: the one `arg` (an Explorer or editor URI) or the active editor is in, or one picked. */
async function environmentToUpload(root: vscode.Uri, arg: unknown): Promise<EnvironmentFiles | undefined> {
  const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
  const found = uri && environmentFilesFor(root, uri);
  if (found) {
    return found;
  }
  const local = await listLocalEnvironments(root);
  if (!local.length) {
    notify('info', 'No environments in src/Environments. Download one first.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    local.map((files) => ({ label: files.name, files })),
    { title: 'Upload an Environment from src/Environments' },
  );
  return picked?.files;
}

/** Saves open files with unsaved changes in these environments' folders, so what's uploaded is what's on screen. */
export async function saveEnvironmentFiles(environments: readonly EnvironmentFiles[]): Promise<void> {
  const folders = environments.map((e) => `${e.folder.toString()}/`);
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.isDirty && folders.some((f) => doc.uri.toString().startsWith(f)) && !(await doc.save())) {
      throw new ActionNeededError(`${vscode.workspace.asRelativePath(doc.uri)} couldn't be saved, so nothing was uploaded.`);
    }
  }
}

/** Whether uploading changes an existing environment's description or folder in Fabric (so it counts as changed). */
function changesInFabric({ existing, description, moves }: PlannedEnvironmentUpload): boolean {
  return !!existing && (description !== (existing.description ?? '') || !!moves);
}

async function confirmUpload(upload: PlannedEnvironmentUpload, workspaceName: string): Promise<boolean> {
  const { files, existing, folder, moves } = upload;
  const action = existing ? 'Overwrite' : 'Create';
  const folderNote = moves
    ? `It will be moved from ${folderLabel(moves.from)} to ${folderLabel(moves.to)}, as its ${files.name}.yaml says.`
    : !existing && folder
      ? `It will be created in ${folderLabel(folder)} (and any of its folders that don't exist yet), as its ${files.name}.yaml says.`
      : '';
  const choice = await ask('warning',
    existing ? `Overwrite environment "${files.name}" in ${workspaceName}?` : `Create environment "${files.name}" in ${workspaceName}?`,
    {
      modal: true,
      detail: [
        existing
          ? `Its settings and libraries in Fabric are replaced with ${vscode.workspace.asRelativePath(files.folder)}'s.`
          : `It's created from ${vscode.workspace.asRelativePath(files.folder)}.`,
        folderNote,
        describeDescriptionChange(files.name, existing ? (existing.description ?? '') : undefined, upload.description),
        upload.warning ? `Note: ${upload.warning}` : '',
        SAVED_NOT_PUBLISHED,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    action,
  );
  return choice === action;
}

/** After an upload: says so, and offers to publish what was uploaded. */
export function offerToPublish(fabric: FabricClient, workspace: ResolvedWorkspace, uploaded: readonly { id: string; name: string }[], message: string): void {
  if (!uploaded.length) {
    notify('info', `${message} Publish it in Fabric for notebooks to use the changes.`);
    return;
  }
  const publish = uploaded.length === 1 ? 'Publish' : `Publish ${uploaded.length}`;
  // Its command has finished by the time the button is clicked: the publish logs as a command of its own.
  notify('info', `${message} The changes are saved in Fabric, not yet published.`, [publish], () =>
    runAsCommand('Publish Environment', async () => {
      try {
        await publishAndReport(fabric, workspace, uploaded);
      } catch (err) {
        await reportError('Publish Environment', err);
      }
    }),
  );
}

/**
 * Publishes environments (at once) and watches them in a progress notification, which can be
 * cancelled to stop watching (the publishes go on in Fabric). Reports how each ended.
 */
async function publishAndReport(fabric: FabricClient, workspace: ResolvedWorkspace, environments: readonly { id: string; name: string }[]) {
  const log = getLogger();
  const outcomes = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Fabric: Publishing in ${workspaceLabel(workspace)}`, cancellable: true },
    (progress, token) =>
      Promise.all(
        environments.map(async ({ id, name }) => {
          try {
            return {
              name,
              outcome: await publishEnvironment(fabric, workspace.id, id, name, {
                isCancelled: () => token.isCancellationRequested,
                onState: (details) => {
                  log.debug(`Publishing environment "${name}": ${details.state ?? 'unknown'} ${JSON.stringify(details.components)}`);
                  progress.report({ message: `"${name}": ${details.state ?? '…'}` });
                },
              }),
            };
          } catch (err) {
            return { name, error: err };
          }
        }),
      ),
  );
  const lines: string[] = [];
  let problem = false;
  for (const result of outcomes) {
    const history = { action: 'publish', kind: 'environment', item: result.name, workspace: workspace.name } as const;
    if ('error' in result) {
      problem = true;
      const message = result.error instanceof Error ? result.error.message : String(result.error);
      log.warn(`Environment "${result.name}" wasn't published: ${message}`);
      recordHistory({ ...history, result: 'failed', error: message });
      lines.push(`"${result.name}" wasn't published: ${message}`);
      continue;
    }
    const { state, stoppedWatching } = result.outcome;
    recordHistory(
      stoppedWatching
        ? { ...history, result: 'publishing' }
        : state === 'Success'
          ? { ...history, result: 'published' }
          : { ...history, result: 'failed', error: `Fabric's publish state: ${state ?? 'unknown'}` },
    );
    log.info(`Publishing environment "${result.name}" in ${workspaceLabel(workspace)}: ${state ?? 'started'}${stoppedWatching ? ` (stopped watching: ${stoppedWatching})` : ''}`);
    if (stoppedWatching) {
      lines.push(`"${result.name}" is still publishing in Fabric${state ? ` (${state})` : ''}; check it there.`);
    } else if (state === 'Success') {
      lines.push(`"${result.name}" is published.`);
    } else {
      problem = true;
      lines.push(
        state === 'Failed'
          ? `Publishing "${result.name}" failed in Fabric. Fabric's API doesn't say why: open the environment in Fabric to see.`
          : `Publishing "${result.name}" ended as ${state ?? 'unknown'}.`,
      );
    }
  }
  if (problem) {
    notify('warning', lines.join(' '), ['Show Log'], () => log.show());
  } else {
    notify('info', lines.join(' '));
  }
  return outcomes;
}

async function pickEnvironment(items: EnvironmentInfo[], workspaceName: string, verb = 'Download'): Promise<EnvironmentInfo | undefined> {
  if (!items.length) {
    notify('info', `No environments in "${workspaceName}".`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    [...items]
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((item) => ({ label: item.displayName, description: item.description, item })),
    { title: `${verb} an Environment ${verb === 'Download' ? 'from' : 'in'} ${workspaceName}`, matchOnDescription: true },
  );
  return picked?.item;
}

async function confirmReplace(files: EnvironmentFiles): Promise<boolean> {
  const choice = await ask('warning',
    `Replace your local copy of "${files.name}"?`,
    {
      modal: true,
      detail:
        `${vscode.workspace.asRelativePath(files.folder)} will be replaced with the environment from Fabric: ` +
        'its files under Libraries/ and Setting/ that Fabric no longer has are deleted. Changes you made locally are lost.',
    },
    'Replace',
  );
  return choice === 'Replace';
}

/** Logs a bulk result environment by environment and shows a summary, with the log a click away if anything was left out. */
function reportBulk(workspace: ResolvedWorkspace, result: BulkResult, verb = 'Downloaded', preposition = 'from'): void {
  const log = getLogger();
  result.done.forEach((name) => log.info(`${verb} environment "${name}" ${preposition} ${workspaceLabel(workspace)}`));
  result.skipped.forEach(({ name, reason }) => log.warn(`Skipped environment "${name}": ${reason}`));
  result.failed.forEach(({ name, reason }) => log.error(`Environment "${name}" failed: ${reason}`));
  const parts = [
    `${verb} ${result.done.length} environment${result.done.length === 1 ? '' : 's'} ${preposition} ${workspaceLabel(workspace)}.`,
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
