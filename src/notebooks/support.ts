/**
 * Which notebooks the extension supports, and how, from their files: the notebook's language
 * (as opposed to its cells' languages). No `vscode` dependency, so it can be unit-tested offline.
 */
import { formatFabricPy, ipynbToFabric, stripMetaPrefixes } from './format';
import { toLf } from '../util/text';

/**
 * Notebook languages, as opposed to cell languages:
 *
 * - **PySpark** and **Python** notebooks (Fabric's `notebook-content.py`) are fully supported:
 *   notebook editor, `.ipynb`, references pointed at the target workspace on upload. SQL cells
 *   inside them are too (Spark SQL `%%sql` in PySpark, T-SQL `%%tsql` in Python).
 * - **Spark SQL** (`notebook-content.sql`), **T-SQL**, **Scala** (`.scala`) and **SparkR**
 *   (`.r`) notebooks are kept for **source control only**: their Git-format file is downloaded
 *   and uploaded exactly as Fabric exports it, as `<Name>.<ext>`, with no `.ipynb`, no notebook
 *   editor and no reference changes. Real samples of new one-cell notebooks in each language
 *   (2026-11, test fixtures) have the `.py` layout with the language's comment marker (SparkR
 *   uses `#`, like a `.py`), but richer notebooks haven't been checked, so the extension never
 *   rewrites them.
 * - **T-SQL** notebooks run T-SQL on a warehouse or SQL analytics endpoint. Their kernel is
 *   `sqldatawarehouse`, and Fabric stores them as `notebook-content.sql` like Spark SQL (both
 *   seen in real exports, 2026-11; Microsoft doesn't document it), so they are told apart by
 *   kernel and kept for source control only too. A T-SQL `.py` (never seen) is refused, since it
 *   would be taken for a Python notebook (notebook editor, `.ipynb`, lakehouse changes).
 */
const TSQL_LABEL = 'T-SQL';

/** Git-format file extensions of notebooks kept for source control only (see above), lower case. */
export const SOURCE_ONLY_EXTENSIONS = ['sql', 'scala', 'r'] as const;
export type SourceOnlyExtension = (typeof SOURCE_ONLY_EXTENSIONS)[number];

const SOURCE_ONLY_LABELS: Readonly<Record<SourceOnlyExtension, string>> = { sql: 'Spark SQL', scala: 'Scala', r: 'SparkR' };

/** The source-only extension of a file path (any case), or `undefined` if it's another kind of file. */
export function sourceOnlyExtension(path: string): SourceOnlyExtension | undefined {
  const extension = path.includes('.') ? path.split('.').pop()!.toLowerCase() : '';
  return (SOURCE_ONLY_EXTENSIONS as readonly string[]).includes(extension) ? (extension as SourceOnlyExtension) : undefined;
}

/**
 * The language of a notebook kept for source control only, from its Git-format file (path and
 * text): Spark SQL, T-SQL, Scala or SparkR. `undefined` for any other file (e.g. a `.py`).
 */
export function sourceOnlyLanguage(path: string, text: string): string | undefined {
  const extension = sourceOnlyExtension(path);
  if (!extension) {
    return undefined;
  }
  return extension === 'sql' && isTsqlNotebook(text) ? TSQL_LABEL : SOURCE_ONLY_LABELS[extension];
}

/** Fabric's name for a Git-format file with this extension, as in a notebook definition. */
export function contentPartPath(extension: string): string {
  return `notebook-content.${extension}`;
}

/** Notebook languages other than Python as an .ipynb names them (`microsoft.language`, else `language_info.name`). */
const IPYNB_LANGUAGES: Record<string, string> = { sparksql: 'Spark SQL', sql: 'Spark SQL', scala: 'Scala', r: 'SparkR', sparkr: 'SparkR' };

/**
 * The notebook language an `.ipynb` export declares: T-SQL (its kernel), PySpark or
 * Python (Python code, on the Spark or Jupyter kernel), Spark SQL, Scala, SparkR, or the
 * declared name if it's something else.
 */
export function ipynbLanguage(text: string): string {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text) as { metadata?: Record<string, unknown> };
    metadata = parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {};
  } catch {
    // Not JSON: the caller's format checks report it.
  }
  const field = (owner: unknown, key: string) =>
    owner && typeof owner === 'object' && typeof (owner as Record<string, unknown>)[key] === 'string'
      ? ((owner as Record<string, unknown>)[key] as string)
      : undefined;
  const kernel = field(metadata.kernel_info, 'name');
  if (kernel === 'sqldatawarehouse') {
    return TSQL_LABEL;
  }
  const language = (field(metadata.microsoft, 'language') ?? field(metadata.language_info, 'name'))?.toLowerCase();
  if (language === undefined || language === 'python') {
    return kernel === 'jupyter' ? 'Python' : 'PySpark';
  }
  return IPYNB_LANGUAGES[language] ?? language;
}

/** The `.py` (Fabric's Git format) for an `.ipynb` export, as download writes it. */
export function pyFromIpynb(text: string): string {
  return formatFabricPy(ipynbToFabric(text));
}

/** A T-SQL notebook's kernel, in a Git-format header (any comment prefix) or an .ipynb. */
const TSQL_KERNEL = /"kernel_info"\s*:\s*\{[^}]*"name"\s*:\s*"sqldatawarehouse"/;

/** Whether a notebook file (Git format, or .ipynb) is a T-SQL notebook. */
export function isTsqlNotebook(text: string): boolean {
  // Git-format header lines are prefixed per language (`# META`, `-- META`): drop the prefixes.
  return TSQL_KERNEL.test(stripMetaPrefixes(text));
}

/**
 * Why a notebook can't be downloaded or uploaded, from one of its Git-format files
 * (`notebook-content.<ext>`), or `undefined` if it can: a PySpark or Python notebook (`.py`),
 * or one kept for source control only (see `sourceOnlyLanguage`). Not supported: a T-SQL
 * notebook in a `.py` file, and files of any other kind.
 */
export function unsupportedNotebook(name: string, path: string, text: string): string | undefined {
  const extension = path.includes('.') ? path.split('.').pop()!.toLowerCase() : '';
  if (sourceOnlyExtension(path)) {
    return undefined;
  }
  if (extension !== 'py') {
    return `"${name}" is stored by Fabric as ${path}, which isn't a notebook format the extension knows.`;
  }
  if (isTsqlNotebook(text)) {
    return (
      `"${name}" is a T-SQL notebook stored by Fabric as ${path} (it runs T-SQL on a warehouse or SQL analytics endpoint). ` +
      'Fabric normally stores T-SQL notebooks as notebook-content.sql, which is supported for source control only. ' +
      'T-SQL cells (%%tsql) in a Python notebook are supported.'
    );
  }
  return undefined;
}

/** The marker line every Git-format notebook file starts with, any comment prefix (`#`, `--`, `//`). */
const ANY_SOURCE_HEADER = /^(?:#|--|\/\/) Fabric notebook source$/;

/**
 * The content check for a source-only notebook file: its first non-blank line is
 * `Fabric notebook source` after a comment prefix (`-- Fabric notebook source` in a `.sql`).
 * Unlike a `.py`, an empty file doesn't count: there is nothing to upload.
 */
export function isFabricNotebookSource(text: string): boolean {
  const first = toLf(text.replace(/^﻿/, ''))
    .split('\n')
    .find((l) => l.trim());
  return first !== undefined && ANY_SOURCE_HEADER.test(first.trimEnd());
}
