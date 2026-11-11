import type * as vscode from 'vscode';
import type { FabricClient, ItemDefinition, Notebook } from '../fabric/client';
import { toBase64 } from '../util/base64';
import { exists } from '../util/localState';
import { getLogger } from '../util/logger';
import {
  checkNotebookName,
  FABRIC_PY_PART,
  findNotebookContent,
  type NotebookFiles,
  notebookFiles,
  isNotebookContent,
  NotFabricNotebookError,
  readNotebookDescription,
  readNotebookFolder,
  readReferenceNames,
  readText,
  readTextIfExists,
  removeSourceOnlyFiles,
  reportDroppedCells,
  syncNotebookFiles,
  writeNotebookFiles,
  writeNotebookProperties,
  writeNotebookPy,
  writeReferenceNames,
  writeSourceOnlyNotebook,
} from './files';
import type { NameLookup } from './referenceNames';
import { contentParts, partText, requirePartText } from './definition';
import { ANY_CELL_MARKER, dropUnknownHeaderKeys, fabricToIpynb, isFabricPy, parseFabricPy } from './format';
import { summarizeNotebook } from './remote';
import { contentPartPath, isFabricNotebookSource, sourceOnlyExtension, sourceOnlyLanguage, unsupportedNotebook } from './support';
import { KeyedLock } from '../util/keyedLock';
import { recordHistory } from '../util/diagnostics';
import { findByName } from '../util/names';
import { toLf } from '../util/text';
import { type CachedNotebook, transferredEntry, updateCachedNotebook } from '../workspace/notebookCache';
import { recordSync } from '../workspace/state';
import type { ReferenceMapper } from './references';
import { ActionNeededError } from '../util/errorFix';
import { type BulkOptions, type BulkResult, runBulk } from '../items/bulk';
import { deleteItems } from '../items/delete';
import { sameFolderId, sameFolderPath, WorkspaceFolders } from './folders';

/** The notebook fields download and upload use. */
type NotebookInfo = Pick<Notebook, 'id' | 'displayName' | 'description' | 'folderId'>;

export interface DownloadOptions {
  /** The workspace's name: given, the download is recorded in the history and sync state. */
  workspaceName?: string;
  /** The workspace's folders, shared by a command's notebooks (one is made if not given). */
  folders?: WorkspaceFolders;
  /** Names the notebook's lakehouses and environment in its `<Name>.yaml` (the items cache; see `writeReferenceNames`). */
  names?: NameLookup;
}

export interface SendOptions {
  /** Points the notebook's lakehouses and environment at the workspace's own (see `applyReferences`). */
  references?: ReferenceMapper;
  /**
   * Also writes the changed IDs to the notebook's local files (the `.py` and its `.ipynb`)
   * before uploading. Off by default: only the uploaded copy has them.
   */
  writeReferences?: boolean;
  /** The workspace's name: given, the upload is recorded in the history and sync state. */
  workspaceName?: string;
  /** The workspace's folders, shared by a command's notebooks (one is made if not given). */
  folders?: WorkspaceFolders;
  /** With `writeReferences`, names the written lakehouses and environment in `<Name>.yaml` (see `DownloadOptions.names`). */
  names?: NameLookup;
}

/**
 * Downloads a notebook into its two local files: the `.py` exactly as Fabric's Git format
 * exports it, and the `.ipynb` generated from it (Fabric's cell outputs aren't downloaded;
 * a local `.ipynb`'s outputs are kept for cells whose code is unchanged), and
 * its description and folder into `<Name>.yaml` (see `writeNotebookProperties`), with the names
 * of its lakehouses and environment if `options.names` is given. A notebook
 * kept for source control only (Spark SQL, T-SQL, Scala, SparkR) gets just its Git-format file,
 * as Fabric exports it (`writeSourceOnlyNotebook`). If a local copy exists, `confirmReplace` decides whether to overwrite it.
 * Returns the files, or `undefined` if the user chose not to replace them.
 */
export async function downloadNotebook(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  notebook: NotebookInfo,
  confirmReplace: (files: NotebookFiles) => Promise<boolean>,
  options: DownloadOptions = {},
): Promise<NotebookFiles | undefined> {
  const { workspaceName } = options;
  try {
    const folders = options.folders ?? new WorkspaceFolders(client, workspaceId);
    const result = await downloadOne(client, root, workspaceId, notebook, confirmReplace, folders, options.names);
    if (result && workspaceName) {
      await recordSync(root, workspaceName, result.files.name, result.content, 'download', notebook.id);
      await updateCache(
        root,
        workspaceName,
        result.files.name,
        transferredEntry(result.files.name, notebook.id, result.part, result.fabricText, {
          description: notebook.description ?? '',
          ...(result.folder !== undefined ? { folder: result.folder } : {}),
        }),
      );
      recordHistory({ action: 'download', kind: 'notebook', item: result.files.name, workspace: workspaceName, result: 'downloaded' });
    }
    return result?.files;
  } catch (err) {
    if (workspaceName) {
      recordHistory({ action: 'download', kind: 'notebook', item: notebook.displayName, workspace: workspaceName, result: 'failed', error: message(err) });
    }
    throw err;
  }
}

async function downloadOne(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  notebook: NotebookInfo,
  confirmReplace: (files: NotebookFiles) => Promise<boolean>,
  folders: WorkspaceFolders,
  names: NameLookup | undefined,
): Promise<{ files: NotebookFiles; content: string; part: string; fabricText: string; folder?: string } | undefined> {
  checkNotebookName(notebook.displayName);
  const files = notebookFiles(root, notebook.displayName);
  if (((await findNotebookContent(files)) !== undefined || (await exists(files.ipynb))) && !(await confirmReplace(files))) {
    return undefined;
  }
  // One request: Fabric's Git format. Fabric's cell outputs (only in its .ipynb export)
  // aren't downloaded; the local .ipynb is generated from the .py.
  const gitSource = await client.getNotebookDefinition(workspaceId, notebook.id);
  getLogger().debug(`Notebook "${files.name}" definition files: ${gitSource.parts.map((p) => p.path).join(', ')} (Git format)`);
  const parts = contentParts(gitSource);
  for (const content of parts) {
    const unsupported = unsupportedNotebook(files.name, content.path, partText(content));
    if (unsupported) {
      throw new ActionNeededError(unsupported);
    }
  }
  // Kept for source control only (Spark SQL, T-SQL, Scala, SparkR): Fabric's file as it is, no .ipynb.
  const sourceOnly = parts.length === 1 ? sourceOnlyExtension(parts[0].path) : undefined;
  if (sourceOnly) {
    const text = toLf(partText(parts[0]));
    await writeSourceOnlyNotebook(files, sourceOnly, text);
    getLogger().info(`Notebook "${files.name}" is a ${sourceOnlyLanguage(parts[0].path, text)} notebook: kept for source control only, as ${files.name}.${sourceOnly}`);
    const folder = await folderPathOf(folders, files.name, notebook.folderId);
    await writeNotebookProperties(files, { description: notebook.description, folder });
    return { files, content: text, part: parts[0].path, fabricText: text, folder };
  }
  const fabricText = toLf(requirePartText(gitSource, '.py'));
  const py = knownHeaderKeysOnly(files.name, fabricText);
  // Outputs from local runs are kept for cells whose code is unchanged (as saving the .py does).
  const existing = await readTextIfExists(files.ipynb);
  const keep = existing !== undefined && isNotebookContent('ipynb', existing) ? existing : undefined;
  await writeNotebookFiles(files, py, fabricToIpynb(parseFabricPy(py), keep));
  // Left from when it was a notebook of another language.
  await removeSourceOnlyFiles(files);
  reportDroppedCells(files, keep);
  const folder = await folderPathOf(folders, files.name, notebook.folderId);
  await writeNotebookProperties(files, { description: notebook.description, folder });
  if (names) {
    await nameReferences(files, py, names, workspaceId);
  }
  return { files, content: py, part: FABRIC_PY_PART, fabricText, folder };
}

/**
 * A downloaded notebook's folder path (`''` for the workspace root), or `undefined` if Fabric's
 * folders couldn't be read: the download still counts, and `<Name>.yaml` keeps its `folder`.
 */
async function folderPathOf(folders: WorkspaceFolders, name: string, folderId: string | undefined): Promise<string | undefined> {
  try {
    return await folders.pathOf(folderId);
  } catch (err) {
    getLogger().warn(`Notebook "${name}": couldn't read its folder in Fabric, so ${name}.yaml's folder was left as it is`, err);
    return undefined;
  }
}

/** The `.py` without header keys this extension doesn't know (see `HEADER_META_KEYS`), logging any dropped. */
function knownHeaderKeysOnly(name: string, py: string): string {
  const result = dropUnknownHeaderKeys(py);
  if (result.dropped.length) {
    getLogger().info(`Notebook "${name}": left out unknown header keys: ${result.dropped.join(', ')}`);
  }
  return result.py;
}

/**
 * Writes the names of the lakehouses and environment in `py` (the notebook's `.py`, as just
 * written) to its `<Name>.yaml` (see `writeReferenceNames`). A failure, or an attachment that
 * can't be named, is only logged: the notebook's files are written either way.
 */
async function nameReferences(files: NotebookFiles, py: string, names: NameLookup, workspaceId: string): Promise<void> {
  try {
    const { unnamed } = await writeReferenceNames(files, py, names, workspaceId);
    if (unnamed.length) {
      getLogger().warn(
        `Notebook "${files.name}": ${files.name}.yaml doesn't name ${unnamed.join(', ')}: not in the items cache (no access, deleted, or created since it was listed)`,
      );
    }
  } catch (err) {
    getLogger().warn(`Notebook "${files.name}": couldn't write the names of its lakehouses and environment to ${files.name}.yaml`, err);
  }
}

/** Updates the workspace's notebook cache, if it has one (see `notebookCache.ts`); a failure is only logged. */
async function updateCache(root: vscode.Uri, workspaceName: string, name: string, entry: CachedNotebook | undefined): Promise<void> {
  try {
    await updateCachedNotebook(root, workspaceName, name, entry);
  } catch (err) {
    getLogger().warn(`Notebook "${name}": couldn't update the notebook cache for ${workspaceName}`, err);
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A notebook's content as uploaded: Fabric's Git-format file name and its text (LF line endings). */
export interface NotebookContent {
  /** Fabric's name for the file in the notebook's definition, e.g. `notebook-content.py`. */
  part: string;
  text: string;
  /** Its language if it's kept for source control only (Spark SQL, T-SQL, Scala, SparkR): uploaded as it is. */
  sourceOnly?: string;
}

/**
 * What to upload for a notebook: its source-only file (`.sql`, `.scala`, `.r`) as it is, or its
 * `.py` (see `readNotebookPy`). Throws if it has more than one of them, or the file isn't a
 * Fabric notebook or has no cells, so nothing broken reaches Fabric.
 */
export async function readNotebookContent(files: NotebookFiles): Promise<NotebookContent> {
  checkNotebookName(files.name);
  const found = await findNotebookContent(files);
  if (found?.others.length) {
    const names = [found.uri, ...found.others].map((u) => u.path.split('/').pop()).join(', ');
    throw new ActionNeededError(
      `Notebook "${files.name}" has more than one notebook file: ${names}. Keep only the one for the notebook's language, and delete the others.`,
    );
  }
  if (!found || found.extension === 'py') {
    return { part: FABRIC_PY_PART, text: await readNotebookPy(files) };
  }
  const file = found.uri.path.split('/').pop()!;
  // Fabric gets LF line endings (a local file may have CRLF, e.g. on Windows); nothing else is changed.
  const text = toLf(await readText(found.uri));
  if (!isFabricNotebookSource(text)) {
    throw new ActionNeededError(
      `${file} isn't a Fabric notebook (its first line isn't "Fabric notebook source" after a comment marker, such as "-- Fabric notebook source"). ` +
        'Only the notebook belongs at this path.',
    );
  }
  if (!text.split('\n').some((l) => ANY_CELL_MARKER.test(l))) {
    throw new ActionNeededError(`Notebook "${files.name}" has no cells to upload.`);
  }
  return { part: contentPartPath(found.extension), text, sourceOnly: sourceOnlyLanguage(file, text) };
}

/** Whether a notebook's file refers to lakehouses, an environment or warehouses by ID. */
export function hasItemReferences(content: Pick<NotebookContent, 'part' | 'text'>): boolean {
  const summary = summarizeNotebook(content.part, content.text);
  return !!summary.defaultLakehouse || summary.otherLakehouses.length > 0 || !!summary.environment || summary.warehouses.length > 0;
}

/**
 * The `.py` to upload for a notebook: the file itself, or (if only the `.ipynb` exists) one
 * generated from it. Throws if it isn't a Fabric notebook or has no cells, so nothing broken
 * reaches Fabric.
 */
export async function readNotebookPy(files: NotebookFiles): Promise<string> {
  checkNotebookName(files.name);
  let py = await readTextIfExists(files.py);
  if (py === undefined) {
    if (!(await exists(files.ipynb))) {
      throw new ActionNeededError(`Notebook "${files.name}" has no local files to upload.`);
    }
    await syncNotebookFiles(files, 'ipynb');
    py = (await readTextIfExists(files.py)) ?? '';
  }
  if (!isFabricPy(py)) {
    throw new NotFabricNotebookError(files.py, 'py');
  }
  // Fabric gets LF line endings (a local file may have CRLF, e.g. on Windows), and only known header keys.
  py = knownHeaderKeysOnly(files.name, toLf(py));
  const unsupported = unsupportedNotebook(files.name, FABRIC_PY_PART, py);
  if (unsupported) {
    throw new ActionNeededError(unsupported);
  }
  if (!parseFabricPy(py).cells.length) {
    throw new ActionNeededError(`Notebook "${files.name}" has no cells to upload.`);
  }
  return py;
}

/**
 * Sends a notebook's Git-format file (`part`, e.g. `notebook-content.py`, with `text`) to the
 * workspace: updates `existing`, or creates the notebook.
 * `description` (from `<Name>.yaml`, `''` for none) is set too, if different from Fabric's.
 * With `target`, the notebook is created in (or moved to, if it isn't there) that folder,
 * `folderId` `undefined` being the workspace root; without, a new notebook goes in the root and
 * an existing one stays where it is. Returns what happened, and the notebook's ID (if Fabric
 * reported it on creating it).
 */
export async function sendNotebook(
  client: FabricClient,
  workspaceId: string,
  name: string,
  content: Pick<NotebookContent, 'part' | 'text'>,
  existing: Pick<Notebook, 'id' | 'description' | 'folderId'> | undefined,
  description = '',
  target?: { folderId: string | undefined },
): Promise<{ result: 'created' | 'updated'; id?: string }> {
  const definition: ItemDefinition = {
    parts: [{ path: content.part, payload: toBase64(new TextEncoder().encode(content.text)), payloadType: 'InlineBase64' }],
  };
  if (existing) {
    await client.updateNotebookDefinition(workspaceId, existing.id, definition);
    if (description !== (existing.description ?? '')) {
      await client.updateNotebook(workspaceId, existing.id, { description });
      getLogger().info(`Notebook "${name}": ${description ? 'updated the description' : 'cleared the description'}`);
    }
    if (target && !sameFolderId(existing.folderId, target.folderId)) {
      await client.moveItem(workspaceId, existing.id, target.folderId);
      getLogger().info(`Notebook "${name}": moved to ${target.folderId ? `folder ${target.folderId}` : 'the workspace root'}`);
    }
    return { result: 'updated', id: existing.id };
  }
  const created = await client.createNotebook(workspaceId, name, definition, description || undefined, target?.folderId);
  return { result: 'created', id: typeof created?.id === 'string' ? created.id : undefined };
}

/**
 * Uploads of the same notebook to the same workspace run one at a time, from any command:
 * otherwise a second upload started while Fabric is still creating the notebook could try
 * to create it again, or two uploads could finish in the wrong order.
 */
const uploadLock = new KeyedLock();

/** The upload lock's key: the workspace, and the notebook's name ignoring case (as Fabric matches names). */
function uploadKey(workspaceId: string, name: string): string {
  return `${workspaceId}\n${name.toLowerCase()}`;
}

/** Where an upload puts a notebook: `<Name>.yaml`'s folder, and the folder it's in now (for one that exists). */
export interface Placement {
  /** The folder path from `<Name>.yaml` (`''` for the workspace root). */
  to: string;
  /** The existing notebook's folder path in Fabric; `undefined` for a new notebook. */
  from?: string;
}

/** Whether an upload changes an existing notebook's description (to the one in `<Name>.yaml`). */
export function changesDescription(upload: Pick<PlannedUpload, 'description' | 'existing'>): boolean {
  return upload.existing !== undefined && upload.description !== (upload.existing.description ?? '');
}

/** Whether an upload moves an existing notebook to another folder. */
export function movesNotebook(placement: Placement | undefined): placement is Placement & { from: string } {
  return placement?.from !== undefined && !sameFolderPath(placement.from, placement.to);
}

/**
 * What an upload's `confirm` answers: `false` cancels, `true` uploads, and
 * `'writeReferences'` uploads and writes the changed IDs to the local files too.
 */
export type UploadConfirmation = boolean | 'writeReferences';

/**
 * Uploads a notebook's `.py` (or source-only file) to the workspace, replacing the notebook with the same name or
 * creating one. `confirm` is told which (an existing notebook, or `undefined` for a new
 * one), where it goes (the folder `<Name>.yaml` names, or the workspace root), the lakehouse and environment
 * IDs the upload will change (empty if none, or without `options.references`), and what is
 * uploaded, and can cancel. Returns what happened, or `undefined` if cancelled.
 *
 * Waits for an upload of the same notebook under way, then reads the files as they are by
 * then. Further calls made while one is waiting share it (and its result) instead of queuing.
 */
export async function uploadNotebook(
  client: FabricClient,
  files: NotebookFiles,
  workspaceId: string,
  confirm: (
    existing: Notebook | undefined,
    placement: Placement | undefined,
    idChanges: readonly string[],
    content: NotebookContent,
  ) => Promise<UploadConfirmation>,
  options: SendOptions = {},
): Promise<'created' | 'updated' | undefined> {
  return uploadLock.run(
    uploadKey(workspaceId, files.name),
    async () => {
      const content = await readNotebookContent(files);
      const description = await readNotebookDescription(files);
      const folder = await readNotebookFolder(files);
      const existing = findByName(await client.listNotebooks(workspaceId), files.name);
      const folders = options.folders ?? new WorkspaceFolders(client, workspaceId);
      const placement: Placement = { to: folder, from: existing ? await folders.pathOf(existing.folderId) : undefined };
      const idChanges = await previewIdChanges(files, content, options.references);
      const answer = await confirm(existing, placement, idChanges, content);
      if (!answer) {
        return undefined;
      }
      const writeReferences = answer === 'writeReferences' || !!options.writeReferences;
      return uploadPrepared(client, workspaceId, { files, content, description, folder, existing, idChanges }, { ...options, folders, writeReferences });
    },
    { share: true },
  );
}

/**
 * The lakehouse and environment IDs uploading `content` would change (with the names in the
 * notebook's `<Name>.yaml`): none for a notebook kept for source control only (uploaded as it is).
 */
export async function previewIdChanges(files: NotebookFiles, content: NotebookContent, references: ReferenceMapper | undefined): Promise<string[]> {
  return references && !content.sourceOnly ? (await references.preview(content.text, await readReferenceNames(files))).replaced : [];
}

/**
 * Uploads a planned notebook (see `planUploads`), after any upload of it under way. If it had
 * to wait, the notebook may have been created meanwhile, so whether it exists is checked again.
 */
async function uploadPlanned(
  client: FabricClient,
  workspaceId: string,
  upload: PlannedUpload,
  options: SendOptions,
): Promise<'created' | 'updated'> {
  return uploadLock.run(uploadKey(workspaceId, upload.files.name), async (waited) => {
    const existing = waited ? findByName(await client.listNotebooks(workspaceId), upload.files.name) : upload.existing;
    return uploadPrepared(client, workspaceId, { ...upload, existing }, options);
  });
}

/**
 * Uploads a notebook whose content has been read: points its references at the workspace
 * (writing them to the local files only if `writeReferences`; not for a notebook kept for
 * source control only, which is sent as it is), sends it, and records it in the history and sync state.
 */
async function uploadPrepared(
  client: FabricClient,
  workspaceId: string,
  { files, content, description, folder, existing }: PlannedUpload,
  { references, writeReferences, workspaceName, folders, names }: SendOptions,
): Promise<'created' | 'updated'> {
  let replaced: string[] = [];
  const workspaceFolders = folders ?? new WorkspaceFolders(client, workspaceId);
  try {
    // The folder first: one that can't be created stops the upload before anything changes.
    const target = { folderId: await workspaceFolders.ensure(folder) };
    let ready: { py: string; replaced: string[]; written: boolean };
    if (content.sourceOnly) {
      if (references && hasItemReferences(content)) {
        getLogger().warn(
          `Notebook "${files.name}": uploaded as it is, with its lakehouse, environment and warehouse IDs unchanged (${content.sourceOnly} notebooks are kept for source control only)`,
        );
      }
      ready = { py: content.text, replaced: [], written: false };
    } else {
      ready = await applyReferences(files, content.text, references, writeReferences, names);
    }
    replaced = ready.replaced;
    const { result, id } = await sendNotebook(client, workspaceId, files.name, { part: content.part, text: ready.py }, existing, description, target);
    if (workspaceName) {
      // The sync state is of the local file (for Upload Changed), which keeps its own IDs unless they were written.
      await recordSync(files.root, workspaceName, files.name, ready.written ? ready.py : content.text, 'upload', id);
      // Its properties in Fabric now: <Name>.yaml's.
      await updateCache(
        files.root,
        workspaceName,
        files.name,
        transferredEntry(files.name, id, content.part, ready.py, { description, folder }),
      );
      recordHistory({
        action: 'upload',
        kind: 'notebook',
        item: files.name,
        workspace: workspaceName,
        result,
        ...(replaced.length ? { replaced } : {}),
      });
    }
    return result;
  } catch (err) {
    if (workspaceName) {
      recordHistory({ action: 'upload', kind: 'notebook', item: files.name, workspace: workspaceName, result: 'failed', error: message(err) });
    }
    throw err;
  }
}

/**
 * Points the notebook's lakehouses and environment at the target workspace (see
 * `notebooks/references.ts`). With `write`, the changed IDs are written into its local files
 * too, so what is uploaded is what's on disk, and (with `names`) their names to `<Name>.yaml`;
 * source control shows the change, to commit or revert. Returns the `.py` to upload, the IDs changed, and whether the local files were written.
 */
export async function applyReferences(
  files: NotebookFiles,
  py: string,
  references: ReferenceMapper | undefined,
  write = false,
  names?: NameLookup,
): Promise<{ py: string; replaced: string[]; written: boolean }> {
  if (!references) {
    return { py, replaced: [], written: false };
  }
  const result = await references.retarget(py, await readReferenceNames(files));
  for (const line of result.replaced) {
    getLogger().info(`Notebook "${files.name}": replaced ${line}`);
  }
  for (const line of result.kept) {
    getLogger().warn(`Notebook "${files.name}": ${line}`);
  }
  if (result.py === py) {
    return { py, replaced: result.replaced, written: false };
  }
  if (!write) {
    getLogger().info(`Notebook "${files.name}": uploading with the changed IDs; its local files keep their own`);
    return { py: result.py, replaced: result.replaced, written: false };
  }
  await writeNotebookPy(files, result.py);
  getLogger().info(`Notebook "${files.name}": wrote the changed IDs to its local files`);
  if (names) {
    await nameReferences(files, result.py, names, references.targetWorkspaceId);
  }
  return { py: result.py, replaced: result.replaced, written: true };
}

export type { BulkOptions, BulkResult, Outcome } from '../items/bulk';

export type UploadOptions = BulkOptions & SendOptions;

/**
 * Downloads notebooks, `options.concurrency` at a time. Local copies are replaced only if `replaceExisting`.
 * One failure (e.g. a notebook that isn't supported, or a name that can't be a folder) doesn't stop the rest.
 */
export async function downloadNotebooks(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  notebooks: readonly NotebookInfo[],
  replaceExisting: boolean,
  options: BulkOptions & DownloadOptions = {},
): Promise<BulkResult> {
  const shared = { ...options, folders: options.folders ?? new WorkspaceFolders(client, workspaceId) };
  return runBulk(notebooks, (n) => n.displayName, options, async (notebook) => {
    const files = await downloadNotebook(client, root, workspaceId, notebook, async () => replaceExisting, shared);
    return files ? { kind: 'done' } : { kind: 'skipped', reason: 'local copy kept' };
  });
}

/**
 * Deletes notebooks from the workspace, `options.concurrency` at a time; one failure doesn't
 * stop the rest. Local files aren't touched. With `root` and `workspaceName`, each deletion
 * is recorded in the history, and the notebook is forgotten in the workspace's sync state,
 * so "Upload Changed" uploads it again.
 */
export function deleteNotebooks(
  client: FabricClient,
  workspaceId: string,
  notebooks: readonly Pick<Notebook, 'id' | 'displayName'>[],
  options: BulkOptions & { root?: vscode.Uri; workspaceName?: string } = {},
): Promise<BulkResult> {
  const { root, workspaceName } = options;
  return deleteItems(client, workspaceId, 'notebook', notebooks, {
    ...options,
    afterDelete: async (name) => {
      if (root && workspaceName) {
        await updateCache(root, workspaceName, name, undefined);
      }
    },
  });
}

/** One notebook ready to upload: its content (`.py` or source-only file), its properties, and the notebook it replaces (if any). */
export interface PlannedUpload {
  files: NotebookFiles;
  content: NotebookContent;
  /** From `<Name>.yaml` (`''` for none). */
  description: string;
  /** From `<Name>.yaml`: a folder path, `''` for the workspace root. */
  folder: string;
  existing: Notebook | undefined;
  /** Where it goes (see `Placement`); `planUploads` always gives it. */
  placement?: Placement;
  /** The lakehouse and environment IDs its upload will change (see `planUploads`'s `references`); empty if none. */
  idChanges?: readonly string[];
}

/**
 * Works out what "Upload All" will do: each local notebook's content and whether it replaces
 * a notebook in the workspace or creates one, and in which folder. Notebooks that can't be
 * uploaded are skipped with the reason. The workspace's folders are listed only if a notebook
 * that exists is in a folder in Fabric. With `references`, each upload's
 * `idChanges` says which lakehouse and environment IDs it will change.
 */
export async function planUploads(
  client: FabricClient,
  workspaceId: string,
  local: readonly NotebookFiles[],
  references?: ReferenceMapper,
): Promise<{ uploads: PlannedUpload[]; skipped: { name: string; reason: string }[] }> {
  // The local files are read while Fabric lists the notebooks.
  const [remote, read] = await Promise.all([
    client.listNotebooks(workspaceId),
    Promise.all(
      local.map(async (files): Promise<Omit<PlannedUpload, 'existing'> | { files: NotebookFiles; reason: string }> => {
        try {
          const [content, description, folder] = await Promise.all([
            readNotebookContent(files),
            readNotebookDescription(files),
            readNotebookFolder(files),
          ]);
          return { files, content, description, folder };
        } catch (err) {
          return { files, reason: err instanceof Error ? err.message : String(err) };
        }
      }),
    ),
  ]);
  const uploads: PlannedUpload[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const folders = new WorkspaceFolders(client, workspaceId);
  for (const r of read) {
    if ('reason' in r) {
      skipped.push({ name: r.files.name, reason: r.reason });
      continue;
    }
    const existing = findByName(remote, r.files.name);
    let idChanges: string[];
    try {
      idChanges = await previewIdChanges(r.files, r.content, references);
    } catch (err) {
      skipped.push({ name: r.files.name, reason: message(err) });
      continue;
    }
    try {
      const from = existing ? await folders.pathOf(existing.folderId) : undefined;
      uploads.push({ ...r, existing, placement: { to: r.folder, from }, idChanges });
    } catch (err) {
      skipped.push({ name: r.files.name, reason: `couldn't read its folder in Fabric: ${message(err)}` });
    }
  }
  return { uploads, skipped };
}

/** Uploads planned notebooks, `options.concurrency` at a time; one failure doesn't stop the rest. */
export async function runUploads(
  client: FabricClient,
  workspaceId: string,
  uploads: readonly PlannedUpload[],
  options: UploadOptions = {},
): Promise<BulkResult> {
  // Listed again (if needed), rather than taken from the plan: folders may have changed while the user decided.
  const shared = { ...options, folders: options.folders ?? new WorkspaceFolders(client, workspaceId) };
  return runBulk(uploads, (u) => u.files.name, options, async (upload) => {
    await uploadPlanned(client, workspaceId, upload, shared);
    return { kind: 'done' };
  });
}
