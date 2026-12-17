/**
 * Items kept as their definition's parts, one file per part, byte for byte (environments and
 * dataflows): converting between Fabric's definition and the files, comparing and hashing them.
 * What differs between kinds (which paths are content, which Microsoft documents, which are
 * text) is the kind's `PartsSpec`. No `vscode` dependency.
 *
 * Fabric Git integration's `.platform` part (metadata, with a `logicalId`) is never kept, as
 * for notebooks. The item's own `<Name>.yaml` (its description and folder) sits next to the
 * parts, so no part may be written there.
 */
import type { ItemDefinition } from '../../fabric/client';
import { fromBase64, toBase64 } from '../../util/base64';
import { hashText } from '../../util/hash';
import { toLf } from '../../util/text';
import { ITEM_KINDS, type ItemKind } from '../kinds';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';

/** Fabric Git integration's metadata part, which isn't kept locally. */
export const PLATFORM_PART = '.platform';

/** A file of an item, by its `/`-separated path below the item's folder (a definition part's path). */
export interface ItemFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** What a parts-as-files kind's definition is made of. */
export interface PartsSpec {
  readonly kind: ItemKind;
  /**
   * Whether a path is one of the item's content files: uploaded, compared and hashed, and
   * deleted locally when Fabric's definition no longer has it. Other files in the item's
   * folder (notes, its `<Name>.yaml`) are the user's own.
   */
  isContent(path: string): boolean;
  /** Whether Microsoft documents the part; others are kept anyway, with a warning. */
  isDocumented(path: string): boolean;
  /** Text parts: compared and hashed with LF line endings, and uploaded with them. */
  readonly textPart: RegExp;
  /** Text parts compared by their YAML content, not their text (see `comparableYaml`). */
  readonly yamlPart?: RegExp;
  /** Text parts compared by their JSON content, not their text (see `comparableJson`). */
  readonly jsonPart?: RegExp;
  /**
   * A JSON part's value as the kind compares it, e.g. without keys that hold their documented
   * default, which Fabric leaves out when it saves the part. Only for comparing and hashing:
   * the files stay byte for byte.
   */
  jsonNormalise?(path: string, value: unknown): unknown;
}

/** Why a part path can't be written below the item's folder, or `undefined` if it can. */
export function partPathProblem(spec: PartsSpec, path: string, name: string): string | undefined {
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
    return `would replace the ${ITEM_KINDS[spec.kind].label}'s properties file (${name}.yaml)`;
  }
  return undefined;
}

/**
 * The files to write for an item's definition: every part but `.platform`, byte for byte.
 * Throws if a part's path can't be written below the item's folder, or two parts would be the
 * same file on a file system that ignores case.
 */
export function filesFromDefinition(spec: PartsSpec, name: string, definition: ItemDefinition): ItemFile[] {
  const label = ITEM_KINDS[spec.kind].label;
  const seen = new Set<string>();
  const files: ItemFile[] = [];
  for (const part of definition.parts) {
    if (part.path === PLATFORM_PART) {
      continue;
    }
    const problem = partPathProblem(spec, part.path, name);
    if (problem) {
      throw new Error(`Fabric returned a part of ${label} "${name}" whose path ${problem}: "${part.path}".`);
    }
    const key = part.path.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`Fabric returned two parts of ${label} "${name}" that differ only in case: "${part.path}".`);
    }
    seen.add(key);
    files.push({ path: part.path, bytes: fromBase64(part.payload) });
  }
  return files.sort((a, b) => comparePaths(a.path, b.path));
}

/** An item's definition from its files (parts sorted by path). */
export function definitionFromFiles(files: readonly ItemFile[]): ItemDefinition {
  return {
    parts: [...files]
      .sort((a, b) => comparePaths(a.path, b.path))
      .map((f) => ({ path: f.path, payload: toBase64(f.bytes), payloadType: 'InlineBase64' as const })),
  };
}

/**
 * The part paths whose bytes differ between two definitions, or that only one has, sorted.
 * `.platform` is left out. Used to check that the local files give back Fabric's definition
 * exactly.
 */
export function differentParts(a: ItemDefinition, b: ItemDefinition): string[] {
  const bytesOf = (d: ItemDefinition) =>
    new Map(d.parts.filter((p) => p.path !== PLATFORM_PART).map((p) => [p.path, toBase64(fromBase64(p.payload))]));
  const [left, right] = [bytesOf(a), bytesOf(b)];
  const paths = new Set([...left.keys(), ...right.keys()]);
  return [...paths].filter((p) => left.get(p) !== right.get(p)).sort(comparePaths);
}

/** Part paths Microsoft doesn't document (kept anyway), for a warning: Fabric may have added a kind of part. */
export function undocumentedParts(spec: PartsSpec, definition: ItemDefinition): string[] {
  return definition.parts.map((p) => p.path).filter((path) => path !== PLATFORM_PART && !spec.isDocumented(path));
}

/** Whether a part is text, so its line endings don't count when comparing. */
export function isTextPart(spec: PartsSpec, path: string): boolean {
  return spec.textPart.test(path);
}

/**
 * A YAML part's content, for comparing: what Fabric keeps of it, not how it's written. Fabric
 * rewrites the YAML it saves (a real environment's `Sparkcompute.yml` sent with
 * `spark.sql.shuffle.partitions: '16'` came back with `16`, and with CRLF line endings,
 * 2026-12-07), so an upload would otherwise compare as Different straight away. Each scalar
 * counts as its text without quotes (`'16'`, `"16"` and `16` are the same; `2.0` stays `2.0`,
 * not the number 2); maps count by key whatever their order; comments, quoting style and
 * layout don't count. A file that isn't valid YAML is compared as text.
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
      return Object.fromEntries(entries.sort(([a], [b]) => comparePaths(a, b)));
    }
    if (isSeq(node)) {
      return node.items.map(plain);
    }
    return node === null || node === undefined ? null : String(node);
  };
  return `yaml:${JSON.stringify(plain(document.contents))}`;
}

/**
 * A JSON part's content, for comparing: its values, not how it's written (indenting, line
 * endings, the order of an object's keys); arrays keep their order. Fabric rewrites the JSON
 * it saves (a dataflow's `queryMetadata.json` came back without its default-valued keys and
 * final newline, 2026-12-17). A file that isn't valid JSON is compared as text.
 */
function comparableJson(spec: PartsSpec, path: string, text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return toLf(text);
  }
  value = spec.jsonNormalise ? spec.jsonNormalise(path, value) : value;
  const sortKeys = (node: unknown): unknown =>
    Array.isArray(node)
      ? node.map(sortKeys)
      : node !== null && typeof node === 'object'
        ? Object.fromEntries(Object.entries(node).sort(([a], [b]) => comparePaths(a, b)).map(([k, v]) => [k, sortKeys(v)]))
        : node;
  return `json:${JSON.stringify(sortKeys(value))}`;
}

/**
 * A file's bytes for comparing and hashing: YAML and JSON parts by their content (see
 * `comparableYaml`, `comparableJson`), other text parts with LF line endings, other parts as
 * they are.
 */
function comparableBytes(spec: PartsSpec, file: ItemFile): string {
  if (!isTextPart(spec, file.path)) {
    return toBase64(file.bytes);
  }
  const text = new TextDecoder().decode(file.bytes);
  return spec.yamlPart?.test(file.path) ? comparableYaml(text) : spec.jsonPart?.test(file.path) ? comparableJson(spec, file.path, text) : toLf(text);
}

/** The files that make up an item's content (see `PartsSpec.isContent`), sorted by path. */
export function contentFiles(spec: PartsSpec, files: readonly ItemFile[]): ItemFile[] {
  return files.filter((f) => spec.isContent(f.path)).sort((a, b) => comparePaths(a.path, b.path));
}

/**
 * The paths of content files (see `contentFiles`) that differ between Fabric's and the local
 * files, or that only one side has, sorted. Line endings of text parts don't count.
 */
export function changedFiles(spec: PartsSpec, fabric: readonly ItemFile[], local: readonly ItemFile[]): string[] {
  const contents = (files: readonly ItemFile[]) => new Map(contentFiles(spec, files).map((f) => [f.path, comparableBytes(spec, f)]));
  const [left, right] = [contents(fabric), contents(local)];
  return [...new Set([...left.keys(), ...right.keys()])].filter((p) => left.get(p) !== right.get(p)).sort(comparePaths);
}

/**
 * An item's content hash for the sync state: SHA-256 of its content files (see
 * `contentFiles`) with their paths, compared as `changedFiles` compares them. Equal for files
 * `changedFiles` finds no difference between.
 */
export function hashParts(spec: PartsSpec, files: readonly ItemFile[]): Promise<string> {
  return hashText(JSON.stringify(contentFiles(spec, files).map((f) => [f.path, comparableBytes(spec, f)])));
}

/**
 * The definition an upload sends: the item's content files (see `contentFiles`), text parts
 * with LF line endings (a local file may have CRLF, e.g. from git on Windows), as notebooks
 * are uploaded. Nothing else: no `.platform`, and no files that aren't content.
 */
export function uploadDefinition(spec: PartsSpec, files: readonly ItemFile[]): ItemDefinition {
  return definitionFromFiles(
    contentFiles(spec, files).map((f) => (isTextPart(spec, f.path) ? { path: f.path, bytes: new TextEncoder().encode(toLf(new TextDecoder().decode(f.bytes))) } : f)),
  );
}

/** Paths in a stable order on every OS and locale (code points, not `localeCompare`). */
export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
