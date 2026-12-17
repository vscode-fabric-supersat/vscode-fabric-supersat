/**
 * The hover over a lakehouse, environment or workspace ID in a notebook's header, in its
 * `.py` or `.ipynb` opened as text (in the notebook editor the header isn't shown), and over a
 * lakehouse, warehouse or workspace ID in a dataflow's `mashup.pq`: the item's name, type and
 * workspace, or the workspace's name, from the items cache as it is. A hover
 * never sends requests to Fabric: an ID the cache doesn't have says so, with a link to
 * "Refresh Items Cache". What's shown is worked out in `notebooks/headerHover.ts`.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { CachedWorkspace } from '../items/cache';
import { notebookFilesFor } from '../notebooks/files';
import { describeHeaderId, headerDependencies, type HeaderIdInfo, headerReferences, ID_PATTERN } from '../notebooks/headerHover';
import { dataflowFilesFor } from '../dataflows/files';
import { describeMashupId } from '../dataflows/mashupHover';
import { projectRoot } from '../util/localState';
import type { Feature } from './feature';

/** The items cache as the hover reads it: as it is, never refreshed (`ItemsCache.cached`). */
export interface CachedItems {
  cached(): Promise<CachedWorkspace[]>;
}

export interface HeaderHoverOptions {
  /** The project folder; defaults to `projectRoot`. */
  root?: () => vscode.Uri | undefined;
  /** How to show when a workspace was listed; defaults to the local date and time. */
  formatTime?: (iso: string) => string;
}

/** The hover for one ID: what it is, when its workspace was listed, and a link to refresh the cache. */
function hoverOf(info: HeaderIdInfo, range: vscode.Range, formatTime: (iso: string) => string): vscode.Hover {
  const lines = [`**${escapeMarkdown(info.title)}**${info.kind ? ` · ${escapeMarkdown(info.kind)}` : ''}`, ...info.lines.map(escapeMarkdown)];
  const listed = info.listedAt ? `${escapeMarkdown(`From the items cache, as listed ${formatTime(info.listedAt)}.`)} ` : '';
  lines.push(`${listed}[$(refresh) Refresh Items Cache](command:${Commands.refreshItemsCache})`);
  const markdown = new vscode.MarkdownString(lines.join('\n\n'), true);
  markdown.isTrusted = { enabledCommands: [Commands.refreshItemsCache] };
  return new vscode.Hover(markdown, range);
}

/**
 * Registers the hover for notebook files in the project folder, and for the lakehouse,
 * warehouse and workspace IDs in a dataflow's `mashup.pq` (see `dataflows/mashupHover.ts`).
 */
export function registerHeaderHover(items: CachedItems, options: HeaderHoverOptions = {}): vscode.Disposable {
  const root = options.root ?? projectRoot;
  const formatTime = options.formatTime ?? ((iso: string) => new Date(iso).toLocaleString());
  const mashup = vscode.languages.registerHoverProvider(
    { pattern: '**/mashup.pq' },
    {
      async provideHover(document, position) {
        const folder = root();
        const dataflow = folder && dataflowFilesFor(folder, document.uri);
        if (!dataflow || !document.getWordRangeAtPosition(position, ID_PATTERN) || document.uri.path !== vscode.Uri.joinPath(dataflow.folder, 'mashup.pq').path) {
          return undefined;
        }
        const found = describeMashupId(document.getText(), document.offsetAt(position), await items.cached());
        return found && hoverOf(found.info, new vscode.Range(document.positionAt(found.start), document.positionAt(found.end)), formatTime);
      },
    },
  );
  const notebooks = vscode.languages.registerHoverProvider(
    { pattern: '**/*.{py,ipynb}' },
    {
      async provideHover(document, position) {
        const folder = root();
        const notebook = folder && notebookFilesFor(folder, document.uri);
        const range = notebook && document.getWordRangeAtPosition(position, ID_PATTERN);
        if (!notebook || !range) {
          return undefined;
        }
        const references = headerReferences(headerDependencies(document.getText(), notebook.kind));
        if (!references.length) {
          return undefined;
        }
        const info = describeHeaderId(document.getText(range), references, await items.cached());
        return info && hoverOf(info, range, formatTime);
      },
    },
  );
  return vscode.Disposable.from(notebooks, mashup);
}

/**
 * `text` as Markdown that shows it as it is (names may have any character). Unlike
 * `MarkdownString.appendText`, spaces stay spaces, so long lines still wrap.
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~$&]/g, '\\$&');
}

export const headerHover: Feature = {
  name: 'headerHover',
  activate(context, { items }) {
    context.subscriptions.push(registerHeaderHover(items));
  },
};
