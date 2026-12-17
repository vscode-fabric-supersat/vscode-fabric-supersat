/**
 * Commands and helpers shared by the parts-as-files kinds (environments, dataflows): "Download
 * <Kind>", "Download All <Kinds>", "Upload <Kind>" and "Upload All <Kinds>" (with Upload
 * Changed), their confirmations, the bulk summary, and tidying a `<Name>.yaml` that sets nothing
 * once saved. Every text comes from the kind's labels.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { FabricClient } from '../fabric/client';
import type { BulkResult } from '../items/bulk';
import type { ItemsCache } from '../items/itemsCache';
import { ITEM_KINDS, type ItemKindInfo } from '../items/kinds';
import { listLocalPartsItems, type PartsItemFiles, partsItemFiles, partsItemFilesFor } from '../items/parts/files';
import {
  downloadPartsItem,
  downloadPartsItems,
  type PartsItemInfo,
  type PartsKind,
  type PlannedPartsUpload,
  planPartsUploads,
  type UploadTransform,
  uploadPartsItem,
  uploadPartsItems,
} from '../items/parts/transfer';
import { folderLabel } from '../notebooks/folders';
import { ActionNeededError } from '../util/errorFix';
import { isInFolder } from '../util/uris';
import { itemChangedSinceSync, readSyncState } from '../workspace/state';
import { deleteIfEmptied, SOURCE_DIR } from '../notebooks/files';
import { type AutosaveOptions, isAutosaveWhileEditing, trackEditing } from '../util/autosave';
import { registerCommand } from '../util/commands';
import { finishDownload } from '../util/downloads';
import { reportError } from '../util/errors';
import { exists, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { pathBelow } from '../util/uris';
import { type ResolvedWorkspace, workspaceLabel, type WorkspaceService } from '../workspace/service';
import { describeDescriptionChange, nameList, withBulkProgress } from './notebooks';

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const infoOf = (kind: PartsKind): ItemKindInfo => ITEM_KINDS[kind.spec.kind];

/** The command IDs of a kind's `<verb><Kind>` and `<verb>All<Kinds>` commands. */
function commandIds(info: ItemKindInfo, verb: 'download' | 'upload'): { one: string; all: string } {
  const ids = Commands as Readonly<Record<string, string>>;
  const one = ids[`${verb}${capitalized(info.label)}`];
  const all = ids[`${verb}All${capitalized(info.plural)}`];
  if (!one || !all) {
    throw new Error(`No ${verb} commands for ${info.plural} in Commands.`);
  }
  return { one, all };
}

/** "a Dataflow", "an Environment". */
const aLabel = (info: ItemKindInfo) => `${/^[aeiou]/i.test(info.label) ? 'an' : 'a'} ${capitalized(info.label)}`;
/** "1 dataflow", "2 dataflows". */
const countOf = (info: ItemKindInfo, n: number) => `${n} ${n === 1 ? info.label : info.plural}`;

/** What a kind adds to its download commands. */
export interface PartsDownloadOptions {
  /** Run once a download has been chosen, before anything is written: dataflows create `src/fabric-supersat.yaml`. */
  beforeDownload?(): Promise<void>;
}

/** Registers "Download <Kind>" and "Download All <Kinds>" for a parts-as-files kind. */
export function registerPartsDownloads(
  kind: PartsKind,
  fabric: FabricClient,
  selected: WorkspaceService,
  itemsCache: ItemsCache,
  options: PartsDownloadOptions = {},
): vscode.Disposable[] {
  const info = infoOf(kind);
  const ids = commandIds(info, 'download');
  const title = `Download ${capitalized(info.label)}`;
  const titleAll = `Download All ${capitalized(info.plural)}`;
  return [
    registerCommand(ids.one, title, async () => {
      try {
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        const items = await withProgress(`Loading ${info.plural}…`, () => fabric.listItemsOfKind(workspace.id, info.kind));
        const picked = await pickPartsItem(info, items, workspaceLabel(workspace));
        if (!picked) {
          return undefined;
        }
        const root = requireProjectRoot(`download ${info.plural} into`);
        await options.beforeDownload?.();
        const files = await withProgress(`Downloading "${picked.displayName}"…`, () =>
          downloadPartsItem(kind, fabric, root, workspace.id, picked, (f) => confirmReplace(kind, f), { workspaceName: workspace.name, names: itemsCache }),
        );
        if (files) {
          const message = `Downloaded ${info.label} "${files.name}" from ${workspaceLabel(workspace)}.`;
          getLogger().info(message);
          await finishDownload(message, 'Show in Explorer', () => vscode.commands.executeCommand('revealInExplorer', files.folder));
        }
        return files;
      } catch (err) {
        await reportError(title, err);
        return undefined;
      }
    }),

    registerCommand(ids.all, titleAll, async () => {
      try {
        const root = requireProjectRoot(`download ${info.plural} into`);
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        itemsCache.refreshInBackground(titleAll);
        const items = await withProgress(`Loading ${info.plural}…`, () => fabric.listItemsOfKind(workspace.id, info.kind));
        if (!items.length) {
          notify('info', `No ${info.plural} in "${workspaceLabel(workspace)}".`);
          return undefined;
        }
        items.sort((a, b) => a.displayName.localeCompare(b.displayName));
        const hasCopy = await Promise.all(items.map((item) => exists(partsItemFiles(info.kind, root, item.displayName).folder)));
        const existing = items.filter((_, i) => hasCopy[i]).map((item) => item.displayName);
        let replaceExisting = false;
        if (existing.length) {
          const choice = await ask('warning',
            `Download ${countOf(info, items.length)} from ${workspaceLabel(workspace)}?`,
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
        await options.beforeDownload?.();
        const result = await withBulkProgress(`Downloading ${info.plural} from ${workspaceLabel(workspace)}`, (progress) =>
          downloadPartsItems(kind, fabric, root, workspace.id, items, replaceExisting, { ...progress, workspaceName: workspace.name, names: itemsCache }),
        );
        reportPartsBulk(info, workspace, result);
        return result;
      } catch (err) {
        await reportError(titleAll, err);
        return undefined;
      }
    }),
  ];
}

/** What a kind adds to its upload commands. */
export interface PartsUploadOptions {
  /** What an overwrite replaces, for its confirmation: "Its <replaces> in Fabric are replaced with …". */
  readonly replaces: string;
  /** A note for every upload confirmation, e.g. that the upload still has to be published. */
  readonly note?: string;
  /**
   * After an upload, with the items uploaded (those Fabric gave an ID for) and a message saying
   * so. Without it, Upload <Kind> shows the message; Upload All's summary is enough.
   */
  afterUpload?(workspace: ResolvedWorkspace, uploaded: readonly { id: string; name: string }[], message: string): void;
  /**
   * Prepares what uploads to `workspace` send (e.g. dataflows' references pointed at its items),
   * and what to say once they're done; `undefined` to send the files as they are.
   */
  prepareUpload?(workspace: ResolvedWorkspace, refreshed?: Promise<boolean>): Promise<PreparedUpload | undefined>;
  /**
   * Checks the names in the items' `<Name>.yaml` against their content before an upload to
   * `workspace`, offering to fix them (see `namesSync.ts`): whether to go on.
   */
  checkNames?(items: readonly PartsItemFiles[], workspace: ResolvedWorkspace): Promise<boolean>;
}

/** What an upload command sends, changed for its target workspace (see `PartsUploadOptions.prepareUpload`). */
export interface PreparedUpload {
  transform: UploadTransform;
  /** After the uploads, e.g. to warn about references left as they are. */
  finish(): void;
}

/** Registers "Upload <Kind>" and "Upload All <Kinds>" (with Upload Changed) for a parts-as-files kind. */
export function registerPartsUploads(
  kind: PartsKind,
  fabric: FabricClient,
  selected: WorkspaceService,
  itemsCache: ItemsCache,
  options: PartsUploadOptions,
): vscode.Disposable[] {
  const info = infoOf(kind);
  const ids = commandIds(info, 'upload');
  const title = `Upload ${capitalized(info.label)}`;
  const titleAll = `Upload All ${capitalized(info.plural)}`;
  const noneLocal = `No ${info.plural} in src/${info.sourceDir}. Download one first.`;
  return [
    registerCommand(ids.one, title, async (arg?: unknown) => {
      try {
        const root = requireProjectRoot(`upload ${info.plural} from`);
        const files = await itemToUpload(kind, root, arg, noneLocal);
        if (!files) {
          return undefined;
        }
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        await savePartsItemFiles([files]);
        if (options.checkNames && !(await options.checkNames([files], workspace))) {
          return undefined;
        }
        const prepared = await options.prepareUpload?.(workspace);
        const plan = await withProgress('Checking the workspace…', () => planPartsUploads(kind, fabric, workspace.id, [files], prepared?.transform));
        if (plan.skipped.length) {
          throw new ActionNeededError(plan.skipped[0].reason);
        }
        const [upload] = plan.uploads;
        if (!(await confirmUpload(info, upload, workspaceLabel(workspace), options))) {
          return undefined;
        }
        const { result, id } = await withProgress(`Uploading "${files.name}"…`, () =>
          uploadPartsItem(kind, fabric, workspace.id, upload, { workspaceName: workspace.name }),
        );
        getLogger().info(`Uploaded ${info.label} "${files.name}" to ${workspaceLabel(workspace)} (${result})`);
        prepared?.finish();
        const message = `${result === 'created' ? 'Created' : 'Uploaded'} ${info.label} "${files.name}" in ${workspaceLabel(workspace)}.`;
        if (options.afterUpload) {
          options.afterUpload(workspace, id ? [{ id, name: files.name }] : [], message);
        } else {
          notify('info', message);
        }
        return result;
      } catch (err) {
        await reportError(title, err);
        return undefined;
      }
    }),

    registerCommand(ids.all, titleAll, async () => {
      try {
        const root = requireProjectRoot(`upload ${info.plural} from`);
        const local = await listLocalPartsItems(info.kind, root);
        if (!local.length) {
          notify('info', noneLocal);
          return undefined;
        }
        const workspace = await selected.resolve();
        if (!workspace) {
          return undefined;
        }
        const refreshed = itemsCache.refreshInBackground(titleAll);
        await savePartsItemFiles(local);
        if (options.checkNames && !(await options.checkNames(local, workspace))) {
          return undefined;
        }
        const prepared = await options.prepareUpload?.(workspace, refreshed);
        const plan = await withProgress('Checking the workspace…', () => planPartsUploads(kind, fabric, workspace.id, local, prepared?.transform));
        if (!plan.uploads.length) {
          throw new ActionNeededError(`No ${info.plural} can be uploaded: ${plan.skipped.map((s) => `"${s.name}": ${s.reason}`).join(' ')}`);
        }
        const state = await readSyncState(root, workspace.name);
        const changed = plan.uploads.filter((u) => changesInFabric(u) || itemChangedSinceSync(state, info.kind, u.files.name, u.hash));
        const overwrite = plan.uploads.filter((u) => u.existing).map((u) => u.files.name);
        const create = plan.uploads.filter((u) => !u.existing).map((u) => u.files.name);
        const all = `Upload All (${plan.uploads.length})`;
        const onlyChanged = `Upload Changed (${changed.length})`;
        const offerChanged = changed.length > 0 && changed.length < plan.uploads.length;
        const warnings = plan.uploads.filter((u) => u.warning).map((u) => `"${u.files.name}": ${u.warning}`);
        const clears = plan.uploads.filter((u) => u.existing && !u.description && u.existing.description).map((u) => u.files.name);
        const choice = await ask('warning',
          `Upload ${countOf(info, plan.uploads.length)} to ${workspaceLabel(workspace)}?`,
          {
            modal: true,
            detail: [
              overwrite.length ? `Overwrite ${overwrite.length}: ${nameList(overwrite)}.` : '',
              create.length ? `Create ${create.length}: ${nameList(create)}.` : '',
              plan.uploads.some((u) => u.moves)
                ? `Move to the folder in their .yaml file ("/" is the workspace root): ${nameList(plan.uploads.filter((u) => u.moves).map((u) => u.files.name))}.`
                : '',
              clears.length ? `Clear the description in Fabric, as their .yaml file sets none: ${nameList(clears)}.` : '',
              plan.skipped.length ? `Skip ${plan.skipped.length} that can't be uploaded: ${nameList(plan.skipped.map((s) => s.name))}.` : '',
              offerChanged ? `Changed here since last downloaded from or uploaded to ${workspaceLabel(workspace)}: ${nameList(changed.map((u) => u.files.name))}.` : '',
              ...warnings,
              options.note ?? '',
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
        let uploadedIds = new Map<string, string>();
        const result = await withBulkProgress(`Uploading ${info.plural} to ${workspaceLabel(workspace)}`, async (bulk) => {
          const uploaded = await uploadPartsItems(kind, fabric, workspace.id, uploads, { ...bulk, workspaceName: workspace.name });
          uploadedIds = uploaded.ids;
          return uploaded;
        });
        plan.skipped.forEach(({ name, reason }) => result.skipped.push({ name, reason }));
        reportPartsBulk(info, workspace, result, 'Uploaded', 'to');
        prepared?.finish();
        const uploaded = [...uploadedIds].map(([name, id]) => ({ name, id }));
        if (uploaded.length && options.afterUpload) {
          options.afterUpload(workspace, uploaded, `Uploaded ${countOf(info, uploaded.length)} to ${workspaceLabel(workspace)}.`);
        }
        return result;
      } catch (err) {
        await reportError(titleAll, err);
        return undefined;
      }
    }),
  ];
}

/** The item to upload: the one `arg` (an Explorer or editor URI) or the active editor is in, or one picked. */
async function itemToUpload(kind: PartsKind, root: vscode.Uri, arg: unknown, noneLocal: string): Promise<PartsItemFiles | undefined> {
  const info = infoOf(kind);
  const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
  const found = uri && partsItemFilesFor(info.kind, root, uri);
  if (found) {
    return found;
  }
  const local = await listLocalPartsItems(info.kind, root);
  if (!local.length) {
    notify('info', noneLocal);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    local.map((files) => ({ label: files.name, files })),
    { title: `Upload ${aLabel(info)} from src/${info.sourceDir}` },
  );
  return picked?.files;
}

/** Saves open files with unsaved changes in these items' folders, so what's uploaded is what's on screen. */
export async function savePartsItemFiles(items: readonly PartsItemFiles[]): Promise<void> {
  const folders = items.map((e) => e.folder);
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.isDirty && folders.some((f) => isInFolder(f, doc.uri)) && !(await doc.save())) {
      throw new ActionNeededError(`${vscode.workspace.asRelativePath(doc.uri)} couldn't be saved, so nothing was uploaded.`);
    }
  }
}

/** Whether uploading changes an existing item's description or folder in Fabric (so it counts as changed). */
function changesInFabric({ existing, description, moves }: PlannedPartsUpload): boolean {
  return !!existing && (description !== (existing.description ?? '') || !!moves);
}

async function confirmUpload(info: ItemKindInfo, upload: PlannedPartsUpload, workspaceName: string, options: PartsUploadOptions): Promise<boolean> {
  const { files, existing, folder, moves } = upload;
  const action = existing ? 'Overwrite' : 'Create';
  const folderNote = moves
    ? `It will be moved from ${folderLabel(moves.from)} to ${folderLabel(moves.to)}, as its ${files.name}.yaml says.`
    : !existing && folder
      ? `It will be created in ${folderLabel(folder)} (and any of its folders that don't exist yet), as its ${files.name}.yaml says.`
      : '';
  const choice = await ask('warning',
    `${action} ${info.label} "${files.name}" in ${workspaceName}?`,
    {
      modal: true,
      detail: [
        existing
          ? `Its ${options.replaces} in Fabric are replaced with ${vscode.workspace.asRelativePath(files.folder)}'s.`
          : `It's created from ${vscode.workspace.asRelativePath(files.folder)}.`,
        folderNote,
        describeDescriptionChange(files.name, existing ? (existing.description ?? '') : undefined, upload.description),
        upload.warning ? `Note: ${upload.warning}` : '',
        options.note ?? '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    action,
  );
  return choice === action;
}

/** Picks one of a workspace's items of a kind, sorted by name; says so if there are none. */
export async function pickPartsItem(info: ItemKindInfo, items: readonly PartsItemInfo[], workspaceName: string, verb = 'Download'): Promise<PartsItemInfo | undefined> {
  if (!items.length) {
    notify('info', `No ${info.plural} in "${workspaceName}".`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    [...items]
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((item) => ({ label: item.displayName, description: item.description, item })),
    { title: `${verb} ${aLabel(info)} ${verb === 'Download' ? 'from' : 'in'} ${workspaceName}`, matchOnDescription: true },
  );
  return picked?.item;
}

async function confirmReplace(kind: PartsKind, files: PartsItemFiles): Promise<boolean> {
  const choice = await ask('warning',
    `Replace your local copy of "${files.name}"?`,
    {
      modal: true,
      detail:
        `${vscode.workspace.asRelativePath(files.folder)} will be replaced with the ${infoOf(kind).label} from Fabric: ` +
        `its ${kind.contentFilesLabel} that Fabric no longer has are deleted. Changes you made locally are lost.`,
    },
    'Replace',
  );
  return choice === 'Replace';
}

/** Logs a bulk result item by item and shows a summary, with the log a click away if anything was left out. */
export function reportPartsBulk(info: ItemKindInfo, workspace: ResolvedWorkspace, result: BulkResult, verb = 'Downloaded', preposition = 'from'): void {
  const log = getLogger();
  const Label = capitalized(info.label);
  result.done.forEach((name) => log.info(`${verb} ${info.label} "${name}" ${preposition} ${workspaceLabel(workspace)}`));
  result.skipped.forEach(({ name, reason }) => log.warn(`Skipped ${info.label} "${name}": ${reason}`));
  result.failed.forEach(({ name, reason }) => log.error(`${Label} "${name}" failed: ${reason}`));
  const parts = [
    `${verb} ${countOf(info, result.done.length)} ${preposition} ${workspaceLabel(workspace)}.`,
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

/**
 * After an item's `<Name>.yaml` (`src/<Folder>/<Name>/<Name>.yaml` in `root`) is saved in the
 * editor, deletes it if it sets nothing now, or asks if it has comments of the user's own
 * (`deleteIfEmptied`). After an autosave while it's being edited, only once the user is done
 * with it (`util/autosave.ts`).
 */
export function watchPropertiesFileSaves(kind: PartsKind, root: () => vscode.Uri | undefined, options: AutosaveOptions = {}): vscode.Disposable {
  const quietSave = options.quietSave ?? isAutosaveWhileEditing;
  /** Files whose save is quiet (set before the save, read after it). */
  const quiet = new Set<string>();
  const ownFile = (uri: vscode.Uri) => {
    const folder = root();
    if (!folder || uri.scheme !== folder.scheme || uri.authority !== folder.authority) {
      return undefined;
    }
    const [name, file, ...rest] = pathBelow(vscode.Uri.joinPath(folder, SOURCE_DIR, infoOf(kind).sourceDir), uri)?.split('/') ?? [];
    return name && !rest.length && file === `${name}.yaml` ? { folder, file } : undefined;
  };
  const check = (uri: vscode.Uri) => {
    const own = ownFile(uri);
    if (own) {
      deleteIfEmptied(own.folder, uri, kind.newPropertiesFile).catch((err: unknown) =>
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
