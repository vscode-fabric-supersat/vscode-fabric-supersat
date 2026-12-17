/**
 * Downloading parts-as-files items (environments, dataflows) by name from the Fabric API into
 * `src/<Folder>/<Name>/` (each part of the definition byte for byte, and the description and
 * folder in `<Name>.yaml`), and uploading them back. What differs between kinds is the kind's
 * `PartsKind`.
 */
import type * as vscode from 'vscode';
import type { FabricClient, Item, ItemDefinition } from '../../fabric/client';
import { sameFolderId, sameFolderPath, WorkspaceFolders } from '../../notebooks/folders';
import { readItemProperties, writePropertiesFile } from '../../notebooks/files';
import { type BulkOptions, type BulkResult, runBulk } from '../bulk';
import { ITEM_KINDS } from '../kinds';
import type { PartsCache } from './cache';
import { recordItemSync } from '../../workspace/state';
import { exists } from '../../util/localState';
import { recordHistory } from '../../util/diagnostics';
import { ActionNeededError, isWarning } from '../../util/errorFix';
import { findByName } from '../../util/names';
import { getLogger } from '../../util/logger';
import { contentFiles, definitionFromFiles, differentParts, filesFromDefinition, hashParts, type ItemFile, type PartsSpec, undocumentedParts, uploadDefinition } from './definition';
import { deleteItems } from '../delete';
import { checkPartsItemName, type PartsItemFiles, partsItemFiles, readItemFiles, writeItemFiles } from './files';
import type { NameLookup } from '../../notebooks/referenceNames';

/** What a parts-as-files kind needs beyond its `PartsSpec` to be downloaded and uploaded. */
export interface PartsKind {
  readonly spec: PartsSpec;
  /** Contents of a new `<Name>.yaml`. */
  readonly newPropertiesFile: string;
  /** Its content files, for the replace confirmation: "its <contentFiles> that Fabric no longer has are deleted". */
  readonly contentFilesLabel: string;
  /**
   * Why Fabric gives no definition for an item (to skip it, saying why), or `undefined` if
   * `err` is any other failure.
   */
  noDefinitionReason?(err: unknown): string | undefined;
  /**
   * Why an item's content files (see `contentFiles`) can't be uploaded (to finish `<Kind> "<Name>"
   * has nothing to upload: …` or `can't be uploaded: …`), or `undefined` if they can.
   */
  uploadProblem(name: string, files: readonly ItemFile[]): string | undefined;
  /**
   * Checks of the kind's own before an upload, prepared once per plan (e.g. listing the
   * workspace's Spark pools): a warning for the confirmation, or `undefined`.
   */
  uploadChecks?(client: FabricClient, workspaceId: string): Promise<(files: readonly ItemFile[]) => string | undefined>;
  /** The kind's compare cache: downloads and uploads update it (see `src/items/compareCache.ts`). */
  readonly cache: PartsCache;
  /**
   * Writes the names of the items a downloaded item refers to by ID in its `<Name>.yaml`, from
   * the items cache (`lookup`; `workspaceId`: the item's own workspace). Kinds without names
   * leave it out.
   */
  writeNames?(files: PartsItemFiles, lookup: NameLookup, workspaceId: string): Promise<void>;
}

/**
 * Changes an item's content files for an upload to one workspace: e.g. points a dataflow's
 * lakehouses and warehouses at that workspace's items. Only what is sent changes, not the files.
 */
export type UploadTransform = (name: string, files: readonly ItemFile[]) => Promise<ItemFile[]>;

/** An item as listed in a workspace. */
export type PartsItemInfo = Pick<Item, 'id' | 'displayName' | 'description' | 'folderId'>;

export interface PartsDownloadOptions {
  /** The workspace's folders, shared by a bulk download so they're listed once. */
  folders?: WorkspaceFolders;
  /** The workspace's name: given, the download is recorded in its sync state and the history. */
  workspaceName?: string;
  /** Names what the item refers to in its `<Name>.yaml` (the items cache; see `PartsKind.writeNames`). */
  names?: NameLookup;
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Downloads an item: each part of its definition into `src/<Folder>/<Name>/` byte for byte,
 * and its description and folder into `<Name>.yaml`. Then reads the files back and checks they
 * give exactly Fabric's definition (throws if not, so a format problem shows at once, not at a
 * later upload). If a local copy exists, `confirmReplace` decides whether to overwrite it.
 * Returns the files, or `undefined` if the user chose not to replace them. An item Fabric
 * gives no definition for (`PartsKind.noDefinitionReason`) throws an `ActionNeededError`, so
 * a bulk download skips it.
 */
export async function downloadPartsItem(
  kind: PartsKind,
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  item: PartsItemInfo,
  confirmReplace: (files: PartsItemFiles) => Promise<boolean>,
  options: PartsDownloadOptions = {},
): Promise<PartsItemFiles | undefined> {
  const { workspaceName } = options;
  try {
    const files = await downloadOne(kind, client, root, workspaceId, item, confirmReplace, options);
    if (files && workspaceName) {
      recordHistory({ action: 'download', kind: kind.spec.kind, item: files.name, workspace: workspaceName, result: 'downloaded' });
    }
    return files;
  } catch (err) {
    if (workspaceName) {
      recordHistory({
        action: 'download',
        kind: kind.spec.kind,
        item: item.displayName,
        workspace: workspaceName,
        result: 'failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
}

async function downloadOne(
  kind: PartsKind,
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  item: PartsItemInfo,
  confirmReplace: (files: PartsItemFiles) => Promise<boolean>,
  options: PartsDownloadOptions,
): Promise<PartsItemFiles | undefined> {
  const { spec } = kind;
  const Label = capitalized(ITEM_KINDS[spec.kind].label);
  checkPartsItemName(spec.kind, item.displayName);
  const files = partsItemFiles(spec.kind, root, item.displayName);
  if ((await exists(files.folder)) && !(await confirmReplace(files))) {
    return undefined;
  }
  let definition;
  try {
    definition = await client.getItemDefinition(workspaceId, spec.kind, item.id);
  } catch (err) {
    const reason = kind.noDefinitionReason?.(err);
    if (reason) {
      throw new ActionNeededError(`${Label} "${item.displayName}" can't be downloaded: ${reason}`);
    }
    throw err;
  }
  const log = getLogger();
  log.debug(`${Label} "${files.name}" definition files: ${definition.parts.map((p) => p.path).join(', ') || 'none'}`);
  const undocumented = undocumentedParts(spec, definition);
  if (undocumented.length) {
    log.warn(`${Label} "${files.name}": kept parts Microsoft doesn't document: ${undocumented.join(', ')}`);
  }
  const deleted = await writeItemFiles(spec, files, filesFromDefinition(spec, files.name, definition));
  if (deleted.length) {
    log.info(`${Label} "${files.name}": deleted local files no longer in Fabric: ${deleted.join(', ')}`);
  }
  // Files that aren't content and that Fabric didn't send (e.g. your notes) aren't part of the definition: named, not checked.
  const paths = new Set(definition.parts.map((p) => p.path));
  const all = await readItemFiles(files);
  const local = all.filter((f) => paths.has(f.path) || spec.isContent(f.path));
  const others = all.filter((f) => !local.includes(f));
  if (others.length) {
    log.info(`${Label} "${files.name}": not part of its definition in Fabric: ${others.map((f) => f.path).join(', ')}`);
  }
  const different = differentParts(definition, definitionFromFiles(local));
  if (different.length) {
    throw new Error(`${Label} "${files.name}": the downloaded files don't give back Fabric's definition exactly (${different.join(', ')}).`);
  }
  if (options.workspaceName) {
    await recordItemSync(root, options.workspaceName, spec.kind, files.name, await hashParts(spec, local), 'download', item.id);
  }
  const folders = options.folders ?? new WorkspaceFolders(client, workspaceId);
  let folder: string | undefined;
  try {
    folder = await folders.pathOf(item.folderId);
  } catch (err) {
    log.warn(`${Label} "${files.name}": couldn't read its folder in Fabric, so ${files.name}.yaml's folder was left as it is`, err);
  }
  await writePropertiesFile(root, files.properties, { description: item.description, folder }, kind.newPropertiesFile);
  if (options.names && kind.writeNames) {
    // Only logged: the item's files are written either way.
    await kind.writeNames(files, options.names, workspaceId).catch((err: unknown) => log.warn(`${Label} "${files.name}": couldn't write the names of what it refers to in ${files.name}.yaml`, err));
  }
  if (options.workspaceName) {
    const properties = { description: item.description ?? '', ...(folder !== undefined ? { folder } : {}) };
    await kind.cache.tryUpdate(root, options.workspaceName, item.displayName, kind.cache.transferredEntry(item.displayName, item.id, local, properties));
  }
  return files;
}

/**
 * Downloads items of a kind, `options.concurrency` at a time. Local copies are replaced only
 * if `replaceExisting`. One failure doesn't stop the rest.
 */
export function downloadPartsItems(
  kind: PartsKind,
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  items: readonly PartsItemInfo[],
  replaceExisting: boolean,
  options: BulkOptions & PartsDownloadOptions = {},
): Promise<BulkResult> {
  const shared = { folders: options.folders ?? new WorkspaceFolders(client, workspaceId), workspaceName: options.workspaceName, names: options.names };
  return runBulk(items, (e) => e.displayName, options, async (item) => {
    const files = await downloadPartsItem(kind, client, root, workspaceId, item, async () => replaceExisting, shared);
    return files ? { kind: 'done' } : { kind: 'skipped', reason: 'local copy kept' };
  });
}

/** One item ready to upload: what it sends, and the item it replaces (if any). */
export interface PlannedPartsUpload {
  files: PartsItemFiles;
  definition: ItemDefinition;
  /** Its content hash, recorded in the sync state once uploaded (see `hashParts`). */
  hash: string;
  /** From `<Name>.yaml` (`''` for none). */
  description: string;
  /** From `<Name>.yaml`: a folder path, `''` for the workspace root. */
  folder: string;
  /** The item of the same name in the workspace, if there is one. */
  existing?: PartsItemInfo;
  /** For an existing item `<Name>.yaml` puts in another folder: where it is, and where it goes (`''` for the root). */
  moves?: { from: string; to: string };
  /** A warning for the confirmation, from the kind's own checks (`PartsKind.uploadChecks`). */
  warning?: string;
}

/** Planning an upload: the items it would overwrite or create, and those it can't upload, with why. */
export interface PartsUploadPlan {
  uploads: PlannedPartsUpload[];
  skipped: { name: string; reason: string }[];
}

/**
 * Reads each item to upload and finds the one it replaces in the workspace (by name), without
 * changing anything. An item that can't be uploaded (see `PartsKind.uploadProblem`, an invalid
 * `<Name>.yaml`, or a name that can't be a folder) is skipped with the reason; anything
 * unexpected throws.
 */
export async function planPartsUploads(
  kind: PartsKind,
  client: FabricClient,
  workspaceId: string,
  items: readonly PartsItemFiles[],
  transform?: UploadTransform,
): Promise<PartsUploadPlan> {
  const inFabric = await client.listItemsOfKind(workspaceId, kind.spec.kind);
  const check = await kind.uploadChecks?.(client, workspaceId);
  const plan: PartsUploadPlan = { uploads: [], skipped: [] };
  const folders = new WorkspaceFolders(client, workspaceId);
  for (const files of items) {
    try {
      plan.uploads.push(await planOne(kind, files, inFabric, check, folders, transform));
    } catch (err) {
      if (!isWarning(err)) {
        throw err;
      }
      plan.skipped.push({ name: files.name, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return plan;
}

async function planOne(
  kind: PartsKind,
  files: PartsItemFiles,
  inFabric: readonly Item[],
  check: ((files: readonly ItemFile[]) => string | undefined) | undefined,
  folders: WorkspaceFolders,
  transform: UploadTransform | undefined,
): Promise<PlannedPartsUpload> {
  const { spec } = kind;
  checkPartsItemName(spec.kind, files.name);
  const local = contentFiles(spec, await readItemFiles(files));
  const problem = kind.uploadProblem(files.name, local);
  if (problem) {
    throw new ActionNeededError(`${capitalized(ITEM_KINDS[spec.kind].label)} "${files.name}" ${problem}`);
  }
  const { description, folder } = await readItemProperties(files);
  const warning = check?.(local);
  const existing = findByName(inFabric, files.name);
  // Where an existing item is now, to say whether it moves (unknown if Fabric's folders can't be read: upload then moves it if needed).
  const from = existing ? await folders.pathOf(existing.folderId).catch(() => undefined) : undefined;
  const moves = from !== undefined && !sameFolderPath(from, folder) ? { from, to: folder } : undefined;
  // The sync state records the local files' hash: what is sent may differ by the transform.
  const sent = transform ? await transform(files.name, local) : local;
  return {
    files,
    definition: uploadDefinition(spec, sent),
    hash: await hashParts(spec, local),
    description,
    folder,
    ...(existing ? { existing } : {}),
    ...(moves ? { moves } : {}),
    ...(warning ? { warning } : {}),
  };
}

/** What uploading one item did, and its ID (if Fabric gave it). */
export interface PartsUploadResult {
  result: 'created' | 'updated';
  id: string | undefined;
}

/**
 * Uploads a planned item: replaces the existing one's definition (or creates it, in the folder
 * `<Name>.yaml` names), sets its description and moves it as `<Name>.yaml` says, and records
 * it in the sync state and history.
 */
export async function uploadPartsItem(
  kind: PartsKind,
  client: FabricClient,
  workspaceId: string,
  upload: PlannedPartsUpload,
  options: PartsDownloadOptions = {},
): Promise<PartsUploadResult> {
  const { spec } = kind;
  const { files, definition, description, folder, existing } = upload;
  const { workspaceName } = options;
  const folders = options.folders ?? new WorkspaceFolders(client, workspaceId);
  try {
    // The folder first: one that can't be created stops the upload before anything changes.
    const folderId = await folders.ensure(folder);
    let result: PartsUploadResult;
    if (existing) {
      await client.updateItemDefinition(workspaceId, spec.kind, existing.id, definition);
      if (description !== (existing.description ?? '')) {
        await client.updateItem(workspaceId, spec.kind, existing.id, { description });
      }
      if (!sameFolderId(existing.folderId, folderId)) {
        await client.moveItem(workspaceId, existing.id, folderId);
      }
      result = { result: 'updated', id: existing.id };
    } else {
      const created = await client.createItem(workspaceId, spec.kind, files.name, definition, description || undefined, folderId);
      result = { result: 'created', id: created?.id };
    }
    if (workspaceName) {
      await recordItemSync(files.root, workspaceName, spec.kind, files.name, upload.hash, 'upload', result.id);
      recordHistory({ action: 'upload', kind: spec.kind, item: files.name, workspace: workspaceName, result: result.result });
      // Fabric now has what was sent: the definition, and <Name>.yaml's description and folder.
      const name = existing?.displayName ?? files.name;
      const sent = filesFromDefinition(spec, files.name, definition);
      await kind.cache.tryUpdate(files.root, workspaceName, name, kind.cache.transferredEntry(name, result.id, sent, { description, folder }));
    }
    return result;
  } catch (err) {
    if (workspaceName) {
      recordHistory({
        action: 'upload',
        kind: spec.kind,
        item: files.name,
        workspace: workspaceName,
        result: 'failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
}

/** Uploads planned items, `options.concurrency` at a time; one failure doesn't stop the rest. Returns the IDs of those uploaded, by name. */
export async function uploadPartsItems(
  kind: PartsKind,
  client: FabricClient,
  workspaceId: string,
  uploads: readonly PlannedPartsUpload[],
  options: BulkOptions & PartsDownloadOptions = {},
): Promise<BulkResult & { ids: Map<string, string> }> {
  const shared = { folders: options.folders ?? new WorkspaceFolders(client, workspaceId), workspaceName: options.workspaceName, names: options.names };
  const ids = new Map<string, string>();
  const result = await runBulk(uploads, (u) => u.files.name, options, async (upload) => {
    const { id } = await uploadPartsItem(kind, client, workspaceId, upload, shared);
    if (id) {
      ids.set(upload.files.name, id);
    }
    return { kind: 'done' };
  });
  return { ...result, ids };
}

/**
 * Deletes items of a kind from the workspace (see `deleteItems`), and, with `root` and
 * `workspaceName`, removes each one deleted from the kind's compare cache too.
 */
export function deletePartsItems(
  kind: PartsKind,
  client: FabricClient,
  workspaceId: string,
  items: readonly { id: string; displayName: string }[],
  options: BulkOptions & { root?: vscode.Uri; workspaceName?: string } = {},
): Promise<BulkResult> {
  const { root, workspaceName } = options;
  return deleteItems(client, workspaceId, kind.spec.kind, items, {
    ...options,
    afterDelete: async (name) => {
      if (root && workspaceName) {
        await kind.cache.tryUpdate(root, workspaceName, name, undefined);
      }
    },
  });
}
