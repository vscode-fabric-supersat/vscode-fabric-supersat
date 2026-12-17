/**
 * A parts-as-files item in the compare cache (`src/items/compareCache.ts`): its content files
 * kept byte for byte, their paths in `cache-info.json`. One folder per item:
 *
 *     .fabric-supersat/workspaces/<Workspace Name>/<kind>s-cache/<Item Name>/
 *       <its content files>   byte for byte, as fetched (see `contentFiles`)
 *       cache-info.json       its ID, when it was fetched, why it couldn't be (if it couldn't),
 *                             its description and folder, and the paths of its files
 */
import type * as vscode from 'vscode';
import type { FabricProperties } from '../../notebooks/remote';
import { getLogger } from '../../util/logger';
import { type CachedItem, type CacheCodec, type CacheFile, type CacheWriteResult, isProperties, readItemCache, updateCachedItem, writeItemCache } from '../compareCache';
import { ITEM_KINDS } from '../kinds';
import { contentFiles, type ItemFile, partPathProblem, type PartsSpec } from './definition';
import { CANCELLED_PARTS_ITEM, type RemotePartsItem } from './remote';

/** A cached parts-as-files item. */
export interface CachedPartsItem extends CachedItem {
  /** Its content files (kept as files of their own, their paths in `cache-info.json`); missing if it wasn't fetched. */
  files?: ItemFile[];
}

/** The entry as `cache-info.json`'s content (the files' paths, not their bytes) and its files. */
export function partsToFolder<E extends CachedPartsItem>({ files, ...rest }: E): { info: object; files: CacheFile[] } {
  return {
    info: { ...rest, ...(files ? { paths: files.map((f) => f.path) } : {}) },
    files: (files ?? []).map((f) => ({ path: f.path.split('/'), data: f.bytes })),
  };
}

/**
 * The entry read back: its files from the paths in `cache-info.json` (which may have been
 * edited by hand, so each must be a content file's, below the folder). A path it can't have,
 * or a file that's missing, is the entry's `error`.
 */
export async function partsFromFolder<E extends CachedPartsItem>(spec: PartsSpec, info: E, read: (path: readonly string[]) => Promise<Uint8Array>): Promise<E> {
  const { paths, ...entry } = info as E & { paths?: unknown };
  if (!isProperties(entry.properties)) {
    delete entry.properties;
  }
  if (Array.isArray(paths) && !entry.error) {
    const files: ItemFile[] = [];
    for (const path of paths) {
      if (typeof path !== 'string' || partPathProblem(spec, path, entry.name) || !spec.isContent(path)) {
        entry.error = `The cache lists a file it can't have: ${String(path)}. Run Refresh Workspace Information again.`;
        break;
      }
      try {
        files.push({ path, bytes: await read(path.split('/')) });
      } catch {
        entry.error = `The cached file ${path} is missing. Run Refresh Workspace Information again.`;
        break;
      }
    }
    if (!entry.error) {
      entry.files = contentFiles(spec, files);
    }
  }
  return entry as E;
}

/** A workspace's cache of one parts-as-files kind. */
export interface PartsItemCache {
  /** When the oldest cached item was fetched: the cache is at least this up to date. */
  asOf?: string;
  items: CachedPartsItem[];
}

/** A parts-as-files kind's compare cache: reading, writing and updating it, and its entries. */
export interface PartsCache {
  /** A workspace's cache, or `undefined` if there is none. */
  read(root: vscode.Uri, workspaceName: string): Promise<PartsItemCache | undefined>;
  /** Writes the whole cache from a refresh (see `writeItemCache`). */
  write(root: vscode.Uri, workspaceName: string, sources: readonly RemotePartsItem[]): Promise<CacheWriteResult>;
  /** Updates one item in an existing cache, or removes it (`undefined`); see `updateCachedItem`. */
  update(root: vscode.Uri, workspaceName: string, name: string, entry: CachedPartsItem | undefined): Promise<void>;
  /** `update` for commands whose work is done either way: a failure is only logged. */
  tryUpdate(root: vscode.Uri, workspaceName: string, name: string, entry: CachedPartsItem | undefined): Promise<void>;
  /** The cache entry for a fetched item. */
  entryOf(source: RemotePartsItem, time?: string): CachedPartsItem;
  /** The cache entry for an item just downloaded or uploaded: its content files, as Fabric now has them. */
  transferredEntry(name: string, id: string | undefined, files: readonly ItemFile[], properties?: FabricProperties): CachedPartsItem;
  /** The cached items as fetched items, for comparing with local files. */
  sources(cache: PartsItemCache): RemotePartsItem[];
}

/** The compare cache of a parts-as-files kind, in its `cacheDir`; `writeConcurrency` items' folders are written at once. */
export function partsCache(spec: PartsSpec, writeConcurrency: number): PartsCache {
  const entryOf = (source: RemotePartsItem, time = new Date().toISOString()): CachedPartsItem => ({
    name: source.item.displayName,
    id: source.item.id,
    fetched: time,
    ...(source.error ? { error: source.error } : {}),
    ...(source.properties ? { properties: { ...source.properties } } : {}),
    ...(source.files && !source.error ? { files: contentFiles(spec, source.files) } : {}),
  });
  const codec: CacheCodec<CachedPartsItem, RemotePartsItem> = {
    kind: spec.kind,
    writeConcurrency,
    toFolder: partsToFolder,
    fromFolder: (info, read) => partsFromFolder(spec, info, read),
    entryOf,
    nameOf: (source) => source.item.displayName,
    isCancelled: (source) => !!source.cancelled,
  };
  const info = ITEM_KINDS[spec.kind];
  const update = (root: vscode.Uri, workspaceName: string, name: string, entry: CachedPartsItem | undefined) => updateCachedItem(codec, root, workspaceName, name, entry);
  return {
    read: async (root, workspaceName) => {
      const cache = await readItemCache(codec, root, workspaceName);
      return cache && { ...(cache.asOf ? { asOf: cache.asOf } : {}), items: cache.items };
    },
    write: (root, workspaceName, sources) => writeItemCache(codec, root, workspaceName, sources),
    update,
    tryUpdate: async (root, workspaceName, name, entry) => {
      try {
        await update(root, workspaceName, name, entry);
      } catch (err) {
        getLogger().warn(`${info.label.charAt(0).toUpperCase()}${info.label.slice(1)} "${name}": couldn't update the ${info.label} cache for ${workspaceName}`, err);
      }
    },
    entryOf,
    transferredEntry: (name, id, files, properties) => ({
      name,
      ...(id ? { id } : {}),
      fetched: new Date().toISOString(),
      ...(properties ? { properties } : {}),
      files: contentFiles(spec, files),
    }),
    sources: (cache) =>
      cache.items.map(
        (entry): RemotePartsItem => ({
          item: { id: entry.id ?? '', displayName: entry.name, ...(entry.properties ? { description: entry.properties.description } : {}) },
          ...(entry.files ? { files: entry.files } : {}),
          ...(entry.error ? { error: entry.error } : {}),
          ...(entry.error === CANCELLED_PARTS_ITEM ? { cancelled: true as const } : {}),
          ...(entry.properties ? { properties: { ...entry.properties } } : {}),
        }),
      ),
  };
}
