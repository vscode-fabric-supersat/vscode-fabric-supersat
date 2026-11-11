/**
 * Reading and updating the YAML files this extension keeps for people to read and edit
 * (local settings now, item metadata later). All of them go through these helpers so
 * they behave the same way:
 *
 * - Updates change only the values given and keep everything else as the person left
 *   it: comments, key order, blank lines and quoting.
 * - Strings are written double-quoted, so IDs and names are never read back as numbers,
 *   booleans or dates.
 * - A file with YAML errors is never overwritten; the error names the file and line.
 * - A file keeps its line endings (CRLF or LF).
 */
import * as vscode from 'vscode';
import { type Document, isMap, isScalar, isSeq, LineCounter, type Node, parseDocument, Scalar, visit } from 'yaml';
import { lineEndingOf, withLineEnding } from './text';
import type { WarningError } from './errorFix';

export type YamlPath = readonly (string | number)[];

/**
 * A value to write: a single value, a list or a map of them. `undefined` removes it (in a map:
 * that key).
 */
export type YamlValue = string | number | boolean | undefined | readonly YamlValue[] | { readonly [key: string]: YamlValue };

/** A YAML file with an error, or a value that isn't allowed: a warning about the user's file (see `WarningError`). */
export class YamlFileError extends Error implements WarningError {
  readonly warning = true;

  constructor(
    readonly uri: vscode.Uri,
    detail: string,
  ) {
    super(`${uri.toString(true)}: ${detail}`);
    this.name = 'YamlFileError';
  }
}

/** A parsed YAML file, with typed accessors for reading values. */
export class YamlFile {
  constructor(
    readonly uri: vscode.Uri,
    readonly document: Document,
  ) {}

  /**
   * The value at `path` as a trimmed string, or `undefined` if missing or empty.
   * Numbers and booleans are accepted (an unquoted `name: 2024` is still a name);
   * a map or list is reported as an error.
   */
  getString(path: YamlPath): string | undefined {
    const value: unknown = this.document.getIn(path);
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return String(value).trim() || undefined;
    }
    throw new YamlFileError(this.uri, `"${path.join('.')}" should be a single value, not a list or map.`);
  }
}

/** Reads and parses a YAML file. `undefined` if it doesn't exist; throws `YamlFileError` if it isn't valid YAML. */
export async function readYamlFile(uri: vscode.Uri): Promise<YamlFile | undefined> {
  const text = await readText(uri);
  return text === undefined ? undefined : new YamlFile(uri, parse(uri, text));
}

/**
 * Sets values in a YAML file, keeping its comments and layout. `undefined` removes a value.
 * If the file doesn't exist it is created from `newFileText`: a template whose comments
 * explain the file, and whose placeholder keys (e.g. `id: ""`) keep each comment next to
 * the value it describes.
 */
export async function updateYamlFile(
  uri: vscode.Uri,
  values: readonly (readonly [YamlPath, YamlValue])[],
  newFileText: string,
): Promise<void> {
  const text = (await readText(uri)) ?? newFileText;
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(updatedYamlText(uri, text, values)));
}

/**
 * `text` (a YAML file's content) with values set as `updateYamlFile` sets them, keeping its
 * comments, layout and line endings. `uri` names the file in errors only.
 */
export function updatedYamlText(
  uri: vscode.Uri,
  text: string,
  values: readonly (readonly [YamlPath, YamlValue])[],
): string {
  const document = parse(uri, text);
  try {
    for (const [path, value] of values) {
      setValue(document, path, value);
    }
  } catch (err) {
    // e.g. the file's top level is a list, so there is no map to put the key in.
    throw new YamlFileError(uri, `can't update it: ${err instanceof Error ? err.message : String(err)}`);
  }
  // The file keeps its line endings (CRLF or LF).
  return withLineEnding(documentText(document), lineEndingOf(text));
}

/**
 * Sets the value at `path`, changing as little of the file as it can, so comments stay where
 * they are: a single value is changed in place, a map key by key (keys not in `value` are
 * removed), and a list is replaced only if it isn't already `value`.
 */
function setValue(document: Document, path: YamlPath, value: YamlValue): void {
  const existing: unknown = document.getIn(path, true);
  if (value === undefined) {
    deleteKeepingComments(document, path);
  } else if (typeof value !== 'object') {
    if (isScalar(existing)) {
      // Change the value in place: replacing the node would drop its end-of-line comment.
      existing.value = value;
      existing.type = typeof value === 'string' ? Scalar.QUOTE_DOUBLE : undefined;
    } else {
      document.setIn(path, toNode(value));
    }
  } else if (Array.isArray(value)) {
    if (!(isSeq(existing) && JSON.stringify(existing.toJSON()) === JSON.stringify(value))) {
      document.setIn(path, quotedNode(document, value));
    }
  } else if (isMap(existing)) {
    const map = value as { readonly [key: string]: YamlValue };
    for (const [key, item] of Object.entries(map)) {
      setValue(document, [...path, key], item);
    }
    for (const pair of [...existing.items]) {
      const key: unknown = isScalar(pair.key) ? pair.key.value : pair.key;
      if (typeof key === 'string' && !(key in map)) {
        document.deleteIn([...path, key]);
      }
    }
  } else {
    document.setIn(path, quotedNode(document, value));
  }
}

/** A new node for a list or map, its strings double-quoted (see the module comment). */
function quotedNode(document: Document, value: YamlValue): Node {
  const node = document.createNode(withoutUndefined(value)) as Node;
  visit(node, {
    Scalar(key, scalar) {
      // Values only: keys stay plain.
      if (key !== 'key' && typeof scalar.value === 'string') {
        scalar.type = Scalar.QUOTE_DOUBLE;
      }
    },
  });
  return node;
}

/** `value` without its `undefined` map values (which mean "no such key"). */
function withoutUndefined(value: YamlValue): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutUndefined);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, withoutUndefined(v)]));
  }
  return value;
}

/**
 * Removes the value at `path`. The comment above a file's first key is usually about the whole
 * file (the parser attaches it to that key), so removing that key moves it to the next key,
 * or keeps it as the file's comment if no key is left.
 */
function deleteKeepingComments(document: Document, path: YamlPath): void {
  const map = document.contents;
  if (path.length !== 1 || !isMap(map)) {
    document.deleteIn(path);
    return;
  }
  const index = map.items.findIndex((pair) => (isScalar(pair.key) ? pair.key.value : pair.key) === path[0]);
  if (index < 0) {
    return;
  }
  const [pair] = map.items.splice(index, 1);
  if (index !== 0) {
    return;
  }
  const comment = [map.commentBefore, isScalar(pair.key) ? pair.key.commentBefore : undefined].filter(Boolean).join('\n');
  map.commentBefore = undefined;
  if (!comment) {
    return;
  }
  const first = map.items[0];
  if (first && (isScalar(first.key) || typeof first.key === 'string')) {
    // A key added by `setIn` is a plain string, which can't hold a comment: make it a node.
    const next = isScalar(first.key) ? first.key : (first.key = new Scalar(first.key));
    next.commentBefore = next.commentBefore ? `${comment}\n${next.commentBefore}` : comment;
  } else if (!map.items.length) {
    document.commentBefore = document.commentBefore ? `${document.commentBefore}\n${comment}` : comment;
  }
}

/** The document as text; one with nothing left but comments is just its comments (not `{}`). */
function documentText(document: Document): string {
  const map = document.contents;
  if (isMap(map) && !map.items.length && !map.comment) {
    const comments = [document.commentBefore, document.comment].filter(Boolean).join('\n');
    return comments ? `${comments.split('\n').map((line) => `#${line}`).join('\n')}\n` : '';
  }
  return document.toString();
}

/** Parses YAML text (a file's content). Throws `YamlFileError`, naming `uri` and the line, if it isn't valid. */
export function parseYamlText(uri: vscode.Uri, text: string): YamlFile {
  return new YamlFile(uri, parse(uri, text));
}

function toNode(value: string | number | boolean): Scalar {
  const node = new Scalar(value);
  if (typeof value === 'string') {
    node.type = Scalar.QUOTE_DOUBLE;
  }
  return node;
}

/**
 * Whether a YAML file's text sets nothing: no keys (or no value at all), whatever its comments.
 * Throws `YamlFileError` if it isn't valid YAML.
 */
export function isEmptyYaml(uri: vscode.Uri, text: string): boolean {
  const contents = parse(uri, text).contents;
  return contents === null || (isMap(contents) && contents.items.length === 0) || (isScalar(contents) && contents.value === null);
}

/** Whether `text` has a comment line that isn't one of `template`'s (whitespace around them ignored). */
export function hasOwnComments(text: string, template: string): boolean {
  const comments = (t: string) =>
    t
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('#'));
  const known = new Set(comments(template));
  return comments(text).some((line) => !known.has(line));
}

function parse(uri: vscode.Uri, text: string): Document {
  // YAML 1.2 (the default): `no`, `on` and the like stay strings.
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter, prettyErrors: false });
  const [error] = document.errors;
  if (error) {
    const { line } = lineCounter.linePos(error.pos[0]);
    throw new YamlFileError(uri, `line ${line}: ${error.message.split('\n')[0]}`);
  }
  return document;
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch (err) {
    if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
      return undefined;
    }
    throw err;
  }
}
