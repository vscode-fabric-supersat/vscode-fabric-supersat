/**
 * An environment's definition as local files. No `vscode` dependency.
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
import { fromBase64, toBase64 } from '../util/base64';
import { folderNameProblem } from '../util/folderNames';
import { hashText } from '../util/hash';
import { toLf } from '../util/text';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';

/** Fabric Git integration's metadata part, which isn't kept locally. */
export const PLATFORM_PART = '.platform';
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
export interface EnvironmentFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Why a part path can't be written below the environment's folder, or `undefined` if it can. */
export function partPathProblem(path: string, name: string): string | undefined {
  if (!path) {
    return 'is empty';
  }
  if (path.includes('\\')) {
    return 'contains a backslash';
  }
  if (path.startsWith('/') || /^[a-z]:/i.test(path)) {
    return 'is absolute';
  }
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    return 'has an empty, "." or ".." folder';
  }
  if (segments.length === 1 && segments[0].toLowerCase() === `${name}.yaml`.toLowerCase()) {
    return `would replace the environment's properties file (${name}.yaml)`;
  }
  return undefined;
}

/**
 * The files to write for an environment's definition: every part but `.platform`, byte for
 * byte. Throws if a part's path can't be written below the environment's folder, or two parts
 * would be the same file on a file system that ignores case.
 */
export function filesFromDefinition(name: string, definition: ItemDefinition): EnvironmentFile[] {
  const seen = new Set<string>();
  const files: EnvironmentFile[] = [];
  for (const part of definition.parts) {
    if (part.path === PLATFORM_PART) {
      continue;
    }
    const problem = partPathProblem(part.path, name);
    if (problem) {
      throw new Error(`Fabric returned a part of environment "${name}" whose path ${problem}: "${part.path}".`);
    }
    const key = part.path.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`Fabric returned two parts of environment "${name}" that differ only in case: "${part.path}".`);
    }
    seen.add(key);
    files.push({ path: part.path, bytes: fromBase64(part.payload) });
  }
  return files.sort((a, b) => compare(a.path, b.path));
}

/** An environment's definition from its files (parts sorted by path). */
export function definitionFromFiles(files: readonly EnvironmentFile[]): ItemDefinition {
  return {
    parts: [...files]
      .sort((a, b) => compare(a.path, b.path))
      .map((f) => ({ path: f.path, payload: toBase64(f.bytes), payloadType: 'InlineBase64' as const })),
  };
}

/**
 * The part paths whose bytes differ between two definitions, or that only one has, sorted.
 * `.platform` is left out. Used to check that the local files give back Fabric's definition
 * exactly (and, later, which parts an upload changes).
 */
export function differentParts(a: ItemDefinition, b: ItemDefinition): string[] {
  const bytesOf = (d: ItemDefinition) =>
    new Map(d.parts.filter((p) => p.path !== PLATFORM_PART).map((p) => [p.path, toBase64(fromBase64(p.payload))]));
  const [left, right] = [bytesOf(a), bytesOf(b)];
  const paths = new Set([...left.keys(), ...right.keys()]);
  return [...paths].filter((p) => left.get(p) !== right.get(p)).sort(compare);
}

/** Part paths Microsoft doesn't document (kept anyway), for a warning: Fabric may have added a kind of part. */
export function undocumentedParts(definition: ItemDefinition): string[] {
  return definition.parts
    .map((p) => p.path)
    .filter((path) => {
      if (path === PLATFORM_PART || path === SPARK_COMPUTE_PART || path === PUBLIC_LIBRARIES_PART) {
        return false;
      }
      const prefix = `${CUSTOM_LIBRARIES_FOLDER}/`;
      const file = path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
      return !(file && !file.includes('/') && CUSTOM_LIBRARY_EXTENSIONS.some((e) => file.toLowerCase().endsWith(e)));
    });
}

/** Parts that are text: compared and hashed with LF line endings, as notebooks' `.py` are (git may give a file CRLF on Windows). */
const TEXT_PART = /\.(ya?ml|py)$/i;

/** Whether a part is text (YAML settings, or a custom `.py` library), so its line endings don't count when comparing. */
export function isTextPart(path: string): boolean {
  return TEXT_PART.test(path);
}

const YAML_PART = /\.ya?ml$/i;

/**
 * A YAML part's content, for comparing: what Fabric keeps of it, not how it's written. Fabric
 * rewrites the YAML it saves (a real `Sparkcompute.yml` sent with `spark.sql.shuffle.partitions:
 * '16'` came back with `16`, and with CRLF line endings, 2026-12-07), so an upload would
 * otherwise compare as Different straight away. Each scalar counts as its text without quotes
 * (`'16'`, `"16"` and `16` are the same; `2.0` stays `2.0`, not the number 2); maps count by
 * key whatever their order; comments, quoting style and layout don't count. A file that isn't
 * valid YAML is compared as text.
 */
function comparableYaml(text: string): string {
  const document = parseDocument(text);
  if (document.errors.length) {
    return toLf(text);
  }
  const plain = (node: unknown): unknown => {
    if (isScalar(node)) {
      return node.source ?? String(node.value);
    }
    if (isMap(node)) {
      const entries = node.items.map((pair) => [JSON.stringify(plain(pair.key)), plain(pair.value)] as const);
      return Object.fromEntries(entries.sort(([a], [b]) => compare(a, b)));
    }
    if (isSeq(node)) {
      return node.items.map(plain);
    }
    return node === null || node === undefined ? null : String(node);
  };
  return `yaml:${JSON.stringify(plain(document.contents))}`;
}

/**
 * A file's bytes for comparing and hashing: YAML parts by their content (see `comparableYaml`),
 * other text parts with LF line endings, other parts as they are.
 */
function comparableBytes(file: EnvironmentFile): string {
  if (!isTextPart(file.path)) {
    return toBase64(file.bytes);
  }
  const text = new TextDecoder().decode(file.bytes);
  return YAML_PART.test(file.path) ? comparableYaml(text) : toLf(text);
}

/** The files that make up an environment's content: those in its part folders (`Libraries/`, `Setting/`). */
export function contentFiles(files: readonly EnvironmentFile[]): EnvironmentFile[] {
  return files.filter((f) => PART_FOLDERS.includes(f.path.split('/')[0])).sort((a, b) => compare(a.path, b.path));
}

/**
 * The paths of content files (see `contentFiles`) that differ between Fabric's and the local
 * files, or that only one side has, sorted. Line endings of text parts don't count.
 */
export function changedFiles(fabric: readonly EnvironmentFile[], local: readonly EnvironmentFile[]): string[] {
  const contents = (files: readonly EnvironmentFile[]) => new Map(contentFiles(files).map((f) => [f.path, comparableBytes(f)]));
  const [left, right] = [contents(fabric), contents(local)];
  return [...new Set([...left.keys(), ...right.keys()])].filter((p) => left.get(p) !== right.get(p)).sort(compare);
}

/**
 * An environment's content hash for the sync state: SHA-256 of its content files (see
 * `contentFiles`) with their paths, text parts with LF line endings. Equal for files
 * `changedFiles` finds no difference between.
 */
export function hashEnvironment(files: readonly EnvironmentFile[]): Promise<string> {
  return hashText(JSON.stringify(contentFiles(files).map((f) => [f.path, comparableBytes(f)])));
}

/** Paths in a stable order on every OS and locale (code points, not `localeCompare`). */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The definition an upload sends: the environment's content files (see `contentFiles`), text
 * parts with LF line endings (a local file may have CRLF, e.g. from git on Windows), as
 * notebooks are uploaded. Nothing else: no `.platform`, and no files outside the part folders.
 */
export function uploadDefinition(files: readonly EnvironmentFile[]): ItemDefinition {
  return definitionFromFiles(
    contentFiles(files).map((f) => (isTextPart(f.path) ? { path: f.path, bytes: new TextEncoder().encode(toLf(new TextDecoder().decode(f.bytes))) } : f)),
  );
}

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
