/**
 * An environment's definition as local files: its `PartsSpec` for the shared parts-as-files code
 * (`src/items/parts/`), and what is environments' own (custom libraries, the Spark pool). No
 * `vscode` dependency.
 *
 * Each part of Fabric's definition is kept as a file at its own path below the environment's
 * folder, byte for byte (as a notebook's `.py` is Fabric's `notebook-content.py`):
 *
 * ```
 * src/Environments/<Name>/
 *   <Name>.yaml                                the environment's description and folder (this extension's)
 *   Setting/Sparkcompute.yml                   Spark compute settings
 *   Libraries/PublicLibraries/environment.yml  public libraries (conda-style YAML)
 *   Libraries/CustomLibraries/<file>           custom libraries: .whl, .py, .jar, .tar.gz
 * ```
 *
 * Every part is optional. `.platform` (Fabric Git integration's metadata, with a `logicalId`)
 * isn't kept, as for notebooks. The environment's Resources folder isn't in the definition (a real
 * environment with `Resources/helper.py` gave only `Setting/Sparkcompute.yml` and `.platform`,
 * 2026-12-06), and no Fabric REST operation reads or writes Resources, so they can't be kept.
 * ([Microsoft: Environment definition](https://learn.microsoft.com/rest/api/fabric/articles/item-management/definitions/environment-definition))
 */
import type { ItemDefinition } from '../fabric/client';
import * as parts from '../items/parts/definition';
import type { ItemFile, PartsSpec } from '../items/parts/definition';
import { folderNameProblem } from '../util/folderNames';
export const SPARK_COMPUTE_PART = 'Setting/Sparkcompute.yml';
export const PUBLIC_LIBRARIES_PART = 'Libraries/PublicLibraries/environment.yml';
export const CUSTOM_LIBRARIES_FOLDER = 'Libraries/CustomLibraries';
/** Top-level folders of the parts Microsoft documents: re-downloading makes them match Fabric. */
export const PART_FOLDERS: readonly string[] = ['Libraries', 'Setting'];
/** Custom library file types Microsoft documents. */
export const CUSTOM_LIBRARY_EXTENSIONS: readonly string[] = ['.whl', '.py', '.jar', '.tar.gz'];

/**
 * Why `file` can't be the name of a new custom library (to finish "The file name …"), or
 * `undefined` if it can. Only `.py` is created: `.whl`, `.jar` and `.tar.gz` are built files,
 * copied into the folder instead.
 */
export function newCustomLibraryProblem(file: string): string | undefined {
  const problem = folderNameProblem(file);
  if (problem) {
    return problem.replace('folder names', 'file names');
  }
  if (!/\.py$/i.test(file) || file.length <= 3) {
    return 'must end with .py (copy .whl, .jar and .tar.gz files into Libraries/CustomLibraries instead)';
  }
  return undefined;
}

/** Whether a `.py` file name is a module Python can `import` (letters, digits and `_`, not starting with a digit). */
export function isImportableModule(file: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*\.py$/.test(file);
}

/** Contents of a new custom library `<module>.py`. */
export function newCustomLibraryText(file: string): string {
  const module = file.replace(/\.py$/i, '');
  return `"""${module}: a custom library of this Fabric environment.

Notebooks that use the environment can \`import ${module}\` once it is uploaded and published.
"""
`;
}

/** A file of an environment, by its `/`-separated path below the environment's folder (a definition part's path). */
export type EnvironmentFile = ItemFile;

/**
 * An environment's parts: its content is the files in `Libraries/` and `Setting/`; YAML parts
 * are compared by content, and `.py` custom libraries as text.
 */
export const ENVIRONMENT_PARTS: PartsSpec = {
  kind: 'environment',
  isContent: (path) => PART_FOLDERS.includes(path.split('/')[0]),
  isDocumented: (path) => {
    if (path === SPARK_COMPUTE_PART || path === PUBLIC_LIBRARIES_PART) {
      return true;
    }
    const prefix = `${CUSTOM_LIBRARIES_FOLDER}/`;
    const file = path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
    return !!file && !file.includes('/') && CUSTOM_LIBRARY_EXTENSIONS.some((e) => file.toLowerCase().endsWith(e));
  },
  textPart: /\.(ya?ml|py)$/i,
  yamlPart: /\.ya?ml$/i,
};

// The shared parts-as-files code (src/items/parts/definition.ts) for environments.

/** Why a part path can't be written below the environment's folder, or `undefined` if it can. */
export const partPathProblem = (path: string, name: string) => parts.partPathProblem(ENVIRONMENT_PARTS, path, name);
/** The files to write for an environment's definition (see `filesFromDefinition` in the shared code). */
export const filesFromDefinition = (name: string, definition: ItemDefinition) => parts.filesFromDefinition(ENVIRONMENT_PARTS, name, definition);
/** Part paths Microsoft doesn't document (kept anyway), for a warning. */
export const undocumentedParts = (definition: ItemDefinition) => parts.undocumentedParts(ENVIRONMENT_PARTS, definition);
/** Whether a part is text (YAML settings, or a custom `.py` library), so its line endings don't count when comparing. */
export const isTextPart = (path: string) => parts.isTextPart(ENVIRONMENT_PARTS, path);
/** The files that make up an environment's content: those in its part folders (`Libraries/`, `Setting/`). */
export const contentFiles = (files: readonly EnvironmentFile[]) => parts.contentFiles(ENVIRONMENT_PARTS, files);
/** The content files that differ between Fabric's and the local files, or that only one side has. */
export const changedFiles = (fabric: readonly EnvironmentFile[], local: readonly EnvironmentFile[]) => parts.changedFiles(ENVIRONMENT_PARTS, fabric, local);
/** An environment's content hash for the sync state. */
export const hashEnvironment = (files: readonly EnvironmentFile[]) => parts.hashParts(ENVIRONMENT_PARTS, files);
/** The definition an upload sends: the content files, text parts with LF line endings. */
export const uploadDefinition = (files: readonly EnvironmentFile[]) => parts.uploadDefinition(ENVIRONMENT_PARTS, files);
export { definitionFromFiles, differentParts, PLATFORM_PART } from '../items/parts/definition';

/**
 * The Spark pool `Setting/Sparkcompute.yml` names (`instance_pool_id`), or `undefined` for
 * none (the starter pool, per Microsoft's docs) or no settings file. Read as a plain line, as
 * Fabric writes it (a top-level key; quotes allowed).
 */
export function instancePoolId(files: readonly EnvironmentFile[]): string | undefined {
  const settings = files.find((f) => f.path === SPARK_COMPUTE_PART);
  const match = settings && /^instance_pool_id:[ \t]*["']?([^"'\s#]+)["']?[ \t]*(#.*)?$/m.exec(new TextDecoder().decode(settings.bytes));
  const id = match?.[1];
  return id && id !== 'null' && id !== '~' ? id : undefined;
}

/**
 * `Setting/Sparkcompute.yml` of a new environment: as Fabric makes a default environment,
 * in the portal or through the API (fixtures `ENVIRONMENT_PORTAL_DEFAULT`, `ENVIRONMENT_API_DEFAULT`;
 * Fabric sends it with CRLF, this is written with LF): the starter pool (no
 * `instance_pool_id`), runtime 2.0. Change it before uploading if your workspace needs otherwise.
 */
export const NEW_ENVIRONMENT_SPARK_COMPUTE = `enable_native_execution_engine: false
driver_cores: 8
driver_memory: 56g
executor_cores: 8
executor_memory: 56g
dynamic_executor_allocation:
  enabled: true
  min_executors: 1
  max_executors: 9
runtime_version: 2.0
`;
