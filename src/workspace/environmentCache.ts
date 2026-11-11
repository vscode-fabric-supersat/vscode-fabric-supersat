/**
 * Each environment in a workspace as last fetched from Fabric, so "Compare All Environments
 * with Workspace" needs no requests to Fabric (as `notebookCache.ts` is for notebooks). One
 * folder per environment:
 *
 *     .fabric-supersat/workspaces/<Workspace Name>/environments-cache/<Environment Name>/
 *       Setting/…, Libraries/…   its content files (see `contentFiles`), byte for byte, as fetched
 *       cache-info.json          its ID, when it was fetched, why it couldn't be (if it couldn't),
 *                                its description and folder, and the paths of its files
 *
 * (A name that can't be a folder name is encoded, as `safeFolderName` does.)
 *
 * "Refresh Workspace Information" (with environment details) and "Sync Workspace" write the
 * whole cache: they create the folder, and remove environments no longer in the workspace.
 * After that, download, upload, delete and "Compare Environment with Workspace" keep the
 * environments they touch up to date. Without the folder they don't start one, since a partial
 * cache would look like the whole workspace. Bookkeeping only: no command acts on an ID read
 * from it.
 */
import * as vscode from 'vscode';
import { contentFiles, type EnvironmentFile, PART_FOLDERS, partPathProblem } from '../environments/definition';
import { CANCELLED_ENVIRONMENT, type RemoteEnvironment } from '../environments/remote';
import type { FabricProperties } from '../notebooks/remote';
import { mapLimit } from '../util/concurrency';
import { safeFolderName } from '../util/folderNames';
import { KeyedLock } from '../util/keyedLock';
import { getLogger } from '../util/logger';
import { type CacheWriteResult, folderFor, isProperties, listCacheFolders } from './notebookCache';
import { createLocalStateDir, deleteLocalStatePath, WORKSPACES_DIR, workspaceFolderName, workspaceStateDir, writeLocalStateFile } from './state';

export const ENVIRONMENTS_CACHE_DIR = 'environments-cache';
const CACHE_INFO_FILE = 'cache-info.json';
/** How many environments' folders a refresh writes at once. */
const WRITE_CONCURRENCY = 4;

export interface CachedEnvironment {
  /** The environment's name, as Fabric shows it. */
  name: string;
  /** Fabric's item ID (missing for one created by an upload that didn't report it). */
  id?: string;
  /** When it was fetched (or downloaded, or uploaded). */
  fetched: string;
  /** Why it couldn't be fetched. */
  error?: string;
  /** Its description and folder in Fabric, if known. */
  properties?: FabricProperties;
  /** Its content files (kept as files of their own, their paths in `cache-info.json`); missing if it wasn't fetched. */
  files?: EnvironmentFile[];
}

export interface EnvironmentCache {
  /** When the oldest cached environment was fetched: the cache is at least this up to date. */
  asOf?: string;
  environments: CachedEnvironment[];
}

/** What `cache-info.json` holds: the entry without its files' bytes. */
type CacheInfo = Omit<CachedEnvironment, 'files'> & { paths?: string[] };

const folderLock = new KeyedLock();

function cacheParts(workspaceName: string, ...rest: string[]): string[] {
  return [WORKSPACES_DIR, workspaceFolderName(workspaceName), ENVIRONMENTS_CACHE_DIR, ...rest];
}

function cacheDir(root: vscode.Uri, workspaceName: string): vscode.Uri {
  return vscode.Uri.joinPath(workspaceStateDir(root, workspaceName), ENVIRONMENTS_CACHE_DIR);
}

/** Whether a path read from `cache-info.json` (which may have been edited by hand) is a content file's, below the folder. */
function isContentPath(path: unknown, name: string): path is string {
  return typeof path === 'string' && !partPathProblem(path, name) && PART_FOLDERS.includes(path.split('/')[0]);
}

/** Replaces an environment's folder (removing `replaces` first, if it's named differently) with `entry`. */
async function writeEntry(root: vscode.Uri, workspaceName: string, entry: CachedEnvironment, replaces?: string): Promise<void> {
  const folder = safeFolderName(entry.name);
  await folderLock.run(`${workspaceName}\n${folder.toLowerCase()}`, async () => {
    await deleteLocalStatePath(root, cacheParts(workspaceName, replaces ?? folder));
    const { files, ...rest } = entry;
    const info: CacheInfo = { ...rest, ...(files ? { paths: files.map((f) => f.path) } : {}) };
    for (const file of files ?? []) {
      await writeLocalStateFile(root, cacheParts(workspaceName, folder, ...file.path.split('/')), file.bytes);
    }
    await writeLocalStateFile(root, cacheParts(workspaceName, folder, CACHE_INFO_FILE), `${JSON.stringify(info, undefined, 2)}\n`);
  });
}

async function readEntry(root: vscode.Uri, workspaceName: string, folder: string): Promise<CachedEnvironment | undefined> {
  const dir = vscode.Uri.joinPath(cacheDir(root, workspaceName), folder);
  let info: CacheInfo;
  try {
    info = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, CACHE_INFO_FILE)))) as CacheInfo;
    if (!info || typeof info.name !== 'string' || typeof info.fetched !== 'string') {
      return undefined;
    }
  } catch {
    return undefined;
  }
  const { paths, ...entry } = info as CacheInfo & CachedEnvironment;
  if (!isProperties(entry.properties)) {
    delete entry.properties;
  }
  if (Array.isArray(paths) && !entry.error) {
    const files: EnvironmentFile[] = [];
    for (const path of paths) {
      if (!isContentPath(path, entry.name)) {
        entry.error = `The cache lists a file it can't have: ${String(path)}. Run Refresh Workspace Information again.`;
        break;
      }
      try {
        files.push({ path, bytes: await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, ...path.split('/'))) });
      } catch {
        entry.error = `The cached file ${path} is missing. Run Refresh Workspace Information again.`;
        break;
      }
    }
    if (!entry.error) {
      entry.files = contentFiles(files);
    }
  }
  return entry;
}

/** A workspace's environment cache, or `undefined` if there is none. */
export async function readEnvironmentCache(root: vscode.Uri, workspaceName: string): Promise<EnvironmentCache | undefined> {
  const folders = await listCacheFolders(cacheDir(root, workspaceName));
  if (!folders) {
    return undefined;
  }
  const environments = (await Promise.all(folders.map((f) => readEntry(root, workspaceName, f)))).filter((e): e is CachedEnvironment => !!e);
  const asOf = environments.map((e) => e.fetched).sort()[0];
  return { ...(asOf ? { asOf } : {}), environments: environments.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The cache entry for a fetched environment. */
export function environmentCacheEntry(source: RemoteEnvironment, time = new Date().toISOString()): CachedEnvironment {
  return {
    name: source.environment.displayName,
    id: source.environment.id,
    fetched: time,
    ...(source.error ? { error: source.error } : {}),
    ...(source.properties ? { properties: { ...source.properties } } : {}),
    ...(source.files && !source.error ? { files: contentFiles(source.files) } : {}),
  };
}

/** The cache entry for an environment just downloaded or uploaded: its content files, as Fabric now has them. */
export function transferredEnvironmentEntry(
  name: string,
  id: string | undefined,
  files: readonly EnvironmentFile[],
  properties?: FabricProperties,
): CachedEnvironment {
  return {
    name,
    ...(id ? { id } : {}),
    fetched: new Date().toISOString(),
    ...(properties ? { properties } : {}),
    files: contentFiles(files),
  };
}

/**
 * Writes the whole cache from a refresh: one folder per environment in the workspace, and
 * removes folders of environments no longer in it. One not reached before the refresh was
 * cancelled keeps its previous folder, if it has one; the result lists those, and the ones
 * with none, for the caller to warn about.
 */
export async function writeEnvironmentCache(root: vscode.Uri, workspaceName: string, sources: readonly RemoteEnvironment[]): Promise<CacheWriteResult> {
  const time = new Date().toISOString();
  const previous = (await listCacheFolders(cacheDir(root, workspaceName))) ?? [];
  await createLocalStateDir(root, cacheParts(workspaceName));
  const result: CacheWriteResult = { kept: [], missing: [] };
  const current = new Set<string>();
  await mapLimit(sources, WRITE_CONCURRENCY, async (source) => {
    const name = source.environment.displayName;
    const old = folderFor(previous, name);
    if (source.cancelled && old) {
      result.kept.push(name);
      current.add(old.toLowerCase());
      return;
    }
    if (source.cancelled) {
      result.missing.push(name);
    }
    current.add(safeFolderName(name).toLowerCase());
    await writeEntry(root, workspaceName, environmentCacheEntry(source, time), old);
  });
  for (const folder of previous.filter((f) => !current.has(f.toLowerCase()))) {
    await deleteLocalStatePath(root, cacheParts(workspaceName, folder));
  }
  result.kept.sort((a, b) => a.localeCompare(b));
  result.missing.sort((a, b) => a.localeCompare(b));
  return result;
}

/**
 * Updates one environment in an existing cache (`entry`), or removes it (`undefined`, e.g.
 * deleted from Fabric). Names match ignoring case, as Fabric matches them. Does nothing if
 * the workspace has no cache.
 */
export async function updateCachedEnvironment(root: vscode.Uri, workspaceName: string, name: string, entry: CachedEnvironment | undefined): Promise<void> {
  const folders = await listCacheFolders(cacheDir(root, workspaceName));
  if (!folders) {
    return;
  }
  const old = folderFor(folders, name);
  if (!entry) {
    if (old) {
      await deleteLocalStatePath(root, cacheParts(workspaceName, old));
    }
    return;
  }
  // An upload that created the environment may not report its ID: keep the one cached, if any.
  const id = entry.id ?? (old ? (await readEntry(root, workspaceName, old))?.id : undefined);
  await writeEntry(root, workspaceName, { ...entry, ...(id ? { id } : {}) }, old);
}

/** `updateCachedEnvironment` for commands whose work is done either way: a failure is only logged. */
export async function tryUpdateCachedEnvironment(root: vscode.Uri, workspaceName: string, name: string, entry: CachedEnvironment | undefined): Promise<void> {
  try {
    await updateCachedEnvironment(root, workspaceName, name, entry);
  } catch (err) {
    getLogger().warn(`Environment "${name}": couldn't update the environment cache for ${workspaceName}`, err);
  }
}

/** The cached environments as fetched environments, for comparing with local files. */
export function cachedEnvironmentSources(cache: EnvironmentCache): RemoteEnvironment[] {
  return cache.environments.map(
    (entry): RemoteEnvironment => ({
      environment: { id: entry.id ?? '', displayName: entry.name, ...(entry.properties ? { description: entry.properties.description } : {}) },
      ...(entry.files ? { files: entry.files } : {}),
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.error === CANCELLED_ENVIRONMENT ? { cancelled: true as const } : {}),
      ...(entry.properties ? { properties: { ...entry.properties } } : {}),
    }),
  );
}
