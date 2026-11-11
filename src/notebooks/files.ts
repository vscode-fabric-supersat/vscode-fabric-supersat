/**
 * Where a notebook lives locally. Each notebook is identified by its name (no Fabric ID
 * is stored), and has two files that are kept in sync:
 *
 * - `src/Notebooks/<Name>/<Name>.py`: Fabric's Git format, for source control.
 *   This is what gets uploaded.
 * - `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb`: Jupyter, with outputs.
 *   Local to you (git ignores `.fabric-supersat`). While "Use Fabric Data Engineering" is on,
 *   a notebook with a copy in its work folder for the selected workspace uses that copy as
 *   its `.ipynb` instead (see `IpynbLocator`, set by `src/fde/copies.ts`).
 *
 * Optionally, `src/Notebooks/<Name>/<Name>.yaml` holds the notebook's properties
 * (its description and workspace folder), for source control next to the `.py`.
 *
 * A notebook kept for source control only (Spark SQL, T-SQL, Scala, SparkR: see
 * `notebooks/support.ts`) has `src/Notebooks/<Name>/<Name>.sql` (`.scala`, `.r`) in place of
 * the `.py`, exactly as Fabric exports it, and no `.ipynb`.
 */
import * as vscode from 'vscode';
import {
  assertSafeWritePath,
  ensureLocalStateDir,
  type EnsureLocalStateDirOptions,
  exists,
  LOCAL_DIR_NAME,
  localStateDir,
} from '../util/localState';
import { DEFAULT_PYTHON_VERSION } from '../util/config';
import { folderNameProblem } from '../util/folderNames';
import { lineEndingOf, toLf, withLineEnding } from '../util/text';
import { hasOwnComments, isEmptyYaml, parseYamlText, readYamlFile, updatedYamlText, YamlFileError, type YamlValue } from '../util/yamlFile';
import { noteEmptiedFile } from '../items/emptiedFiles';
import { type FileText, KnownText, noteWrite } from './knownText';
import { getLogger } from '../util/logger';
import {
  headerIds,
  mergeNames,
  NAME_SECTIONS,
  type NameLookup,
  nameFinder,
  namesFromHeader,
  namesInYaml,
  type ReferenceName,
  renamedName,
  SECTION_TYPES,
  type YamlNames,
  yamlNames,
} from './referenceNames';
import type { CachedWorkspace } from '../items/cache';
import {
  describeCellTypes,
  type FabricNotebook,
  fabricToIpynb,
  formatFabricPy,
  ipynbToFabric,
  isFabricIpynb,
  isFabricPy,
  parseFabricPy,
  unknownCellTypes,
  withKeyOrderOf,
} from './format';
import { ActionNeededError, type WarningError } from '../util/errorFix';
import { formatFolderPath, parseFolderPath } from './folders';
import { SOURCE_ONLY_EXTENSIONS, type SourceOnlyExtension } from './support';

export const NOTEBOOKS_DIR = 'Notebooks';
export const SOURCE_DIR = 'src';
/** Fabric's name for the Git-format file in a notebook definition (not the local file name). */
export const FABRIC_PY_PART = 'notebook-content.py';
/** The notebook's properties file is `<Name>.yaml`, next to its `.py`. Optional. */
export const PROPERTIES_EXTENSION = '.yaml';
/** Fabric's limit for item descriptions. */
export const MAX_DESCRIPTION_LENGTH = 256;
const DESCRIPTION = ['description'] as const;
const FOLDER = ['folder'] as const;

/** Contents of a new `<Name>.yaml`; the placeholder keeps the comment next to its value. */
export const NEW_PROPERTIES_FILE = `# Fabric notebook properties. The notebook's name is its folder name.
# Upload makes the notebook in Fabric match this file (the source of truth).
# description: the notebook's description; without it (or ""), it has none.
# folder: "Bronze/Ingest" puts the notebook in that workspace folder (created if
# missing); without it (or ""), the notebook is in the workspace root.
# defaultLakehouse, otherLakehouses, environment: the names of the lakehouses and
# environment in the notebook's .py header (which has their IDs), with their workspaces.
# Fabric Supersat writes them when it changes the header; they are never sent to Fabric.
description: ""
`;

export interface NotebookFiles {
  /** The notebook's name in Fabric, which is also its folder name. */
  readonly name: string;
  /** The project folder; both files are always written inside it. */
  readonly root: vscode.Uri;
  readonly py: vscode.Uri;
  /**
   * The notebook's `.ipynb`, kept in sync with the `.py`: `localIpynb`, or a Fabric Data
   * Engineering copy while that is on (see `IpynbLocator`).
   */
  readonly ipynb: vscode.Uri;
  /** `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb`, the `.ipynb` when there is no Fabric Data Engineering copy to use. */
  readonly localIpynb: vscode.Uri;
  /** `<Name>.yaml` next to the `.py`; may not exist. */
  readonly properties: vscode.Uri;
  /**
   * `<Name>.sql`, `<Name>.scala` and `<Name>.r` next to the `.py`: the file of a notebook kept
   * for source control only, in place of the `.py` (see `findNotebookContent`). Normally none exist.
   */
  readonly sources: Readonly<Record<SourceOnlyExtension, vscode.Uri>>;
  /** The project's `.fabric-supersat` folder. */
  readonly localDir: vscode.Uri;
}

export type NotebookFileKind = 'py' | 'ipynb';

/**
 * Other places a notebook's `.ipynb` can be: Fabric Data Engineering's copies (see
 * `src/fde/copies.ts`, which sets it). Kept behind this interface so notebook code doesn't
 * depend on Fabric Data Engineering.
 */
export interface IpynbLocator {
  /** The `.ipynb` to use for a notebook in place of its `localIpynb`, if any. Synchronous: from what's already known. */
  ipynbFor(root: vscode.Uri, name: string): vscode.Uri | undefined;
  /** If `uri` is another `.ipynb` of a notebook in `root` (whether or not it's used now), that notebook's name. */
  nameFor(root: vscode.Uri, uri: vscode.Uri): string | undefined;
  /** Folders holding other `.ipynb` files of a notebook, deleted with its local files. */
  foldersFor(root: vscode.Uri, name: string): vscode.Uri[];
  /** Resolves once updates already under way (e.g. a copy made after a download) are done, so `ipynbFor` reflects them. */
  settled?(): Promise<void>;
}

let locator: IpynbLocator | undefined;
const locationsChanged = new vscode.EventEmitter<void>();

/** Fires when which `.ipynb` a notebook uses may have changed (so stale ones are refreshed). */
export const onDidChangeIpynbLocations = locationsChanged.event;

/** Sets where else notebooks' `.ipynb` files can be; disposing it removes it again. */
export function setIpynbLocator(value: IpynbLocator): vscode.Disposable {
  locator = value;
  locationsChanged.fire();
  return {
    dispose: () => {
      if (locator === value) {
        locator = undefined;
        locationsChanged.fire();
      }
    },
  };
}

/**
 * Resolves once the `.ipynb` locator has finished updates already under way, e.g. making a
 * Fabric Data Engineering copy of a notebook just downloaded. Call before `notebookFiles` to
 * get the `.ipynb` a notebook uses after such a change.
 */
export async function ipynbLocationsSettled(): Promise<void> {
  await locator?.settled?.();
}

/** Says that which `.ipynb` notebooks use may have changed (see `onDidChangeIpynbLocations`). */
export function ipynbLocationsChanged(): void {
  locationsChanged.fire();
}

/**
 * A notebook's files, by name. Its `.ipynb` is `ipynb` if given, else the one in use now:
 * a Fabric Data Engineering copy while that is on (see `IpynbLocator`), else its `localIpynb`.
 */
export function notebookFiles(root: vscode.Uri, name: string, ipynb?: vscode.Uri): NotebookFiles {
  const localDir = localStateDir(root);
  const localIpynb = vscode.Uri.joinPath(localDir, NOTEBOOKS_DIR, name, `${name}.ipynb`);
  const source = (extension: string) => vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR, name, `${name}.${extension}`);
  return {
    name,
    root,
    py: source('py'),
    sources: { sql: source('sql'), scala: source('scala'), r: source('r') },
    properties: vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR, name, `${name}${PROPERTIES_EXTENSION}`),
    ipynb: ipynb ?? locator?.ipynbFor(root, name) ?? localIpynb,
    localIpynb,
    localDir,
  };
}

/**
 * If `uri` is one of a notebook's files in `root`, that notebook and which file it is. For
 * an `.ipynb`, the files returned have that `.ipynb` (so a save syncs from the file saved),
 * whether it's the `localIpynb` or a Fabric Data Engineering copy.
 */
export function notebookFilesFor(
  root: vscode.Uri,
  uri: vscode.Uri,
): { files: NotebookFiles; kind: NotebookFileKind } | undefined {
  const prefix = root.path.endsWith('/') ? root.path : `${root.path}/`;
  if (uri.scheme !== root.scheme || uri.authority !== root.authority || !uri.path.startsWith(prefix)) {
    return undefined;
  }
  const [top, notebooks, name, file, ...rest] = uri.path.slice(prefix.length).split('/');
  if (!rest.length && notebooks === NOTEBOOKS_DIR && name) {
    // `Uri.path` is already decoded, so `name` is the notebook name as-is.
    if (top === SOURCE_DIR && file === `${name}.py`) {
      return { files: notebookFiles(root, name), kind: 'py' };
    }
    if (top === LOCAL_DIR_NAME && file === `${name}.ipynb`) {
      return { files: notebookFiles(root, name, uri), kind: 'ipynb' };
    }
  }
  const other = uri.path.endsWith('.ipynb') ? locator?.nameFor(root, uri) : undefined;
  return other === undefined ? undefined : { files: notebookFiles(root, other, uri), kind: 'ipynb' };
}

/**
 * If `uri` is the file of a notebook kept for source control only (`src/Notebooks/<Name>/<Name>.sql`,
 * `.scala` or `.r`, see `NotebookFiles.sources`), that notebook and the file's extension.
 */
export function sourceOnlyFileFor(root: vscode.Uri, uri: vscode.Uri): { files: NotebookFiles; extension: SourceOnlyExtension } | undefined {
  const prefix = vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR).path + '/';
  if (uri.scheme !== root.scheme || uri.authority !== root.authority || !uri.path.startsWith(prefix)) {
    return undefined;
  }
  const [name, file, ...rest] = uri.path.slice(prefix.length).split('/');
  const extension = SOURCE_ONLY_EXTENSIONS.find((e) => file === `${name}.${e}`);
  return name && !rest.length && extension ? { files: notebookFiles(root, name), extension } : undefined;
}

/** The notebook `uri` is a file of: its `.py`, `.ipynb`, or source-only file (see `notebookFilesFor` and `sourceOnlyFileFor`). */
export function notebookForUri(root: vscode.Uri, uri: vscode.Uri): NotebookFiles | undefined {
  return (notebookFilesFor(root, uri) ?? sourceOnlyFileFor(root, uri))?.files;
}

/** Which of its content files a notebook has: the `.py`, or a source-only file (see `findNotebookContent`). */
export interface NotebookContentFile {
  uri: vscode.Uri;
  /** `py`, or the source-only file's extension. */
  extension: 'py' | SourceOnlyExtension;
  /** Its other content files, if it has more than one (it should have one: download removes the others). */
  others: vscode.Uri[];
}

/**
 * The notebook's content file in `src/Notebooks/<Name>/`: its `.py` if it has one, else its
 * source-only file (`.sql`, `.scala`, `.r`), with any others it has too. `undefined` if it has none
 * (it may still have an `.ipynb`, from which a `.py` can be made).
 */
export async function findNotebookContent(files: NotebookFiles): Promise<NotebookContentFile | undefined> {
  const candidates: [NotebookContentFile['extension'], vscode.Uri][] = [['py', files.py], ...SOURCE_ONLY_EXTENSIONS.map((e) => [e, files.sources[e]] as [SourceOnlyExtension, vscode.Uri])];
  const found: [NotebookContentFile['extension'], vscode.Uri][] = [];
  for (const candidate of candidates) {
    if (await exists(candidate[1])) {
      found.push(candidate);
    }
  }
  if (!found.length) {
    return undefined;
  }
  const [[extension, uri], ...others] = found;
  return { uri, extension, others: others.map(([, u]) => u) };
}

/** A notebook's content files in `src/Notebooks/<Name>/` (`.py` and source-only), whether or not they exist: e.g. to check for unsaved changes. */
export function notebookContentUris(files: NotebookFiles): vscode.Uri[] {
  return [files.py, ...SOURCE_ONLY_EXTENSIONS.map((e) => files.sources[e])];
}

/**
 * Throws if a notebook name can't be used as a folder name on every OS (see
 * `folderNameProblem`, the rules for every folder named after something in Fabric). Names
 * are never changed to fit, since the folder name is how the notebook is found again on upload.
 */
export function checkNotebookName(name: string): void {
  const problem = folderNameProblem(name);
  if (problem) {
    throw new ActionNeededError(`The notebook name "${name}" ${problem}, so it can't be saved as a folder. Rename it in Fabric.`);
  }
}

/** The notebook types that use Fabric's `.py` Git format, so can be created and uploaded. */
export type NewNotebookType = 'pyspark' | 'python';

/**
 * What a new notebook starts with: one empty Python cell. The kernel and language group are
 * the ones Fabric writes for each type (PySpark: Fabric's docs and samples; Python: a
 * notebook downloaded from Fabric in 2026-11, see the test fixtures). A Python notebook's
 * kernel names its Python version (`python3.12`); a PySpark notebook's comes from its Spark
 * runtime, so `pythonVersion` only applies to Python notebooks.
 */
export function newNotebook(type: NewNotebookType, pythonVersion = DEFAULT_PYTHON_VERSION): FabricNotebook {
  return type === 'python'
    ? {
        meta: { kernel_info: { name: 'jupyter', jupyter_kernel_name: `python${pythonVersion}` }, dependencies: {} },
        cells: [{ kind: 'code', source: '', meta: { language: 'python', language_group: 'jupyter_python' } }],
      }
    : {
        meta: { kernel_info: { name: 'synapse_pyspark' }, dependencies: {} },
        cells: [{ kind: 'code', source: '', meta: { language: 'python', language_group: 'synapse_pyspark' } }],
      };
}

/**
 * Creates a new notebook's files (`.py` and `.ipynb`) of the given type (and, for a Python
 * notebook, Python version, e.g. `3.12`). Throws if the name can't be a folder name, or if
 * either file already exists.
 */
export async function createNotebookFiles(
  files: NotebookFiles,
  type: NewNotebookType = 'pyspark',
  pythonVersion?: string,
): Promise<void> {
  checkNotebookName(files.name);
  for (const uri of [files.py, files.ipynb]) {
    if (await exists(uri)) {
      throw new ActionNeededError(`Notebook "${files.name}" already exists: ${uri.path.split('/').slice(-3).join('/')}`);
    }
  }
  const notebook = newNotebook(type, pythonVersion);
  await writeNotebookFiles(files, formatFabricPy(notebook), fabricToIpynb(notebook));
}

/**
 * The notebooks in a project: every `src/Notebooks/<Name>/<Name>.py` (or source-only
 * `<Name>.sql`, `.scala`, `.r`) and `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb`, by name, sorted.
 */
export async function listLocalNotebooks(root: vscode.Uri): Promise<NotebookFiles[]> {
  const names = new Set<string>();
  const places: [vscode.Uri, string[]][] = [
    [vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR), ['.py', ...SOURCE_ONLY_EXTENSIONS.map((e) => `.${e}`)]],
    [vscode.Uri.joinPath(localStateDir(root), NOTEBOOKS_DIR), ['.ipynb']],
  ];
  for (const [dir, extensions] of places) {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      continue; // No notebooks folder yet.
    }
    for (const [name, type] of entries) {
      if (!(type & vscode.FileType.Directory) || names.has(name)) {
        continue;
      }
      for (const extension of extensions) {
        if (await exists(vscode.Uri.joinPath(dir, name, `${name}${extension}`))) {
          names.add(name);
          break;
        }
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b)).map((name) => notebookFiles(root, name));
}

/** Whether any of a notebook's files exists locally. */
export async function hasLocalCopy(files: NotebookFiles): Promise<boolean> {
  return (await findNotebookContent(files)) !== undefined || (await exists(files.ipynb)) || (await exists(files.localIpynb));
}

/**
 * Writes a downloaded notebook kept for source control only: its Git-format file as
 * `<Name>.<extension>`, exactly as given (no `.ipynb`). Its other content files (a `.py` from
 * when it was another language, its `.ipynb` in `.fabric-supersat`, another source-only file)
 * are removed, so it has just the one; a Fabric Data Engineering copy is left alone.
 */
export async function writeSourceOnlyNotebook(files: NotebookFiles, extension: SourceOnlyExtension, text: string): Promise<vscode.Uri> {
  const uri = files.sources[extension];
  await writeText(files.root, uri, text);
  await removeFiles(files.root, [...notebookContentUris(files).filter((u) => u.toString() !== uri.toString()), files.localIpynb]);
  return uri;
}

/** Removes a downloaded `.py` notebook's source-only files, left from when it was another language. */
export async function removeSourceOnlyFiles(files: NotebookFiles): Promise<void> {
  await removeFiles(files.root, SOURCE_ONLY_EXTENSIONS.map((e) => files.sources[e]));
}

/** Deletes those of `uris` that exist (to the trash where possible), refusing paths through symbolic links. */
async function removeFiles(root: vscode.Uri, uris: readonly vscode.Uri[]): Promise<void> {
  for (const uri of uris) {
    if (!(await exists(uri))) {
      continue;
    }
    await assertSafeWritePath(root, uri);
    noteOwnWrite(uri, undefined);
    try {
      await vscode.workspace.fs.delete(uri, { useTrash: true });
    } catch {
      // No trash here (e.g. a virtual or web file system): delete it outright.
      if (await exists(uri)) {
        await vscode.workspace.fs.delete(uri, { useTrash: false });
      }
    }
  }
}

/** Writes both files of a downloaded notebook. */
export async function writeNotebookFiles(files: NotebookFiles, pyText: string, ipynbText: string): Promise<void> {
  await ensureLocalStateDir(files.localDir);
  await writeText(files.root, files.py, pyText);
  await writeText(files.root, files.ipynb, ipynbText);
}

/**
 * The description in the notebook's `<Name>.yaml`, the source of truth: `''` (no description)
 * when there is no file or no `description` in it. Throws `YamlFileError` if the file is
 * invalid or the description is too long for Fabric.
 */
export async function readNotebookDescription(files: ItemPropertiesFile): Promise<string> {
  const file = await readYamlFile(files.properties);
  const value: unknown = file?.document.getIn(DESCRIPTION);
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new YamlFileError(files.properties, '"description" should be text, not a list or map.');
  }
  const description = String(value);
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new YamlFileError(
      files.properties,
      `the description is ${description.length} characters; Fabric allows at most ${MAX_DESCRIPTION_LENGTH}.`,
    );
  }
  return description;
}

/**
 * The workspace folder in the notebook's `<Name>.yaml`, the source of truth, as a path such as
 * `Bronze/Ingest`: `''` (the workspace root) when there is no file or no `folder` in it. Throws
 * `YamlFileError` if the file is invalid or the path can't be a Fabric folder.
 */
export async function readNotebookFolder(files: ItemPropertiesFile): Promise<string> {
  const file = await readYamlFile(files.properties);
  const value: unknown = file?.document.getIn(FOLDER);
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new YamlFileError(files.properties, '"folder" should be text such as "Bronze/Ingest", not a list or map.');
  }
  try {
    return formatFolderPath(parseFolderPath(String(value)));
  } catch (err) {
    throw new YamlFileError(files.properties, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Saves a description from Fabric in the notebook's `<Name>.yaml`, keeping the file's
 * comments and anything else in it. With no description, no file is created, and an
 * existing file's `description` is removed to match Fabric (so upload has nothing to change);
 * a file left setting nothing is deleted (`writeItemYaml`).
 */
export async function writeNotebookDescription(files: NotebookFiles, description: string | undefined): Promise<void> {
  await writeNotebookProperties(files, { description });
}

/**
 * Saves a notebook's properties from Fabric in its `<Name>.yaml`, keeping the file's comments
 * and anything else in it: its description (as `writeNotebookDescription`), and its folder
 * path (`''` for the workspace root, which removes the key). A folder is written only when the
 * notebook is in one; `undefined` (not known) leaves it as it is.
 */
export async function writeNotebookProperties(
  files: NotebookFiles,
  properties: { description: string | undefined; folder?: string },
): Promise<void> {
  await writePropertiesFile(files.root, files.properties, properties, NEW_PROPERTIES_FILE);
}

/**
 * Saves an item's properties from Fabric in its `<Name>.yaml` (`uri`), as
 * `writeNotebookProperties` does for a notebook; a new file starts from `template`.
 */
export async function writePropertiesFile(
  root: vscode.Uri,
  uri: vscode.Uri,
  properties: { description: string | undefined; folder?: string },
  template: string,
): Promise<void> {
  const existing = await readTextIfExists(uri);
  const text = propertiesText(uri, existing, properties, template);
  if (text === undefined || text === existing) {
    return;
  }
  await writeItemYaml(root, uri, text, template);
}

/**
 * After an item's `<Name>.yaml` was saved in the editor: if it sets nothing now, deletes it
 * (or asks, if it has comments of the user's own), as `writeItemYaml` would. Returns whether it
 * was deleted. A file with a YAML error, or changed again since, is left as it is.
 */
export async function deleteIfEmptied(root: vscode.Uri, uri: vscode.Uri, template: string): Promise<boolean> {
  const text = await readTextIfExists(uri);
  let empty = false;
  try {
    empty = text !== undefined && isEmptyYaml(uri, text);
  } catch {
    // A YAML error: whoever reads it says so.
  }
  return empty && writeItemYaml(root, uri, text!, template);
}

/**
 * Writes an item's `<Name>.yaml` (`uri`, inside `root`) as `text`, unless it sets nothing (no
 * keys): then it's deleted, as a missing file reads the same, if its comments are only
 * `template`'s; one with comments of the user's own is written, and they are asked whether to
 * delete it once no command is running (`noteEmptiedFile`). One open with unsaved changes is
 * never deleted. Returns whether the file was deleted.
 */
export async function writeItemYaml(root: vscode.Uri, uri: vscode.Uri, text: string, template: string): Promise<boolean> {
  await assertSafeWritePath(root, uri);
  if (isEmptyYaml(uri, text)) {
    const dirty = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())?.isDirty;
    if (!dirty && !hasOwnComments(text, template)) {
      if (await exists(uri)) {
        noteOwnWrite(uri, undefined);
        await vscode.workspace.fs.delete(uri);
        getLogger().info(`Deleted ${vscode.workspace.asRelativePath(uri)}: it set nothing`);
      }
      return true;
    }
    if (!dirty) {
      noteEmptiedFile(uri);
    }
  }
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
  noteOwnWrite(uri, text);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
  return false;
}

/**
 * What `writeNotebookProperties` makes of a `<Name>.yaml` whose text is `existing`
 * (`undefined`: no file): the new text, or `undefined` if no file would be written. Used for
 * writing, and for showing Fabric's properties as downloading would write them. Throws
 * `YamlFileError` if `existing` isn't valid YAML.
 */
export function notebookPropertiesText(
  uri: vscode.Uri,
  existing: string | undefined,
  properties: { description: string | undefined; folder?: string },
): string | undefined {
  return propertiesText(uri, existing, properties, NEW_PROPERTIES_FILE);
}

/** `notebookPropertiesText` for any item's `<Name>.yaml`: a new file starts from `template`. */
export function propertiesText(
  uri: vscode.Uri,
  existing: string | undefined,
  { description, folder }: { description: string | undefined; folder?: string },
  template: string,
): string | undefined {
  const file = existing === undefined ? undefined : parseYamlText(uri, existing);
  // No description, or the workspace root: the key is removed (a missing key reads the same).
  const values: [typeof DESCRIPTION | typeof FOLDER, string | undefined][] = [];
  if (description || file?.document.hasIn(DESCRIPTION)) {
    values.push([DESCRIPTION, description || undefined]);
  }
  if (folder !== undefined && (folder !== '' || file?.document.hasIn(FOLDER))) {
    values.push([FOLDER, folder || undefined]);
  }
  return values.length ? updatedYamlText(uri, existing ?? template, values) : existing;
}

/** A property kept in an item's `<Name>.yaml`. */
export type ItemProperty = 'description' | 'folder';

/**
 * Sets one property in an item's `<Name>.yaml` (`files.properties`), keeping the file's comments
 * and anything else in it. `undefined` or `''` (no description, or the workspace root, which is
 * what a missing value means) removes it. A description must fit Fabric's limit, and a folder be
 * a valid folder path. A new file starts from `template`, without the template's placeholder
 * description unless the description is what's set. Returns whether the file changed. Throws
 * `YamlFileError` if the file isn't valid YAML.
 */
export async function setItemProperty(
  files: ItemPropertiesFile & { readonly root: vscode.Uri },
  property: ItemProperty,
  value: string | undefined,
  template: string,
): Promise<boolean> {
  if (property === 'description' && value !== undefined && value.length > MAX_DESCRIPTION_LENGTH) {
    throw new ActionNeededError(`The description is ${value.length} characters; Fabric allows at most ${MAX_DESCRIPTION_LENGTH}.`);
  }
  if (property === 'folder' && value !== undefined) {
    try {
      value = formatFolderPath(parseFolderPath(value));
    } catch (err) {
      throw new ActionNeededError(`Can't use that folder: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (value === '') {
    value = undefined;
  }
  const existing = await readTextIfExists(files.properties);
  if (value === undefined && (existing === undefined || !parseYamlText(files.properties, existing).document.hasIn([property]))) {
    return false;
  }
  const values: [readonly ItemProperty[], string | undefined][] = [[[property], value]];
  if (existing === undefined && property !== 'description') {
    values.push([DESCRIPTION, undefined]);
  }
  const text = updatedYamlText(files.properties, existing ?? template, values);
  if (text === existing) {
    return false;
  }
  await writeItemYaml(files.root, files.properties, text, template);
  return true;
}

/** Any item's `<Name>.yaml`: the properties readers need only where it is. */
export interface ItemPropertiesFile {
  readonly properties: vscode.Uri;
}

/**
 * An item's description and folder as its `<Name>.yaml` sets them (see `readNotebookDescription`
 * and `readNotebookFolder`, which read any item's file the same way).
 */
export async function readItemProperties(files: ItemPropertiesFile): Promise<{ description: string; folder: string }> {
  return readNotebookProperties(files);
}

/** A notebook's description and folder as its `<Name>.yaml` sets them (see `readNotebookDescription` and `readNotebookFolder`). */
export async function readNotebookProperties(files: ItemPropertiesFile): Promise<{ description: string; folder: string }> {
  const [description, folder] = await Promise.all([readNotebookDescription(files), readNotebookFolder(files)]);
  return { description, folder };
}

/**
 * The lakehouse and environment names in a notebook's `<Name>.yaml` (none without one), entries
 * that aren't `{ name, workspace }` left out. Throws `YamlFileError` if it isn't valid YAML.
 */
export async function readReferenceNames(files: ItemPropertiesFile): Promise<YamlNames> {
  return yamlNames((await readYamlFile(files.properties))?.document.toJS());
}

/** Throws `YamlFileError` if the notebook's `<Name>.yaml` exists and isn't valid YAML: check before changing its `.py`, which writes it too. */
export async function checkPropertiesFile(files: ItemPropertiesFile): Promise<void> {
  await readYamlFile(files.properties);
}

/**
 * Writes the names of the lakehouses and environment in a notebook's `.py` header (`py`) to its
 * `<Name>.yaml`, from the items cache (see `notebooks/referenceNames.ts`), keeping the file's
 * comments and anything else in it. A section with nothing attached loses its key; no file is
 * created for a notebook with nothing attached. Returns the IDs left without a name (not in the
 * cache, and no name kept for them in the file), and whether the file changed. Throws
 * `YamlFileError` if the file isn't valid YAML.
 */
export async function writeReferenceNames(
  files: NotebookFiles,
  py: string,
  lookup: NameLookup,
  ownWorkspaceId?: string,
): Promise<{ unnamed: string[]; changed: boolean }> {
  const header = await namesFromHeader(py, lookup, ownWorkspaceId);
  const existing = await readTextIfExists(files.properties);
  const file = existing === undefined ? undefined : parseYamlText(files.properties, existing);
  // A name in the file that is another item than the header's is never kept for an unnamed one.
  const find = nameFinder(await lookup.workspaces());
  const values: [readonly string[], YamlValue][] = [];
  const unnamed: string[] = [];
  for (const section of NAME_SECTIONS) {
    const merged = mergeNames(header[section], namesInYaml(file?.document.toJS()?.[section]), (ref) => find(ref, SECTION_TYPES[section]));
    unnamed.push(...merged.unnamed);
    const entries = merged.names.map((n) => ({ name: n.name, workspace: n.workspace }));
    values.push([[section], section === 'otherLakehouses' ? (entries.length ? entries : undefined) : entries[0]]);
  }
  if (!file && values.every(([, v]) => v === undefined)) {
    return { unnamed, changed: false };
  }
  // A new file has no placeholder description: names are all it's created for. Removed after
  // the names are added, so the template's comment moves to the first of them.
  const text = updatedYamlText(files.properties, existing ?? NEW_PROPERTIES_FILE, file ? values : [...values, [DESCRIPTION, undefined]]);
  if (text === existing) {
    return { unnamed, changed: false };
  }
  await writeItemYaml(files.root, files.properties, text, NEW_PROPERTIES_FILE);
  return { unnamed, changed: true };
}

/**
 * Updates the names in a notebook's `<Name>.yaml` that changed in the items cache between
 * `before` and `after` (see `renamedName`): only those entries, for items its `.py` header
 * (`py`) has; the other entries and the rest of the file are kept. Returns what changed (none:
 * nothing written). Throws `YamlFileError` if the file has a YAML error.
 */
export async function renameReferenceNames(
  files: NotebookFiles,
  py: string,
  before: readonly CachedWorkspace[],
  after: readonly CachedWorkspace[],
): Promise<{ from: ReferenceName; to: ReferenceName }[]> {
  const existing = await readTextIfExists(files.properties);
  if (existing === undefined) {
    return [];
  }
  const content: unknown = parseYamlText(files.properties, existing).document.toJS();
  const sections = content && typeof content === 'object' ? (content as Record<string, unknown>) : {};
  const ids = headerIds(py);
  const changes: { from: ReferenceName; to: ReferenceName }[] = [];
  const values: [readonly string[], YamlValue][] = [];
  for (const section of NAME_SECTIONS) {
    const renamed = (entry: unknown): ReferenceName | undefined => {
      const [from] = namesInYaml(entry);
      const to = from && renamedName(from, SECTION_TYPES[section], ids[section], before, after);
      if (to) {
        changes.push({ from, to });
      }
      return to;
    };
    const value = sections[section];
    if (Array.isArray(value)) {
      const entries = value.map((entry: unknown): YamlValue => {
        const to = renamed(entry);
        return to ? { name: to.name, workspace: to.workspace } : (entry as YamlValue);
      });
      if (entries.some((entry, i) => entry !== value[i])) {
        values.push([[section], entries]);
      }
    } else {
      const to = renamed(value);
      if (to) {
        values.push([[section], { name: to.name, workspace: to.workspace }]);
      }
    }
  }
  if (!values.length) {
    return [];
  }
  await writeItemYaml(files.root, files.properties, updatedYamlText(files.properties, existing, values), NEW_PROPERTIES_FILE);
  return changes;
}

/** Thrown when a file at a notebook's path doesn't pass the content check. */
export class NotFabricNotebookError extends Error implements WarningError {
  readonly warning = true;

  constructor(
    readonly uri: vscode.Uri,
    kind: NotebookFileKind,
  ) {
    super(
      kind === 'py'
        ? `${uri.path.split('/').pop()} isn't a Fabric notebook (its first line isn't "# Fabric notebook source"). ` +
            'Only the notebook belongs at this path. To share code between notebooks, use %run in Python ' +
            'notebooks or an Environment in PySpark notebooks.'
        : `${uri.path.split('/').pop()} isn't a Fabric notebook (a Jupyter notebook with Fabric's "microsoft" metadata).`,
    );
    this.name = 'NotFabricNotebookError';
  }
}

/**
 * Thrown when a saved file has no cells but the file it would overwrite has some (e.g. a
 * `.py` emptied, or read while half-written): syncing would lose those cells and their outputs.
 */
export class EmptyNotebookError extends Error implements WarningError {
  readonly warning = true;

  constructor(
    readonly source: vscode.Uri,
    readonly target: vscode.Uri,
  ) {
    super(
      `${source.path.split('/').pop()} has no cells, so ${target.path.split('/').pop()} (which has some) wasn't updated from it. ` +
        'Fabric notebooks need at least one cell.',
    );
    this.name = 'EmptyNotebookError';
  }
}

/** Whether `text` passes the content check for that kind of notebook file. */
export function isNotebookContent(kind: NotebookFileKind, text: string): boolean {
  return kind === 'py' ? isFabricPy(text) : isFabricIpynb(text);
}

/** Cells of types Fabric notebooks don't have, removed from a notebook's `.ipynb` when it was rewritten from its `.py`. */
export interface DroppedCells {
  files: NotebookFiles;
  /** How many cells of each type, e.g. `{ raw: 1 }`. */
  cellTypes: Readonly<Record<string, number>>;
}

const droppedListeners = new Set<(dropped: DroppedCells) => void>();

/**
 * Runs `listener` whenever rewriting a notebook's `.ipynb` from its `.py` (the source of
 * truth) removes cells Fabric notebooks don't have, e.g. raw cells. Dispose to stop.
 */
export function onNonFabricCellsDropped(listener: (dropped: DroppedCells) => void): vscode.Disposable {
  droppedListeners.add(listener);
  return { dispose: () => droppedListeners.delete(listener) };
}

/** Tells the listeners if `previousIpynb` (about to be replaced from the `.py`) had cells Fabric notebooks don't have. */
export function reportDroppedCells(files: NotebookFiles, previousIpynb: string | undefined): void {
  if (previousIpynb === undefined || !isFabricIpynb(previousIpynb)) {
    return;
  }
  const cellTypes = unknownCellTypes(previousIpynb);
  if (Object.keys(cellTypes).length) {
    for (const listener of droppedListeners) {
      listener({ files, cellTypes });
    }
  }
}

/** A message for `DroppedCells`, naming the files and why. */
export function droppedCellsMessage({ files, cellTypes }: DroppedCells): string {
  const count = Object.values(cellTypes).reduce((a, b) => a + b, 0);
  return (
    `${files.name}.ipynb had ${describeCellTypes(cellTypes)}, which ${count === 1 ? 'was' : 'were'} removed when it was ` +
    `updated from ${files.name}.py: the .py is the source of truth, and Fabric notebooks only have code and markdown cells.`
  );
}

/** Syncs in progress, by notebook: syncs of one notebook run one at a time. */
const syncing = new Map<string, Promise<unknown>>();

/**
 * After one file is saved, rewrites the other from it. Saving the `.ipynb` regenerates the
 * `.py`; saving the `.py` updates the `.ipynb`, keeping outputs of unchanged cells. The
 * `.py` is the source of truth: cells in the `.ipynb` that Fabric notebooks don't have
 * (e.g. raw cells) stop the `.ipynb` being synced to the `.py` (`NonFabricCellsError`), and
 * are removed when the `.ipynb` is rewritten from the `.py` (see `onNonFabricCellsDropped`).
 *
 * Both files must pass the content check: a saved file that isn't a notebook isn't synced,
 * and an existing file that isn't one is never overwritten (`NotFabricNotebookError`).
 * Syncs of the same notebook (e.g. from a save and a command at once) run one at a time.
 */
export async function syncNotebookFiles(
  files: NotebookFiles,
  saved: NotebookFileKind,
  options: EnsureLocalStateDirOptions = {},
): Promise<boolean> {
  const key = files.py.toString();
  const run = (syncing.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => syncNow(files, saved, options));
  syncing.set(key, run);
  try {
    return await run;
  } finally {
    if (syncing.get(key) === run) {
      syncing.delete(key);
    }
  }
}

async function syncNow(files: NotebookFiles, saved: NotebookFileKind, options: EnsureLocalStateDirOptions): Promise<boolean> {
  const [source, target, targetKind] =
    saved === 'py' ? [files.py, files.ipynb, 'ipynb' as const] : [files.ipynb, files.py, 'py' as const];
  const text = await readText(source);
  if (!isNotebookContent(saved, text)) {
    throw new NotFabricNotebookError(source, saved);
  }
  const existing = await readTextIfExists(target);
  if (existing !== undefined && !isNotebookContent(targetKind, existing)) {
    throw new NotFabricNotebookError(target, targetKind);
  }
  const notebook = saved === 'ipynb' ? ipynbToFabric(text) : parseFabricPy(text);
  // A notebook with no cells never replaces one with cells.
  if (!notebook.cells.length && existing !== undefined && cellCount(targetKind, existing) > 0) {
    throw new EmptyNotebookError(source, target);
  }
  const next =
    saved === 'ipynb'
      ? formatFabricPy(withKeyOrderOf(notebook, existing === undefined ? undefined : parseFabricPy(existing)))
      : fabricToIpynb(notebook, existing);
  // Unchanged content (line endings aside) isn't rewritten, so open editors don't reload and watchers don't fire.
  if (existing !== undefined && toLf(next) === toLf(existing)) {
    return false;
  }
  if (saved === 'py') {
    await ensureLocalStateDir(files.localDir, options);
  }
  await writeText(files.root, target, next);
  if (saved === 'py') {
    reportDroppedCells(files, existing);
  }
  return true;
}

/**
 * Makes the `.ipynb` current with the `.py`, which is the source of truth: regenerates it
 * when the `.py` is newer (e.g. after a `git pull` while VS Code was closed), or creates it
 * when missing (e.g. a fresh clone). Returns whether the `.ipynb` was written.
 */
export async function refreshIpynbIfStale(files: NotebookFiles, options: EnsureLocalStateDirOptions = {}): Promise<boolean> {
  let py: vscode.FileStat;
  try {
    py = await vscode.workspace.fs.stat(files.py);
  } catch {
    return false; // No .py: nothing to refresh from.
  }
  try {
    if ((await vscode.workspace.fs.stat(files.ipynb)).mtime >= py.mtime) {
      return false;
    }
  } catch {
    // No .ipynb yet: create it.
  }
  return syncNotebookFiles(files, 'py', options);
}

/** How many cells a notebook file (that passed the content check) has. */
function cellCount(kind: NotebookFileKind, text: string): number {
  if (kind === 'py') {
    return parseFabricPy(text).cells.length;
  }
  const cells = (JSON.parse(text) as { cells?: unknown }).cells;
  return Array.isArray(cells) ? cells.length : 0;
}

/**
 * Notes that the extension is about to write `text` to `uri` (`undefined`: delete it), so file
 * watchers ignore the change when they see the file with that text (`OwnChanges`).
 */
export function noteOwnWrite(uri: vscode.Uri, text: FileText): void {
  noteWrite(uri.toString(), text);
}

/** How long a read waits at most for a save under way (`OwnChanges`): a save that fails never ends. */
const SAVE_WAIT_MS = 10_000;

/**
 * One file watcher's view of which changes on disk are the extension's own writes or saves in
 * the editor, by the file's text (see `notebooks/knownText.ts`): the extension's writes
 * (`noteOwnWrite`), saves in the editor of the files `accepts`, and the changes the watcher has
 * already handled. Each watcher has its own, so one handling a change doesn't hide it from another.
 *
 * A save is under way from VS Code's will-save event to its did-save: the file on disk may
 * already have the new text while the text isn't known yet. A read of a file being saved waits
 * for its save to end, so it doesn't take the save (e.g. an autosave of a half-typed name) for
 * a change from outside (`SAVE_WAIT_MS`).
 */
export class OwnChanges implements vscode.Disposable {
  private readonly known = new KnownText();
  /** Saves under way, by file: each ends once its text is known (or after `SAVE_WAIT_MS`: a failed save has no did-save). */
  private readonly saving = new Map<string, { ended: Promise<void>; end: () => void }>();
  private readonly listeners: vscode.Disposable[];

  constructor(accepts: (uri: vscode.Uri) => boolean) {
    const start = (uri: vscode.Uri) => {
      const key = uri.toString();
      if (!accepts(uri) || this.saving.has(key)) {
        return;
      }
      let end!: () => void;
      const ended = new Promise<void>((resolve) => (end = resolve));
      const timer = setTimeout(() => this.endSave(key), SAVE_WAIT_MS);
      this.saving.set(key, { ended, end: () => (clearTimeout(timer), end()) });
    };
    this.listeners = [
      vscode.workspace.onWillSaveTextDocument((event) => start(event.document.uri)),
      vscode.workspace.onWillSaveNotebookDocument((event) => start(event.notebook.uri)),
      // A text document saves its text as it is.
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (accepts(document.uri)) {
          this.known.note(document.uri.toString(), document.getText());
          this.endSave(document.uri.toString());
        }
      }),
      // A notebook (a .py in the notebook editor) saves what its serializer makes of it: read back.
      vscode.workspace.onDidSaveNotebookDocument((document) => {
        if (!accepts(document.uri)) {
          return;
        }
        const key = document.uri.toString();
        start(document.uri); // In case the will-save wasn't seen.
        void readTextIfExists(document.uri).then(
          (text) => this.known.note(key, text),
          () => undefined,
        ).finally(() => this.endSave(key));
      }),
    ];
  }

  private endSave(key: string): void {
    this.saving.get(key)?.end();
    this.saving.delete(key);
  }

  /**
   * Reads `uri` after a watcher event, once any save of it under way has ended, and says whether
   * the change came from outside the extension and the editor (`outside`). An outside change's
   * text becomes known, as handled, so later events that leave the file as it is are ignored.
   */
  async read(uri: vscode.Uri): Promise<{ text: FileText; outside: boolean }> {
    const key = uri.toString();
    await this.saving.get(key)?.ended;
    const text = await readTextIfExists(uri).catch(() => undefined);
    const outside = !this.known.isKnown(key, text);
    if (outside) {
      this.known.note(key, text);
    }
    return { text, outside };
  }

  dispose(): void {
    this.listeners.forEach((l) => l.dispose());
    [...this.saving.keys()].forEach((key) => this.endSave(key));
    this.known.dispose();
  }
}

export async function readText(uri: vscode.Uri): Promise<string> {
  return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
}

export async function readTextIfExists(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return await readText(uri);
  } catch (err) {
    if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
      return undefined;
    }
    throw err;
  }
}

/** A notebook's two folders: `src/Notebooks/<Name>/` and `.fabric-supersat/Notebooks/<Name>/`. */
export function notebookFolders(files: NotebookFiles): [source: vscode.Uri, local: vscode.Uri] {
  return [vscode.Uri.joinPath(files.py, '..'), vscode.Uri.joinPath(files.localIpynb, '..')];
}

/** The folders of a notebook's Fabric Data Engineering copies (any workspace), deleted with its local files. */
export function copyFolders(files: NotebookFiles): vscode.Uri[] {
  return locator?.foldersFor(files.root, files.name) ?? [];
}

/**
 * Deletes a notebook's local folders (`src/Notebooks/<Name>/`, with everything in it,
 * `.fabric-supersat/Notebooks/<Name>/`, and its Fabric Data Engineering copies), moving them
 * to the trash where the file system supports it. Refuses paths through symbolic links.
 * Returns the folders deleted.
 */
export async function deleteNotebookFiles(files: NotebookFiles): Promise<vscode.Uri[]> {
  checkNotebookName(files.name);
  const deleted: vscode.Uri[] = [];
  for (const folder of [...notebookFolders(files), ...copyFolders(files)]) {
    if (!(await exists(folder))) {
      continue;
    }
    await assertSafeWritePath(files.root, folder);
    try {
      await vscode.workspace.fs.delete(folder, { recursive: true, useTrash: true });
    } catch {
      // No trash here (e.g. a virtual or web file system): delete it outright.
      if (await exists(folder)) {
        await vscode.workspace.fs.delete(folder, { recursive: true, useTrash: false });
      }
    }
    deleted.push(folder);
  }
  return deleted;
}

/** Replaces a notebook's `.py` and regenerates its `.ipynb` from it (keeping outputs). */
export async function writeNotebookPy(files: NotebookFiles, pyText: string): Promise<void> {
  await writeText(files.root, files.py, pyText);
  await syncNotebookFiles(files, 'py');
}

/**
 * Writes a file inside `root`, refusing paths through symbolic links (see `assertSafeWritePath`).
 * An existing file keeps its line endings (CRLF or LF); a new one gets `text`'s.
 */
async function writeText(root: vscode.Uri, uri: vscode.Uri, text: string): Promise<void> {
  await assertSafeWritePath(root, uri);
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
  const existing = await readTextIfExists(uri);
  const content = existing === undefined ? text : withLineEnding(text, lineEndingOf(existing));
  noteOwnWrite(uri, content);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
}
