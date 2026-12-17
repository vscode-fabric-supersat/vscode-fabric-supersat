/**
 * Each environment in a workspace as last fetched from Fabric, so "Compare All Environments
 * with Workspace" needs no requests to Fabric: the environments' compare cache (the shared
 * `partsCache`, see `src/items/parts/cache.ts` for its folders and `src/items/compareCache.ts`
 * for when it's written).
 */
import type * as vscode from 'vscode';
import { ITEM_KINDS } from '../items/kinds';
import { ENVIRONMENT_PARTS, type EnvironmentFile } from '../environments/definition';
import type { RemoteEnvironment } from '../environments/remote';
import type { FabricProperties } from '../notebooks/remote';
import type { CacheWriteResult } from '../items/compareCache';
import { type CachedPartsItem, partsCache } from '../items/parts/cache';

export const ENVIRONMENTS_CACHE_DIR = ITEM_KINDS.environment.cacheDir;

export type CachedEnvironment = CachedPartsItem;

export interface EnvironmentCache {
  /** When the oldest cached environment was fetched: the cache is at least this up to date. */
  asOf?: string;
  environments: CachedEnvironment[];
}

/** The environments' compare cache. */
export const ENVIRONMENT_CACHE = partsCache(ENVIRONMENT_PARTS, 4);

/** A workspace's environment cache, or `undefined` if there is none. */
export async function readEnvironmentCache(root: vscode.Uri, workspaceName: string): Promise<EnvironmentCache | undefined> {
  const cache = await ENVIRONMENT_CACHE.read(root, workspaceName);
  return cache && { ...(cache.asOf ? { asOf: cache.asOf } : {}), environments: cache.items };
}

/** The cache entry for a fetched environment. */
export const environmentCacheEntry = (source: RemoteEnvironment, time?: string): CachedEnvironment => ENVIRONMENT_CACHE.entryOf(source, time);

/** The cache entry for an environment just downloaded or uploaded: its content files, as Fabric now has them. */
export const transferredEnvironmentEntry = (name: string, id: string | undefined, files: readonly EnvironmentFile[], properties?: FabricProperties): CachedEnvironment =>
  ENVIRONMENT_CACHE.transferredEntry(name, id, files, properties);

/** Writes the whole environment cache from a refresh (see `writeItemCache`). */
export const writeEnvironmentCache = (root: vscode.Uri, workspaceName: string, sources: readonly RemoteEnvironment[]): Promise<CacheWriteResult> =>
  ENVIRONMENT_CACHE.write(root, workspaceName, sources);

/** Updates one environment in an existing cache, or removes it (`undefined`); see `updateCachedItem`. */
export const updateCachedEnvironment = (root: vscode.Uri, workspaceName: string, name: string, entry: CachedEnvironment | undefined): Promise<void> =>
  ENVIRONMENT_CACHE.update(root, workspaceName, name, entry);

/** `updateCachedEnvironment` for commands whose work is done either way: a failure is only logged. */
export const tryUpdateCachedEnvironment = (root: vscode.Uri, workspaceName: string, name: string, entry: CachedEnvironment | undefined): Promise<void> =>
  ENVIRONMENT_CACHE.tryUpdate(root, workspaceName, name, entry);

/** The cached environments as fetched environments, for comparing with local files. */
export const cachedEnvironmentSources = (cache: EnvironmentCache): RemoteEnvironment[] => ENVIRONMENT_CACHE.sources({ ...(cache.asOf ? { asOf: cache.asOf } : {}), items: cache.environments });
