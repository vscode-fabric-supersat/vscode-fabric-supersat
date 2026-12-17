/**
 * Each notebook in a workspace as last fetched from Fabric, so "Compare All Notebooks with
 * Workspace" needs no requests to Fabric: the notebooks' codec for the compare cache
 * (`src/items/compareCache.ts`, which says when it's written). One folder per notebook:
 *
 *     .fabric-supersat/workspaces/<Workspace Name>/notebooks-cache/<Notebook Name>/
 *       notebook-content.py   Fabric's Git-format file, as fetched (LF line endings)
 *       cache-info.json       its ID, when it was fetched, why it couldn't be (if it couldn't), and its description and folder
 */
import type * as vscode from 'vscode';
import { ITEM_KINDS } from '../items/kinds';
import type { Notebook } from '../fabric/client';
import { CANCELLED_ERROR, type FabricProperties, type RemoteNotebook, summarizeNotebook } from '../notebooks/remote';
import {
  CACHE_INFO_FILE,
  type CacheCodec,
  type CachedItem,
  type CacheWriteResult,
  isProperties,
  readItemCache,
  updateCachedItem,
  writeItemCache,
} from '../items/compareCache';
import { safeFolderName } from '../util/folderNames';
import { toLf } from '../util/text';

export { CACHE_INFO_FILE, type CacheWriteResult, folderFor, isProperties, listCacheFolders } from '../items/compareCache';

export const NOTEBOOKS_CACHE_DIR = ITEM_KINDS.notebook.cacheDir;
/** The file a notebook's text is kept in when Fabric's file name can't be used. */
const DEFAULT_GIT_FILE = 'notebook-content.py';

export interface CachedNotebook extends CachedItem {
  /** Fabric's Git-format file name, e.g. `notebook-content.py`. */
  gitPath?: string;
  /** Its text, with LF line endings (kept in its own file, not in `cache-info.json`). */
  gitText?: string;
  language?: string;
  unsupported?: string;
  /** Its description and folder in Fabric; missing in caches written before they were kept, or if not known. */
  properties?: FabricProperties;
}

export interface NotebookCache {
  /** When the oldest cached notebook was fetched: the cache is at least this up to date. */
  asOf?: string;
  notebooks: CachedNotebook[];
}

/** A file name for Fabric's Git-format file: its own name if it's a plain, safe file name. */
function gitFileName(gitPath: string | undefined): string {
  return gitPath && !gitPath.includes('/') && safeFolderName(gitPath) === gitPath && gitPath !== CACHE_INFO_FILE ? gitPath : DEFAULT_GIT_FILE;
}

/** The notebooks' codec: the Git-format text in its own file, the rest in `cache-info.json`. */
const NOTEBOOK_CODEC: CacheCodec<CachedNotebook, RemoteNotebook> = {
  kind: 'notebook',
  writeConcurrency: 8,
  toFolder: ({ gitText, ...info }) => ({ info, files: gitText !== undefined ? [{ path: [gitFileName(info.gitPath)], data: gitText }] : [] }),
  fromFolder: async (info, read) => {
    if (info.gitPath && !info.error) {
      try {
        info.gitText = new TextDecoder().decode(await read([gitFileName(info.gitPath)]));
      } catch {
        info.error = `The cached file ${gitFileName(info.gitPath)} is missing. Run Refresh Workspace Information again.`;
      }
    }
    return info;
  },
  entryOf: (source, time) => cacheEntry(source, time),
  nameOf: (source) => source.notebook.displayName,
  isCancelled: (source) => !!source.cancelled,
};

/** A workspace's notebook cache, or `undefined` if there is none. */
export async function readNotebookCache(root: vscode.Uri, workspaceName: string): Promise<NotebookCache | undefined> {
  const cache = await readItemCache(NOTEBOOK_CODEC, root, workspaceName);
  return cache && { ...(cache.asOf ? { asOf: cache.asOf } : {}), notebooks: cache.items };
}

/** The cache entry for a fetched notebook. */
export function cacheEntry(source: RemoteNotebook, time = new Date().toISOString()): CachedNotebook {
  return {
    name: source.notebook.displayName,
    id: source.notebook.id,
    ...(source.gitPath ? { gitPath: source.gitPath } : {}),
    ...(source.gitText !== undefined ? { gitText: toLf(source.gitText) } : {}),
    ...(source.language ? { language: source.language } : {}),
    ...(source.unsupported ? { unsupported: source.unsupported } : {}),
    ...(source.error ? { error: source.error } : {}),
    fetched: time,
    ...(source.properties ? { properties: { ...source.properties } } : {}),
  };
}

/** The cache entry for a notebook's Git-format file just downloaded or uploaded (a supported notebook). */
export function transferredEntry(
  name: string,
  id: string | undefined,
  gitPath: string,
  gitText: string,
  properties?: FabricProperties,
): CachedNotebook {
  return {
    name,
    ...(id ? { id } : {}),
    gitPath,
    gitText: toLf(gitText),
    language: summarizeNotebook(gitPath, gitText).language,
    fetched: new Date().toISOString(),
    ...(properties ? { properties } : {}),
  };
}

/** Writes the whole notebook cache from a refresh (see `writeItemCache`). */
export function writeNotebookCache(root: vscode.Uri, workspaceName: string, sources: readonly RemoteNotebook[]): Promise<CacheWriteResult> {
  return writeItemCache(NOTEBOOK_CODEC, root, workspaceName, sources);
}

/** Updates one notebook in an existing cache, or removes it (`undefined`); see `updateCachedItem`. */
export function updateCachedNotebook(root: vscode.Uri, workspaceName: string, name: string, entry: CachedNotebook | undefined): Promise<void> {
  return updateCachedItem(NOTEBOOK_CODEC, root, workspaceName, name, entry);
}

/** The cached notebooks as fetched notebooks, for comparing with local files. */
export function cachedSources(cache: NotebookCache, workspaceId: string): RemoteNotebook[] {
  return cache.notebooks.map((entry): RemoteNotebook => {
    const notebook: Notebook = { id: entry.id ?? '', displayName: entry.name, type: 'Notebook', workspaceId };
    return {
      notebook,
      gitPath: entry.gitPath,
      gitText: entry.gitText,
      language: entry.language,
      unsupported: entry.unsupported,
      error: entry.error,
      ...(entry.error === CANCELLED_ERROR ? { cancelled: true as const } : {}),
      ...(isProperties(entry.properties) ? { properties: { ...entry.properties } } : {}),
    };
  });
}
