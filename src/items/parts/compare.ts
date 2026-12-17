/**
 * Comparing a workspace's items of a parts-as-files kind (environments, dataflows) with
 * `src/<Folder>`, for the compare commands and "Sync Workspace": fetches every item (writing the
 * kind's compare cache) or takes them from the cache, compares content and properties, records
 * items fetched and found the same in the sync state (and forgets local ones no longer in
 * Fabric), and plans a sync in either direction.
 */
import type * as vscode from 'vscode';
import type { FabricClient } from '../../fabric/client';
import { WorkspaceFolders } from '../../notebooks/folders';
import { compareItemProperties, type CompareStatus, localName, ONLY_LOCAL, type PropertyComparison } from '../../workspace/metadata';
import { forgetItemSync, recordItemSync } from '../../workspace/state';
import { findByName } from '../../util/names';
import { type ItemComparison, planSync, type SyncDirection, type SyncPlan } from '../../workspace/sync';
import { changedFiles, hashParts, type ItemFile, type PartsSpec } from './definition';
import { type LocalPartsItems, localPartsItems } from './files';
import { addPartsFolderPaths, comparePartsItem, fetchPartsSources, type RemotePartsItem } from './remote';
import type { PartsKind, UploadTransform } from './transfer';

/** One item, compared. */
export interface PartsComparison {
  /** The local name if it's local, else Fabric's. */
  name: string;
  status: CompareStatus;
  /** As fetched from Fabric (not for `Only Local`). */
  source?: RemotePartsItem;
  /** How its description and folder compare with `<Name>.yaml` (for `Same` and `Different`). */
  properties?: PropertyComparison;
  /** Why it's `Same` though its files differ, or `Different` though they don't (see `compareSent`). */
  note?: string;
}

/** `Same` because what an upload sends (its references pointed at the workspace's items) is Fabric's. */
export const SENT_SAME_NOTE = 'its lakehouse and warehouse IDs differ only as uploading changes them';
/** `Different` though the files are Fabric's, because an upload would change its references. */
export const SENT_DIFFERENT_NOTE = 'uploading it would change its lakehouse and warehouse IDs';

export interface PartsCompared {
  comparisons: PartsComparison[];
  local: LocalPartsItems;
  /** Cancelled before every item was fetched: nothing was recorded. */
  cancelled: boolean;
}

export type CompareOptions = {
  concurrency?: number;
  isCancelled?: () => boolean;
  onProgress?: (name: string, done: number, total: number) => void;
  /** What an upload would send (e.g. a dataflow's references pointed at the workspace's items): compared instead of the files, see `compareSent`. */
  sent?: UploadTransform;
};

/**
 * How an item compares with Fabric's by what an upload would send (`sent`), when that isn't the
 * files themselves: `Same` (with `SENT_SAME_NOTE`) if what's sent is Fabric's; `Different` (with
 * `SENT_DIFFERENT_NOTE`) if the files are Fabric's but the upload would change them. Otherwise
 * `status` as it is.
 */
export async function compareSent<S extends CompareStatus>(
  spec: PartsSpec,
  name: string,
  status: S,
  fabric: readonly ItemFile[] | undefined,
  local: readonly ItemFile[] | undefined,
  sent: UploadTransform | undefined,
): Promise<{ status: S | 'Same' | 'Different'; note?: string }> {
  if (!sent || !fabric || !local || (status !== 'Same' && status !== 'Different')) {
    return { status };
  }
  const toSend = await sent(name, local);
  if (!changedFiles(spec, toSend, local).length) {
    return { status };
  }
  if (!changedFiles(spec, fabric, toSend).length) {
    return { status: 'Same', note: SENT_SAME_NOTE };
  }
  return status === 'Same' ? { status: 'Different', note: SENT_DIFFERENT_NOTE } : { status };
}

/**
 * Fetches every item of the kind in the workspace and compares each with `src/<Folder>`
 * (content, then description and folder), replacing the kind's compare cache with what it
 * fetched. Items found the same are recorded as synced, and local ones not in the workspace are
 * forgotten in its sync state. Cancelled: no comparisons, and nothing recorded.
 */
export async function comparePartsItems(
  kind: PartsKind,
  client: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  options: CompareOptions = {},
): Promise<PartsCompared> {
  const [items, local] = await Promise.all([client.listItemsOfKind(workspace.id, kind.spec.kind), localPartsItems(kind.spec, root)]);
  items.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const sources = await fetchPartsSources(kind.spec, client, workspace.id, items, options);
  const folders = new WorkspaceFolders(client, workspace.id);
  await addPartsFolderPaths(sources, (folderId) => folders.pathOf(folderId));
  await kind.cache.write(root, workspace.name, sources);
  if (sources.some((s) => s.cancelled)) {
    return { comparisons: [], local, cancelled: true };
  }
  return { comparisons: await compareSources(kind, root, workspace.name, sources, local, true, options.sent), local, cancelled: false };
}

/**
 * Compares the items in the workspace's cache with `src/<Folder>`, sending no requests. The sync
 * state isn't changed: the cache may be out of date.
 */
export function compareCachedPartsItems(
  kind: PartsKind,
  root: vscode.Uri,
  workspaceName: string,
  sources: readonly RemotePartsItem[],
  local: LocalPartsItems,
  sent?: UploadTransform,
): Promise<PartsComparison[]> {
  return compareSources(kind, root, workspaceName, sources, local, false, sent);
}

/** Compares each source with its local copy, then lists local items that aren't among them as `Only Local`; `record`s what it found in the sync state. */
async function compareSources(
  kind: PartsKind,
  root: vscode.Uri,
  workspaceName: string,
  sources: readonly RemotePartsItem[],
  local: LocalPartsItems,
  record: boolean,
  sent?: UploadTransform,
): Promise<PartsComparison[]> {
  const comparisons: PartsComparison[] = [];
  for (const source of sources) {
    comparisons.push(await compareFetched(kind, root, workspaceName, source, local, record, sent));
  }
  const remote = new Set(sources.map((s) => s.item.displayName.toLowerCase()));
  for (const name of local.names.filter((n) => !remote.has(n.toLowerCase()))) {
    if (record) {
      await forgetItemSync(root, workspaceName, kind.spec.kind, name);
    }
    comparisons.push({ name, status: ONLY_LOCAL });
  }
  return comparisons;
}

/**
 * Records in the sync state what comparing an item with Fabric's found (as `recordComparison`
 * does for notebooks): the same is synced (with the local files' hash), and `Only Local` is
 * forgotten. Other statuses leave it as it is. `name` is the local name.
 */
export async function recordPartsComparison(
  kind: PartsKind,
  root: vscode.Uri,
  workspaceName: string,
  local: LocalPartsItems,
  name: string,
  status: CompareStatus,
  id?: string,
): Promise<void> {
  if (status === ONLY_LOCAL) {
    await forgetItemSync(root, workspaceName, kind.spec.kind, name);
    return;
  }
  const files = status === 'Same' ? await local.readFiles(name) : undefined;
  if (files) {
    await recordItemSync(root, workspaceName, kind.spec.kind, name, await hashParts(kind.spec, files), 'compare', id);
  }
}

/** Plans a sync of items from their comparisons (see `planSync`, the same for every kind). */
export function planPartsSync(direction: SyncDirection, comparisons: readonly PartsComparison[]): SyncPlan {
  const items: ItemComparison[] = comparisons.map((c) => ({
    name: c.name,
    status: c.status,
    ...(c.properties ? { properties: c.properties.differences } : {}),
    ...(c.source?.error ? { reason: c.source.error } : {}),
    ...(c.note ? { note: c.note } : {}),
  }));
  const propertyErrors = comparisons.filter((c) => c.properties?.error).map((c) => ({ name: c.name, reason: c.properties!.error! }));
  return { ...planSync(direction, items), propertyErrors };
}

/** Compares one fetched item with its local copy, recording it as synced if it's the same (with `record`). */
async function compareFetched(
  kind: PartsKind,
  root: vscode.Uri,
  workspaceName: string,
  source: RemotePartsItem,
  local: LocalPartsItems,
  record = true,
  sent?: UploadTransform,
): Promise<PartsComparison> {
  const found = localName(local, source.item.displayName);
  const files = found === undefined ? undefined : await local.readFiles(found);
  const { status, note } = await compareSent(kind.spec, found ?? source.item.displayName, comparePartsItem(kind.spec, source, files), source.files, files, sent);
  if (record && status === 'Same' && found !== undefined && files) {
    await recordItemSync(root, workspaceName, kind.spec.kind, found, await hashParts(kind.spec, files), 'compare', source.item.id);
  }
  const properties = status === 'Same' || status === 'Different' ? await compareItemProperties(source.item.displayName, source.properties, local) : undefined;
  return { name: found ?? source.item.displayName, status, source, ...(properties ? { properties } : {}), ...(note ? { note } : {}) };
}

/**
 * Compares one item (by local name) with the workspace's, fetching only it, and updates it in
 * the kind's compare cache, if there is one. Not in the workspace: `Only Local`, forgotten in its
 * sync state, and removed from the cache.
 */
export async function compareOnePartsItem(
  kind: PartsKind,
  client: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  name: string,
  sent?: UploadTransform,
): Promise<PartsComparison> {
  const [items, local] = await Promise.all([client.listItemsOfKind(workspace.id, kind.spec.kind), localPartsItems(kind.spec, root)]);
  const item = findByName(items, name);
  if (!item) {
    await forgetItemSync(root, workspace.name, kind.spec.kind, name);
    await kind.cache.tryUpdate(root, workspace.name, name, undefined);
    return { name, status: ONLY_LOCAL };
  }
  const [source] = await fetchPartsSources(kind.spec, client, workspace.id, [item]);
  const folders = new WorkspaceFolders(client, workspace.id);
  await addPartsFolderPaths([source], (folderId) => folders.pathOf(folderId));
  await kind.cache.tryUpdate(root, workspace.name, item.displayName, kind.cache.entryOf(source));
  return compareFetched(kind, root, workspace.name, source, local, true, sent);
}
