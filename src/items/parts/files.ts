/**
 * A parts-as-files item's folder (`src/<Folder>/<Name>/`, see `definition.ts`): finding it,
 * listing a kind's, reading its files, and writing its definition's parts as files so the folder matches Fabric's.
 */
import * as vscode from 'vscode';
import { readItemProperties, SOURCE_DIR } from '../../notebooks/files';
import type { LocalItems } from '../../workspace/metadata';
import { assertSafeWritePath, exists } from '../../util/localState';
import { ActionNeededError } from '../../util/errorFix';
import { folderNameProblem } from '../../util/folderNames';
import { pathBelow } from '../../util/uris';
import { ITEM_KINDS, type ItemKind } from '../kinds';
import { contentFiles, type ItemFile, type PartsSpec } from './definition';

/** Where a parts-as-files item lives locally. */
export interface PartsItemFolder {
  /** The item's name in Fabric, which is also its folder name. */
  readonly name: string;
  /** The project folder; files are always written inside it. */
  readonly root: vscode.Uri;
  /** `src/<Folder>/<Name>/`: the definition's parts below it. */
  readonly folder: vscode.Uri;
}

/** Where a parts-as-files item lives locally, with its properties file. */
export interface PartsItemFiles extends PartsItemFolder {
  /** `<Name>.yaml` in the folder; may not exist. */
  readonly properties: vscode.Uri;
}

/** An item's files: `src/<Folder>/<Name>/`, with `<Name>.yaml` in it. */
export function partsItemFiles(kind: ItemKind, root: vscode.Uri, name: string): PartsItemFiles {
  const folder = vscode.Uri.joinPath(root, SOURCE_DIR, ITEM_KINDS[kind].sourceDir, name);
  return { name, root, folder, properties: vscode.Uri.joinPath(folder, `${name}.yaml`) };
}

/** If `uri` is in an item's folder (`src/<Folder>/<Name>/…`) in `root`, that item's files. */
export function partsItemFilesFor(kind: ItemKind, root: vscode.Uri, uri: vscode.Uri): PartsItemFiles | undefined {
  const name = pathBelow(vscode.Uri.joinPath(root, SOURCE_DIR, ITEM_KINDS[kind].sourceDir), uri)?.split('/')[0];
  return name ? partsItemFiles(kind, root, name) : undefined;
}

/** The kind's items in a project: every folder in `src/<Folder>`, by name, sorted. */
export async function listLocalPartsItems(kind: ItemKind, root: vscode.Uri): Promise<PartsItemFiles[]> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, SOURCE_DIR, ITEM_KINDS[kind].sourceDir));
  } catch {
    return [];
  }
  return entries
    .filter(([, type]) => type === vscode.FileType.Directory)
    .map(([name]) => name)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => partsItemFiles(kind, root, name));
}

/** The project's local items of a kind, for comparing with the workspace. */
export interface LocalPartsItems extends LocalItems {
  /** A local item's content files (see `contentFiles`), or `undefined` if it has no folder. */
  readFiles(name: string): Promise<ItemFile[] | undefined>;
}

/** The kind's items in `src/<Folder>`, for comparing with the workspace (as `localNotebooks` does for notebooks). */
export async function localPartsItems(spec: PartsSpec, root: vscode.Uri): Promise<LocalPartsItems> {
  const names = (await listLocalPartsItems(spec.kind, root)).map((e) => e.name);
  return {
    names,
    readFiles: async (name) => {
      const files = partsItemFiles(spec.kind, root, name);
      return (await exists(files.folder)) ? contentFiles(spec, await readItemFiles(files)) : undefined;
    },
    readProperties: (name) => readItemProperties(partsItemFiles(spec.kind, root, name)),
  };
}

/** Throws if an item's name can't be used as a folder name on every OS (it's never changed to fit). */
export function checkPartsItemName(kind: ItemKind, name: string): void {
  const problem = folderNameProblem(name);
  if (problem) {
    throw new ActionNeededError(`The ${ITEM_KINDS[kind].label} name "${name}" ${problem}, so it can't be saved as a folder. Rename it in Fabric.`);
  }
}


/**
 * An item's files: every file below its folder except its `<Name>.yaml`, by path. Symbolic
 * links aren't followed.
 */
export async function readItemFiles(item: PartsItemFolder): Promise<ItemFile[]> {
  const result: ItemFile[] = [];
  const walk = async (dir: vscode.Uri, prefix: string): Promise<void> => {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return;
    }
    for (const [name, type] of entries) {
      const path = prefix ? `${prefix}/${name}` : name;
      const uri = vscode.Uri.joinPath(dir, name);
      if (type === vscode.FileType.Directory) {
        await walk(uri, path);
      } else if (type === vscode.FileType.File && !(prefix === '' && name === `${item.name}.yaml`)) {
        result.push({ path, bytes: await vscode.workspace.fs.readFile(uri) });
      }
    }
  };
  await walk(item.folder, '');
  return result;
}

/**
 * Writes an item's files (its definition's parts), byte for byte, and deletes content files
 * (see `PartsSpec.isContent`) that aren't among them, e.g. a custom library removed in Fabric,
 * so the folder matches the definition. Other files and the `<Name>.yaml` are left alone.
 * Refuses paths through symbolic links. Returns the paths deleted.
 */
export async function writeItemFiles(spec: PartsSpec, item: PartsItemFolder, parts: readonly ItemFile[]): Promise<string[]> {
  for (const part of parts) {
    const uri = vscode.Uri.joinPath(item.folder, ...part.path.split('/'));
    await assertSafeWritePath(item.root, uri);
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, part.bytes);
  }
  const keep = new Set(parts.map((p) => p.path));
  const deleted: string[] = [];
  for (const existing of await readItemFiles(item)) {
    if (!keep.has(existing.path) && spec.isContent(existing.path)) {
      const uri = vscode.Uri.joinPath(item.folder, ...existing.path.split('/'));
      await assertSafeWritePath(item.root, uri);
      try {
        await vscode.workspace.fs.delete(uri, { useTrash: true });
      } catch {
        if (await exists(uri)) {
          await vscode.workspace.fs.delete(uri, { useTrash: false });
        }
      }
      deleted.push(existing.path);
    }
  }
  return deleted;
}
