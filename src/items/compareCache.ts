/**
 * Each item of a kind in a workspace as last fetched from Fabric, so the compare all commands
 * need no requests to Fabric. One folder per item, below the kind's `cacheDir`:
 *
 *     .fabric-supersat/workspaces/<Workspace Name>/<kind>s-cache/<Item Name>/
 *       <its content, as the kind's codec writes it>
 *       cache-info.json   its ID, when it was fetched, why it couldn't be (if it couldn't), and
 *                         its description and folder, with what the kind's codec adds
 *
 * (A name that can't be a folder name is encoded, as `safeFolderName` does.)
 *
 * "Refresh Workspace Information" (with the kind's details) and "Sync Workspace" write the
 * whole cache: they create the folder, and remove items no longer in the workspace. After
 * that, download, upload, delete and the compare one commands keep the items they touch up to
 * date. Without the folder they don't start one, since a partial cache would look like the
 * whole workspace. Changes made in Fabric by anyone else aren't seen until the next refresh.
 *
 * Each item's folder is written on its own (one at a time per item), so bulk commands need no
 * shared file. Bookkeeping only: no command acts on an ID read from it.
 */
import * as vscode from 'vscode';
import type { FabricProperties } from '../notebooks/remote';
import { mapLimit } from '../util/concurrency';
import { safeFolderName } from '../util/folderNames';
import { KeyedLock } from '../util/keyedLock';
import { createLocalStateDir, deleteLocalStatePath, WORKSPACES_DIR, workspaceFolderName, workspaceStateDir, writeLocalStateFile } from '../workspace/state';
import { ITEM_KINDS, type ItemKind } from './kinds';

export const CACHE_INFO_FILE = 'cache-info.json';

/** What every cached item has. */
export interface CachedItem {
  /** The item's name, as Fabric shows it. */
  name: string;
  /** Fabric's item ID (missing for one created by an upload that didn't report it). */
  id?: string;
  /** When it was fetched (or downloaded, or uploaded). */
  fetched: string;
  /** Why it couldn't be fetched. */
  error?: string;
  /** Its description and folder in Fabric, if known. */
  properties?: FabricProperties;
}

/** A file of a cached item's folder: its path below the folder, and its text or bytes. */
export interface CacheFile {
  readonly path: readonly string[];
  readonly data: string | Uint8Array;
}

/** How one kind's entries are kept: which files hold its content, and how they're read back. */
export interface CacheCodec<E extends CachedItem, S> {
  readonly kind: ItemKind;
  /** How many items' folders a refresh writes at once. */
  readonly writeConcurrency: number;
  /** The entry as `cache-info.json`'s content and its content files. */
  toFolder(entry: E): { info: object; files: CacheFile[] };
  /** The entry from `cache-info.json` (already checked to have a name and time) and its folder's files; an entry that can't be read back says so in its `error`. */
  fromFolder(info: E, read: (path: readonly string[]) => Promise<Uint8Array>): Promise<E>;
  /** The entry for a fetched item. */
  entryOf(source: S, time: string): E;
  /** A fetched item's name. */
  nameOf(source: S): string;
  /** Not fetched: cancelled before it was reached. */
  isCancelled(source: S): boolean;
}

/** What a refresh did with items it didn't reach before it was cancelled. */
export interface CacheWriteResult {
  /** Not fetched: their previous cached version is kept. */
  kept: string[];
  /** Not fetched, and with no previous cached version. */
  missing: string[];
}

/** A workspace's cache of one kind. */
export interface ItemCache<E extends CachedItem> {
  /** When the oldest cached item was fetched: the cache is at least this up to date. */
  asOf?: string;
  items: E[];
}

const folderLock = new KeyedLock();

function cacheParts(kind: ItemKind, workspaceName: string, ...rest: string[]): string[] {
  return [WORKSPACES_DIR, workspaceFolderName(workspaceName), ITEM_KINDS[kind].cacheDir, ...rest];
}

function cacheDir(kind: ItemKind, root: vscode.Uri, workspaceName: string): vscode.Uri {
  return vscode.Uri.joinPath(workspaceStateDir(root, workspaceName), ITEM_KINDS[kind].cacheDir);
}

/** The item folders in a cache folder, or `undefined` if it doesn't exist. */
export async function listCacheFolders(dir: vscode.Uri): Promise<string[] | undefined> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(dir);
    return entries.filter(([, type]) => type === vscode.FileType.Directory).map(([name]) => name);
  } catch {
    return undefined;
  }
}

/** The existing folder for an item, matched ignoring case (as Fabric matches names). */
export function folderFor(folders: readonly string[], name: string): string | undefined {
  const folder = safeFolderName(name).toLowerCase();
  return folders.find((f) => f.toLowerCase() === folder);
}

/** Whether cached properties are usable (a cache file may have been edited by hand). */
export function isProperties(value: unknown): value is FabricProperties {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const { description, folder } = value as Record<string, unknown>;
  return typeof description === 'string' && (folder === undefined || typeof folder === 'string');
}

/** Replaces an item's folder (removing `replaces` first, if it's named differently) with `entry`. */
async function writeEntry<E extends CachedItem>(codec: CacheCodec<E, unknown>, root: vscode.Uri, workspaceName: string, entry: E, replaces?: string): Promise<void> {
  const folder = safeFolderName(entry.name);
  await folderLock.run(`${codec.kind}\n${workspaceName}\n${folder.toLowerCase()}`, async () => {
    await deleteLocalStatePath(root, cacheParts(codec.kind, workspaceName, replaces ?? folder));
    const { info, files } = codec.toFolder(entry);
    for (const file of files) {
      await writeLocalStateFile(root, cacheParts(codec.kind, workspaceName, folder, ...file.path), file.data);
    }
    await writeLocalStateFile(root, cacheParts(codec.kind, workspaceName, folder, CACHE_INFO_FILE), `${JSON.stringify(info, undefined, 2)}\n`);
  });
}

async function readEntry<E extends CachedItem>(codec: CacheCodec<E, unknown>, root: vscode.Uri, workspaceName: string, folder: string): Promise<E | undefined> {
  const dir = vscode.Uri.joinPath(cacheDir(codec.kind, root, workspaceName), folder);
  const read = async (path: readonly string[]) => vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, ...path));
  let info: E;
  try {
    info = JSON.parse(new TextDecoder().decode(await read([CACHE_INFO_FILE]))) as E;
    if (!info || typeof info.name !== 'string' || typeof info.fetched !== 'string') {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return codec.fromFolder(info, read);
}

/** A workspace's cache of one kind, or `undefined` if there is none. */
export async function readItemCache<E extends CachedItem>(codec: CacheCodec<E, unknown>, root: vscode.Uri, workspaceName: string): Promise<ItemCache<E> | undefined> {
  const folders = await listCacheFolders(cacheDir(codec.kind, root, workspaceName));
  if (!folders) {
    return undefined;
  }
  const items = (await Promise.all(folders.map((f) => readEntry(codec, root, workspaceName, f)))).filter((e): e is Awaited<E> => !!e);
  const asOf = items.map((e) => e.fetched).sort()[0];
  return { ...(asOf ? { asOf } : {}), items: items.sort((a, b) => a.name.localeCompare(b.name)) };
}

/**
 * Writes the whole cache from a refresh: one folder per item in the workspace, and removes
 * folders of items no longer in it. One not reached before the refresh was cancelled keeps
 * its previous folder, if it has one; the result lists those, and the ones with none, for the
 * caller to warn about.
 */
export async function writeItemCache<E extends CachedItem, S>(codec: CacheCodec<E, S>, root: vscode.Uri, workspaceName: string, sources: readonly S[]): Promise<CacheWriteResult> {
  const time = new Date().toISOString();
  const previous = (await listCacheFolders(cacheDir(codec.kind, root, workspaceName))) ?? [];
  await createLocalStateDir(root, cacheParts(codec.kind, workspaceName));
  const result: CacheWriteResult = { kept: [], missing: [] };
  const current = new Set<string>();
  await mapLimit(sources, codec.writeConcurrency, async (source) => {
    const name = codec.nameOf(source);
    const old = folderFor(previous, name);
    if (codec.isCancelled(source) && old) {
      result.kept.push(name);
      current.add(old.toLowerCase());
      return;
    }
    if (codec.isCancelled(source)) {
      result.missing.push(name);
    }
    current.add(safeFolderName(name).toLowerCase());
    await writeEntry(codec, root, workspaceName, codec.entryOf(source, time), old);
  });
  for (const folder of previous.filter((f) => !current.has(f.toLowerCase()))) {
    await deleteLocalStatePath(root, cacheParts(codec.kind, workspaceName, folder));
  }
  result.kept.sort((a, b) => a.localeCompare(b));
  result.missing.sort((a, b) => a.localeCompare(b));
  return result;
}

/**
 * Updates one item in an existing cache (`entry`), or removes it (`undefined`, e.g. deleted
 * from Fabric). Names match ignoring case, as Fabric matches them. Does nothing if the
 * workspace has no cache.
 */
export async function updateCachedItem<E extends CachedItem>(
  codec: CacheCodec<E, unknown>,
  root: vscode.Uri,
  workspaceName: string,
  name: string,
  entry: E | undefined,
): Promise<void> {
  const folders = await listCacheFolders(cacheDir(codec.kind, root, workspaceName));
  if (!folders) {
    return;
  }
  const old = folderFor(folders, name);
  if (!entry) {
    if (old) {
      await deleteLocalStatePath(root, cacheParts(codec.kind, workspaceName, old));
    }
    return;
  }
  // An upload that created the item may not report its ID: keep the one cached, if any.
  const id = entry.id ?? (old ? (await readEntry(codec, root, workspaceName, old))?.id : undefined);
  await writeEntry(codec, root, workspaceName, { ...entry, ...(id ? { id } : {}) }, old);
}
