import * as vscode from 'vscode';
import {
  defaultLanguageGroup,
  type FabricCell,
  type FabricNotebook,
  formatFabricPy,
  type JsonObject,
  newCellMeta,
  NotebookFormatError,
  parseFabricPy,
  toFabricLanguage,
  toVscodeLanguage,
  withKnownHeaderKeys,
} from './format';
import { type LineEnding, lineEndingOf, toLf, withLineEnding } from '../util/text';

/** Notebook type for Fabric's Git format; matches `contributes.notebooks` in package.json. */
export const FABRIC_NOTEBOOK_TYPE = 'fabric-supersat-notebook';

/**
 * Opens `src/Notebooks/<Name>/<Name>.py` (Fabric's Git format) in the notebook editor.
 * VS Code picks notebook editors by file name only, so the type is registered for `*.py`
 * as an option, and `configurationDefaults` in package.json makes it the default editor for
 * `.py` files directly in `src/Notebooks/<Name>/` (editor associations match by path), and for
 * Fabric Git integration's `<Name>.Notebook/notebook-content.py`. Commands act only on the
 * former (`notebookFilesFor`): on the latter, the toolbar's buttons warn "Open a notebook from
 * src/Notebooks…" or ask which notebook, as for any other file.
 *
 * The file has no outputs, so outputs are never saved to it. Fabric's metadata is carried
 * in the notebook and cell metadata so a save writes it back unchanged.
 *
 * `configurationDefaults` also sets `notebook.globalToolbarShowLabel` to `never`, so the
 * notebook toolbar shows only icons. VS Code can't hide labels for one extension's buttons
 * only, so this applies to every notebook toolbar button; users set it back to `always` or
 * `dynamic`.
 */
export class FabricNotebookSerializer implements vscode.NotebookSerializer {
  deserializeNotebook(content: Uint8Array): vscode.NotebookData {
    let notebook;
    const text = new TextDecoder().decode(content);
    try {
      notebook = parseFabricPy(text);
    } catch (err) {
      throw err instanceof NotebookFormatError
        ? new NotebookFormatError(
            `${err.message} Use "Reopen Editor With… → Text Editor" to open it as plain text. ` +
              'Only the notebook belongs at this path.',
          )
        : err;
    }
    const data = new vscode.NotebookData(
      notebook.cells.map((cell) => {
        const isCode = cell.kind === 'code';
        const item = new vscode.NotebookCellData(
          isCode ? vscode.NotebookCellKind.Code : vscode.NotebookCellKind.Markup,
          cell.source,
          isCode ? toVscodeLanguage(cell.meta?.language) : 'markdown',
        );
        item.metadata = { fabric: cell.meta, parameters: cell.parameters };
        return item;
      }),
    );
    // The file's line endings, so saving keeps them (CRLF or LF).
    data.metadata = { fabric: notebook.meta, eol: lineEndingOf(text) };
    return data;
  }

  serializeNotebook(data: vscode.NotebookData): Uint8Array {
    const notebookMeta = data.metadata?.fabric as JsonObject | undefined;
    // New cells join the notebook's language group (e.g. jupyter_python in a Python notebook).
    const group = defaultLanguageGroup({
      meta: notebookMeta,
      cells: data.cells.map((c): FabricCell => ({ kind: 'code', source: '', meta: c.metadata?.fabric as JsonObject })),
    } satisfies FabricNotebook);
    const cells = data.cells.map((cell): FabricCell => {
      if (cell.kind === vscode.NotebookCellKind.Markup) {
        return { kind: 'markdown', source: toLf(cell.value) };
      }
      const meta = cell.metadata?.fabric as JsonObject | undefined;
      // Cell text may have CRLF line endings (e.g. on Windows); the .py's lines are written as LF, then as the file's.
      const source = toLf(cell.value);
      // Keep Fabric's language unless the cell was switched to another one in the editor,
      // so e.g. `sparkr` isn't rewritten as `r`. A new cell gets what Fabric would give it.
      const language =
        meta && toVscodeLanguage(meta.language) === cell.languageId
          ? meta.language
          : toFabricLanguage(cell.languageId, typeof meta?.language_group === 'string' ? meta.language_group : group);
      return {
        kind: 'code',
        source,
        ...(cell.metadata?.parameters ? { parameters: true } : {}),
        // Existing metadata keeps its key order (so saving doesn't churn git diffs).
        meta: meta ? { ...meta, language } : newCellMeta(source, cell.languageId, group),
      };
    });
    // Only known header keys are kept (see `HEADER_META_KEYS`).
    const py = formatFabricPy(withKnownHeaderKeys({ ...(notebookMeta ? { meta: notebookMeta } : {}), cells }));
    const eol: LineEnding = data.metadata?.eol === '\r\n' ? '\r\n' : '\n';
    return new TextEncoder().encode(withLineEnding(py, eol));
  }
}
