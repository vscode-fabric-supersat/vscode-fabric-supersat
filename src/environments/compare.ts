/**
 * Comparing a workspace's environments with `src/Environments`, for the compare commands and
 * "Sync Workspace": fetches every environment (writing the environment cache, see
 * `environmentCache.ts`) or takes them from the cache, compares content and properties,
 * records environments fetched and found the same in the sync state (and forgets local ones
 * no longer in Fabric), and plans a sync in either direction.
 */
import type * as vscode from 'vscode';
import type { FabricClient } from '../fabric/client';
import { WorkspaceFolders } from '../notebooks/folders';
import { compareItemProperties, type CompareStatus, localName, ONLY_LOCAL, type PropertyComparison } from '../workspace/metadata';
import { environmentCacheEntry, tryUpdateCachedEnvironment, writeEnvironmentCache } from '../workspace/environmentCache';
import { forgetItemSync, recordItemSync } from '../workspace/state';
import { findByName } from '../util/names';
import { type ItemComparison, planSync, type SyncDirection, type SyncPlan } from '../workspace/sync';
import { hashEnvironment } from './definition';
import { type LocalEnvironments, localEnvironments } from './files';
import { addEnvironmentFolderPaths, compareEnvironment, fetchEnvironmentSources, type RemoteEnvironment } from './remote';

/** One environment, compared. */
export interface EnvironmentComparison {
  /** The local name if it's local, else Fabric's. */
  name: string;
  status: CompareStatus;
  /** As fetched from Fabric (not for `Only Local`). */
  source?: RemoteEnvironment;
  /** How its description and folder compare with `<Name>.yaml` (for `Same` and `Different`). */
  properties?: PropertyComparison;
}

export interface EnvironmentsCompared {
  comparisons: EnvironmentComparison[];
  local: LocalEnvironments;
  /** Cancelled before every environment was fetched: nothing was recorded. */
  cancelled: boolean;
}

/**
 * Fetches every environment in the workspace and compares each with `src/Environments`
 * (content, then description and folder), replacing the environment cache with what it
 * fetched (as "Sync Workspace" does for notebooks). Environments found the same are recorded
 * as synced, and local ones not in the workspace are forgotten in its sync state. Cancelled:
 * no comparisons, and nothing recorded.
 */
export async function compareEnvironments(
  client: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  options: { concurrency?: number; isCancelled?: () => boolean; onProgress?: (name: string, done: number, total: number) => void } = {},
): Promise<EnvironmentsCompared> {
  const [items, local] = await Promise.all([client.listEnvironments(workspace.id), localEnvironments(root)]);
  items.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const sources = await fetchEnvironmentSources(client, workspace.id, items, options);
  const folders = new WorkspaceFolders(client, workspace.id);
  await addEnvironmentFolderPaths(sources, (folderId) => folders.pathOf(folderId));
  await writeEnvironmentCache(root, workspace.name, sources);
  if (sources.some((s) => s.cancelled)) {
    return { comparisons: [], local, cancelled: true };
  }
  return { comparisons: await compareSources(root, workspace.name, sources, local, true), local, cancelled: false };
}

/**
 * Compares the environments in the workspace's cache (`cachedEnvironmentSources`) with
 * `src/Environments`, sending no requests. The sync state isn't changed: the cache may be out
 * of date (as "Compare All Notebooks with Workspace" leaves it for notebooks).
 */
export function compareCachedEnvironments(root: vscode.Uri, workspaceName: string, sources: readonly RemoteEnvironment[], local: LocalEnvironments): Promise<EnvironmentComparison[]> {
  return compareSources(root, workspaceName, sources, local, false);
}

/** Compares each source with its local copy, then lists local environments that aren't among them as `Only Local`; `record`s what it found in the sync state. */
async function compareSources(
  root: vscode.Uri,
  workspaceName: string,
  sources: readonly RemoteEnvironment[],
  local: LocalEnvironments,
  record: boolean,
): Promise<EnvironmentComparison[]> {
  const comparisons: EnvironmentComparison[] = [];
  for (const source of sources) {
    comparisons.push(await compareFetched(root, workspaceName, source, local, record));
  }
  const remote = new Set(sources.map((s) => s.environment.displayName.toLowerCase()));
  for (const name of local.names.filter((n) => !remote.has(n.toLowerCase()))) {
    if (record) {
      await forgetItemSync(root, workspaceName, 'environment', name);
    }
    comparisons.push({ name, status: ONLY_LOCAL });
  }
  return comparisons;
}

/**
 * Records in the sync state what comparing an environment with Fabric's found (as
 * `recordComparison` does for notebooks): the same is synced (with the local files' hash),
 * and `Only Local` is forgotten. Other statuses leave it as it is. `name` is the local name.
 */
export async function recordEnvironmentComparison(
  root: vscode.Uri,
  workspaceName: string,
  local: LocalEnvironments,
  name: string,
  status: CompareStatus,
  id?: string,
): Promise<void> {
  if (status === ONLY_LOCAL) {
    await forgetItemSync(root, workspaceName, 'environment', name);
    return;
  }
  const files = status === 'Same' ? await local.readFiles(name) : undefined;
  if (files) {
    await recordItemSync(root, workspaceName, 'environment', name, await hashEnvironment(files), 'compare', id);
  }
}

/** Plans a sync of environments from their comparisons (see `planSync`, the same for every kind). */
export function planEnvironmentSync(direction: SyncDirection, comparisons: readonly EnvironmentComparison[]): SyncPlan {
  const items: ItemComparison[] = comparisons.map((c) => ({
    name: c.name,
    status: c.status,
    ...(c.properties ? { properties: c.properties.differences } : {}),
    ...(c.source?.error ? { reason: c.source.error } : {}),
  }));
  const propertyErrors = comparisons.filter((c) => c.properties?.error).map((c) => ({ name: c.name, reason: c.properties!.error! }));
  return { ...planSync(direction, items), propertyErrors };
}

/** Compares one fetched environment with its local copy, recording it as synced if it's the same (with `record`). */
async function compareFetched(
  root: vscode.Uri,
  workspaceName: string,
  source: RemoteEnvironment,
  local: LocalEnvironments,
  record = true,
): Promise<EnvironmentComparison> {
  const found = localName(local, source.environment.displayName);
  const files = found === undefined ? undefined : await local.readFiles(found);
  const status = compareEnvironment(source, files);
  if (record && status === 'Same' && found !== undefined && files) {
    await recordItemSync(root, workspaceName, 'environment', found, await hashEnvironment(files), 'compare', source.environment.id);
  }
  const properties = status === 'Same' || status === 'Different' ? await compareItemProperties(source.environment.displayName, source.properties, local) : undefined;
  return { name: found ?? source.environment.displayName, status, source, ...(properties ? { properties } : {}) };
}

/**
 * Compares one environment (by local name) with the workspace's, fetching only it, and updates
 * it in the environment cache, if there is one. Not in the workspace: `Only Local`, forgotten
 * in its sync state, and removed from the cache.
 */
export async function compareOneEnvironment(
  client: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  name: string,
): Promise<EnvironmentComparison> {
  const [items, local] = await Promise.all([client.listEnvironments(workspace.id), localEnvironments(root)]);
  const item = findByName(items, name);
  if (!item) {
    await forgetItemSync(root, workspace.name, 'environment', name);
    await tryUpdateCachedEnvironment(root, workspace.name, name, undefined);
    return { name, status: ONLY_LOCAL };
  }
  const [source] = await fetchEnvironmentSources(client, workspace.id, [item]);
  const folders = new WorkspaceFolders(client, workspace.id);
  await addEnvironmentFolderPaths([source], (folderId) => folders.pathOf(folderId));
  await tryUpdateCachedEnvironment(root, workspace.name, item.displayName, environmentCacheEntry(source));
  return compareFetched(root, workspace.name, source, local);
}
